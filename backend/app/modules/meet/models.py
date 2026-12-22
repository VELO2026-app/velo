# =============================================================================
# VELO Backend -- meetings through the instance's meet (BE-308, BE-400,
# BE-401)
# =============================================================================
#
# Three tables, contract MEET API v1 (1.4):
#
#   meet_meetings   -- ONE ROW PER MEETING OF MEET, not per practice: a
#                      practice's meeting gone from meet (404 on entry: a
#                      restore of meet's database, compromise Р13) is made
#                      again under the next generation, and the events of the
#                      old one may still be on their way in the feed -- they
#                      are attributed to the practice through the old row.
#                      The practice's CURRENT meeting is its row with the
#                      highest generation; every writer of the meeting's life
#                      (create, PATCH, close, recreate) writes that row
#                      alone. `closed` from the feed is written into the row
#                      of its own meeting_id.
#   meet_events     -- the feed as it came: one row per event_id (opaque
#                      text, compared for equality only -- meet's letter №12),
#                      a repeat dropped by the key. Kinds velo does not know
#                      are kept and skipped (contract §8).
#   meet_feed_cursor -- one row: the bookmark of the feed, written in the
#                      same transaction as the page it came with.
#
# A practice's meeting is born at one point
# (practices/meeting_platform.py create_meeting_for_practice), on the first
# platform of the instance's list that is on (BE-372). Later it may be
# HANDED TO ZOOM -- the current row of meet then says how, and the
# practice's platform is Zoom from that moment (meeting_platform.py):
#   fell_back   -- meet was down at the creation, Zoom took the meeting
#                  (plan decision 73; the creation's round, lifecycle
#                  worker);
#   moved       -- the session's psychologist moved it to Zoom (BE-407);
#   transferred -- an admin moved the start of the list, "new and
#                  scheduled" (BE-372).
# A practice handed to Zoom by an admin comes back to meet the same way:
# under the next generation, a new row waiting for its creation.
#
#   meeting_transfers -- the admin's moves still to be made: one row per
#                        practice, the platform it goes to (BE-372). The
#                        lifecycle worker makes them, no HTTP in the
#                        admin's transaction.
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
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    false,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.mixins import TimestampMixin, UUIDMixin


class MeetMeetingStatus(enum.StrEnum):
    """Our view of one meeting of meet.

    pending_creation -- born at publication (or as a series child), not yet
                        created: the lifecycle worker creates it after the
                        commit, never inside the practice's transaction.
    active           -- created; meet_meeting_id is meet's id.
    create_failed    -- an attempt failed; retry_count and last_sync_error
                        say why. The worker tries again up to its cap.
    cancelled        -- the practice was cancelled before the meeting was
                        created: nothing is created for it.
    replaced         -- the meeting is not the practice's any more: meet
                        lost it (404) or refused its creation key with other
                        parameters (409 creation_key_reused), and the next
                        generation took its place. Kept for the feed.
    fell_back        -- meet was down at the creation and the meeting is
                        Zoom's (module header); meet_meeting_id is NULL.
    moved            -- the psychologist moved the session to Zoom; a
                        meeting of meet already made is closed after
                        close_after.
    transferred      -- an admin moved it to Zoom; a meeting of meet already
                        made is closed at once.
    """

    PENDING_CREATION = "pending_creation"
    ACTIVE = "active"
    CREATE_FAILED = "create_failed"
    CANCELLED = "cancelled"
    REPLACED = "replaced"
    FELL_BACK = "fell_back"
    MOVED = "moved"
    TRANSFERRED = "transferred"


# The statuses of a current row whose practice is on Zoom now.
HANDED_TO_ZOOM = (
    MeetMeetingStatus.FELL_BACK.value,
    MeetMeetingStatus.MOVED.value,
    MeetMeetingStatus.TRANSFERRED.value,
)
# Of them, the ones the frontend shows as "the session went to Zoom in place
# of meet" (meeting_fallback, FE-448): an admin's move is not a fallback.
FALLBACK_STATUSES = (
    MeetMeetingStatus.FELL_BACK.value,
    MeetMeetingStatus.MOVED.value,
)


class MeetMeeting(UUIDMixin, TimestampMixin, Base):
    """One meeting of meet, of one practice, of one generation."""

    __tablename__ = "meet_meetings"

    practice_id: Mapped[UUID] = mapped_column(
        ForeignKey("practices.id", ondelete="CASCADE"),
        index=True,
    )
    # 1 for the practice's first meeting, +1 for every one made in its
    # place. Part of the creation key (practice id + generation), so a
    # retry of one generation is meet's 200 with the same meeting.
    generation: Mapped[int] = mapped_column(Integer, default=1)
    # meet's id of the meeting; NULL until it is created.
    meet_meeting_id: Mapped[str | None] = mapped_column(String(128), default=None)
    status: Mapped[str] = mapped_column(
        String(20),
        default=MeetMeetingStatus.PENDING_CREATION.value,
        server_default=MeetMeetingStatus.PENDING_CREATION.value,
    )
    # Creation attempts, capped at settings.meet_meeting_create_max_retries.
    retry_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    last_sync_error: Mapped[str | None] = mapped_column(Text, default=None)
    # The meeting must follow the practice (start, duration, places): every
    # change bumps patch_seq inside the practice's own transaction, no HTTP
    # there; the worker sends one PATCH with the practice's values as it
    # reads them and then raises patched_seq to the patch_seq it read -- by
    # comparison, so a change made during the call is not lost: it is still
    # ahead and goes out on the next cycle.
    patch_seq: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    patched_seq: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    # The practice was cancelled with the meeting created: the worker closes
    # it after the commit (404 on close: nothing to do).
    close_pending: Mapped[bool] = mapped_column(
        Boolean,
        default=False,
        server_default=false(),
    )
    close_attempts: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    # `closed` from the feed: when and by whom (host | term | consumer).
    closed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        default=None,
    )
    closed_by: Mapped[str | None] = mapped_column(String(32), default=None)
    # When the bookings of the practice were decided, by the feed or by the
    # fallback (meet/attendance_service.py) -- on the current row.
    attendance_decided_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        default=None,
    )
    # A handover to Zoom of this row is under way until then (BE-372,
    # BE-407): whoever set it calls Zoom with no lock held and writes the
    # outcome only while it is still his (practices/meeting_handover.py).
    # Zoom has no idempotency key: two handovers at once would be two
    # meetings of Zoom. A mark past its time is nobody's.
    zoom_handover_until: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        default=None,
    )
    # A moved row's meeting of meet is closed not before this (BE-407: the
    # link to Zoom first, then the people leave, then the close).
    close_after: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        default=None,
    )

    __table_args__ = (
        UniqueConstraint(
            "practice_id", "generation", name="uq_meet_meetings_generation"
        ),
        Index(
            "uq_meet_meetings_meet_id",
            "meet_meeting_id",
            unique=True,
            postgresql_where=text("meet_meeting_id IS NOT NULL"),
        ),
        CheckConstraint("generation >= 1", name="ck_meet_meetings_generation"),
        CheckConstraint(
            "status IN ('pending_creation', 'active', 'create_failed', "
            "'cancelled', 'replaced', 'fell_back', 'moved', 'transferred')",
            name="ck_meet_meetings_status",
        ),
        CheckConstraint(
            "(status = 'active') = (meet_meeting_id IS NOT NULL) "
            "OR status IN ('replaced', 'moved', 'transferred')",
            name="ck_meet_meetings_active_id",
        ),
        CheckConstraint("patched_seq <= patch_seq", name="ck_meet_meetings_patch_seq"),
    )


class MeetEvent(Base):
    """One event of meet's feed, as it came (contract §5)."""

    __tablename__ = "meet_events"

    event_id: Mapped[str] = mapped_column(Text, primary_key=True)
    kind: Mapped[str] = mapped_column(Text)
    meeting_id: Mapped[str | None] = mapped_column(Text, default=None, index=True)
    room_id: Mapped[str | None] = mapped_column(Text, default=None)
    participant_id: Mapped[str | None] = mapped_column(Text, default=None)
    at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    closed_by: Mapped[str | None] = mapped_column(Text, default=None)
    received_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )


class MeetFeedCursor(Base):
    """The feed's bookmark: one row, id 1."""

    __tablename__ = "meet_feed_cursor"

    id: Mapped[int] = mapped_column(SmallInteger, primary_key=True, default=1)
    cursor: Mapped[str | None] = mapped_column(Text, default=None)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
    )

    __table_args__ = (CheckConstraint("id = 1", name="ck_meet_feed_cursor_one"),)


class MeetingTransfer(Base):
    """One practice an admin's move of the list's start sends to the other
    platform (BE-372): made by the lifecycle worker, then deleted."""

    __tablename__ = "meeting_transfers"

    practice_id: Mapped[UUID] = mapped_column(
        ForeignKey("practices.id", ondelete="CASCADE"),
        primary_key=True,
    )
    # 'meet' | 'zoom'. A second move before the worker came writes over it.
    target: Mapped[str] = mapped_column(String(8))
    requested_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )
    # Failed handovers to Zoom, capped at
    # settings.zoom_meeting_create_max_retries: then the row is dropped and
    # the practice stays where it is.
    attempts: Mapped[int] = mapped_column(Integer, default=0, server_default="0")

    __table_args__ = (
        CheckConstraint(
            "target IN ('meet', 'zoom')", name="ck_meeting_transfers_target"
        ),
    )
