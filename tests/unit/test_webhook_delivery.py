"""Pinned HTTP delivery and durable retry tests for outgoing webhooks."""

from __future__ import annotations

import hashlib
import hmac
from types import SimpleNamespace
from unittest.mock import patch

from app.services.webhook_service import ResolvedWebhookTarget
from app.tasks.webhook_tasks import WebhookDeliveryError, deliver_webhook, post_webhook


def _target() -> ResolvedWebhookTarget:
    return ResolvedWebhookTarget(
        scheme="https",
        hostname="hooks.example.com",
        port=443,
        path="/events?source=pdf",
        addresses=("93.184.216.34", "93.184.216.35"),
    )


class _Response:
    def __init__(self, status: int):
        self.status = status


class _Connection:
    instances = []
    statuses = [204]
    fail_first = False

    def __init__(self, hostname: str, port: int, timeout: int):
        self.hostname = hostname
        self.port = port
        self.timeout = timeout
        self.pinned_address = None
        self.request_args = None
        self.closed = False
        type(self).instances.append(self)

    def request(self, *args, **kwargs):
        self.request_args = (args, kwargs)
        index = len(type(self).instances) - 1
        if type(self).fail_first and index == 0:
            raise OSError("connection refused")

    def getresponse(self):
        index = len(type(self).instances) - 1
        return _Response(type(self).statuses[min(index, len(type(self).statuses) - 1)])

    def close(self):
        self.closed = True


def _reset_connections(statuses=None, fail_first=False) -> None:
    _Connection.instances = []
    _Connection.statuses = statuses or [204]
    _Connection.fail_first = fail_first


def test_post_uses_validated_ip_but_keeps_hostname_and_signs_exact_body() -> None:
    _reset_connections()
    body = b'{"event":"document.created"}'
    with patch("app.tasks.webhook_tasks._PinnedHTTPSConnection", _Connection):
        status = post_webhook(
            _target(),
            secret="whsec_test",
            event_type="document.created",
            delivery_id="delivery-1",
            body=body,
            timestamp=1_700_000_000,
        )

    assert status == 204
    connection = _Connection.instances[0]
    assert connection.hostname == "hooks.example.com"
    assert connection.pinned_address == "93.184.216.34"
    args, kwargs = connection.request_args
    assert args == ("POST", "/events?source=pdf")
    assert kwargs["body"] == body
    expected = hmac.new(
        b"whsec_test", b"1700000000." + body, hashlib.sha256
    ).hexdigest()
    assert kwargs["headers"]["X-GigaPDF-Signature"] == f"sha256={expected}"
    assert connection.closed


def test_post_tries_next_validated_address_after_connection_failure() -> None:
    _reset_connections(fail_first=True)
    with patch("app.tasks.webhook_tasks._PinnedHTTPSConnection", _Connection):
        assert post_webhook(
            _target(),
            secret="whsec_test",
            event_type="document.created",
            delivery_id="delivery-1",
            body=b"{}",
        ) == 204

    assert [item.pinned_address for item in _Connection.instances] == [
        "93.184.216.34",
        "93.184.216.35",
    ]


def test_post_rejects_non_success_without_reading_response_body() -> None:
    _reset_connections(statuses=[500])
    with patch("app.tasks.webhook_tasks._PinnedHTTPSConnection", _Connection):
        try:
            post_webhook(
                _target(),
                secret="whsec_test",
                event_type="document.created",
                delivery_id="delivery-1",
                body=b"{}",
            )
        except WebhookDeliveryError as error:
            assert error.response_status == 500
            assert "500" in str(error)
        else:
            raise AssertionError("HTTP 500 must not be acknowledged as delivered")
    assert _Connection.instances[0].closed


class _Result:
    def __init__(self, value):
        self.value = value

    def scalar_one_or_none(self):
        return self.value


class _SessionContext:
    def __init__(self, delivery, endpoint):
        self.session = SimpleNamespace()
        self.delivery = delivery
        self.endpoint = endpoint
        self.session.execute = self._execute
        self.session.get = lambda _model, _id: endpoint

    def _execute(self, _statement):
        return _Result(self.delivery)

    def __enter__(self):
        return self.session

    def __exit__(self, *_args):
        return False


def _delivery():
    return SimpleNamespace(
        id="delivery-1",
        endpoint_id="endpoint-1",
        event_type="document.created",
        payload={"event": "document.created", "data": {}},
        status="pending",
        attempts=0,
        response_status=None,
        last_error=None,
        next_attempt_at=None,
        delivered_at=None,
    )


def _endpoint():
    return SimpleNamespace(
        id="endpoint-1",
        url="https://hooks.example.com/events",
        secret_encrypted="encrypted-secret",
        is_active=True,
    )


def test_successful_delivery_is_persisted() -> None:
    delivery = _delivery()
    with (
        patch("app.tasks.webhook_tasks.get_sync_session", return_value=_SessionContext(delivery, _endpoint())),
        patch("app.tasks.webhook_tasks.resolve_webhook_url", return_value=_target()),
        patch("app.tasks.webhook_tasks.decrypt_webhook_secret", return_value="whsec_test"),
        patch("app.tasks.webhook_tasks.post_webhook", return_value=202),
    ):
        result = deliver_webhook("delivery-1")

    assert result["status"] == "delivered"
    assert delivery.status == "delivered"
    assert delivery.attempts == 1
    assert delivery.response_status == 202
    assert delivery.delivered_at is not None


def test_failed_delivery_is_scheduled_then_exhausted() -> None:
    delivery = _delivery()
    error = WebhookDeliveryError("HTTP 503", response_status=503)
    with (
        patch("app.tasks.webhook_tasks.get_sync_session", return_value=_SessionContext(delivery, _endpoint())),
        patch("app.tasks.webhook_tasks.resolve_webhook_url", return_value=_target()),
        patch("app.tasks.webhook_tasks.decrypt_webhook_secret", return_value="whsec_test"),
        patch("app.tasks.webhook_tasks.post_webhook", side_effect=error),
    ):
        result = deliver_webhook("delivery-1")

    assert result["status"] == "pending"
    assert delivery.attempts == 1
    assert delivery.next_attempt_at is not None
    assert delivery.response_status == 503

    exhausted = _delivery()
    exhausted.attempts = 4
    with (
        patch("app.tasks.webhook_tasks.get_sync_session", return_value=_SessionContext(exhausted, _endpoint())),
        patch("app.tasks.webhook_tasks.resolve_webhook_url", return_value=_target()),
        patch("app.tasks.webhook_tasks.decrypt_webhook_secret", return_value="whsec_test"),
        patch("app.tasks.webhook_tasks.post_webhook", side_effect=error),
    ):
        result = deliver_webhook("delivery-1")

    assert result["status"] == "failed"
    assert exhausted.status == "failed"
    assert exhausted.next_attempt_at is None
    assert exhausted.attempts == 5
