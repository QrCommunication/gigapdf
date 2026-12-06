"""Authorization regression tests for subscription-plan administration."""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import plans
from app.middleware.auth import CurrentUser, get_current_user, get_optional_user
from app.middleware.error_handler import setup_exception_handlers


def _client(user: CurrentUser | None = None, authenticated: bool = False) -> TestClient:
    app = FastAPI()
    app.include_router(plans.router, prefix="/plans")
    setup_exception_handlers(app)
    if authenticated:
        app.dependency_overrides[get_current_user] = lambda: user
        app.dependency_overrides[get_optional_user] = lambda: user
    return TestClient(app, raise_server_exceptions=False)


@pytest.mark.parametrize(
    ("method", "path", "payload"),
    [
        ("POST", "/plans", {"slug": "attack", "name": "Attack", "price": 0}),
        ("PATCH", "/plans/pro", {"price": 0}),
        ("DELETE", "/plans/old-plan", None),
    ],
)
def test_plan_mutations_require_authentication(
    method: str, path: str, payload: dict | None
) -> None:
    response = _client().request(method, path, json=payload)

    assert response.status_code == 401


@pytest.mark.parametrize(
    ("method", "path", "payload"),
    [
        ("POST", "/plans", {"slug": "attack", "name": "Attack", "price": 0}),
        ("PATCH", "/plans/pro", {"price": 0}),
        ("DELETE", "/plans/old-plan", None),
    ],
)
def test_plan_mutations_reject_non_admin_users(
    method: str, path: str, payload: dict | None
) -> None:
    user = CurrentUser(user_id="user-1", roles=["user"])
    response = _client(user, authenticated=True).request(method, path, json=payload)

    assert response.status_code == 403


@pytest.mark.parametrize(
    "query",
    [
        "include_inactive=true",
        "include_tenant_plans=true",
        "tenant_id=00000000-0000-0000-0000-000000000001",
    ],
)
def test_private_plan_listing_options_require_admin(query: str) -> None:
    response = _client().get(f"/plans?{query}")

    assert response.status_code == 403


def _plan(**overrides) -> SimpleNamespace:
    now = datetime.now(UTC)
    values = {
        "id": "00000000-0000-0000-0000-000000000001",
        "slug": "private",
        "name": "Private",
        "description": None,
        "price": 10,
        "currency": "EUR",
        "interval": "month",
        "stripe_price_id": "price_private",
        "storage_limit_bytes": 1,
        "api_calls_limit": 1,
        "document_limit": 1,
        "is_tenant_plan": False,
        "max_members": 1,
        "linked_tenant_id": None,
        "features": None,
        "is_active": True,
        "is_popular": False,
        "display_order": 0,
        "cta_text": "Get Started",
        "trial_days": None,
        "created_at": now,
        "updated_at": now,
    }
    values.update(overrides)
    return SimpleNamespace(**values)


class _Result:
    def __init__(self, value):
        self.value = value

    def scalar_one_or_none(self):
        return self.value


class _Session:
    def __init__(self, plan):
        self.plan = plan

    async def execute(self, _statement):
        return _Result(self.plan)


class _SessionContext:
    def __init__(self, session):
        self.session = session

    async def __aenter__(self):
        return self.session

    async def __aexit__(self, *_args):
        return False


@pytest.mark.parametrize(
    "plan",
    [
        _plan(is_active=False),
        _plan(is_tenant_plan=True),
        _plan(linked_tenant_id="00000000-0000-0000-0000-000000000002"),
    ],
)
def test_plan_detail_does_not_expose_non_public_plans(plan: SimpleNamespace) -> None:
    with patch(
        "app.api.v1.plans.get_db_session",
        return_value=_SessionContext(_Session(plan)),
    ):
        response = _client().get("/plans/private")

    assert response.status_code == 404
