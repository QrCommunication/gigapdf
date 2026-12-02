"""Validation, signature and secret handling for outgoing webhooks."""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import logging
import secrets
import socket
from dataclasses import dataclass
from datetime import UTC, datetime
from urllib.parse import urlsplit

from sqlalchemy import select

from app.services.encryption_service import (
    decode_encrypted_key,
    encode_encrypted_key,
    encryption_service,
)

WEBHOOK_EVENTS = frozenset(
    {
        "document.created",
        "document.updated",
        "document.deleted",
        "ocr.completed",
    }
)


class WebhookValidationError(ValueError):
    """Raised when a webhook destination is malformed or not public."""


@dataclass(frozen=True)
class ResolvedWebhookTarget:
    scheme: str
    hostname: str
    port: int
    path: str
    addresses: tuple[str, ...]


def resolve_webhook_url(url: str, *, allow_http: bool = False) -> ResolvedWebhookTarget:
    """Resolve a destination and reject every non-public network target."""
    if not url or len(url) > 2048 or url != url.strip():
        raise WebhookValidationError("Webhook URL must be non-empty and at most 2048 characters")
    if any(ord(character) < 32 for character in url):
        raise WebhookValidationError("Webhook URL contains control characters")

    try:
        parsed = urlsplit(url)
        port = parsed.port
    except ValueError as exc:
        raise WebhookValidationError("Webhook URL is invalid") from exc

    scheme = parsed.scheme.lower()
    if scheme != "https" and not (allow_http and scheme == "http"):
        raise WebhookValidationError("Webhook URL must use HTTPS")
    if not parsed.hostname or parsed.username is not None or parsed.password is not None:
        raise WebhookValidationError("Webhook URL must have a host and no credentials")
    if parsed.fragment:
        raise WebhookValidationError("Webhook URL must not contain a fragment")

    try:
        hostname = parsed.hostname.encode("idna").decode("ascii")
    except UnicodeError as exc:
        raise WebhookValidationError("Webhook hostname is invalid") from exc

    resolved_port = port or (443 if scheme == "https" else 80)
    try:
        results = socket.getaddrinfo(
            hostname,
            resolved_port,
            family=socket.AF_UNSPEC,
            type=socket.SOCK_STREAM,
        )
    except socket.gaierror as exc:
        raise WebhookValidationError("Webhook hostname could not be resolved") from exc

    addresses = tuple(dict.fromkeys(result[4][0] for result in results))
    if not addresses:
        raise WebhookValidationError("Webhook hostname did not resolve to an address")
    for address in addresses:
        ip = ipaddress.ip_address(address)
        if not ip.is_global or ip.is_multicast:
            raise WebhookValidationError("Webhook URL must resolve only to public addresses")

    path = parsed.path or "/"
    if parsed.query:
        path = f"{path}?{parsed.query}"
    return ResolvedWebhookTarget(scheme, hostname, resolved_port, path, addresses)


def generate_webhook_secret() -> tuple[str, str]:
    """Return the one-time display secret and its encrypted database value."""
    secret = f"whsec_{secrets.token_urlsafe(32)}"
    encrypted = encode_encrypted_key(encryption_service.encrypt_secret(secret.encode()))
    return secret, encrypted


def decrypt_webhook_secret(encrypted_secret: str) -> str:
    """Decrypt a signing secret only when a delivery is being prepared."""
    return encryption_service.decrypt_secret(decode_encrypted_key(encrypted_secret)).decode()


def build_webhook_payload(
    *,
    event_id: str,
    event_type: str,
    user_id: str,
    document_id: str | None,
    data: dict | None = None,
    timestamp: str | None = None,
) -> dict:
    """Build the public event envelope without credentials or internal paths."""
    event_data = dict(data or {})
    event_data["document_id"] = document_id
    event_data["user_id"] = user_id
    return {
        "id": event_id,
        "event": event_type,
        "timestamp": timestamp or datetime.now(UTC).isoformat(),
        "data": event_data,
    }


def build_signed_headers(
    *,
    secret: str,
    event_type: str,
    delivery_id: str,
    timestamp: int,
    body: bytes,
) -> dict[str, str]:
    """Sign the timestamp and exact transmitted bytes to mitigate replay/tampering."""
    signature = hmac.new(
        secret.encode(),
        f"{timestamp}.".encode() + body,
        hashlib.sha256,
    ).hexdigest()
    return {
        "Content-Type": "application/json",
        "User-Agent": "GigaPDF-Webhooks/1.0",
        "X-GigaPDF-Event": event_type,
        "X-GigaPDF-Delivery": delivery_id,
        "X-GigaPDF-Timestamp": str(timestamp),
        "X-GigaPDF-Signature": f"sha256={signature}",
    }


async def publish_document_event(
    *,
    event_type: str,
    user_id: str,
    document_id: str | None,
    data: dict | None = None,
) -> list[str]:
    """Persist matching deliveries before enqueueing them for background sending."""
    if event_type not in WEBHOOK_EVENTS:
        raise ValueError(f"Unsupported webhook event: {event_type}")

    from app.core.database import get_db_session
    from app.models.webhook import WebhookDelivery, WebhookEndpoint
    from app.utils.helpers import generate_uuid, now_utc

    payload = build_webhook_payload(
        event_id=generate_uuid(),
        event_type=event_type,
        user_id=user_id,
        document_id=document_id,
        data=data,
    )
    async with get_db_session() as session:
        result = await session.execute(
            select(WebhookEndpoint).where(
                WebhookEndpoint.user_id == user_id,
                WebhookEndpoint.is_active,
            )
        )
        endpoints = [
            endpoint
            for endpoint in result.scalars().all()
            if event_type in (endpoint.events or [])
        ]
        deliveries = [
            WebhookDelivery(
                endpoint_id=endpoint.id,
                event_type=event_type,
                payload=payload,
                status="pending",
                next_attempt_at=now_utc(),
            )
            for endpoint in endpoints
        ]
        for delivery in deliveries:
            session.add(delivery)
        await session.flush()
        delivery_ids = [delivery.id for delivery in deliveries]

    from app.tasks.webhook_tasks import deliver_webhook

    for delivery_id in delivery_ids:
        try:
            deliver_webhook.delay(delivery_id)
        except Exception:
            logging.getLogger(__name__).warning(
                "Webhook broker unavailable; delivery %s remains pending",
                delivery_id,
                exc_info=True,
            )
    return delivery_ids


async def emit_document_event(
    *,
    event_type: str,
    user_id: str,
    document_id: str | None,
    data: dict | None = None,
) -> None:
    """Keep webhook outages isolated from the document operation itself."""
    try:
        await publish_document_event(
            event_type=event_type,
            user_id=user_id,
            document_id=document_id,
            data=data,
        )
    except Exception:
        logging.getLogger(__name__).error(
            "Could not persist %s webhook for document %s",
            event_type,
            document_id,
            exc_info=True,
        )
