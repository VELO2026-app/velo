"""drop payments: the Stripe record table goes with Stripe

Revision ID: be296a1b2c3d
Revises: be271a1b2c3d
Create Date: 2026-12-07

BE-296: Stripe and the top-up stub leave velo whole (owner, 06.12.2026);
top-up goes through velpay, which has its own invoice table in a later
delivery. `payments` had two writers: the Stripe path (IN, Stripe and stub)
and the approval of a withdrawal (OUT, a copy of amount - fee that nothing
read). Both are gone, so the table goes too.

A REFUSAL, NOT A SILENT DROP. A row of `payments` is a record of real money.
The census of the old prod (BE-264, 06.12.2026) counted 0 rows, but the old
prod runs until the move, so the upgrade counts again and refuses, naming
the number, if any row is there. Nothing is dropped then.

Downgrade restores the table in the form the schema had at be271a1b2c3d
(names from pg_constraint and pg_indexes), empty.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "be296a1b2c3d"
down_revision: str | None = "be271a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    rows = op.get_bind().execute(sa.text("SELECT count(*) FROM payments")).scalar_one()
    if rows:
        raise RuntimeError(
            f"payments holds {rows} row(s): records of real money; "
            "refusing to drop the table (BE-296)"
        )
    op.drop_table("payments")


def downgrade() -> None:
    op.create_table(
        "payments",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("direction", sa.String(length=5), nullable=False),
        sa.Column("amount_cents", sa.Integer(), nullable=False),
        sa.Column(
            "currency", sa.String(length=3), server_default="eur", nullable=False
        ),
        sa.Column(
            "status", sa.String(length=20), server_default="pending", nullable=False
        ),
        sa.Column("stripe_session_id", sa.String(length=200), nullable=True),
        sa.Column("stripe_payment_intent_id", sa.String(length=200), nullable=True),
        sa.Column(
            "stripe_metadata", postgresql.JSONB(astext_type=sa.Text()), nullable=True
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name="payments_user_id_fkey",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="payments_pkey"),
        sa.UniqueConstraint("stripe_session_id", name="payments_stripe_session_id_key"),
    )
    op.create_index("ix_payments_created_at", "payments", ["created_at"])
    op.create_index("ix_payments_stripe_session_id", "payments", ["stripe_session_id"])
    op.create_index("ix_payments_user_id", "payments", ["user_id"])
