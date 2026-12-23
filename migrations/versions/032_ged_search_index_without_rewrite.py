"""Serve full-text search from a functional index, without rewriting the table.

Migration 031 rebuilt the ``search_vector`` STORED generated column to fold
accents. Changing a STORED generated column rewrites the whole
``stored_documents`` table under an ACCESS EXCLUSIVE lock — a maintenance
window on a large table, and a hard stop for an online deploy.

This migration takes the other road: the search now runs on a **functional**
GIN index over the folded expression, which can be built ``CONCURRENTLY`` — no
table rewrite, no long lock — and the now-dead generated column (and its index)
are dropped with metadata-only operations.

    before:  search_vector tsvector GENERATED ALWAYS AS (...) STORED  + GIN
    after:   GIN index on to_tsvector('simple', <folded material>)

The application query matches the index expression
(``app.models.database.SEARCH_VECTOR_EXPRESSION``), so PostgreSQL uses the
index; ``create_all`` databases declare the same functional index.

Order of operations matters for a live table:

1. build the new index CONCURRENTLY (online; the old index still serves
   queries until the app switches over);
2. drop the old index CONCURRENTLY;
3. drop the generated column (metadata only — the heap is not rewritten).

Idempotent: every step checks the current state first. Reversible, at a cost:
``downgrade()`` re-adds the generated column, which DOES rewrite the table.

Revision ID: 032_ged_search_index_without_rewrite
Revises: 031_ged_accent_insensitive_search
Create Date: 2026-12-23
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic
revision: str = "032_ged_search_index_without_rewrite"
down_revision: Union[str, None] = "031_ged_accent_insensitive_search"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_TABLE = "stored_documents"
_LEGACY_COLUMN = "search_vector"
_LEGACY_INDEX = "idx_stored_documents_search_vector"
_INDEX = "idx_stored_documents_search_folded"

# Kept byte-identical to app.models.database.SEARCH_VECTOR_EXPRESSION — a test
# asserts it, because a mismatch would make the planner ignore the index.
_MATERIAL = "coalesce(name, '') || ' ' || coalesce(extracted_text, '')"
_LIGATURES = (
    ("œ", "oe"),
    ("æ", "ae"),
    ("ß", "ss"),
    ("ﬁ", "fi"),
    ("ﬂ", "fl"),
    ("ﬀ", "ff"),
    ("ﬃ", "ffi"),
    ("ﬄ", "ffl"),
    ("ĳ", "ij"),
)
_ACCENTED = (
    "àâäáãåāăąçćĉċčďđèéêëēĕėęěĝğġģĥħìíîïĩīĭįıĵķĺļľłñńņňŋòóôöõōŏőø"
    "ŕŗřśŝşšţťŧùúûüũūŭůűųŵýÿŷźżžάέήίϊΐόύϋΰώςӑѓёӗќӧѕўӱїạảấầẩẫậắằẳẵ"
    "ặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹỿ"
)
_UNACCENTED = (
    "aaaaaaaaacccccddeeeeeeeeegggghhiiiiiiiiijkllllnnnnnooooooooo"
    "rrrsssstttuuuuuuuuuuwyyyzzzαεηιιιουυυωσагеекосууіaaaaaaaaaaa"
    "aeeeeeeeeiioooooooooooouuuuuuuyyyyy"
)


def _folded_expression() -> str:
    expression = f"lower({_MATERIAL})"
    for accented, plain in _LIGATURES:
        expression = f"replace({expression}, '{accented}', '{plain}')"
    return f"translate({expression}, '{_ACCENTED}', '{_UNACCENTED}')"


def _search_expression() -> str:
    return f"to_tsvector('simple', {_folded_expression()})"


def _index_exists(conn, name: str) -> bool:
    inspector = sa.inspect(conn)
    return any(index["name"] == name for index in inspector.get_indexes(_TABLE))


def _column_exists(conn, name: str) -> bool:
    inspector = sa.inspect(conn)
    return any(column["name"] == name for column in inspector.get_columns(_TABLE))


def upgrade() -> None:
    """Build the functional index online, then drop the dead column."""
    conn = op.get_bind()

    if not _index_exists(conn, _INDEX):
        # CONCURRENTLY cannot run inside a transaction block.
        with op.get_context().autocommit_block():
            op.execute(
                f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {_INDEX} "
                f"ON {_TABLE} USING gin ({_search_expression()})"
            )

    if _column_exists(conn, _LEGACY_COLUMN):
        if _index_exists(conn, _LEGACY_INDEX):
            with op.get_context().autocommit_block():
                op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {_LEGACY_INDEX}")
        # Metadata only: the heap is not rewritten, the space is reclaimed by
        # the next VACUUM.
        op.drop_column(_TABLE, _LEGACY_COLUMN)


def downgrade() -> None:
    """Restore the generated column — this DOES rewrite the table."""
    conn = op.get_bind()

    if not _column_exists(conn, _LEGACY_COLUMN):
        op.execute(
            f"ALTER TABLE {_TABLE} ADD COLUMN {_LEGACY_COLUMN} tsvector "
            f"GENERATED ALWAYS AS (to_tsvector('simple', {_MATERIAL})) STORED"
        )
    if not _index_exists(conn, _LEGACY_INDEX):
        op.create_index(_LEGACY_INDEX, _TABLE, [_LEGACY_COLUMN], postgresql_using="gin")

    if _index_exists(conn, _INDEX):
        with op.get_context().autocommit_block():
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {_INDEX}")
