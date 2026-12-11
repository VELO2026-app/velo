"""company_session_limit: a company's limit of sessions it pays per employee

Revision ID: be317a1b2c3d
Revises: be302a1b2c3d
Create Date: 2026-12-10

BE-317: a company (a closed school, BE-247) pays its employees' consultations
up to a limit per employee and calendar period; past it the employee pays the
practice's price himself, as any student of velo.

- school.session_limit, school.session_limit_period: the limit and its period
  (month | half_year | year), set by an admin; both NULL -- no limit, the
  company pays every consultation. Only a closed school holds one: opening a
  school clears it (owner 10.12), and the CHECK keeps an open school without
  one.
- purchases.company_school_id: the company that pays the purchase, decided
  when it is made (no FK: a snapshot); NULL -- the buyer pays himself. A
  purchase the company pays is of 0, with no promo (CHECK).

Purchases made before carry NULL, and that is true of them: before BE-317 an
employee paid the practice's price himself. No data is migrated -- the owner,
10.12: no live employee holds a booking on GooDo yet, BE-317 reaches GooDo
before its employees do.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "be317a1b2c3d"
down_revision: str | None = "be302a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_SCHOOL_CHECKS = (
    (
        "ck_school_session_limit_with_period",
        "(session_limit IS NULL) = (session_limit_period IS NULL)",
    ),
    (
        "ck_school_session_limit_non_negative",
        "session_limit >= 0",
    ),
    (
        "ck_school_session_limit_period",
        "session_limit_period IN ('month', 'half_year', 'year')",
    ),
    (
        "ck_school_session_limit_closed",
        "is_closed OR (session_limit IS NULL AND session_limit_period IS NULL)",
    ),
)


def upgrade() -> None:
    op.add_column(
        "school", sa.Column("session_limit", sa.Integer(), nullable=True),
    )
    op.add_column(
        "school",
        sa.Column("session_limit_period", sa.String(length=10), nullable=True),
    )
    for name, condition in _SCHOOL_CHECKS:
        op.create_check_constraint(name, "school", condition)

    op.add_column(
        "purchases",
        sa.Column(
            "company_school_id", postgresql.UUID(as_uuid=True), nullable=True,
        ),
    )
    op.create_check_constraint(
        "ck_purchases_company_pays_nothing_of_buyer",
        "purchases",
        "company_school_id IS NULL OR (amount_cents = 0 AND discount_cents = 0 "
        "AND paid_cents = 0 AND promo_id IS NULL)",
    )
    op.create_index(
        "ix_purchases_company_school_id_user_id",
        "purchases",
        ["company_school_id", "user_id"],
        postgresql_where=sa.text("company_school_id IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index(
        "ix_purchases_company_school_id_user_id", table_name="purchases",
    )
    op.drop_constraint(
        "ck_purchases_company_pays_nothing_of_buyer", "purchases", type_="check",
    )
    op.drop_column("purchases", "company_school_id")
    for name, _condition in reversed(_SCHOOL_CHECKS):
        op.drop_constraint(name, "school", type_="check")
    op.drop_column("school", "session_limit_period")
    op.drop_column("school", "session_limit")
