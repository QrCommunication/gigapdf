"""Security and contract tests for outgoing document webhooks."""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import socket
from unittest.mock import patch

import pytest

from app.services.webhook_service import (
    WebhookValidationError,
    build_signed_headers,
    build_webhook_payload,
    decrypt_webhook_secret,
    generate_webhook_secret,
    resolve_webhook_url,
)


def _addresses(*values: str):
    return [
        (socket.AF_INET6 if ":" in value else socket.AF_INET, socket.SOCK_STREAM, 6, "", (value, 443, 0, 0))
        for value in values
    ]


@pytest.mark.parametrize(
    "url",
    [
        "ftp://example.com/hook",
        "https://user:password@example.com/hook",
        "https://example.com/hook#fragment",
        "https:///missing-host",
        "not-a-url",
    ],
)
def test_rejects_malformed_or_unsafe_webhook_urls(url: str) -> None:
    with pytest.raises(WebhookValidationError):
        resolve_webhook_url(url)


@pytest.mark.parametrize(
    "address",
    [
        "127.0.0.1",
        "10.0.0.8",
        "192.168.1.10",
        "169.254.169.254",
        "0.0.0.0",
        "224.0.0.1",
        "::1",
        "fd00::1",
        "fe80::1",
    ],
)
def test_rejects_non_public_addresses(address: str) -> None:
    with patch("socket.getaddrinfo", return_value=_addresses(address)):
        with pytest.raises(WebhookValidationError, match="public"):
            resolve_webhook_url("https://hooks.example.com/events")


def test_rejects_hostname_when_any_resolved_address_is_private() -> None:
    with patch("socket.getaddrinfo", return_value=_addresses("93.184.216.34", "127.0.0.1")):
        with pytest.raises(WebhookValidationError, match="public"):
            resolve_webhook_url("https://hooks.example.com/events")


def test_returns_only_validated_addresses_and_preserves_tls_hostname() -> None:
    with patch("socket.getaddrinfo", return_value=_addresses("93.184.216.34", "93.184.216.35")) as resolve:
        target = resolve_webhook_url("https://hooks.example.com:8443/events?source=pdf")

    assert target.hostname == "hooks.example.com"
    assert target.port == 8443
    assert target.path == "/events?source=pdf"
    assert target.addresses == ("93.184.216.34", "93.184.216.35")
    assert all(ipaddress.ip_address(address).is_global for address in target.addresses)
    resolve.assert_called_once()


def test_http_is_only_accepted_when_explicitly_allowed() -> None:
    with pytest.raises(WebhookValidationError, match="HTTPS"):
        resolve_webhook_url("http://93.184.216.34/hook")

    target = resolve_webhook_url("http://93.184.216.34/hook", allow_http=True)
    assert target.scheme == "http"


def test_payload_has_stable_document_event_contract() -> None:
    payload = build_webhook_payload(
        event_id="event-1",
        event_type="document.created",
        user_id="user-1",
        document_id="document-1",
        data={"name": "Contract"},
        timestamp="2026-12-02T10:00:00+00:00",
    )

    assert payload == {
        "id": "event-1",
        "event": "document.created",
        "timestamp": "2026-12-02T10:00:00+00:00",
        "data": {
            "document_id": "document-1",
            "user_id": "user-1",
            "name": "Contract",
        },
    }
    assert "secret" not in json.dumps(payload)


def test_signature_covers_timestamp_and_exact_body() -> None:
    body = b'{"event":"document.created"}'
    headers = build_signed_headers(
        secret="whsec_test_secret",
        event_type="document.created",
        delivery_id="delivery-1",
        timestamp=1_700_000_000,
        body=body,
    )
    expected = hmac.new(
        b"whsec_test_secret",
        b"1700000000." + body,
        hashlib.sha256,
    ).hexdigest()

    assert headers["X-GigaPDF-Signature"] == f"sha256={expected}"
    assert headers["X-GigaPDF-Timestamp"] == "1700000000"
    assert headers["X-GigaPDF-Delivery"] == "delivery-1"
    assert headers["X-GigaPDF-Event"] == "document.created"


def test_generated_secret_is_returned_once_but_not_stored_as_plaintext() -> None:
    display_secret, encrypted_secret = generate_webhook_secret()

    assert display_secret.startswith("whsec_")
    assert display_secret.encode() not in encrypted_secret.encode()
    assert decrypt_webhook_secret(encrypted_secret) == display_secret
