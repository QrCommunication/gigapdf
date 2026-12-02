"""Regression tests for guest-checkout account binding."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import HTTPException

from app.api.v1.public_billing import PublicCheckoutRequest, create_public_checkout


class _Result:
    def __init__(self, value):
        self.value = value

    def scalar_one_or_none(self):
        return self.value


class _Session:
    def __init__(self):
        self.responses = [
            SimpleNamespace(
                slug="starter",
                stripe_price_id="price_starter",
                trial_days=14,
            ),
            SimpleNamespace(
                user_id="victim",
                email="victim@example.com",
                stripe_customer_id="cus_victim",
                has_used_trial=False,
            ),
        ]
        self.commit = AsyncMock()

    async def execute(self, _statement):
        return _Result(self.responses.pop(0))


class _SessionContext:
    def __init__(self, session):
        self.session = session

    async def __aenter__(self):
        return self.session

    async def __aexit__(self, *_args):
        return False


async def test_guest_checkout_cannot_bind_to_an_existing_account() -> None:
    request = PublicCheckoutRequest(
        plan_id="starter",
        email="victim@example.com",
        success_url="https://giga-pdf.com/success",
        cancel_url="https://giga-pdf.com/cancel",
    )
    session = _Session()

    with (
        patch(
            "app.api.v1.public_billing.get_db_session",
            return_value=_SessionContext(session),
        ),
        patch(
            "app.api.v1.public_billing.stripe_service.create_checkout_session"
        ) as create_checkout,
    ):
        with pytest.raises(HTTPException) as error:
            await create_public_checkout(request, user=None)

    assert error.value.status_code == 409
    create_checkout.assert_not_called()
    session.commit.assert_not_awaited()
