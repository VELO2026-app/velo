"""finance_prices: company prices, psychologists' rates, the B2C tariff, by day

Revision ID: be246a1b2c3d
Revises: be245a1b2c3d
Create Date: 2026-12-09

BE-246: one row per (kind, target, first day) -- a company's price of a
participant-session, a master's own rate, the instance's default rate and
its B2C tariff -- each holding from its day until the next one. No foreign
keys: a school is deleted as a row and the outcome of a session keeps its
company as a bare id; a price must outlive both (finance/models.py).
Empty at creation: the admin enters the values, backdated as needed.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "be246a1b2c3d"
down_revision: str | None = "be245a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_KINDS = "'b2c_consultation', 'company_price', 'default_master_rate', 'master_rate'"
_TARGETED = "'company_price', 'master_rate'"


def upgrade() -> None:
    op.create_table(
        "finance_prices",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("kind", sa.String(32), nullable=False),
        sa.Column("target_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("effective_from", sa.Date(), nullable=False),
        sa.Column("amount_cents", sa.Integer(), nullable=False),
        sa.Column("set_by_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True),
            server_default=sa.func.now(), nullable=False,
        ),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(f"kind IN ({_KINDS})", name="ck_finance_price_kind"),
        sa.CheckConstraint(
            f"(kind IN ({_TARGETED})) = (target_id IS NOT NULL)",
            name="ck_finance_price_target",
        ),
        sa.CheckConstraint(
            "amount_cents >= 0 AND amount_cents <= 1000000000",
            name="ck_finance_price_amount",
        ),
        sa.UniqueConstraint(
            "kind", "target_id", "effective_from",
            name="uq_finance_prices_day",
            postgresql_nulls_not_distinct=True,
        ),
    )


def downgrade() -> None:
    op.drop_table("finance_prices")
