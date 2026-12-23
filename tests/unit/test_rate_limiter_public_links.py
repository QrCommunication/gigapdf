"""Unit tests — how the rate limiter keys anonymous public-link traffic.

The integration tests prove the budgets are enforced; these pin the key
resolution, which is where an IP-based limit is usually defeated (spoofed
``X-Forwarded-For``, or a shared bucket collapsing every caller onto one key).
"""

from __future__ import annotations

import ipaddress

import pytest
from starlette.requests import Request

from app.middleware import rate_limiter as rl


def _request(peer: str | None, headers: dict[str, str] | None = None) -> Request:
    scope = {
        "type": "http",
        "method": "GET",
        "path": "/api/v1/sharing/public/tok/download",
        "query_string": b"",
        "root_path": "",
        "scheme": "http",
        "server": ("testserver", 80),
        "client": (peer, 1234) if peer else None,
        "headers": [
            (key.lower().encode(), value.encode())
            for key, value in (headers or {}).items()
        ],
    }
    return Request(scope)


@pytest.fixture(autouse=True)
def no_trusted_proxies(monkeypatch):
    monkeypatch.setattr(rl, "_TRUSTED_PROXY_NETWORKS", [])


def test_public_paths_get_their_own_categories() -> None:
    assert (
        rl.get_endpoint_category("/api/v1/sharing/public/tok", "GET") == "public_link"
    )
    assert (
        rl.get_endpoint_category("/api/v1/sharing/public/tok/download", "GET")
        == "public_link_download"
    )
    # Unrelated paths keep their previous category.
    assert rl.get_endpoint_category("/api/v1/search/semantic", "POST") == "search"
    assert rl.get_endpoint_category("/api/v1/storage/documents", "GET") == "default"


def test_public_categories_are_always_limited() -> None:
    request = _request("203.0.113.9")
    assert rl._should_rate_limit(request, "public_link") is True
    assert rl._should_rate_limit(request, "public_link_download") is True
    # Interactive browsing stays exempt.
    assert rl._should_rate_limit(request, "default") is False
    assert rl._should_rate_limit(request, "search") is False


def test_budgets_are_declared() -> None:
    assert rl.RATE_LIMITS["public_link"] == (60, 60)
    assert rl.RATE_LIMITS["public_link_download"] == (20, 60)


def test_anonymous_key_is_the_peer_ip() -> None:
    request = _request("203.0.113.9")
    assert rl.get_rate_limit_key(request) == "ip:203.0.113.9"


def test_forwarded_for_is_ignored_without_a_trusted_proxy() -> None:
    """Spoofing X-Forwarded-For must not move the caller to another bucket."""
    request = _request("203.0.113.9", {"X-Forwarded-For": "1.2.3.4"})
    assert rl.get_rate_limit_key(request) == "ip:203.0.113.9"


def test_forwarded_for_is_honoured_behind_a_trusted_proxy(monkeypatch) -> None:
    monkeypatch.setattr(
        rl, "_TRUSTED_PROXY_NETWORKS", [ipaddress.ip_network("10.0.0.0/8")]
    )
    request = _request("10.0.0.1", {"X-Forwarded-For": "1.2.3.4, 10.0.0.2"})

    # The first non-proxy entry from the right wins.
    assert rl.get_rate_limit_key(request) == "ip:1.2.3.4"


def test_authenticated_caller_is_keyed_by_user() -> None:
    request = _request("203.0.113.9")
    assert rl.get_rate_limit_key(request, user_id="user-1") == "user:user-1"


# ---------------------------------------------------------------------------
# Redis outage
# ---------------------------------------------------------------------------


class _BrokenRedis:
    def pipeline(self):
        raise ConnectionError("redis unreachable")


@pytest.mark.asyncio
async def test_public_categories_fall_back_to_memory_when_redis_is_down(monkeypatch):
    """The public budgets must keep applying without Redis."""
    from unittest.mock import AsyncMock

    from app.core.cache import RateLimiter

    monkeypatch.setattr(
        rl, "get_rate_limiter", AsyncMock(return_value=RateLimiter(_BrokenRedis()))
    )
    request = _request("203.0.113.9")
    limit, window = rl.RATE_LIMITS["public_link_download"]

    outcomes = [
        await rl.check_rate_limit(request, category="public_link_download")
        for _ in range(limit + 1)
    ]

    assert all(allowed for allowed, _ in outcomes[:limit])
    allowed, info = outcomes[-1]
    assert allowed is False, "the budget was not enforced without Redis"
    assert info["remaining"] == 0


@pytest.mark.asyncio
async def test_other_categories_still_fail_open_when_redis_is_down(monkeypatch):
    """Everything else keeps the historical fail-open behaviour."""
    from unittest.mock import AsyncMock

    from app.core.cache import RateLimiter

    monkeypatch.setattr(
        rl, "get_rate_limiter", AsyncMock(return_value=RateLimiter(_BrokenRedis()))
    )
    request = _request("203.0.113.9")

    for _ in range(500):
        allowed, _ = await rl.check_rate_limit(request, category="auth")
        assert allowed is True


@pytest.mark.asyncio
async def test_the_memory_fallback_counts_per_key():
    """Two IPs keep two independent budgets in the fallback."""
    limiter = rl.get_memory_rate_limiter()
    await limiter.reset()

    first = _request("203.0.113.9")
    second = _request("203.0.113.10")
    limit, _window = rl.RATE_LIMITS["public_link_download"]

    for _ in range(limit):
        await rl.check_rate_limit(first, category="public_link_download")

    blocked, _ = await rl.check_rate_limit(first, category="public_link_download")
    other, _ = await rl.check_rate_limit(second, category="public_link_download")

    assert blocked is False
    assert other is True
    await limiter.reset()


@pytest.mark.asyncio
async def test_public_categories_survive_a_limiter_that_cannot_be_built(monkeypatch):
    """Even building the Redis limiter must not silently drop the limit."""
    from unittest.mock import AsyncMock

    def _boom():
        raise ConnectionError("redis client cannot be created")

    monkeypatch.setattr(rl, "get_rate_limiter", AsyncMock(side_effect=_boom))
    request = _request("203.0.113.9")
    limit, _window = rl.RATE_LIMITS["public_link_download"]

    outcomes = [
        await rl.check_rate_limit(request, category="public_link_download")
        for _ in range(limit + 1)
    ]

    assert all(allowed for allowed, _ in outcomes[:limit])
    assert outcomes[-1][0] is False
