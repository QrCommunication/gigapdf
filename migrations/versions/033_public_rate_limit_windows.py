"""Shared rate-limit counter for the anonymous public categories.

When Redis is unreachable, the public share-link routes must keep their
budget. The process-local fallback gives every worker its own counter, so N
workers would allow N × limit; PostgreSQL is healthy during a Redis outage, so
the counter now lives in a table and one atomic upsert per call makes the
budget exact whatever the number of workers.

Rows are tiny and short-lived: a key per (client IP, category) whose window is
purged once it has expired (see ``app.core.rate_limit_db``).

Idempotent: the table and its index are only created when missing.

Revision ID: 033_public_rate_limit_windows
Revises: 032_ged_search_index_without_rewrite
Create Date: 2026-12-23
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic
revision: str = "033_public_rate_limit_windows"
down_revision: Union[str, None] = "032_ged_search_index_without_rewrite"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_TABLE = "rate_limit_windows"
_INDEX = "idx_rate_limit_windows_start"


def _table_exists(conn) -> bool:
    return _TABLE in sa.inspect(conn).get_table_names()


def upgrade() -> None:
    """Create the counter table (no-op when it already exists)."""
    conn = op.get_bind()
    if _table_exists(conn):
        return

    op.create_table(
        _TABLE,
        sa.Column("bucket_key", sa.String(255), primary_key=True),
        sa.Column("window_start", sa.DateTime(timezone=True), nullable=False),
        sa.Column("hits", sa.Integer(), nullable=False, server_default="0"),
    )
    op.create_index(_INDEX, _TABLE, ["window_start"])


def downgrade() -> None:
    """Drop the counter table (no-op when it is already gone)."""
    conn = op.get_bind()
    if not _table_exists(conn):
        return
    op.drop_index(_INDEX, table_name=_TABLE)
    op.drop_table(_TABLE)
