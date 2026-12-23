"""
Shared rate-limit counter backed by PostgreSQL.

Used only when Redis is unreachable: the process-local fallback
(:class:`app.core.cache.InMemoryRateLimiter`) gives every worker its own
budget, so N workers would allow N × limit. PostgreSQL is healthy during a
Redis outage, and a single atomic statement makes the budget exact whatever
the number of workers.

The window semantics are the ones of :class:`app.core.cache.RateLimiter`: a
fixed window opened by the first request of a key, counted up until it
expires, then started again.

The caller decides what a database outage means — this module raises, and
``app.middleware.rate_limiter`` then falls back to process memory so the
endpoint keeps working with a degraded (per-worker) budget.
"""

from __future__ import annotations

import logging

from sqlalchemy import text

from app.core.database import get_db_session

logger = logging.getLogger(__name__)

# One statement, so the read-modify-write is atomic even with N workers
# hammering the same key: the conflicting row is locked for the update.
_UPSERT = text(
    """
    INSERT INTO rate_limit_windows (bucket_key, window_start, hits)
    VALUES (:key, now(), 1)
    ON CONFLICT (bucket_key) DO UPDATE
    SET hits = CASE
            WHEN rate_limit_windows.window_start <= now() - make_interval(secs => :window)
            THEN 1
            ELSE rate_limit_windows.hits + 1
        END,
        window_start = CASE
            WHEN rate_limit_windows.window_start <= now() - make_interval(secs => :window)
            THEN now()
            ELSE rate_limit_windows.window_start
        END
    RETURNING hits,
              EXTRACT(EPOCH FROM (now() - window_start)) AS elapsed
    """
)

_PURGE = text(
    """
    DELETE FROM rate_limit_windows
    WHERE window_start <= now() - make_interval(secs => :window)
    """
)


class DatabaseRateLimiter:
    """Fixed-window limiter whose counters live in PostgreSQL."""

    PREFIX = "ratelimit"

    async def is_allowed(
        self,
        key: str,
        limit: int,
        window_seconds: int,
    ) -> tuple[bool, int, int]:
        """Count *key* in its current window.

        Returns ``(is_allowed, remaining, reset_in_seconds)``. Raises when the
        database is unreachable — the caller falls back to process memory.
        """
        async with get_db_session() as session:
            row = (
                await session.execute(
                    _UPSERT,
                    {"key": f"{self.PREFIX}:{key}", "window": window_seconds},
                )
            ).one()

        hits = int(row[0])
        elapsed = float(row[1] or 0)
        remaining = max(0, limit - hits)
        reset_in = max(1, int(window_seconds - elapsed))
        return hits <= limit, remaining, reset_in

    async def purge_expired(self, window_seconds: int) -> int:
        """Delete the windows that have expired; returns how many were removed."""
        async with get_db_session() as session:
            result = await session.execute(_PURGE, {"window": window_seconds})
            return result.rowcount or 0
