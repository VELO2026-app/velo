"""BE-372, BE-407: a session that leaves its meeting of meet.

`meet_meetings`: three statuses of a row whose practice is not on meet any
more -- 'fell_back', 'moved', 'transferred'; a moved or transferred row may
hold meet's id (its meeting is closed by the worker), so the CHECK of the id
widens; `close_after` -- a moved row's meeting is closed not before it.

The rows of today stay as they are.

Revision ID: be372a1b2c3d
Revises: be375a1b2c3d
Create Date: 2026-12-22
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be372a1b2c3d"
down_revision: str | None = "be375a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_STATUSES_BEFORE = (
    "status IN ('pending_creation', 'active', 'create_failed', 'cancelled', 'replaced')"
)
_STATUSES_AFTER = (
    "status IN ('pending_creation', 'active', 'create_failed', "
    "'cancelled', 'replaced', 'fell_back', 'moved', 'transferred')"
)
_ID_BEFORE = (
    "(status = 'active') = (meet_meeting_id IS NOT NULL) OR status = 'replaced'"
)
_ID_AFTER = (
    "(status = 'active') = (meet_meeting_id IS NOT NULL) "
    "OR status IN ('replaced', 'moved', 'transferred')"
)


def upgrade() -> None:
    op.drop_constraint("ck_meet_meetings_status", "meet_meetings", type_="check")
    op.create_check_constraint(
        "ck_meet_meetings_status", "meet_meetings", _STATUSES_AFTER
    )
    op.drop_constraint("ck_meet_meetings_active_id", "meet_meetings", type_="check")
    op.create_check_constraint("ck_meet_meetings_active_id", "meet_meetings", _ID_AFTER)
    op.add_column(
        "meet_meetings",
        sa.Column("close_after", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.execute(
        "DELETE FROM meet_meetings "
        "WHERE status IN ('fell_back', 'moved', 'transferred')"
    )
    op.drop_column("meet_meetings", "close_after")
    op.drop_constraint("ck_meet_meetings_active_id", "meet_meetings", type_="check")
    op.create_check_constraint(
        "ck_meet_meetings_active_id", "meet_meetings", _ID_BEFORE
    )
    op.drop_constraint("ck_meet_meetings_status", "meet_meetings", type_="check")
    op.create_check_constraint(
        "ck_meet_meetings_status", "meet_meetings", _STATUSES_BEFORE
    )
