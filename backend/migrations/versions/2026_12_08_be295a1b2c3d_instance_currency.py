"""instance currency: practices lose currency, money records lose 'eur' default

Revision ID: be295a1b2c3d
Revises: be247a1b2c3d
Create Date: 2026-12-08

BE-295: one currency per instance, a param of the passport (CURRENCY), with
no "euro by default" anywhere (owner, 06.12.2026).

  practices.currency  dropped: with one currency per instance it was a copy,
                      and the copy had already drifted (Goodo's demo set
                      seeded its practices in euros). The API answers the
                      instance's currency.
  purchases.currency, withdrawals.currency
                      kept, NOT NULL, without the server default 'eur': the
                      code writes the instance's currency explicitly, and the
                      start compares the recorded money with the passport
                      (app/core/currency_guard.py).

No data migration: the records keep what they hold (`eur` on VELO's prod --
the owner's "the prod stays in euros without a migration").

Downgrade restores the column of practices with the server default 'eur' it
had (rows get 'eur') and the defaults of the money records.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be295a1b2c3d"
down_revision: str | None = "be247a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_column("practices", "currency")
    op.alter_column("purchases", "currency", server_default=None)
    op.alter_column("withdrawals", "currency", server_default=None)


def downgrade() -> None:
    op.alter_column("withdrawals", "currency", server_default="eur")
    op.alter_column("purchases", "currency", server_default="eur")
    op.add_column(
        "practices",
        sa.Column(
            "currency", sa.String(length=3), server_default="eur", nullable=False
        ),
    )
