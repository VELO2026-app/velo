"""event_terms: an event billed as a whole -- the kind's flag, the terms, the mark

Revision ID: be323a1b2c3d
Revises: be312a1b2c3d
Create Date: 2026-12-09

BE-323: a webinar, group therapy or a training held for a company is paid by
the company as a whole, at a price agreed for that one event; the
psychologist's rate is agreed for it too (owner, PM-33 08.12).
  - practice_service_kinds.billed_per_event: the kinds billed so; false for
    every existing kind (the catalog is the admin's to set);
  - finance_event_terms: one row per event practice -- its price and rate;
    empty at creation;
  - invoice_marks.events: the events of a marked invoice; 0 for every
    existing mark, and an invoice of events alone is marked too
    (ck_invoice_mark_sessions becomes ck_invoice_mark_lines).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "be323a1b2c3d"
down_revision: str | None = "be312a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# finance/models.py MAX_AMOUNT_CENTS, frozen here as the migration's own.
_MAX_AMOUNT_CENTS = 1_000_000_000


def upgrade() -> None:
    op.add_column(
        "practice_service_kinds",
        sa.Column(
            "billed_per_event", sa.Boolean(), server_default="false",
            nullable=False,
        ),
    )
    op.create_table(
        "finance_event_terms",
        sa.Column(
            "practice_id", postgresql.UUID(as_uuid=True),
            sa.ForeignKey("practices.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("price_cents", sa.Integer(), nullable=True),
        sa.Column("rate_cents", sa.Integer(), nullable=True),
        sa.Column(
            "set_by_user_id", postgresql.UUID(as_uuid=True), nullable=False,
        ),
        sa.Column(
            "created_at", sa.DateTime(timezone=True),
            server_default=sa.func.now(), nullable=False,
        ),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "price_cents IS NULL OR (price_cents >= 0 AND price_cents <= "
            f"{_MAX_AMOUNT_CENTS})",
            name="ck_event_terms_price",
        ),
        sa.CheckConstraint(
            "rate_cents IS NULL OR (rate_cents >= 0 AND rate_cents <= "
            f"{_MAX_AMOUNT_CENTS})",
            name="ck_event_terms_rate",
        ),
        sa.CheckConstraint(
            "price_cents IS NOT NULL OR rate_cents IS NOT NULL",
            name="ck_event_terms_not_empty",
        ),
    )
    op.add_column(
        "invoice_marks",
        sa.Column("events", sa.Integer(), server_default="0", nullable=False),
    )
    op.drop_constraint("ck_invoice_mark_sessions", "invoice_marks", type_="check")
    op.create_check_constraint(
        "ck_invoice_mark_lines",
        "invoice_marks",
        "sessions >= 0 AND events >= 0 AND sessions + events > 0",
    )


def downgrade() -> None:
    # A mark of events alone has no form before this revision: it goes.
    op.execute("DELETE FROM invoice_marks WHERE sessions = 0")
    op.drop_constraint("ck_invoice_mark_lines", "invoice_marks", type_="check")
    op.create_check_constraint(
        "ck_invoice_mark_sessions", "invoice_marks", "sessions > 0",
    )
    op.drop_column("invoice_marks", "events")
    op.drop_table("finance_event_terms")
    op.drop_column("practice_service_kinds", "billed_per_event")
