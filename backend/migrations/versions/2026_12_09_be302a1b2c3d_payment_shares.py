"""payment_shares: the school's share and the shares snapshotted in a purchase

Revision ID: be302a1b2c3d
Revises: be323a1b2c3d
Create Date: 2026-12-09

BE-302: a paid practice is shared by the platform, the school and the master.

- school.share_percent: the school's share, 0..100, set by an admin; 0 for
  every school that exists.
- purchases.platform_share_percent, school_share_percent,
  school_curator_user_id (no FK: a snapshot), school_share_cents: the shares
  and the receiver of the school's share as they were when the purchase was
  made, and the school's share booked at completion.

Purchases made before carry 15 / 0 / NULL / 0: 15 was the platform's cut,
a constant of core/config.py the code took at completion (removed by
BE-302); no school share existed. The two percents get no server default after the backfill:
every purchase names them (payments/purchase.py).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "be302a1b2c3d"
down_revision: str | None = "be323a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PURCHASE_CHECKS = (
    (
        "ck_purchases_platform_share_percent",
        "platform_share_percent BETWEEN 0 AND 100",
    ),
    (
        "ck_purchases_school_share_percent",
        "school_share_percent BETWEEN 0 AND 100",
    ),
    (
        "ck_purchases_shares_at_most_100",
        "platform_share_percent + school_share_percent <= 100",
    ),
    (
        "ck_purchases_school_share_has_curator",
        "school_curator_user_id IS NOT NULL "
        "OR (school_share_percent = 0 AND school_share_cents = 0)",
    ),
    (
        "ck_purchases_school_share_cents_non_negative",
        "school_share_cents >= 0",
    ),
    (
        "ck_purchases_shares_within_paid",
        "commission_cents + school_share_cents <= paid_cents",
    ),
)


def upgrade() -> None:
    op.add_column(
        "school",
        sa.Column(
            "share_percent", sa.Integer(), nullable=False, server_default="0",
        ),
    )
    op.create_check_constraint(
        "ck_school_share_percent", "school", "share_percent BETWEEN 0 AND 100",
    )

    # The backfill is the server default of the column's creation; the
    # default is dropped right after, so a new purchase that names no share
    # is refused, not given 15.
    op.add_column(
        "purchases",
        sa.Column(
            "platform_share_percent", sa.Integer(), nullable=False,
            server_default="15",
        ),
    )
    op.add_column(
        "purchases",
        sa.Column(
            "school_share_percent", sa.Integer(), nullable=False,
            server_default="0",
        ),
    )
    op.alter_column("purchases", "platform_share_percent", server_default=None)
    op.alter_column("purchases", "school_share_percent", server_default=None)
    op.add_column(
        "purchases",
        sa.Column(
            "school_curator_user_id", postgresql.UUID(as_uuid=True),
            nullable=True,
        ),
    )
    op.add_column(
        "purchases",
        sa.Column(
            "school_share_cents", sa.Integer(), nullable=False,
            server_default="0",
        ),
    )
    for name, condition in _PURCHASE_CHECKS:
        op.create_check_constraint(name, "purchases", condition)


def downgrade() -> None:
    for name, _condition in reversed(_PURCHASE_CHECKS):
        op.drop_constraint(name, "purchases", type_="check")
    op.drop_column("purchases", "school_share_cents")
    op.drop_column("purchases", "school_curator_user_id")
    op.drop_column("purchases", "school_share_percent")
    op.drop_column("purchases", "platform_share_percent")
    op.drop_constraint("ck_school_share_percent", "school", type_="check")
    op.drop_column("school", "share_percent")
