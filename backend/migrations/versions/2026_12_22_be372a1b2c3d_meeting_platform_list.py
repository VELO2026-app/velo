"""BE-372, BE-407: the list of the meetings' platforms, and a session handed
to Zoom.

  - `instance_settings.meeting_platform_start` -- where the list "meet, then
    Zoom" starts, 'meet' | 'zoom' (CHECK); 'meet' on every server;
  - `meet_meetings`: three statuses of a row whose practice is on Zoom now
    -- 'fell_back' (meet was down at the creation), 'moved' (the session's
    psychologist moved it), 'transferred' (an admin moved it); a moved or
    transferred row may hold meet's id (its meeting is closed by the
    worker), so the CHECK of the id widens; `zoom_handover_until` -- the
    mark of a handover to Zoom under way; `close_after` -- a moved row's
    meeting of meet is closed not before it;
  - `meeting_transfers` -- an admin's moves still to be made, one row per
    practice.

The rows of today stay as they are: no row has a new status, the marks are
NULL, the table starts empty.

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
    op.add_column(
        "instance_settings",
        sa.Column(
            "meeting_platform_start",
            sa.String(8),
            server_default="meet",
            nullable=False,
        ),
    )
    op.alter_column("instance_settings", "meeting_platform_start", server_default=None)
    op.create_check_constraint(
        "ck_instance_settings_meeting_platform_start",
        "instance_settings",
        "meeting_platform_start IN ('meet', 'zoom')",
    )

    op.drop_constraint("ck_meet_meetings_status", "meet_meetings", type_="check")
    op.create_check_constraint(
        "ck_meet_meetings_status", "meet_meetings", _STATUSES_AFTER
    )
    op.drop_constraint("ck_meet_meetings_active_id", "meet_meetings", type_="check")
    op.create_check_constraint("ck_meet_meetings_active_id", "meet_meetings", _ID_AFTER)
    op.add_column(
        "meet_meetings",
        sa.Column("zoom_handover_until", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "meet_meetings",
        sa.Column("close_after", sa.DateTime(timezone=True), nullable=True),
    )

    op.create_table(
        "meeting_transfers",
        sa.Column(
            "practice_id",
            sa.Uuid(),
            sa.ForeignKey("practices.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("target", sa.String(8), nullable=False),
        sa.Column(
            "requested_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("attempts", sa.Integer(), server_default="0", nullable=False),
        sa.CheckConstraint(
            "target IN ('meet', 'zoom')", name="ck_meeting_transfers_target"
        ),
    )


def downgrade() -> None:
    op.drop_table("meeting_transfers")
    op.execute(
        "DELETE FROM meet_meetings "
        "WHERE status IN ('fell_back', 'moved', 'transferred')"
    )
    op.drop_column("meet_meetings", "close_after")
    op.drop_column("meet_meetings", "zoom_handover_until")
    op.drop_constraint("ck_meet_meetings_active_id", "meet_meetings", type_="check")
    op.create_check_constraint(
        "ck_meet_meetings_active_id", "meet_meetings", _ID_BEFORE
    )
    op.drop_constraint("ck_meet_meetings_status", "meet_meetings", type_="check")
    op.create_check_constraint(
        "ck_meet_meetings_status", "meet_meetings", _STATUSES_BEFORE
    )
    op.drop_constraint(
        "ck_instance_settings_meeting_platform_start",
        "instance_settings",
        type_="check",
    )
    op.drop_column("instance_settings", "meeting_platform_start")
