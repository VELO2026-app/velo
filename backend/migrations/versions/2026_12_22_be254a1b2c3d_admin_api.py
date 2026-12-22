"""BE-254 and its delivery: what the admin's API and the retry keys keep.

  - `master_invites` (BE-298) -- one row per issued master invite; until now
    an invite was a key in Redis, which could be neither listed nor revoked.
    The table starts empty: the links issued before the rollout are not
    carried over (owner, 22.12) and answer invite_invalid; their Redis keys
    expire on their own;
  - `withdrawals.idempotency_key`, `external_activities.idempotency_key`
    (BE-243) -- the client's key of the request, unique per person; the rows
    already there have none;
  - `practice_directions.description` (BE-261) -- empty for every direction.

Revision ID: be254a1b2c3d
Revises: be137a1b2c3d
Create Date: 2026-12-22
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be254a1b2c3d"
down_revision: str | None = "be137a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_KEYED = ("withdrawals", "external_activities")


def _person(name: str) -> sa.Column:
    return sa.Column(
        name,
        sa.Uuid(),
        sa.ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )


def upgrade() -> None:
    op.create_table(
        "master_invites",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("token_hash", sa.String(64), nullable=False),
        sa.Column("link_tail", sa.String(6), nullable=False),
        _person("issued_by_user_id"),
        sa.Column(
            "issued_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        _person("used_by_user_id"),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        _person("revoked_by_user_id"),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "used_at IS NULL OR revoked_at IS NULL",
            name="ck_master_invites_used_or_revoked",
        ),
    )
    op.create_index(
        "uq_master_invites_token_hash", "master_invites", ["token_hash"], unique=True,
    )
    for table in _KEYED:
        op.add_column(
            table, sa.Column("idempotency_key", sa.String(200), nullable=True),
        )
        op.create_unique_constraint(
            f"uq_{table}_idempotency_key", table, ["user_id", "idempotency_key"],
        )
    op.add_column(
        "practice_directions",
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
    )


def downgrade() -> None:
    op.drop_column("practice_directions", "description")
    for table in reversed(_KEYED):
        op.drop_constraint(f"uq_{table}_idempotency_key", table, type_="unique")
        op.drop_column(table, "idempotency_key")
    op.drop_index("uq_master_invites_token_hash", table_name="master_invites")
    op.drop_table("master_invites")
