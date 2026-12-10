"""default_practice_price: the B2C tariff becomes a practice's default price

Revision ID: be344a1b2c3d
Revises: be317a1b2c3d
Create Date: 2026-12-10

BE-344, owner 10.12: there is no B2C tariff -- a person always pays the
practice's price (BE-317). The instance's kind of finance_prices that held
it is renamed and becomes the price a new paid practice starts with in its
form. Its rows are kept, renamed: their days, values and setters are the
history of the same number the admin set.

The CHECK of the kinds is replaced around the UPDATE: the old one does not
admit the new value, the new one does not admit the old. uq_finance_prices_day
and the CHECK of the target stay: no row of the new kind exists before, and
the kind has no target either way.

The audit log is not rewritten: its finance_price_set rows say what was set
then, under the name it had.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be344a1b2c3d"
down_revision: str | None = "be317a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OLD = "b2c_consultation"
_NEW = "default_practice_price"
_OTHERS = ("company_price", "default_master_rate", "master_rate")


def _kinds(*kinds: str) -> str:
    # The model's text (finance/models.py _sql_list): sorted, quoted.
    return ", ".join(repr(k) for k in sorted(kinds))


def _replace(old: str, new: str) -> None:
    op.drop_constraint("ck_finance_price_kind", "finance_prices", type_="check")
    op.execute(
        sa.text("UPDATE finance_prices SET kind = :new WHERE kind = :old")
        .bindparams(new=new, old=old)
    )
    op.create_check_constraint(
        "ck_finance_price_kind",
        "finance_prices",
        f"kind IN ({_kinds(*_OTHERS, new)})",
    )


def upgrade() -> None:
    _replace(_OLD, _NEW)


def downgrade() -> None:
    _replace(_NEW, _OLD)
