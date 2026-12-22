"""BE-308, BE-400, BE-401: meetings through the instance's meet.

  - `meet_meetings` -- one row per meeting of meet: the practice, the
    generation (the creation key is the practice's id and it), meet's id,
    the status, the creation attempts, the PATCH and close marks, `closed`
    from the feed, when the attendance was decided;
  - `meet_events` -- meet's feed as it came, one row per event_id;
  - `meet_feed_cursor` -- the feed's bookmark, one row;
  - `bookings.zoom_minutes_present` -> `bookings.minutes_present`: the minutes
    a person was present, by Zoom's report or by meet's feed
    (`attendance_decided_via` says which -- 'meet_feed' is new; the column
    is plain text, no constraint to widen).

The tables start empty: a practice gets its meeting of meet at publication
from the rollout on, with the option `meet` on -- no data migration.

Revision ID: be400a1b2c3d
Revises: be394a1b2c3d
Create Date: 2026-12-22
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be400a1b2c3d"
down_revision: str | None = "be394a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "meet_meetings",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "practice_id",
            sa.Uuid(),
            sa.ForeignKey("practices.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("generation", sa.Integer(), nullable=False),
        sa.Column("meet_meeting_id", sa.String(128), nullable=True),
        sa.Column(
            "status",
            sa.String(20),
            server_default="pending_creation",
            nullable=False,
        ),
        sa.Column("retry_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("last_sync_error", sa.Text(), nullable=True),
        sa.Column("patch_seq", sa.Integer(), server_default="0", nullable=False),
        sa.Column("patched_seq", sa.Integer(), server_default="0", nullable=False),
        sa.Column(
            "close_pending",
            sa.Boolean(),
            server_default=sa.false(),
            nullable=False,
        ),
        sa.Column("close_attempts", sa.Integer(), server_default="0", nullable=False),
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("closed_by", sa.String(32), nullable=True),
        sa.Column("attendance_decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint(
            "practice_id",
            "generation",
            name="uq_meet_meetings_generation",
        ),
        sa.CheckConstraint("generation >= 1", name="ck_meet_meetings_generation"),
        sa.CheckConstraint(
            "status IN ('pending_creation', 'active', 'create_failed', "
            "'cancelled', 'replaced')",
            name="ck_meet_meetings_status",
        ),
        sa.CheckConstraint(
            "(status = 'active') = (meet_meeting_id IS NOT NULL) "
            "OR status = 'replaced'",
            name="ck_meet_meetings_active_id",
        ),
        sa.CheckConstraint(
            "patched_seq <= patch_seq",
            name="ck_meet_meetings_patch_seq",
        ),
    )
    op.create_index("ix_meet_meetings_practice_id", "meet_meetings", ["practice_id"])
    op.create_index(
        "uq_meet_meetings_meet_id",
        "meet_meetings",
        ["meet_meeting_id"],
        unique=True,
        postgresql_where=sa.text("meet_meeting_id IS NOT NULL"),
    )

    op.create_table(
        "meet_events",
        sa.Column("event_id", sa.Text(), primary_key=True),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("meeting_id", sa.Text(), nullable=True),
        sa.Column("room_id", sa.Text(), nullable=True),
        sa.Column("participant_id", sa.Text(), nullable=True),
        sa.Column("at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("closed_by", sa.Text(), nullable=True),
        sa.Column(
            "received_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
    )
    op.create_index("ix_meet_events_meeting_id", "meet_events", ["meeting_id"])

    op.create_table(
        "meet_feed_cursor",
        sa.Column("id", sa.SmallInteger(), primary_key=True),
        sa.Column("cursor", sa.Text(), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint("id = 1", name="ck_meet_feed_cursor_one"),
    )

    op.alter_column(
        "bookings", "zoom_minutes_present", new_column_name="minutes_present"
    )


def downgrade() -> None:
    op.alter_column(
        "bookings", "minutes_present", new_column_name="zoom_minutes_present"
    )
    op.drop_table("meet_feed_cursor")
    op.drop_index("ix_meet_events_meeting_id", table_name="meet_events")
    op.drop_table("meet_events")
    op.drop_index("uq_meet_meetings_meet_id", table_name="meet_meetings")
    op.drop_index("ix_meet_meetings_practice_id", table_name="meet_meetings")
    op.drop_table("meet_meetings")
