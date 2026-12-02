"""Durable, signed webhook delivery with DNS pinning and bounded retries."""

from __future__ import annotations

import http.client
import json
import logging
import socket
import time
from datetime import UTC, datetime, timedelta

from celery import shared_task
from sqlalchemy import select

from app.config import get_settings
from app.core.database import get_sync_session
from app.models.webhook import WebhookDelivery, WebhookEndpoint
from app.services.webhook_service import (
    ResolvedWebhookTarget,
    build_signed_headers,
    decrypt_webhook_secret,
    resolve_webhook_url,
)

logger = logging.getLogger(__name__)

_REQUEST_TIMEOUT_SECONDS = 10
_MAX_ATTEMPTS = 5
_RETRY_DELAYS_SECONDS = (30, 120, 600, 1800)
_DISPATCH_BATCH_SIZE = 100


class WebhookDeliveryError(Exception):
    def __init__(self, message: str, *, response_status: int | None = None):
        super().__init__(message)
        self.response_status = response_status


class _PinnedHTTPConnection(http.client.HTTPConnection):
    pinned_address: str

    def connect(self) -> None:
        self.sock = socket.create_connection(
            (self.pinned_address, self.port),
            self.timeout,
            self.source_address,
        )


class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    pinned_address: str

    def connect(self) -> None:
        self.sock = socket.create_connection(
            (self.pinned_address, self.port),
            self.timeout,
            self.source_address,
        )
        self.sock = self._context.wrap_socket(self.sock, server_hostname=self.host)


def post_webhook(
    target: ResolvedWebhookTarget,
    *,
    secret: str,
    event_type: str,
    delivery_id: str,
    body: bytes,
    timestamp: int | None = None,
) -> int:
    """Send to validated IPs while preserving the hostname for Host and TLS SNI."""
    sent_at = int(time.time()) if timestamp is None else timestamp
    headers = build_signed_headers(
        secret=secret,
        event_type=event_type,
        delivery_id=delivery_id,
        timestamp=sent_at,
        body=body,
    )
    connection_class = (
        _PinnedHTTPSConnection if target.scheme == "https" else _PinnedHTTPConnection
    )
    last_error: OSError | http.client.HTTPException | None = None

    for address in target.addresses:
        connection = connection_class(target.hostname, target.port, timeout=_REQUEST_TIMEOUT_SECONDS)
        connection.pinned_address = address
        try:
            connection.request("POST", target.path, body=body, headers=headers)
            response = connection.getresponse()
            if not 200 <= response.status < 300:
                raise WebhookDeliveryError(
                    f"Webhook endpoint returned HTTP {response.status}",
                    response_status=response.status,
                )
            return response.status
        except WebhookDeliveryError:
            raise
        except (OSError, http.client.HTTPException) as exc:
            last_error = exc
        finally:
            connection.close()

    raise WebhookDeliveryError(f"Webhook connection failed: {last_error or 'no address'}")


@shared_task(name="webhooks.deliver")
def deliver_webhook(delivery_id: str) -> dict:
    """Deliver once and persist either success or the next retry schedule."""
    with get_sync_session() as session:
        delivery = session.execute(
            select(WebhookDelivery).where(WebhookDelivery.id == delivery_id)
        ).scalar_one_or_none()
        if delivery is None:
            return {"status": "missing", "delivery_id": delivery_id}

        endpoint = session.get(WebhookEndpoint, delivery.endpoint_id)
        if endpoint is None:
            return {"status": "missing", "delivery_id": delivery_id}
        if not endpoint.is_active:
            delivery.status = "skipped"
            delivery.last_error = "Endpoint is disabled"
            delivery.next_attempt_at = None
            return {"status": "skipped", "delivery_id": delivery_id}

        delivery.attempts += 1
        try:
            target = resolve_webhook_url(
                endpoint.url,
                allow_http=not get_settings().is_production,
            )
            secret = decrypt_webhook_secret(endpoint.secret_encrypted)
            body = json.dumps(
                delivery.payload,
                ensure_ascii=False,
                separators=(",", ":"),
            ).encode()
            response_status = post_webhook(
                target,
                secret=secret,
                event_type=delivery.event_type,
                delivery_id=delivery.id,
                body=body,
            )
            delivery.status = "delivered"
            delivery.response_status = response_status
            delivery.last_error = None
            delivery.next_attempt_at = None
            delivery.delivered_at = datetime.now(UTC)
            logger.info("Webhook delivery %s succeeded", delivery.id)
        except Exception as exc:
            delivery.status = "pending" if delivery.attempts < _MAX_ATTEMPTS else "failed"
            delivery.response_status = getattr(exc, "response_status", None)
            delivery.last_error = str(exc)[:500]
            if delivery.status == "pending":
                delay = _RETRY_DELAYS_SECONDS[delivery.attempts - 1]
                delivery.next_attempt_at = datetime.now(UTC) + timedelta(seconds=delay)
            else:
                delivery.next_attempt_at = None
            logger.warning(
                "Webhook delivery %s attempt %s failed: %s",
                delivery.id,
                delivery.attempts,
                exc,
            )

        return {
            "delivery_id": delivery.id,
            "status": delivery.status,
            "attempts": delivery.attempts,
        }


@shared_task(name="webhooks.dispatch_pending")
def dispatch_pending_webhooks() -> dict:
    """Requeue due deliveries after broker outages, process restarts or retries."""
    now = datetime.now(UTC)
    with get_sync_session() as session:
        deliveries = session.execute(
            select(WebhookDelivery.id)
            .where(
                WebhookDelivery.status == "pending",
                (
                    WebhookDelivery.next_attempt_at.is_(None)
                    | (WebhookDelivery.next_attempt_at <= now)
                ),
            )
            .order_by(WebhookDelivery.created_at)
            .limit(_DISPATCH_BATCH_SIZE)
        ).all()
    delivery_ids = [row[0] for row in deliveries]
    for delivery_id in delivery_ids:
        deliver_webhook.delay(delivery_id)
    return {"queued": len(delivery_ids)}
