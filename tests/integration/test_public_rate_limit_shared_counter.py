"""The public rate limits survive a Redis outage with a SHARED counter.

With Redis down, the process-local fallback makes every worker count on its
own, so the effective budget is N × limit. PostgreSQL is healthy during a
Redis outage, so the anonymous public categories now fall back to a table
instead: one atomic ``INSERT … ON CONFLICT DO UPDATE`` per call, and the
budget is exact whatever the number of workers.

These tests use the database directly (two limiter instances = two worker
processes) — no HTTP client, so the asyncpg engine stays in one event loop.
"""

from __future__ import annotations

import pytest


@pytest.fixture
async def db_session_factory(pg_schema_db, monkeypatch):
    """Point the application's session factory at the throwaway database."""
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    from app.core import database

    engine = create_async_engine(pg_schema_db.async_url)
    monkeypatch.setattr(database, "_engine", engine)
    monkeypatch.setattr(
        database,
        "_session_factory",
        async_sessionmaker(
            bind=engine, class_=AsyncSession, expire_on_commit=False, autoflush=False
        ),
    )
    try:
        yield async_sessionmaker(
            bind=engine, class_=AsyncSession, expire_on_commit=False, autoflush=False
        )
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_two_workers_share_one_budget(db_session_factory) -> None:
    """Two limiter instances must not each get the full budget."""
    from app.core.rate_limit_db import DatabaseRateLimiter

    worker_a = DatabaseRateLimiter()
    worker_b = DatabaseRateLimiter()
    key = "ip:203.0.113.9:public_link_download"
    limit, window = 20, 60

    allowed = 0
    for call in range(limit * 2):
        worker = worker_a if call % 2 == 0 else worker_b
        is_allowed, _remaining, _reset = await worker.is_allowed(key, limit, window)
        allowed += bool(is_allowed)

    assert allowed == limit, f"{allowed} calls allowed across two workers (limit {limit})"


@pytest.mark.asyncio
async def test_budgets_are_per_key(db_session_factory) -> None:
    from app.core.rate_limit_db import DatabaseRateLimiter

    limiter = DatabaseRateLimiter()
    limit, window = 3, 60

    for _ in range(limit):
        assert (await limiter.is_allowed("ip:1.1.1.1:public_link", limit, window))[0]

    blocked = await limiter.is_allowed("ip:1.1.1.1:public_link", limit, window)
    other = await limiter.is_allowed("ip:2.2.2.2:public_link", limit, window)

    assert blocked[0] is False
    assert other[0] is True


@pytest.mark.asyncio
async def test_a_new_window_resets_the_counter(db_session_factory) -> None:
    """A window that has expired starts again at 1, like the Redis limiter."""
    from sqlalchemy import text

    from app.core.rate_limit_db import DatabaseRateLimiter

    limiter = DatabaseRateLimiter()
    key = "ip:3.3.3.3:public_link"
    limit, window = 2, 60

    for _ in range(limit):
        assert (await limiter.is_allowed(key, limit, window))[0]
    assert (await limiter.is_allowed(key, limit, window))[0] is False

    # Age the window past its expiry.
    async with db_session_factory() as session:
        await session.execute(
            text(
                "UPDATE rate_limit_windows SET window_start = now() - interval '10 minutes' "
                "WHERE bucket_key = :key"
            ),
            {"key": f"{DatabaseRateLimiter.PREFIX}:{key}"},
        )
        await session.commit()

    assert (await limiter.is_allowed(key, limit, window))[0] is True


@pytest.mark.asyncio
async def test_expired_windows_are_purged(db_session_factory) -> None:
    """The table must not grow without bound."""
    from sqlalchemy import func, select

    from app.core.rate_limit_db import DatabaseRateLimiter
    from app.models.database import RateLimitWindow

    limiter = DatabaseRateLimiter()

    from datetime import UTC, datetime, timedelta

    async with db_session_factory() as session:
        session.add_all(
            [
                RateLimitWindow(
                    bucket_key=f"ratelimit:stale-{index}",
                    window_start=datetime.now(UTC) - timedelta(hours=1),
                    hits=1,
                )
                for index in range(5)
            ]
        )
        await session.commit()

    # Any call purges the expired rows (at most once per window per process).
    await limiter.is_allowed("ip:4.4.4.4:public_link", 60, 60)
    await limiter.purge_expired(60)

    async with db_session_factory() as session:
        remaining = (
            await session.execute(select(func.count()).select_from(RateLimitWindow))
        ).scalar_one()

    assert remaining == 1, "expired windows were not purged"


@pytest.mark.asyncio
async def test_the_limiter_fails_soft_when_the_database_is_down(monkeypatch) -> None:
    """A database outage must not break the endpoint — the caller falls back."""
    from app.core import rate_limit_db

    class _BrokenSession:
        async def __aenter__(self):
            raise ConnectionError("database unreachable")

        async def __aexit__(self, *args):
            return False

    monkeypatch.setattr(rate_limit_db, "get_db_session", lambda: _BrokenSession())

    with pytest.raises(ConnectionError):
        await rate_limit_db.DatabaseRateLimiter().is_allowed("k", 10, 60)
