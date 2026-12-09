"""invoice_marks: a company's invoice of a half-month marked issued

Revision ID: be248a1b2c3d
Revises: be318a1b2c3d
Create Date: 2026-12-09

BE-248: one row per (company, half-month) while the mark stands, with what
the invoice said then (sessions, amount, the company's name). Taking the mark
back deletes the row. No foreign key on company_id: a curator deletes a
school as a row (owner ruling I-11), and its issued invoices stay. While a
mark stands, the company's price of its days does not change
(finance/prices.py). Empty at creation.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "be248a1b2c3d"
down_revision: str | None = "be318a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "invoice_marks",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("company_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("period_start", sa.Date(), nullable=False),
        sa.Column("period_end", sa.Date(), nullable=False),
        sa.Column("issued_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "issued_by_user_id", postgresql.UUID(as_uuid=True), nullable=False,
        ),
        sa.Column("sessions", sa.Integer(), nullable=False),
        sa.Column("amount_cents", sa.BigInteger(), nullable=False),
        sa.Column("company_name", sa.String(100), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True),
            server_default=sa.func.now(), nullable=False,
        ),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "EXTRACT(DAY FROM period_start) IN (1, 16)",
            name="ck_invoice_mark_period_start",
        ),
        sa.CheckConstraint(
            "period_end >= period_start", name="ck_invoice_mark_period_order",
        ),
        sa.CheckConstraint("sessions > 0", name="ck_invoice_mark_sessions"),
        sa.CheckConstraint("amount_cents >= 0", name="ck_invoice_mark_amount"),
        sa.UniqueConstraint(
            "company_id", "period_start", name="uq_invoice_marks_company_period",
        ),
    )


def downgrade() -> None:
    op.drop_table("invoice_marks")
