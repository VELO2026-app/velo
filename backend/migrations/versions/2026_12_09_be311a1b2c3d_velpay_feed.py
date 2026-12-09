"""velpay_feed: top-up invoices, the facts of velpay's feed, its profile

Revision ID: be311a1b2c3d
Revises: be246a1b2c3d
Create Date: 2026-12-09

BE-311: topup_invoices (the invoice of velpay -- contract for products 2.2,
its state by the feed; the rows are issued by BE-312), velpay_facts (every
fact acted on, by its id), velpay_held_facts (a fact kept for a person, the
fact whole), velpay_profile (the last state of the profile, one row). Empty
at creation (velpay/models.py).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "be311a1b2c3d"
down_revision: str | None = "be246a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_STATUSES = "'issued', 'paid', 'expired', 'refused'"
_REASONS = (
    "'bad_field', 'unknown_key', 'key_already_paid', 'amount_mismatch', "
    "'currency_mismatch', 'currency_not_instance', 'overpaid', 'bad_profile'"
)
_OUTCOMES = "'applied', 'held', 'ignored'"


def upgrade() -> None:
    op.create_table(
        "topup_invoices",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("key", sa.String(64), nullable=False),
        sa.Column(
            "user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("amount_cents", sa.Integer(), nullable=False),
        sa.Column("currency", sa.String(3), nullable=False),
        sa.Column("lang", sa.String(35), nullable=False),
        sa.Column("issued_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "status",
            sa.String(20),
            server_default="issued",
            nullable=False,
        ),
        sa.Column("last_code", sa.String(64), nullable=True),
        sa.Column("paid_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("paid_fact_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("amount_cents > 0", name="ck_topup_invoice_amount"),
        sa.CheckConstraint(
            f"status IN ({_STATUSES})",
            name="ck_topup_invoice_status",
        ),
        sa.CheckConstraint(
            "expires_at > issued_at",
            name="ck_topup_invoice_lifetime",
        ),
        sa.CheckConstraint(
            "(status = 'paid') = (paid_at IS NOT NULL AND paid_fact_id IS NOT NULL)",
            name="ck_topup_invoice_paid",
        ),
        sa.UniqueConstraint("key", name="uq_topup_invoices_key"),
        sa.UniqueConstraint("paid_fact_id", name="uq_topup_invoices_paid_fact_id"),
    )
    op.create_index(
        "ix_topup_invoices_user_id",
        "topup_invoices",
        ["user_id"],
    )

    op.create_table(
        "velpay_facts",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("seq", sa.BigInteger(), nullable=True),
        sa.Column("type", sa.String(64), nullable=True),
        sa.Column("outcome", sa.String(20), nullable=False),
        sa.Column(
            "processed_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            f"outcome IN ({_OUTCOMES})",
            name="ck_velpay_fact_outcome",
        ),
    )

    op.create_table(
        "velpay_held_facts",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("digest", sa.String(64), nullable=False),
        sa.Column("fact_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("key", sa.String(200), nullable=True),
        sa.Column("fact", postgresql.JSONB(), nullable=False),
        sa.Column("reason", sa.String(32), nullable=False),
        sa.Column(
            "held_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            f"reason IN ({_REASONS})",
            name="ck_velpay_held_reason",
        ),
        sa.UniqueConstraint("digest", name="uq_velpay_held_facts_digest"),
        sa.UniqueConstraint("fact_id", name="uq_velpay_held_facts_fact_id"),
    )
    op.create_index("ix_velpay_held_facts_key", "velpay_held_facts", ["key"])

    op.create_table(
        "velpay_profile",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("data", postgresql.JSONB(), nullable=False),
        sa.Column("fact_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint("id = 1", name="ck_velpay_profile_one_row"),
    )


def downgrade() -> None:
    op.drop_table("velpay_profile")
    op.drop_index("ix_velpay_held_facts_key", table_name="velpay_held_facts")
    op.drop_table("velpay_held_facts")
    op.drop_table("velpay_facts")
    op.drop_index("ix_topup_invoices_user_id", table_name="topup_invoices")
    op.drop_table("topup_invoices")
