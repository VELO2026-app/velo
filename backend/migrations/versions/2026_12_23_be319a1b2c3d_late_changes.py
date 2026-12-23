"""BE-319, BE-374: a master's late changes, and two switches of the instance.

`late_practice_changes` -- one row per late cancellation or move of a booked
practice by its master or curator, with the reason given
(app/modules/practices/late_changes.py). Starts empty.

`instance_settings.late_master_change_requires_reason` (BE-319) and
`closed_practice_reveals_master` (BE-374), both starting false: every instance
stays as it was until its admin turns them on.

DOWNGRADE drops the table with its reasons and the two columns.

Revision ID: be319a1b2c3d
Revises: be225a1b2c3d
Create Date: 2026-12-23
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be319a1b2c3d"
down_revision: str | None = "be225a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

FLAGS: tuple[str, ...] = (
    "late_master_change_requires_reason",
    "closed_practice_reveals_master",
)


def upgrade() -> None:
    op.create_table(
        "late_practice_changes",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "practice_id",
            sa.Uuid(),
            sa.ForeignKey("practices.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("actor_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(10), nullable=False),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("moved_to", sa.DateTime(timezone=True), nullable=True),
        sa.Column("bookings", sa.Integer(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "kind IN ('cancelled', 'moved')", name="ck_late_practice_changes_kind",
        ),
        sa.CheckConstraint(
            "(kind = 'moved') = (moved_to IS NOT NULL)",
            name="ck_late_practice_changes_moved_to",
        ),
        sa.CheckConstraint("bookings > 0", name="ck_late_practice_changes_bookings"),
    )
    op.create_index(
        "ix_late_practice_changes_practice_id",
        "late_practice_changes",
        ["practice_id"],
    )
    for flag in FLAGS:
        op.add_column(
            "instance_settings",
            sa.Column(
                flag, sa.Boolean(), nullable=False, server_default=sa.false(),
            ),
        )
        # The start fills the one row; the value is the admin's after.
        op.alter_column("instance_settings", flag, server_default=None)


def downgrade() -> None:
    for flag in reversed(FLAGS):
        op.drop_column("instance_settings", flag)
    op.drop_table("late_practice_changes")
