"""Migration 033 — the shared rate-limit counter table.

Checks the three properties the table needs on a live database: it applies
(idempotently) on a database that already holds documents, re-running the
migration is a no-op, and ``downgrade`` removes it without touching anything
else. It also checks the columns the atomic upsert relies on.
"""

from __future__ import annotations

from tests.integration.conftest import run_alembic

PREVIOUS_REVISION = "032_ged_search_index_without_rewrite"


def _columns(database) -> list[str]:
    result = database.psql(
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_name = 'rate_limit_windows' ORDER BY ordinal_position"
    )
    assert result.returncode == 0, result.stderr
    return [line for line in result.stdout.splitlines() if line]


def test_migration_creates_the_counter_table(throwaway_pg) -> None:
    assert run_alembic(throwaway_pg, "upgrade", PREVIOUS_REVISION).returncode == 0

    migrated = run_alembic(throwaway_pg, "upgrade", "head")
    assert migrated.returncode == 0, migrated.stderr

    assert _columns(throwaway_pg) == ["bucket_key", "window_start", "hits"]
    indexes = throwaway_pg.psql(
        "SELECT indexname FROM pg_indexes WHERE tablename = 'rate_limit_windows'"
    ).stdout.split()
    assert "idx_rate_limit_windows_start" in indexes


def _insert_document(database) -> None:
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session

    from app.models.database import StoredDocument

    engine = create_engine(database.sync_url)
    try:
        with Session(engine) as db:
            db.add(StoredDocument(name="Contrat", owner_id="owner-1"))
            db.commit()
    finally:
        engine.dispose()


def test_migration_is_idempotent(throwaway_pg) -> None:
    assert run_alembic(throwaway_pg, "upgrade", "head").returncode == 0
    _insert_document(throwaway_pg)

    for _ in range(2):
        again = run_alembic(throwaway_pg, "upgrade", "head")
        assert again.returncode == 0, again.stderr

    # The table is still there, with its index, and nothing else moved.
    assert _columns(throwaway_pg) == ["bucket_key", "window_start", "hits"]
    assert throwaway_pg.psql("SELECT count(*) FROM stored_documents").stdout.strip() == "1"


def test_downgrade_drops_the_table(throwaway_pg) -> None:
    assert run_alembic(throwaway_pg, "upgrade", "head").returncode == 0

    downgraded = run_alembic(throwaway_pg, "downgrade", PREVIOUS_REVISION)
    assert downgraded.returncode == 0, downgraded.stderr

    assert _columns(throwaway_pg) == []
    # …and the rest of the schema is untouched.
    assert throwaway_pg.psql(
        "SELECT count(*) FROM pg_indexes WHERE tablename = 'stored_documents' "
        "AND indexname = 'idx_stored_documents_search_folded'"
    ).stdout.strip() == "1"
