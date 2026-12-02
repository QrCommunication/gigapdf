"""Request and response schemas for outgoing webhook management."""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, Field, field_validator

from app.services.webhook_service import WEBHOOK_EVENTS


def _validate_events(events: list[str] | None) -> list[str] | None:
    if events is None:
        return None
    unique_events = list(dict.fromkeys(events))
    invalid = set(unique_events) - WEBHOOK_EVENTS
    if invalid:
        raise ValueError(f"Unsupported webhook events: {', '.join(sorted(invalid))}")
    return unique_events


class CreateWebhookEndpointRequest(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    url: str = Field(min_length=1, max_length=2048)
    events: list[str] = Field(min_length=1, max_length=4)
    is_active: bool = True

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Webhook name cannot be blank")
        return value

    @field_validator("events")
    @classmethod
    def validate_events(cls, value: list[str]) -> list[str]:
        return _validate_events(value) or []


class UpdateWebhookEndpointRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    url: str | None = Field(default=None, min_length=1, max_length=2048)
    events: list[str] | None = Field(default=None, min_length=1, max_length=4)
    is_active: bool | None = None

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        if not value:
            raise ValueError("Webhook name cannot be blank")
        return value

    @field_validator("events")
    @classmethod
    def validate_events(cls, value: list[str] | None) -> list[str] | None:
        return _validate_events(value)


class WebhookEndpointResponse(BaseModel):
    id: str
    name: str
    url: str
    events: list[str]
    is_active: bool
    created_at: datetime
    updated_at: datetime


class CreateWebhookEndpointResponse(BaseModel):
    endpoint: WebhookEndpointResponse
    secret: str = Field(description="Signing secret returned only at creation")


class WebhookDeliveryResponse(BaseModel):
    id: str
    endpoint_id: str
    event: str
    status: str
    attempts: int
    response_status: int | None
    last_error: str | None
    next_attempt_at: datetime | None
    created_at: datetime
    delivered_at: datetime | None
