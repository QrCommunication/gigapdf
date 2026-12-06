"""Authentication, ownership and secret-disclosure tests for webhook management."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1.webhook_endpoints import (
    create_webhook_endpoint,
    delete_webhook_endpoint,
    router,
)
from app.middleware.error_handler import setup_exception_handlers
from app.models.webhook import WebhookEndpoint
from app.schemas.webhooks import CreateWebhookEndpointRequest


class _Result:
    def __init__(self, value):
        self.value = value

    def scalar_one_or_none(self):
        return self.value


class _Session:
    def __init__(self, endpoint=None):
        self.endpoint = endpoint
        self.added = []
        self.deleted = []

    def add(self, value):
        self.added.append(value)

    async def flush(self):
        for value in self.added:
            if value.id is None:
                value.id = str(uuid4())
            if value.created_at is None:
                value.created_at = datetime.now(UTC)
            if value.updated_at is None:
                value.updated_at = datetime.now(UTC)

    async def refresh(self, _value):
        pass

    async def execute(self, _statement):
        return _Result(self.endpoint)

    async def delete(self, value):
        self.deleted.append(value)


def _user(user_id: str = "user-1"):
    return SimpleNamespace(user_id=user_id)


def _request():
    return CreateWebhookEndpointRequest(
        name="Accounting",
        url="https://93.184.216.34/hooks",
        events=["document.created", "ocr.completed"],
    )


async def test_create_returns_secret_once_and_persists_only_encrypted_value() -> None:
    session = _Session()
    response = await create_webhook_endpoint(_request(), _user(), session)

    endpoint = session.added[0]
    assert response.data.secret.startswith("whsec_")
    assert response.data.endpoint.name == "Accounting"
    assert endpoint.user_id == "user-1"
    assert endpoint.secret_encrypted != response.data.secret
    assert response.data.secret not in response.data.endpoint.model_dump_json()


@pytest.mark.parametrize(
    "url",
    ["http://93.184.216.34/hooks", "https://127.0.0.1/hooks"],
)
async def test_create_rejects_insecure_destinations(url: str) -> None:
    request = _request()
    request.url = url
    with (
        patch("app.api.v1.webhook_endpoints.settings", SimpleNamespace(is_production=True)),
        pytest.raises(Exception) as error,
    ):
        await create_webhook_endpoint(request, _user(), _Session())
    assert getattr(error.value, "status_code", None) == 400


async def test_delete_cannot_target_another_users_endpoint() -> None:
    session = _Session(endpoint=None)
    with pytest.raises(Exception) as error:
        await delete_webhook_endpoint("missing-or-foreign", _user("attacker"), session)
    assert getattr(error.value, "status_code", None) == 404
    assert session.deleted == []


async def test_delete_only_removes_owned_endpoint() -> None:
    endpoint = WebhookEndpoint(
        id="endpoint-1",
        user_id="user-1",
        name="Owned",
        url="https://93.184.216.34/hooks",
        secret_encrypted="encrypted",
        events=["document.created"],
    )
    session = _Session(endpoint=endpoint)
    response = await delete_webhook_endpoint("endpoint-1", _user(), session)
    assert response.data["deleted_endpoint_id"] == "endpoint-1"
    assert session.deleted == [endpoint]


def test_management_routes_require_authentication() -> None:
    app = FastAPI()
    app.include_router(router, prefix="/webhooks")
    setup_exception_handlers(app)

    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get("/webhooks/endpoints")

    assert response.status_code == 401
