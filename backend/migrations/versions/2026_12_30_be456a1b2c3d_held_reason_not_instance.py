"""BE-456: the held facts lose the reason currency_not_instance.

A paid fact is checked against its invoice's currency alone now, so velo holds
none for an invoice of another currency than the instance's. The reason goes
from the check of velpay_held_facts.reason; no other reason changes.

No row has it on a database velo has run on: the start was refused while an
invoice in another currency was there (BE-295), so nothing was held for one.

STOPS when a row has it all the same: before the check is touched, naming
every such row. Each is a payment that was not credited, and what becomes of
it is a person's decision, not a rewrite of its reason. An upgrade is ONE
transaction for the whole chain (env.py), so a stop here takes back the
revisions before this one as well: the database stays as it was before the
rollout.

The table is taken whole before it is read (the lock the ALTER takes anyway):
no fact is held between the reading and the new check.

Down: the check as it was.

Revision ID: be456a1b2c3d
Revises: be450a1b2c3d
Create Date: 2026-12-30
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be456a1b2c3d"
down_revision: str | None = "be450a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_LOCK = "LOCK TABLE velpay_held_facts IN ACCESS EXCLUSIVE MODE"

_HELD = sa.text(
    """
    SELECT id, key, refunded_at IS NOT NULL AS refunded
    FROM velpay_held_facts
    WHERE reason = 'currency_not_instance'
    ORDER BY held_at, id
    """
)

_DROP = "ALTER TABLE velpay_held_facts DROP CONSTRAINT ck_velpay_held_reason"

_NEW = """
ALTER TABLE velpay_held_facts ADD CONSTRAINT ck_velpay_held_reason CHECK (
    reason IN ('bad_field', 'unknown_key', 'key_already_paid', 'amount_mismatch',
               'currency_mismatch', 'overpaid', 'bad_profile'))
"""

_OLD = """
ALTER TABLE velpay_held_facts ADD CONSTRAINT ck_velpay_held_reason CHECK (
    reason IN ('bad_field', 'unknown_key', 'key_already_paid', 'amount_mismatch',
               'currency_mismatch', 'currency_not_instance', 'overpaid',
               'bad_profile'))
"""


def upgrade() -> None:
    bind = op.get_bind()
    op.execute(_LOCK)
    rows = bind.execute(_HELD).all()
    if rows:
        listed = "\n".join(
            f"  {row.id} (invoice {row.key}, "
            f"{'refund made' if row.refunded else 'not refunded'})"
            for row in rows
        )
        raise RuntimeError(
            f"be456a1b2c3d: {len(rows)} held fact(s) of velpay have the reason "
            f"currency_not_instance:\n{listed}\n"
            "Nothing is changed. Each is a payment velo did not credit: settle "
            "these rows with the backend line, then the rollout is run again."
        )
    op.execute(_DROP)
    op.execute(_NEW)


def downgrade() -> None:
    op.execute(_DROP)
    op.execute(_OLD)
