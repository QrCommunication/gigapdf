"""Audit follow-up — the anonymous public-link endpoints are rate limited.

``GET /api/v1/sharing/public/{token}`` and ``.../download`` are the only
unauthenticated routes that read the database and, for the download, read S3
and decrypt server-side. Before this module they had NO rate limit: any client
holding a link could hammer them, and any client could enumerate tokens at
full speed.

The budgets are per **authoritative client IP** (or per authenticated user)
and per **category**, so the metadata and the download paths never share a
bucket.
"""

from __future__ import annotations

from unittest.mock import AsyncMock

import pytest

from tests.integration.api.ged_audit_env import SHARING_PREFIX

OWNER = "ratelimit-owner"
OWNER_EMAIL = "ratelimit-owner@example.com"

# Mirrors app.middleware.rate_limiter.RATE_LIMITS — asserted explicitly so a
# change of budget is a deliberate, visible edit.
METADATA_BUDGET = 60
DOWNLOAD_BUDGET = 20


@pytest.fixture(autouse=True)
def clean_memory_limiter():
    """Keep the process-local fallback from leaking between tests."""
    import asyncio

    from app.middleware.rate_limiter import get_memory_rate_limiter

    limiter = get_memory_rate_limiter()
    asyncio.run(limiter.reset())
    yield
    asyncio.run(limiter.reset())


class CountingLimiter:
    """In-memory stand-in for ``RateLimiter`` with the same sliding window."""

    def __init__(self) -> None:
        self.counts: dict[str, int] = {}
        self.calls: list[tuple[str, int, int]] = []

    def _count(self, key: str, limit: int, window_seconds: int):
        self.calls.append((key, limit, window_seconds))
        self.counts[key] = self.counts.get(key, 0) + 1
        count = self.counts[key]
        return count <= limit, max(0, limit - count), window_seconds

    async def is_allowed(self, key: str, limit: int, window_seconds: int):
        return self._count(key, limit, window_seconds)

    async def is_allowed_or_none(self, key: str, limit: int, window_seconds: int):
        """Same as ``is_allowed``; ``None`` would mean "Redis unreachable"."""
        return self._count(key, limit, window_seconds)


@pytest.fixture
def limiter(ged, monkeypatch) -> CountingLimiter:
    counting = CountingLimiter()
    monkeypatch.setattr(
        "app.middleware.rate_limiter.get_rate_limiter",
        AsyncMock(return_value=counting),
    )
    return counting


@pytest.fixture
def token(ged) -> str:
    ged.as_user(OWNER, OWNER_EMAIL)
    ged.seed_user(OWNER, OWNER_EMAIL)
    doc = ged.upload("Publique.pdf", extracted_text="contenu")
    response = ged.client.post(
        f"{SHARING_PREFIX}/documents/{doc['stored_document_id']}/public-link", json={}
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]["token"]


def test_download_budget_is_enforced(ged, limiter, token) -> None:
    """The download path stops at its budget and answers 429 with Retry-After."""
    for index in range(DOWNLOAD_BUDGET):
        response = ged.client.get(f"{SHARING_PREFIX}/public/{token}/download")
        assert response.status_code == 200, f"call {index + 1}: {response.text}"

    blocked = ged.client.get(f"{SHARING_PREFIX}/public/{token}/download")

    assert blocked.status_code == 429, blocked.text
    assert blocked.json()["error"]["code"] == "RATE_LIMIT_EXCEEDED"
    assert int(blocked.headers["Retry-After"]) > 0
    assert blocked.headers["X-RateLimit-Limit"] == str(DOWNLOAD_BUDGET)
    assert blocked.headers["X-RateLimit-Remaining"] == "0"


def test_metadata_budget_is_enforced(ged, limiter, token) -> None:
    for index in range(METADATA_BUDGET):
        response = ged.client.get(f"{SHARING_PREFIX}/public/{token}")
        assert response.status_code == 200, f"call {index + 1}: {response.text}"

    blocked = ged.client.get(f"{SHARING_PREFIX}/public/{token}")

    assert blocked.status_code == 429, blocked.text


def test_metadata_and_download_do_not_share_a_bucket(ged, limiter, token) -> None:
    """Exhausting the metadata budget must not block the document itself."""
    for _ in range(METADATA_BUDGET):
        ged.client.get(f"{SHARING_PREFIX}/public/{token}")
    assert ged.client.get(f"{SHARING_PREFIX}/public/{token}").status_code == 429

    assert ged.client.get(f"{SHARING_PREFIX}/public/{token}/download").status_code == 200


def test_unknown_tokens_consume_the_budget(ged, limiter) -> None:
    """A 404 costs a token: token enumeration is throttled like everything else."""
    for _ in range(DOWNLOAD_BUDGET):
        response = ged.client.get(f"{SHARING_PREFIX}/public/{'x' * 43}/download")
        assert response.status_code == 404, response.text

    assert ged.client.get(f"{SHARING_PREFIX}/public/{'x' * 43}/download").status_code == 429


def test_budget_is_keyed_by_ip_and_category(ged, limiter, token) -> None:
    ged.client.get(f"{SHARING_PREFIX}/public/{token}/download")
    ged.client.get(f"{SHARING_PREFIX}/public/{token}")

    keys = [call[0] for call in limiter.calls]
    assert keys == [
        "ip:testclient:public_link_download",
        "ip:testclient:public_link",
    ], keys
    # Each category carries its own (limit, window).
    assert limiter.calls[0][1:] == (DOWNLOAD_BUDGET, 60)
    assert limiter.calls[1][1:] == (METADATA_BUDGET, 60)


def test_rate_limit_headers_are_exposed_on_success(ged, limiter, token) -> None:
    response = ged.client.get(f"{SHARING_PREFIX}/public/{token}/download")

    assert response.status_code == 200
    assert response.headers["X-RateLimit-Limit"] == str(DOWNLOAD_BUDGET)
    assert response.headers["X-RateLimit-Remaining"] == str(DOWNLOAD_BUDGET - 1)


class BrokenRedis:
    """A Redis client whose every call fails, like an unreachable server."""

    def pipeline(self):  # noqa: D102 - test double
        raise ConnectionError("redis unreachable")


@pytest.fixture
def redis_down(ged, monkeypatch):
    """Route the limiter through a Redis that cannot be reached."""
    from app.core.cache import RateLimiter

    monkeypatch.setattr(
        "app.middleware.rate_limiter.get_rate_limiter",
        AsyncMock(return_value=RateLimiter(BrokenRedis())),
    )


def test_download_budget_survives_a_redis_outage(ged, redis_down, token) -> None:
    """Redis down must not mean "no limit" on a public endpoint.

    The limiter fails open for the rest of the API (a Redis outage must not
    take the product down), but the anonymous public routes read storage and
    decrypt server-side: their budget has to keep applying, from a process
    local counter.
    """
    for index in range(DOWNLOAD_BUDGET):
        response = ged.client.get(f"{SHARING_PREFIX}/public/{token}/download")
        assert response.status_code == 200, f"call {index + 1}: {response.text}"

    blocked = ged.client.get(f"{SHARING_PREFIX}/public/{token}/download")

    assert blocked.status_code == 429, blocked.text
    assert blocked.json()["error"]["code"] == "RATE_LIMIT_EXCEEDED"


def test_metadata_budget_survives_a_redis_outage(ged, redis_down, token) -> None:
    for index in range(METADATA_BUDGET):
        response = ged.client.get(f"{SHARING_PREFIX}/public/{token}")
        assert response.status_code == 200, f"call {index + 1}: {response.text}"

    assert ged.client.get(f"{SHARING_PREFIX}/public/{token}").status_code == 429


def test_redis_outage_uses_the_shared_database_counter(ged, redis_down, token) -> None:
    """The fallback must be shared across workers, not counted per process."""
    for _ in range(DOWNLOAD_BUDGET):
        assert ged.client.get(f"{SHARING_PREFIX}/public/{token}/download").status_code == 200

    rows = ged.sql("SELECT bucket_key, hits FROM rate_limit_windows")
    assert rows, "the shared counter table was not used during the Redis outage"
    assert rows[0][1] == DOWNLOAD_BUDGET
    assert "public_link_download" in rows[0][0]

    assert ged.client.get(f"{SHARING_PREFIX}/public/{token}/download").status_code == 429
    # The blocked call was counted too — the budget is enforced on the row.
    assert ged.sql("SELECT hits FROM rate_limit_windows")[0][0] == DOWNLOAD_BUDGET + 1


def test_memory_is_the_last_resort_when_the_database_is_down_too(
    ged, redis_down, token, monkeypatch
) -> None:
    """Redis down AND PostgreSQL down: the endpoint still answers, degraded."""
    from app.core.rate_limit_db import DatabaseRateLimiter

    async def _boom(*args, **kwargs):
        raise ConnectionError("database unreachable")

    monkeypatch.setattr(DatabaseRateLimiter, "is_allowed", _boom)
    monkeypatch.setattr(DatabaseRateLimiter, "purge_expired", _boom)

    for index in range(DOWNLOAD_BUDGET):
        response = ged.client.get(f"{SHARING_PREFIX}/public/{token}/download")
        assert response.status_code == 200, f"call {index + 1}: {response.text}"

    assert ged.client.get(f"{SHARING_PREFIX}/public/{token}/download").status_code == 429
    # Nothing was written to the (unreachable) shared table.
    assert ged.sql("SELECT count(*) FROM rate_limit_windows") == [(0,)]


def test_redis_outage_still_fails_open_for_the_rest_of_the_api(ged, redis_down) -> None:
    """The fallback is scoped: an authenticated session is never throttled."""
    ged.as_user(OWNER, OWNER_EMAIL)
    ged.seed_user(OWNER, OWNER_EMAIL)
    ged.upload("Session.pdf", extracted_text="contenu")

    for _ in range(120):
        assert ged.client.get(f"{SHARING_PREFIX}/shared-with-me").status_code == 200


def test_authenticated_traffic_is_still_exempt(ged, limiter) -> None:
    """The exemption of interactive sessions must survive: no 429 on the GED."""
    ged.as_user(OWNER, OWNER_EMAIL)
    ged.seed_user(OWNER, OWNER_EMAIL)
    ged.upload("Session.pdf", extracted_text="contenu")

    for _ in range(120):
        response = ged.client.get(f"{SHARING_PREFIX}/shared-with-me")
        assert response.status_code == 200, response.text

    assert limiter.calls == [], "an interactive session was throttled"
