"""Ownership regression tests for session-document element routes."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import elements
from app.middleware.auth import CurrentUser, get_optional_user
from app.middleware.error_handler import setup_exception_handlers


def _client(user: CurrentUser | None) -> TestClient:
    app = FastAPI()
    app.include_router(elements.router, prefix="/documents/{document_id}")
    setup_exception_handlers(app)
    app.dependency_overrides[get_optional_user] = lambda: user
    return TestClient(app, raise_server_exceptions=False)


def _list_elements(client: TestClient, owner_id: str | None):
    with (
        patch(
            "app.api.v1.elements.preload_document_session",
            new=AsyncMock(return_value=True),
        ),
        patch(
            "app.dependencies.document_sessions.get_session_async",
            new=AsyncMock(return_value=SimpleNamespace(owner_id=owner_id)),
        ),
        patch.object(elements.element_service, "get_elements", return_value=[]),
    ):
        return client.get("/documents/session-victim/pages/1/elements")


def test_element_routes_reject_another_users_session() -> None:
    attacker = CurrentUser(user_id="attacker", roles=["user"])

    response = _list_elements(_client(attacker), owner_id="victim")

    assert response.status_code == 404


def test_element_routes_reject_anonymous_access_to_owned_session() -> None:
    response = _list_elements(_client(None), owner_id="victim")

    assert response.status_code == 404


def test_element_routes_preserve_anonymous_sessions() -> None:
    response = _list_elements(_client(None), owner_id=None)

    assert response.status_code == 200
