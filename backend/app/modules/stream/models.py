# =============================================================================
# VELO Backend -- the meetings of practices, whatever service holds them
# (BE-422)
# =============================================================================
#
#   practice_meetings    -- ONE ROW PER MEETING, not per practice. The
#                           practice's CURRENT meeting is its row of the
#                           highest generation. A meeting taken away from its
#                           service (moved, lost by it, or its place gone
#                           with a new time) leaves its row behind, and the
#                           next generation takes its place: what the old
#                           service still tells is told of its own row.
#   meeting_participants -- a person registered with the service for one
#                           meeting, for a connector that registers people.
#   meeting_presence     -- the rows of a service's report as they came.
#   meeting_guest_names  -- the names shown to guests, unique in a practice.
#
# The core reads and writes the row's life; connector_data and the words in
# last_sync_error are the connector's alone.
# =============================================================================

import enum
from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    false,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.mixins import JSONBMixin, TimestampMixin, UUIDMixin


class MeetingStatus(enum.StrEnum):
    """The life of one meeting.

    pending_creation -- waits for the worker: for its place while
                        `connection` is NULL, then for its creation there.
    active           -- made; external_id is the service's id.
    create_failed    -- an attempt failed; the worker tries up to its cap.
    no_place         -- no connected service had a place at the practice's
                        time; waits for the master to ask again.
    cancelled        -- the practice was cancelled before it was made.
    replaced         -- not the practice's any more, on the same terms: the
                        service lost it, or its place went with a new time.
    moved            -- the practice went to the next service.
    """

    PENDING_CREATION = "pending_creation"
    ACTIVE = "active"
    CREATE_FAILED = "create_failed"
    NO_PLACE = "no_place"
    CANCELLED = "cancelled"
    REPLACED = "replaced"
    MOVED = "moved"


# The statuses in which a row with a connection holds a place there.
HOLDS_PLACE = (
    MeetingStatus.PENDING_CREATION.value,
    MeetingStatus.ACTIVE.value,
    MeetingStatus.CREATE_FAILED.value,
)


class PracticeMeeting(JSONBMixin, UUIDMixin, TimestampMixin, Base):
    """One meeting of one practice, of one generation."""

    __tablename__ = "practice_meetings"

    practice_id: Mapped[UUID] = mapped_column(
        ForeignKey("practices.id", ondelete="CASCADE")
    )
    generation: Mapped[int] = mapped_column(Integer, default=1)
    # The connection's name in the passport and its connector; both NULL
    # until a place is taken. Written by places.py alone.
    connection: Mapped[str | None] = mapped_column(String(64), default=None, index=True)
    connector: Mapped[str | None] = mapped_column(String(32), default=None)
    external_id: Mapped[str | None] = mapped_column(String(128), default=None)
    status: Mapped[str] = mapped_column(
        String(20),
        default=MeetingStatus.PENDING_CREATION.value,
        server_default=MeetingStatus.PENDING_CREATION.value,
    )
    # The meeting is on a later service than the first the practice had: the
    # first was down at the creation, or the master moved it.
    fallback: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false()
    )
    retry_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    last_sync_error: Mapped[str | None] = mapped_column(Text, default=None)
    # The meeting follows the practice: a change bumps patch_seq in the
    # change's own transaction; the worker raises patched_seq to the value it
    # read, so a change made during its call stays ahead.
    patch_seq: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    patched_seq: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    close_pending: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false()
    )
    close_attempts: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    close_after: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    closed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    closed_by: Mapped[str | None] = mapped_column(String(32), default=None)
    # The service gave its report of who was there.
    report_ready_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    attendance_decided_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    # A worker calls the service about this meeting until then: a service may
    # have no key against a repeat, and two calls at once would make two
    # meetings. A mark past its time is nobody's.
    work_until: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    # A move under way: the connection it goes to, whose place it holds, and
    # until when the mark is somebody's (places.py).
    move_to: Mapped[str | None] = mapped_column(String(64), default=None)
    move_until: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    connector_data: Mapped[dict] = mapped_column(
        JSONB, default=dict, server_default=text("'{}'::jsonb")
    )

    __table_args__ = (
        UniqueConstraint(
            "practice_id", "generation", name="uq_practice_meetings_generation"
        ),
        Index(
            "uq_practice_meetings_external_id",
            "connection",
            "external_id",
            unique=True,
            postgresql_where=text("external_id IS NOT NULL"),
        ),
        CheckConstraint("generation >= 1", name="ck_practice_meetings_generation"),
        CheckConstraint(
            "status IN ('pending_creation', 'active', 'create_failed', "
            "'no_place', 'cancelled', 'replaced', 'moved')",
            name="ck_practice_meetings_status",
        ),
        CheckConstraint(
            "status <> 'active' OR external_id IS NOT NULL",
            name="ck_practice_meetings_active_id",
        ),
        CheckConstraint(
            "(connection IS NULL) = (connector IS NULL)",
            name="ck_practice_meetings_connection",
        ),
        CheckConstraint(
            "external_id IS NULL OR connection IS NOT NULL",
            name="ck_practice_meetings_external_id",
        ),
        CheckConstraint(
            "patched_seq <= patch_seq", name="ck_practice_meetings_patch_seq"
        ),
        CheckConstraint(
            "(move_to IS NULL) = (move_until IS NULL)",
            name="ck_practice_meetings_move",
        ),
    )


class ParticipantRole(enum.StrEnum):
    """Who a registered person is in the meeting."""

    STUDENT = "student"
    HOST = "host"


class ParticipantStatus(enum.StrEnum):
    """Our view of one registration with the service."""

    PENDING = "pending"
    REGISTERED = "registered"
    CREATE_FAILED = "create_failed"
    CANCELLED = "cancelled"


class MeetingParticipant(UUIDMixin, TimestampMixin, Base):
    """One person registered with the service for one meeting. The master is
    one too, as the host: the service's report does not say who he is."""

    __tablename__ = "meeting_participants"

    meeting_id: Mapped[UUID] = mapped_column(
        ForeignKey("practice_meetings.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    booking_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("bookings.id", ondelete="SET NULL"), index=True, default=None
    )
    role: Mapped[str] = mapped_column(
        String(10),
        default=ParticipantRole.STUDENT.value,
        server_default=ParticipantRole.STUDENT.value,
    )
    external_id: Mapped[str | None] = mapped_column(String(64), default=None)
    # The address the service was given, frozen: the report is matched by it.
    contact_email: Mapped[str] = mapped_column(String(255))
    entry_url: Mapped[str | None] = mapped_column(Text, default=None)
    status: Mapped[str] = mapped_column(
        String(20),
        default=ParticipantStatus.PENDING.value,
        server_default=ParticipantStatus.PENDING.value,
    )
    retry_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    last_sync_error: Mapped[str | None] = mapped_column(Text, default=None)
    cancel_pending: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false()
    )
    cancel_attempts: Mapped[int] = mapped_column(Integer, default=0, server_default="0")

    __table_args__ = (
        Index(
            "uq_meeting_participants_user_active",
            "meeting_id",
            "user_id",
            unique=True,
            postgresql_where=text("status != 'cancelled'"),
        ),
        CheckConstraint(
            "role IN ('student', 'host')", name="ck_meeting_participants_role"
        ),
        CheckConstraint(
            "status IN ('pending', 'registered', 'create_failed', 'cancelled')",
            name="ck_meeting_participants_status",
        ),
    )


class MeetingPresence(JSONBMixin, UUIDMixin, Base):
    """One row of a service's report. Never changed after its insert;
    participant_id NULL -- nobody of ours was recognized in it."""

    __tablename__ = "meeting_presence"

    meeting_id: Mapped[UUID] = mapped_column(
        ForeignKey("practice_meetings.id", ondelete="CASCADE"), index=True
    )
    participant_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("meeting_participants.id", ondelete="SET NULL"),
        index=True,
        default=None,
    )
    match_method: Mapped[str | None] = mapped_column(String(20), default=None)
    external_participant_id: Mapped[str | None] = mapped_column(
        String(64), default=None
    )
    # The address the service saw him under, for the admin's reconciliation.
    contact_email: Mapped[str | None] = mapped_column(Text, default=None)
    joined_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    left_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    duration_seconds: Mapped[int | None] = mapped_column(Integer, default=None)
    raw_row: Mapped[dict] = mapped_column(
        JSONB, default=dict, server_default=text("'{}'::jsonb")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class MeetingGuestName(UUIDMixin, TimestampMixin, Base):
    """One generated name shown to one guest of one practice: a row means
    "taken here". external_id and entry_url -- when he came in under it."""

    __tablename__ = "meeting_guest_names"

    practice_id: Mapped[UUID] = mapped_column(
        ForeignKey("practices.id", ondelete="CASCADE")
    )
    display_name: Mapped[str] = mapped_column(String(64))
    external_id: Mapped[str | None] = mapped_column(String(64), default=None)
    entry_url: Mapped[str | None] = mapped_column(Text, default=None)

    __table_args__ = (
        CheckConstraint(
            "display_name ~ '[^[:space:]]'",
            name="ck_meeting_guest_names_not_blank",
        ),
        Index(
            "uq_meeting_guest_names_practice_name",
            "practice_id",
            "display_name",
            unique=True,
        ),
    )
