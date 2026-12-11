"""topup_idempotency_key: the client's Idempotency-Key of a top-up invoice

Revision ID: be312a1b2c3d
Revises: be248a1b2c3d
Create Date: 2026-12-09

BE-312: the invoice endpoint issues one invoice per press of "Top up" --
the client's Idempotency-Key, unique for the person. NOT NULL with no
default: the table has had no writer before this delivery (BE-311 created
it for the feed), so no row lacks the key.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be312a1b2c3d"
down_revision: str | None = "be248a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "topup_invoices",
        sa.Column("idempotency_key", sa.String(200), nullable=False),
    )
    op.create_unique_constraint(
        "uq_topup_invoices_idempotency_key",
        "topup_invoices",
        ["user_id", "idempotency_key"],
    )


def downgrade() -> None:
    op.drop_constraint(
        "uq_topup_invoices_idempotency_key", "topup_invoices", type_="unique",
    )
    op.drop_column("topup_invoices", "idempotency_key")
