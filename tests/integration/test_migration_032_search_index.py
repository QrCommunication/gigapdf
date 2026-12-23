"""Migration 032 — full-text search on a functional index, built online.

Migration 031 rewrote the whole ``stored_documents`` table (changing a STORED
generated column), which is a maintenance-window operation. 032 replaces it
with a FUNCTIONAL GIN index built ``CONCURRENTLY`` and drops the dead column
with metadata-only operations.

What this module proves, on a real PostgreSQL:

* the migration does NOT rewrite the table — the relation's filenode is the
  same before and after, which is exactly what "no long lock" means;
* search still works, and the planner really uses the new index;
* re-running the migration is a no-op, and ``downgrade`` restores the
  generated column;
* the index expression is byte-identical to the one the ORM declares, so a
  ``create_all`` database and a migrated one are served by the same index.
"""

from __future__ import annotations

from tests.integration.conftest import run_alembic

PREVIOUS_REVISION = "031_ged_accent_insensitive_search"
INDEX_NAME = "idx_stored_documents_search_folded"
LEGACY_COLUMN = "search_vector"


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
    """Physical file of the table — it changes if the table is rewritten."""
    result = database.psql(
        "SELECT pg_relation_filenode('stored_documents'::regclass)::text"
    )
    assert result.returncode == 0, result.stderr
    return result.stdout.strip()


def _search_sql(query: str) -> str:
    """The application query, built from the ORM constants."""
    from app.models.database import SEARCH_VECTOR_EXPRESSION, fold_sql

    return (
        f"SELECT count(*) FROM stored_documents WHERE {SEARCH_VECTOR_EXPRESSION} "
        f"@@ websearch_to_tsquery('simple', {fold_sql(repr(query))})"
    )


def test_migration_does_not_rewrite_the_table(throwaway_pg) -> None:
    assert run_alembic(throwaway_pg, "upgrade", PREVIOUS_REVISION).returncode == 0
    document_id = _insert_document(throwaway_pg, "Résumé.pdf", "résiliation, œuvre")

    before = _filenode(throwaway_pg)

    migrated = run_alembic(throwaway_pg, "upgrade", "head")
    assert migrated.returncode == 0, migrated.stderr

    after = _filenode(throwaway_pg)
    assert after == before, "the table was rewritten — the migration is not online"

    # The dead generated column and its index are gone…
    assert throwaway_pg.psql(
        "SELECT count(*) FROM information_schema.columns "
        "WHERE table_name = 'stored_documents' AND column_name = "
        f"'{LEGACY_COLUMN}'"
    ).stdout.strip() == "0"
    assert throwaway_pg.psql(
        "SELECT count(*) FROM pg_indexes WHERE tablename = 'stored_documents' "
        "AND indexname = 'idx_stored_documents_search_vector'"
    ).stdout.strip() == "0"
    # …and the functional index took over.
    assert throwaway_pg.psql(
        "SELECT count(*) FROM pg_indexes WHERE tablename = 'stored_documents' "
        f"AND indexname = '{INDEX_NAME}'"
    ).stdout.strip() == "1"

    # The document survived and is findable through the new index.
    assert throwaway_pg.psql(
        f"SELECT count(*) FROM stored_documents WHERE id = '{document_id}'"
    ).stdout.strip() == "1"
    assert throwaway_pg.psql(_search_sql("resiliation")).stdout.strip() == "1"
    assert throwaway_pg.psql(_search_sql("oeuvre")).stdout.strip() == "1"
    assert throwaway_pg.psql(_search_sql("avenant")).stdout.strip() == "0"


def test_the_planner_uses_the_new_index(throwaway_pg) -> None:
    """Without this, the expression query would scan the table row by row."""
    assert run_alembic(throwaway_pg, "upgrade", "head").returncode == 0
    _insert_document(throwaway_pg, "Résumé.pdf", "résiliation")

    from app.models.database import SEARCH_VECTOR_EXPRESSION, fold_sql

    plan = throwaway_pg.psql(
        "SET enable_seqscan = off; "
        "EXPLAIN (COSTS OFF) SELECT id FROM stored_documents WHERE "
        f"{SEARCH_VECTOR_EXPRESSION} @@ websearch_to_tsquery('simple', "
        f"{fold_sql(repr('resiliation'))})"
    )
    assert plan.returncode == 0, plan.stderr
    assert INDEX_NAME in plan.stdout, plan.stdout


def test_migration_is_idempotent(throwaway_pg) -> None:
    assert run_alembic(throwaway_pg, "upgrade", "head").returncode == 0
    document_id = _insert_document(throwaway_pg, "Contrat.pdf", "résiliation")
    before = _filenode(throwaway_pg)

    for _ in range(2):
        again = run_alembic(throwaway_pg, "upgrade", "head")
        assert again.returncode == 0, again.stderr

    assert _filenode(throwaway_pg) == before
    assert throwaway_pg.psql(
        f"SELECT count(*) FROM stored_documents WHERE id = '{document_id}'"
    ).stdout.strip() == "1"
    assert throwaway_pg.psql(_search_sql("resiliation")).stdout.strip() == "1"


def test_downgrade_restores_the_generated_column(throwaway_pg) -> None:
    assert run_alembic(throwaway_pg, "upgrade", "head").returncode == 0
    document_id = _insert_document(throwaway_pg, "Contrat.pdf", "résiliation")

    downgraded = run_alembic(throwaway_pg, "downgrade", PREVIOUS_REVISION)
    assert downgraded.returncode == 0, downgraded.stderr

    assert throwaway_pg.psql(
        "SELECT count(*) FROM information_schema.columns "
        "WHERE table_name = 'stored_documents' AND column_name = "
        f"'{LEGACY_COLUMN}'"
    ).stdout.strip() == "1"
    assert throwaway_pg.psql(
        "SELECT count(*) FROM pg_indexes WHERE tablename = 'stored_documents' "
        f"AND indexname = '{INDEX_NAME}'"
    ).stdout.strip() == "0"
    assert throwaway_pg.psql(
        f"SELECT count(*) FROM stored_documents WHERE id = '{document_id}'"
    ).stdout.strip() == "1"


def test_migration_expression_is_still_covered_by_the_model() -> None:
    """Whatever 032 folded must still be folded by the current index.

    032 is a frozen snapshot: later revisions (034 adds letterforms) only ADD
    characters. This guards against the opposite — a later table silently
    dropping a pair 032 introduced.
    """
    import importlib

    from app.models.database import ACCENTED_LETTERS, UNACCENTED_LETTERS

    module = importlib.import_module(
        "migrations.versions.032_ged_search_index_without_rewrite"
    )
    current = dict(zip(ACCENTED_LETTERS, UNACCENTED_LETTERS, strict=True))
    previous = dict(zip(module._ACCENTED, module._UNACCENTED, strict=True))

    lost = {
        accented: plain
        for accented, plain in previous.items()
        if current.get(accented) != plain
    }
    assert not lost, f"the current index no longer folds {lost}"

    # …and every ligature 032 expanded is still expanded.
    from app.models.database import FOLD_REPLACEMENTS

    current_ligatures = dict(FOLD_REPLACEMENTS)
    for accented, plain in module._LIGATURES:
        assert current_ligatures.get(accented) == plain, accented
