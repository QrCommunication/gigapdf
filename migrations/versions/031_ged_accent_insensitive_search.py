"""Make GED full-text search accent-insensitive.

``stored_documents.search_vector`` was generated with the ``simple`` text
search configuration, which folds case but NOT accents: « resiliation » never
matched « résiliation », so a user typing without accents silently missed
documents on a French corpus.

The stored material is now folded with PostgreSQL's ``translate`` — an
IMMUTABLE built-in, therefore usable in a generated column, and requiring no
extension (``unaccent`` would need a superuser to create, and is not a
dependency this project wants for one feature). Coverage is the Latin-1 /
Latin Extended-A letters (FR, EN, ES, PT, IT, DE…).

The query side folds the same way: see ``app/api/v1/storage.py``
(``_fold_accents``) and ``app.models.database.SEARCH_VECTOR_EXPRESSION``, which
this migration must stay byte-identical to — a test asserts it.

Idempotent: the column is only rebuilt when its current generation expression
does not already fold accents, so re-running ``alembic upgrade head`` on an
already-migrated database is a no-op.

Operational note: dropping and re-adding a STORED generated column rewrites the
table and takes an ACCESS EXCLUSIVE lock for the duration. On a large
``stored_documents`` table, run it in a maintenance window.

Revision ID: 031_ged_accent_insensitive_search
Revises: 030_add_outgoing_webhooks
Create Date: 2026-12-23
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic
revision: str = "031_ged_accent_insensitive_search"
down_revision: Union[str, None] = "030_add_outgoing_webhooks"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_TABLE = "stored_documents"
_COLUMN = "search_vector"
_INDEX = "idx_stored_documents_search_vector"

# Kept in sync with app.models.database.ACCENTED_LETTERS / UNACCENTED_LETTERS
# (a test asserts the two expressions are identical).
_ACCENTED = "àâäáãåçèéêëìíîïñòóôöõùúûüýÿ"
_UNACCENTED = "aaaaaaceeeeiiiinooooouuuuyy"

_FOLDED_EXPRESSION = (
    "to_tsvector('simple', translate(lower("
    "coalesce(name, '') || ' ' || coalesce(extracted_text, '')), "
    f"'{_ACCENTED}', '{_UNACCENTED}'))"
)
_PLAIN_EXPRESSION = (
    "to_tsvector('simple', coalesce(name, '') || ' ' || coalesce(extracted_text, ''))"
)


def _generation_expression(conn) -> str | None:
    """Current generation expression of the column, or ``None`` when absent."""
    row = conn.execute(
        sa.text(
            """
            SELECT generation_expression
            FROM information_schema.columns
            WHERE table_name = :table AND column_name = :column
            """
        ),
        {"table": _TABLE, "column": _COLUMN},
    ).first()
    return row[0] if row else None


def _index_exists(conn) -> bool:
    inspector = sa.inspect(conn)
    return any(index["name"] == _INDEX for index in inspector.get_indexes(_TABLE))


def _rebuild(expression: str) -> None:
    """Replace the generated column (and its GIN index) with *expression*."""
    conn = op.get_bind()
    if _index_exists(conn):
        op.drop_index(_INDEX, table_name=_TABLE)
    if _generation_expression(conn) is not None:
        op.drop_column(_TABLE, _COLUMN)
    op.execute(
        f"ALTER TABLE {_TABLE} ADD COLUMN {_COLUMN} tsvector "
        f"GENERATED ALWAYS AS ({expression}) STORED"
    )
    op.create_index(_INDEX, _TABLE, [_COLUMN], postgresql_using="gin")


def upgrade() -> None:
    """Fold accents in the search material (no-op when already applied)."""
    conn = op.get_bind()
    current = _generation_expression(conn)
    if current is not None and "translate(" in current.lower():
        return
    _rebuild(_FOLDED_EXPRESSION)


def downgrade() -> None:
    """Restore the accent-sensitive expression (no-op when already restored)."""
    conn = op.get_bind()
    current = _generation_expression(conn)
    if current is not None and "translate(" not in current.lower():
        return
    _rebuild(_PLAIN_EXPRESSION)
