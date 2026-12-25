"""BE-424: a practice holds its slot only while it is still to come or running.

`uq_practice_master_title_scheduled_recurrence` counted every practice but the
deleted ones, so a cancelled practice kept its slot for good: the same one
created again came back as a repeat of the cancelled one. The index now covers
the drafts, the published and the running ones
(practices/models.py SLOT_HOLDING_STATUSES).

Up: the index covers fewer rows than before, so no data can fail it. Built
inside the transaction, not CONCURRENTLY: the table is closed for the time of
one index build.

Down: FAILS (a unique violation, nothing changed) once a slot has both a
practice that no longer holds it and another one -- the state this revision
exists to allow. Which of the two would go is not a migration's to decide.

Revision ID: be424a1b2c3d
Revises: be422b1b2c3d
Create Date: 2026-12-25
"""

from collections.abc import Sequence

from alembic import op

revision: str = "be424a1b2c3d"
down_revision: str | None = "be422b1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_INDEX = "uq_practice_master_title_scheduled_recurrence"


def _rebuild(where: str) -> None:
    op.drop_index(_INDEX, table_name="practices")
    op.execute(
        f"CREATE UNIQUE INDEX {_INDEX} ON practices "
        "(master_id, title, scheduled_at, "
        "(COALESCE(data -> 'recurrence', 'null'::jsonb))) "
        f"WHERE {where}"
    )


def upgrade() -> None:
    _rebuild("status IN ('draft', 'scheduled', 'live')")


def downgrade() -> None:
    _rebuild("status != 'deleted'")
