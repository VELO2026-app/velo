"""BE-422: the meetings of practices, whatever service holds them.

  - `practice_meetings` -- one row per meeting: the practice, the generation,
    the connection of the passport it is on (`connection`, NULL while no
    place was taken) and that connection's connector, the service's id, the
    life of the row, the connector's own data;
  - `meeting_participants` -- one person registered with the service for one
    meeting, for a connector that registers people;
  - `meeting_presence` -- the rows of a service's report, as they came;
  - `meeting_guest_names` -- the names shown to guests, one per practice.

DATA. The rows of `meet_meetings` move into `practice_meetings` under the
connection and the connector 'meet': the passport of an instance with such
rows names that connection `meet`. `meet_events` and `meet_feed_cursor` stay
the connector's own, each now a connection's: two of one connector number
their events and meetings each by itself.

Down: the rows of the connection 'meet' go back; the others have nowhere to go,
and it is REFUSED while there are any.

Revision ID: be422b1b2c3d
Revises: be422a1b2c3d
Create Date: 2026-12-24
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "be422b1b2c3d"
down_revision: str | None = "be422a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _id() -> sa.Column:
    return sa.Column("id", sa.Uuid(), primary_key=True)


def _stamps() -> tuple[sa.Column, sa.Column]:
    return (
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
    )


def _count(name: str) -> sa.Column:
    return sa.Column(name, sa.Integer(), server_default="0", nullable=False)


def _flag(name: str) -> sa.Column:
    return sa.Column(name, sa.Boolean(), server_default=sa.false(), nullable=False)


def _moment(name: str) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=True)


def _of_meet() -> sa.Column:
    return sa.Column("connection", sa.String(64), server_default="meet", nullable=False)


def _practice() -> sa.Column:
    return sa.Column(
        "practice_id",
        sa.Uuid(),
        sa.ForeignKey("practices.id", ondelete="CASCADE"),
        nullable=False,
    )


def _meeting() -> sa.Column:
    return sa.Column(
        "meeting_id",
        sa.Uuid(),
        sa.ForeignKey("practice_meetings.id", ondelete="CASCADE"),
        nullable=False,
    )


def upgrade() -> None:
    op.create_table(
        "practice_meetings",
        _id(),
        _practice(),
        sa.Column("generation", sa.Integer(), nullable=False),
        sa.Column("connection", sa.String(64), nullable=True),
        sa.Column("connector", sa.String(32), nullable=True),
        sa.Column("external_id", sa.String(128), nullable=True),
        sa.Column(
            "status",
            sa.String(20),
            server_default="pending_creation",
            nullable=False,
        ),
        _flag("fallback"),
        _count("retry_count"),
        sa.Column("last_sync_error", sa.Text(), nullable=True),
        _count("patch_seq"),
        _count("patched_seq"),
        _flag("close_pending"),
        _count("close_attempts"),
        _moment("close_after"),
        _moment("closed_at"),
        sa.Column("closed_by", sa.String(32), nullable=True),
        _moment("report_ready_at"),
        _moment("attendance_decided_at"),
        _moment("work_until"),
        sa.Column("move_to", sa.String(64), nullable=True),
        _moment("move_until"),
        sa.Column(
            "connector_data",
            postgresql.JSONB(),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        *_stamps(),
        sa.UniqueConstraint(
            "practice_id", "generation", name="uq_practice_meetings_generation"
        ),
        sa.CheckConstraint("generation >= 1", name="ck_practice_meetings_generation"),
        sa.CheckConstraint(
            "status IN ('pending_creation', 'active', 'create_failed', "
            "'no_place', 'cancelled', 'replaced', 'moved')",
            name="ck_practice_meetings_status",
        ),
        sa.CheckConstraint(
            "status <> 'active' OR external_id IS NOT NULL",
            name="ck_practice_meetings_active_id",
        ),
        sa.CheckConstraint(
            "(connection IS NULL) = (connector IS NULL)",
            name="ck_practice_meetings_connection",
        ),
        sa.CheckConstraint(
            "external_id IS NULL OR connection IS NOT NULL",
            name="ck_practice_meetings_external_id",
        ),
        sa.CheckConstraint(
            "patched_seq <= patch_seq", name="ck_practice_meetings_patch_seq"
        ),
        sa.CheckConstraint(
            "(move_to IS NULL) = (move_until IS NULL)",
            name="ck_practice_meetings_move",
        ),
    )
    op.create_index(
        "ix_practice_meetings_connection", "practice_meetings", ["connection"]
    )
    op.create_index(
        "uq_practice_meetings_external_id",
        "practice_meetings",
        ["connection", "external_id"],
        unique=True,
        postgresql_where=sa.text("external_id IS NOT NULL"),
    )
    op.execute(
        """
        INSERT INTO practice_meetings (
            id, practice_id, generation, connection, connector, external_id,
            status, retry_count, last_sync_error, patch_seq, patched_seq,
            close_pending, close_attempts, close_after, closed_at, closed_by,
            attendance_decided_at, created_at, updated_at)
        SELECT id, practice_id, generation, 'meet', 'meet', meet_meeting_id,
            status, retry_count, last_sync_error, patch_seq, patched_seq,
            close_pending, close_attempts, close_after, closed_at, closed_by,
            attendance_decided_at, created_at, updated_at
        FROM meet_meetings
        """
    )
    op.drop_table("meet_meetings")

    op.create_table(
        "meeting_participants",
        _id(),
        _meeting(),
        sa.Column(
            "user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "booking_id",
            sa.Uuid(),
            sa.ForeignKey("bookings.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("role", sa.String(10), server_default="student", nullable=False),
        sa.Column("external_id", sa.String(64), nullable=True),
        sa.Column("contact_email", sa.String(255), nullable=False),
        sa.Column("entry_url", sa.Text(), nullable=True),
        sa.Column("status", sa.String(20), server_default="pending", nullable=False),
        _count("retry_count"),
        sa.Column("last_sync_error", sa.Text(), nullable=True),
        _flag("cancel_pending"),
        _count("cancel_attempts"),
        *_stamps(),
        sa.CheckConstraint(
            "role IN ('student', 'host')", name="ck_meeting_participants_role"
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'registered', 'create_failed', 'cancelled')",
            name="ck_meeting_participants_status",
        ),
    )
    op.create_index(
        "ix_meeting_participants_user_id", "meeting_participants", ["user_id"]
    )
    op.create_index(
        "ix_meeting_participants_booking_id", "meeting_participants", ["booking_id"]
    )
    op.create_index(
        "ix_meeting_participants_meeting_id", "meeting_participants", ["meeting_id"]
    )
    op.create_index(
        "uq_meeting_participants_user_active",
        "meeting_participants",
        ["meeting_id", "user_id"],
        unique=True,
        postgresql_where=sa.text("status != 'cancelled'"),
    )

    op.create_table(
        "meeting_presence",
        _id(),
        _meeting(),
        sa.Column(
            "participant_id",
            sa.Uuid(),
            sa.ForeignKey("meeting_participants.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("match_method", sa.String(20), nullable=True),
        sa.Column("external_participant_id", sa.String(64), nullable=True),
        sa.Column("contact_email", sa.Text(), nullable=True),
        _moment("joined_at"),
        _moment("left_at"),
        sa.Column("duration_seconds", sa.Integer(), nullable=True),
        sa.Column(
            "raw_row",
            postgresql.JSONB(),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
    )
    op.create_index(
        "ix_meeting_presence_meeting_id", "meeting_presence", ["meeting_id"]
    )
    op.create_index(
        "ix_meeting_presence_participant_id", "meeting_presence", ["participant_id"]
    )

    op.create_table(
        "meeting_guest_names",
        _id(),
        _practice(),
        sa.Column("display_name", sa.String(64), nullable=False),
        sa.Column("external_id", sa.String(64), nullable=True),
        sa.Column("entry_url", sa.Text(), nullable=True),
        *_stamps(),
        sa.CheckConstraint(
            "display_name ~ '[^[:space:]]'",
            name="ck_meeting_guest_names_not_blank",
        ),
    )
    op.create_index(
        "uq_meeting_guest_names_practice_name",
        "meeting_guest_names",
        ["practice_id", "display_name"],
        unique=True,
    )

    op.add_column("meet_events", _of_meet())
    op.alter_column("meet_events", "connection", server_default=None)
    op.drop_constraint("meet_events_pkey", "meet_events", type_="primary")
    op.create_primary_key("meet_events_pkey", "meet_events", ["connection", "event_id"])
    op.drop_index("ix_meet_events_meeting_id", table_name="meet_events")
    op.create_index(
        "ix_meet_events_meeting", "meet_events", ["connection", "meeting_id"]
    )

    op.add_column("meet_feed_cursor", _of_meet())
    op.alter_column("meet_feed_cursor", "connection", server_default=None)
    op.drop_constraint("ck_meet_feed_cursor_one", "meet_feed_cursor", type_="check")
    op.drop_column("meet_feed_cursor", "id")
    op.create_primary_key("meet_feed_cursor_pkey", "meet_feed_cursor", ["connection"])


def downgrade() -> None:
    bind = op.get_bind()
    others = bind.execute(
        sa.text(
            "SELECT count(*) FROM practice_meetings "
            "WHERE connection IS DISTINCT FROM 'meet' "
            "OR connector IS DISTINCT FROM 'meet'"
        )
    ).scalar_one()
    if others:
        raise RuntimeError(
            f"{others} meeting(s) of other services or without one: the schema "
            "before be422b1b2c3d has no place for them"
        )
    op.create_table(
        "meet_meetings",
        _id(),
        _practice(),
        sa.Column("generation", sa.Integer(), nullable=False),
        sa.Column("meet_meeting_id", sa.String(128), nullable=True),
        sa.Column(
            "status",
            sa.String(20),
            server_default="pending_creation",
            nullable=False,
        ),
        _count("retry_count"),
        sa.Column("last_sync_error", sa.Text(), nullable=True),
        _count("patch_seq"),
        _count("patched_seq"),
        _flag("close_pending"),
        _count("close_attempts"),
        _moment("closed_at"),
        sa.Column("closed_by", sa.String(32), nullable=True),
        _moment("attendance_decided_at"),
        *_stamps(),
        _moment("close_after"),
        sa.UniqueConstraint(
            "practice_id", "generation", name="uq_meet_meetings_generation"
        ),
        sa.CheckConstraint("generation >= 1", name="ck_meet_meetings_generation"),
        sa.CheckConstraint(
            "status IN ('pending_creation', 'active', 'create_failed', "
            "'cancelled', 'replaced', 'fell_back', 'moved', 'transferred')",
            name="ck_meet_meetings_status",
        ),
        sa.CheckConstraint(
            "(status = 'active') = (meet_meeting_id IS NOT NULL) "
            "OR status IN ('replaced', 'moved', 'transferred')",
            name="ck_meet_meetings_active_id",
        ),
        sa.CheckConstraint(
            "patched_seq <= patch_seq", name="ck_meet_meetings_patch_seq"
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
    op.execute(
        """
        INSERT INTO meet_meetings (
            id, practice_id, generation, meet_meeting_id, status, retry_count,
            last_sync_error, patch_seq, patched_seq, close_pending,
            close_attempts, close_after, closed_at, closed_by,
            attendance_decided_at, created_at, updated_at)
        SELECT id, practice_id, generation, external_id, status, retry_count,
            last_sync_error, patch_seq, patched_seq, close_pending,
            close_attempts, close_after, closed_at, closed_by,
            attendance_decided_at, created_at, updated_at
        FROM practice_meetings
        """
    )
    # Events and a bookmark of a connection with no meetings left.
    op.execute("DELETE FROM meet_events WHERE connection <> 'meet'")
    op.execute("DELETE FROM meet_feed_cursor WHERE connection <> 'meet'")
    op.drop_constraint("meet_events_pkey", "meet_events", type_="primary")
    op.drop_index("ix_meet_events_meeting", table_name="meet_events")
    op.drop_column("meet_events", "connection")
    op.create_primary_key("meet_events_pkey", "meet_events", ["event_id"])
    op.create_index("ix_meet_events_meeting_id", "meet_events", ["meeting_id"])
    op.drop_constraint("meet_feed_cursor_pkey", "meet_feed_cursor", type_="primary")
    op.drop_column("meet_feed_cursor", "connection")
    op.add_column(
        "meet_feed_cursor",
        sa.Column("id", sa.SmallInteger(), server_default="1", nullable=False),
    )
    op.alter_column("meet_feed_cursor", "id", server_default=None)
    op.create_primary_key("meet_feed_cursor_pkey", "meet_feed_cursor", ["id"])
    op.create_check_constraint("ck_meet_feed_cursor_one", "meet_feed_cursor", "id = 1")
    op.drop_table("meeting_guest_names")
    op.drop_table("meeting_presence")
    op.drop_table("meeting_participants")
    op.drop_table("practice_meetings")
