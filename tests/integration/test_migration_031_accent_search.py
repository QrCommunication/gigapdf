"""Migration 031 — accent-insensitive GED full-text search.

A migration on a live table must guarantee three things, and this module
checks all three against a real PostgreSQL:

* it applies on a database that ALREADY contains documents — the generated
  column is recomputed, no row is lost, and the documents become findable
  without accents;
* re-running ``alembic upgrade 031_…`` is a no-op (idempotent);
* ``downgrade`` puts the accent-sensitive column back.

Revision 031 is pinned to its own id on purpose: ``head`` now goes through
032, which replaces the generated column with a functional index built
CONCURRENTLY (see ``test_migration_032_search_index.py``).
"""

from __future__ import annotations

from tests.integration.conftest import run_alembic

PREVIOUS_REVISION = "030_add_outgoing_webhooks"
THIS_REVISION = "031_ged_accent_insensitive_search"


def _insert_document(database, name: str, extracted_text: str) -> str:
    """Insert a stored document through the ORM (migrated schema)."""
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


def _matches(database, document_id: str, query: str) -> bool:
    result = database.psql(
        "SELECT search_vector @@ websearch_to_tsquery('simple', "
        f"translate(lower('{query}'), "
        "'àâäáãåçèéêëìíîïñòóôöõùúûüýÿ', 'aaaaaaceeeeiiiinooooouuuuyy')) "
        f"FROM stored_documents WHERE id = '{document_id}'"
    )
    assert result.returncode == 0, result.stderr
    return result.stdout.strip() == "t"


def test_migration_applies_on_a_database_that_already_has_documents(throwaway_pg) -> None:
    upgraded = run_alembic(throwaway_pg, "upgrade", PREVIOUS_REVISION)
    assert upgraded.returncode == 0, upgraded.stderr

    document_id = _insert_document(
        throwaway_pg, "Résumé.pdf", "clause de résiliation anticipée"
    )
    # Before the migration the column is accent-sensitive.
    assert _matches(throwaway_pg, document_id, "resiliation") is False

    migrated = run_alembic(throwaway_pg, "upgrade", THIS_REVISION)
    assert migrated.returncode == 0, migrated.stderr

    # The row survived, its material was re-indexed, and it is now findable
    # with and without accents.
    assert throwaway_pg.psql(
        f"SELECT count(*) FROM stored_documents WHERE id = '{document_id}'"
    ).stdout.strip() == "1"
    assert _matches(throwaway_pg, document_id, "resiliation") is True
    assert _matches(throwaway_pg, document_id, "résiliation") is True
    assert _matches(throwaway_pg, document_id, "RÉSILIATION") is True
    assert _matches(throwaway_pg, document_id, "avenant") is False

    # The GIN index came back with the column.
    indexes = throwaway_pg.psql(
        "SELECT indexname FROM pg_indexes WHERE tablename = 'stored_documents' "
        "AND indexname = 'idx_stored_documents_search_vector'"
    )
    assert indexes.stdout.strip() == "idx_stored_documents_search_vector"


def test_migration_is_idempotent(throwaway_pg) -> None:
    assert run_alembic(throwaway_pg, "upgrade", THIS_REVISION).returncode == 0

    document_id = _insert_document(throwaway_pg, "Contrat.pdf", "résiliation")
    expression_before = throwaway_pg.psql(
        "SELECT generation_expression FROM information_schema.columns "
        "WHERE table_name = 'stored_documents' AND column_name = 'search_vector'"
    ).stdout

    for _ in range(2):
        again = run_alembic(throwaway_pg, "upgrade", THIS_REVISION)
        assert again.returncode == 0, again.stderr

    expression_after = throwaway_pg.psql(
        "SELECT generation_expression FROM information_schema.columns "
        "WHERE table_name = 'stored_documents' AND column_name = 'search_vector'"
    ).stdout
    assert expression_after == expression_before
    # Nothing was dropped by the no-op runs.
    assert throwaway_pg.psql(
        f"SELECT count(*) FROM stored_documents WHERE id = '{document_id}'"
    ).stdout.strip() == "1"
    assert _matches(throwaway_pg, document_id, "resiliation") is True


def test_no_folding_was_lost_since_this_revision() -> None:
    """Whatever 031 folded must still be folded by the current index.

    Revision 031 is a frozen snapshot; later revisions only ADD characters.
    This guards against the opposite: a later table that silently drops one of
    the pairs 031 introduced.
    """
    import importlib

    from app.models.database import ACCENTED_LETTERS, UNACCENTED_LETTERS

    module = importlib.import_module(
        "migrations.versions.031_ged_accent_insensitive_search"
    )
    current = dict(zip(ACCENTED_LETTERS, UNACCENTED_LETTERS, strict=True))
    previous = dict(zip(module._ACCENTED, module._UNACCENTED, strict=True))

    lost = {
        accented: plain
        for accented, plain in previous.items()
        if current.get(accented) != plain
    }
    assert not lost, f"the current index no longer folds {lost}"


def test_downgrade_restores_the_accent_sensitive_index(throwaway_pg) -> None:
    assert run_alembic(throwaway_pg, "upgrade", THIS_REVISION).returncode == 0
    document_id = _insert_document(throwaway_pg, "Contrat.pdf", "résiliation")
    assert _matches(throwaway_pg, document_id, "resiliation") is True

    downgraded = run_alembic(throwaway_pg, "downgrade", PREVIOUS_REVISION)
    assert downgraded.returncode == 0, downgraded.stderr

    assert _matches(throwaway_pg, document_id, "resiliation") is False
    # …and the document is still there.
    assert throwaway_pg.psql(
        f"SELECT count(*) FROM stored_documents WHERE id = '{document_id}'"
    ).stdout.strip() == "1"
