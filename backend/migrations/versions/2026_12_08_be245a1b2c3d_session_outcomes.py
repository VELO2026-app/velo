"""session_outcomes: the outcome of every booking, with its snapshots

Revision ID: be245a1b2c3d
Revises: be295a1b2c3d
Create Date: 2026-12-08

BE-245: one row per booking once its fate is final -- attended, late_cancel,
no_show (paid, the rules of velo's money) or not_billable -- with the
snapshots of that moment (segment and company, direction, date, master,
student). The reports of a client are counted from these rows and the
prices. Empty at creation: outcomes begin with the rollout, no back-fill
(owner, BE-245) -- a late cancel of a free practice in the past cannot be
told from an early one, and the accounts do not guess.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "be245a1b2c3d"
down_revision: str | None = "be295a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "session_outcomes",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "booking_id", postgresql.UUID(as_uuid=True),
            sa.ForeignKey("bookings.id", ondelete="CASCADE"), nullable=False,
        ),
        sa.Column(
            "practice_id", postgresql.UUID(as_uuid=True),
            sa.ForeignKey("practices.id", ondelete="CASCADE"), nullable=False,
        ),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("master_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("school_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("segment", sa.String(3), nullable=False),
        sa.Column("direction", sa.String(100), nullable=True),
        sa.Column("session_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("outcome", sa.String(20), nullable=False),
        sa.Column("decided_by", sa.String(10), nullable=False),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True),
            server_default=sa.func.now(), nullable=False,
        ),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("booking_id", name="uq_session_outcomes_booking_id"),
        sa.CheckConstraint(
            "outcome IN ('attended', 'late_cancel', 'no_show', 'not_billable')",
            name="ck_session_outcome",
        ),
        sa.CheckConstraint("segment IN ('b2b', 'b2c')", name="ck_session_segment"),
        sa.CheckConstraint(
            "decided_by IN ('system', 'admin')", name="ck_session_decided_by",
        ),
        sa.CheckConstraint(
            "(segment = 'b2b') = (school_id IS NOT NULL)",
            name="ck_session_b2b_has_school",
        ),
    )
    for column in ("practice_id", "master_id", "school_id", "session_at"):
        op.create_index(
            f"ix_session_outcomes_{column}", "session_outcomes", [column],
        )


def downgrade() -> None:
    op.drop_table("session_outcomes")
