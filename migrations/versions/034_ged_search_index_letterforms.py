"""Rebuild the folded search index with the extended character table.

Revision 034 extends the search folding to letters that are not diacritic
variants — þ→th, ð→d, ə→e, the Greek variant letterforms (ϐ ϑ ϕ ϖ ϰ ϱ ϵ) and
the archaic Cyrillic ѐ ѝ ѳ. The index expression changes, so the index has to
be rebuilt.

It is rebuilt the online way, and never leaves the table without an index:

    1. CREATE INDEX CONCURRENTLY under a temporary name
    2. DROP INDEX CONCURRENTLY the previous one
    3. RENAME the new index to the canonical name

Nothing here rewrites ``stored_documents``. Idempotent: when the index already
folds the whole table the migration does nothing. Reversible: ``downgrade``
rebuilds the index with the expression of revision 032 (imported from that
revision, so the two can never drift).

Revision ID: 034_ged_search_index_letterforms
Revises: 033_public_rate_limit_windows
Create Date: 2026-12-23
"""

import importlib
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic
revision: str = "034_ged_search_index_letterforms"
down_revision: Union[str, None] = "033_public_rate_limit_windows"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_TABLE = "stored_documents"
_INDEX = "idx_stored_documents_search_folded"
_TEMP_INDEX = "idx_stored_documents_search_folded_next"
_PREVIOUS_REVISION_MODULE = "migrations.versions.032_ged_search_index_without_rewrite"

# Kept byte-identical to app.models.database (a test asserts the index the
# migration builds folds exactly what the application queries with).
_LIGATURES = (
    ("þ", "th"),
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
    "àâäáãåāăąçćĉċčďđðèéêëēĕėęěəĝğġģĥħìíîïĩīĭįıĵķĺļľłñńņňŋòóôöõōŏ"
    "őøŕŗřśŝşšţťŧùúûüũūŭůűųŵýÿŷźżžάϐέϵήϑίϊΐϰόϖϱύϋΰϕώςӑѓёӗѐѝќӧѕўӱѳ"
    "їạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹỿ"
)
_UNACCENTED = (
    "aaaaaaaaacccccdddeeeeeeeeeegggghhiiiiiiiiijkllllnnnnnooooooo"
    "oorrrsssstttuuuuuuuuuuwyyyzzzαβεεηθιιικοπρυυυφωσагеееикосууф"
    "іaaaaaaaaaaaaeeeeeeeeiioooooooooooouuuuuuuyyyyy"
)

#: Every character this revision adds. The index is up to date when its
#: definition contains all of them — a full-string comparison would be
#: brittle, PostgreSQL normalises the expression it stores (casts, casing).
_MARKERS = ("þ", "ð", "ə", "ϐ", "ϑ", "ϕ", "ϖ", "ϰ", "ϱ", "ϵ", "ѐ", "ѝ", "ѳ")


def _search_expression() -> str:
    """The folded search expression this revision indexes."""
    material = "coalesce(name, '') || ' ' || coalesce(extracted_text, '')"
    expression = f"lower({material})"
    for accented, plain in _LIGATURES:
        expression = f"replace({expression}, '{accented}', '{plain}')"
    return (
        f"to_tsvector('simple', translate({expression}, "
        f"'{_ACCENTED}', '{_UNACCENTED}'))"
    )


def _index_definition(conn, name: str) -> str | None:
    """Normalised definition of an index, or ``None`` when it does not exist.

    ``pg_indexes`` rather than ``pg_get_indexdef``: the latter raises when the
    relation is missing, and this migration must also run on a database where
    the index has not been created yet.
    """
    row = conn.execute(
        sa.text(
            "SELECT indexdef FROM pg_indexes "
            "WHERE tablename = :table AND indexname = :name"
        ),
        {"table": _TABLE, "name": name},
    ).first()
    return row[0] if row else None


def _rebuild(expression: str) -> None:
    """Replace the index, never leaving the table without one."""
    conn = op.get_bind()
    with op.get_context().autocommit_block():
        if _index_definition(conn, _TEMP_INDEX):
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {_TEMP_INDEX}")
        op.execute(
            f"CREATE INDEX CONCURRENTLY {_TEMP_INDEX} "
            f"ON {_TABLE} USING gin ({expression})"
        )
        op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {_INDEX}")
        op.execute(f"ALTER INDEX {_TEMP_INDEX} RENAME TO {_INDEX}")


def upgrade() -> None:
    """Rebuild the index when it does not already fold every character."""
    conn = op.get_bind()
    definition = _index_definition(conn, _INDEX)
    if definition is not None and all(marker in definition for marker in _MARKERS):
        return

    _rebuild(_search_expression())


def downgrade() -> None:
    """Rebuild the index with the expression of revision 032."""
    module = importlib.import_module(_PREVIOUS_REVISION_MODULE)
    _rebuild(module._search_expression())
