"""BE-330: the mark "refund made" on a held velpay fact.

Owner's ruling 47 (14.12): an admin marks a held fact whose money left the
client's card and was not credited by velo as refunded -- a record that
he gave the money back at the agent; it moves no money in velo
(app/modules/velpay/held.py).

  - `velpay_held_facts.refunded_at` -- when the mark was set;
  - `velpay_held_facts.refunded_by_user_id` -- the admin who set it, no FK,
    as `finance_invoice_marks.issued_by_user_id`;
  - CHECK `ck_velpay_held_refund_mark`: both or neither -- a mark taken
    back clears both, its history is in the audit log.

Columns only, no data: no mark existed before BE-330, so every row held
before stays without one. Down drops the columns -- and with them the
marks set; their history stays in the audit log.

Revision ID: be330a1b2c3d
Revises: be307a1b2c3d
Create Date: 2026-12-14
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "be330a1b2c3d"
down_revision: str | None = "be307a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "velpay_held_facts",
        sa.Column("refunded_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "velpay_held_facts",
        sa.Column(
            "refunded_by_user_id",
            postgresql.UUID(as_uuid=True),
            nullable=True,
        ),
    )
    op.create_check_constraint(
        "ck_velpay_held_refund_mark",
        "velpay_held_facts",
        "(refunded_at IS NULL) = (refunded_by_user_id IS NULL)",
    )


def downgrade() -> None:
    op.drop_constraint(
        "ck_velpay_held_refund_mark",
        "velpay_held_facts",
        type_="check",
    )
    op.drop_column("velpay_held_facts", "refunded_by_user_id")
    op.drop_column("velpay_held_facts", "refunded_at")
