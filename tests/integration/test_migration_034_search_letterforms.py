"""Migration 034 — the search index is rebuilt with the extended folding.

Revision 034 adds the letters that are not diacritic variants (þ, ð, ə, the
Greek variant letterforms, the archaic Cyrillic ѐ ѝ ѳ), so the functional
index has to be rebuilt — online, and without ever leaving the table without
an index.
"""

from __future__ import annotations

from tests.integration.conftest import run_alembic

PREVIOUS_REVISION = "033_public_rate_limit_windows"
INDEX_NAME = "idx_stored_documents_search_folded"


def _insert_document(database, name: str, extracted_text: str) -> str:
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session

    from app.models.database import StoredDocument

    engine = create_engine(database.sync_url)
    try:
        with Session(engine) as db:
            document = StoredDocument(
                name=name, owner_id="owner-1", extracted_text=extracted_text
            )
            db.add(document)
            db.commit()
            return document.id
    finally:
        engine.dispose()


def _filenode(database) -> str:
    result = database.psql(
        "SELECT pg_relation_filenode('stored_documents'::regclass)::text"
    )
    assert result.returncode == 0, result.stderr
    return result.stdout.strip()


def _index_definition(database) -> str:
    result = database.psql(
        f"SELECT pg_get_indexdef('{INDEX_NAME}'::regclass)"
    )
    assert result.returncode == 0, result.stderr
    return result.stdout


def _search_sql(query: str) -> str:
    from app.models.database import SEARCH_VECTOR_EXPRESSION, fold_sql

    return (
        f"SELECT count(*) FROM stored_documents WHERE {SEARCH_VECTOR_EXPRESSION} "
        f"@@ websearch_to_tsquery('simple', {fold_sql(repr(query))})"
    )


def test_migration_rebuilds_the_index_without_rewriting_the_table(throwaway_pg) -> None:
    assert run_alembic(throwaway_pg, "upgrade", PREVIOUS_REVISION).returncode == 0
    document_id = _insert_document(throwaway_pg, "Lettres.pdf", "Þór, ðetta")

    before = _filenode(throwaway_pg)

    migrated = run_alembic(throwaway_pg, "upgrade", "head")
    assert migrated.returncode == 0, migrated.stderr

    assert _filenode(throwaway_pg) == before, "the table was rewritten"

    definition = _index_definition(throwaway_pg)
    for marker in ("þ", "ð", "ə", "ϐ", "ϑ", "ѐ", "ѳ"):
        assert marker in definition, f"{marker} missing from the rebuilt index"

    # The new letters are searchable…
    assert throwaway_pg.psql(_search_sql("thor")).stdout.strip() == "1"
    assert throwaway_pg.psql(_search_sql("detta")).stdout.strip() == "1"
    assert throwaway_pg.psql(_search_sql("avenant")).stdout.strip() == "0"
    # …and the document survived.
    assert throwaway_pg.psql(
        f"SELECT count(*) FROM stored_documents WHERE id = '{document_id}'"
    ).stdout.strip() == "1"


def test_the_rebuilt_index_is_used_by_the_planner(throwaway_pg) -> None:
    assert run_alembic(throwaway_pg, "upgrade", "head").returncode == 0
    _insert_document(throwaway_pg, "Lettres.pdf", "Þór")

    from app.models.database import SEARCH_VECTOR_EXPRESSION, fold_sql

    plan = throwaway_pg.psql(
        "SET enable_seqscan = off; "
        "EXPLAIN (COSTS OFF) SELECT id FROM stored_documents WHERE "
        f"{SEARCH_VECTOR_EXPRESSION} @@ websearch_to_tsquery('simple', "
        f"{fold_sql(repr('thor'))})"
    )
    assert plan.returncode == 0, plan.stderr
    assert INDEX_NAME in plan.stdout, plan.stdout


def test_migration_is_idempotent(throwaway_pg) -> None:
    assert run_alembic(throwaway_pg, "upgrade", "head").returncode == 0
    definition_before = _index_definition(throwaway_pg)
    before = _filenode(throwaway_pg)

    for _ in range(2):
        again = run_alembic(throwaway_pg, "upgrade", "head")
        assert again.returncode == 0, again.stderr

    assert _index_definition(throwaway_pg) == definition_before
    assert _filenode(throwaway_pg) == before


def test_downgrade_restores_the_previous_index(throwaway_pg) -> None:
    assert run_alembic(throwaway_pg, "upgrade", "head").returncode == 0
    _insert_document(throwaway_pg, "Lettres.pdf", "Þór")

    downgraded = run_alembic(throwaway_pg, "downgrade", PREVIOUS_REVISION)
    assert downgraded.returncode == 0, downgraded.stderr

    definition = _index_definition(throwaway_pg)
    assert "þ" not in definition, "the downgrade kept the 034 letters"
    # The index is still there and still used.
    assert INDEX_NAME in definition
