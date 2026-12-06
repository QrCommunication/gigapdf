"""Ensure authentication diagnostics never disclose JWT claims."""

import logging
from types import SimpleNamespace
from unittest.mock import patch

from app.api.v1.logs import _truncate
from app.middleware.auth import authenticate_bearer, decode_jwt_token


async def test_jwt_debug_logging_omits_sensitive_claims(caplog) -> None:
    settings = SimpleNamespace(
        auth_jwt_public_key="public-key",
        auth_jwt_algorithm="RS256",
        auth_jwt_audience="",
        auth_jwt_issuer="",
    )
    claims = {
        "sub": "user-1",
        "email": "private@example.com",
        "name": "Private Name",
    }

    with (
        patch("app.middleware.auth.get_settings", return_value=settings),
        patch("app.middleware.auth.pyjwt.decode", return_value=claims),
        caplog.at_level(logging.DEBUG, logger="app.middleware.auth"),
    ):
        decoded = await decode_jwt_token("jwt-token")

    assert decoded == claims
    assert "private@example.com" not in caplog.text
    assert "Private Name" not in caplog.text


async def test_development_auth_logging_omits_raw_tokens(caplog) -> None:
    settings = SimpleNamespace(
        is_development=True,
        auth_jwt_public_key="dev-mode-no-jwt-required",
    )
    token = "raw-secret-session-token"

    with (
        patch("app.middleware.auth.get_settings", return_value=settings),
        caplog.at_level(logging.DEBUG, logger="app.middleware.auth"),
    ):
        user = await authenticate_bearer(f"Bearer {token}")

    assert user.user_id == token
    assert token not in caplog.text
    assert token[:20] not in caplog.text


def test_frontend_log_values_cannot_forge_additional_log_lines() -> None:
    assert _truncate("first line\r\nFORGED ENTRY", 512) == "first line\\r\\nFORGED ENTRY"
