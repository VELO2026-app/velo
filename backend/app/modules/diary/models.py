# =============================================================================
# VELO Backend -- Diary Models (Phase 8.1-8.3, + Diary redesign iteration)
# =============================================================================
#
# Checkin:    user's mood before a practice session.
# Feedback:   user's rating after a completed practice.
# Reflection: what a user shares after a practice he missed (no_show).
# DiaryEntry: personal journal entry, optionally linked to a practice.
# DiaryEvent: append-only timeline journal -- the unified feed backbone.
#
# CHECKIN LIFECYCLE:
#   Window opens: scheduled_at - checkin_window_hours (instance settings).
#   Window closes: scheduled_at.
#   Condition: booking.status == confirmed.
#   Insert-once: one checkin per booking, immutable. Resubmission rejected.
#
# FEEDBACK LIFECYCLE:
#   Window opens: practice.status == completed.
#   Window closes: scheduled_at + duration_minutes + feedback_window_hours.
#   Condition: booking.status == attended.
#   Insert-once: one feedback per (practice, user), immutable. Resubmission
#   rejected.
#
# REFLECTION LIFECYCLE (BE-108):
#   No time window.
#   Condition: booking.status == no_show at the moment of submission.
#   Insert-once: one reflection per (practice, user), immutable. The comment
#   may be empty (stored NULL). Resubmission rejected.
#
# DIARY ENTRY:
#   No time window. User can create/edit/delete anytime.
#   Optional link to practice (validated: practice exists + user has booking).
#   entry_type: note (free-form) or dream ("Сонник"). dream input is wired
#     on the backend now; the UI composer creates note only for this
#     iteration (front sub-flow #3 will enable dream input later).
#   practice_phase: before/after -- temporal marker relative to the linked
#     practice (the "Перед практикой:" / "После практики:" caption). Only
#     meaningful when practice_id is set.
#   SOFT DELETE: DELETE sets is_deleted=True (hide), not a physical delete.
#     Personal data stays recoverable and future relations can still point
#     at the matching DiaryEvent (which is hidden in parallel, never dropped).
#
# DIARY EVENT (Diary redesign iteration):
#   A denormalized, append-only timeline record. Every user-visible activity
#   projects exactly one row here at creation time. Source tables (Booking,
#   Practice, Checkin, Feedback, DiaryEntry) remain the source of truth; this
#   table is a read-optimized index that powers GET /diary/feed in a single
#   query (order by occurred_at, filter by kind/date, ilike on text_search).
#
#   APPEND-ONLY vs UPSERT (decided with product):
#     - Per-fact kinds (booking_confirmed, booking_cancelled_by_user,
#       practice_rescheduled, practice_cancelled_by_master, practice_outcome)
#       are immutable facts: each occurrence is its own row. A booking that is
#       made then cancelled leaves TWO rows -- honest chronology.
#     - Per-object kinds map 1:1 to a source object:
#       * checkin / feedback are append-once -- the source is immutable
#         (resubmission rejected), so the event is created once and never
#         refreshed.
#       * note / dream map to an editable source. On edit we UPDATE the
#         existing event (refresh snapshot + text_search) instead of
#         appending -- the feed card shows the current state.
#       On soft-delete (note/dream) we set is_deleted=True.
#
#   snapshot (JSONB): a point-in-time copy of the fields needed to render the
#     feed card WITHOUT joins (practice title, master name, scheduled_at as it
#     was at the time, mood/rating, content preview). Mutate ONLY via
#     set_jsonb("snapshot", deepcopy(...)) -- JSONBMixin contract.
#   source_type / source_id: pointer back to the originating row so the card
#     can deep-link ("провалиться" into the practice / future replay archive).
#   text_search: denormalized lowercase text for ilike search (ORM only, no
#     pg_trgm/tsvector -- alpha data volumes do not need them).
#
#   RELATIONS SOCKET (future, NOT created this iteration):
#     DiaryRelation / DiaryRelationItem will reference DiaryEvent.id via a
#     plain FK -- a single id-space, zero polymorphism. The append-only
#     journal is the substrate the future LLM relation finder reads from.
#
# CHECK CONSTRAINTS (WARNING-9 fix + 11.3 fix + redesign):
#   DB-level validation for mood, rating, check_type, entry_type,
#   practice_phase, and event kind columns.
#   Defense-in-depth: Pydantic validates at API level, CheckConstraint
#   validates at DB level for non-API write paths (seed.py, tests).
#
# SESSION RULES:
#   No session.commit() in service (P-01). Router manages transaction.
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
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.comms import IDEMPOTENCY_KEY_MAX
from app.core.database import Base
from app.core.mixins import JSONBMixin, TimestampMixin, UUIDMixin


class ScoreZone(enum.StrEnum):
    """The five zones of a 1..10 mood / rating score (BE-77).

    Not stored -- Checkin.mood and Feedback.rating keep the raw score; the
    zone is derived on read by diary.insights_service.score_zone, which
    owns the boundaries. A StrEnum rather than a Literal so the OpenAPI
    document carries ONE named component the frontend's moodScale.ts keys
    are type-checked against. Member order is the scale order, low to high.
    """

    BAD = "bad"
    LOW = "low"
    NEUTRAL = "neutral"
    GOOD = "good"
    FIRE = "fire"


class CheckType(enum.StrEnum):
    """Check-in timing relative to practice.

    PRE:  before practice (MVP).
    POST: after practice (future rose socket).
    """

    PRE = "pre"
    POST = "post"


class DiaryEntryType(enum.StrEnum):
    """Type of a personal diary entry.

    NOTE:  free-form journal note (Дневник). The ONLY type the ledger
           composer creates this iteration.
    DREAM: dream journal entry (Сонник). Wired on the backend now (model,
           constraint, schema, event kind, filter chip) but not creatable
           from the UI composer yet -- front sub-flow #3 enables the input.
    """

    NOTE = "note"
    DREAM = "dream"


class DiaryEntrySource(enum.StrEnum):
    """Where a diary entry was written (BE-140, tz-mcp §5).

    APP: the VELO app.
    MCP: the student's AI client through /mcp (save_to_diary).
    """

    APP = "app"
    MCP = "mcp"


class PracticePhase(enum.StrEnum):
    """Temporal phase of a diary entry relative to its linked practice.

    BEFORE: written before the practice ("Перед практикой: ...").
    AFTER:  written after the practice ("После практики: ...").
    Only meaningful when DiaryEntry.practice_id is set; NULL otherwise.
    """

    BEFORE = "before"
    AFTER = "after"


class DiaryEventKind(enum.StrEnum):
    """Kind of a timeline event in the unified diary feed.

    Per-fact (append-only, one row per occurrence):
      BOOKING_CONFIRMED          -- user booked a practice.
      BOOKING_CANCELLED_BY_USER  -- user cancelled their own booking.
      PRACTICE_RESCHEDULED       -- master moved the practice time.
      PRACTICE_CANCELLED_BY_MASTER -- master cancelled the practice.
      PRACTICE_OUTCOME           -- practice finalized (attended / no_show).

    Per-object, one row per source object:
      CHECKIN   -- mood check-in. Append-once: the source is immutable
                   (resubmission rejected), so this event is never refreshed.
      FEEDBACK  -- post-practice feedback. Append-once, same as CHECKIN.
      NOTE      -- free-form diary entry. Refreshed on edit (source editable).
      DREAM     -- dream diary entry. Refreshed on edit (source editable).
      THREAD_STARTED -- a conversation with a master began. Per-object
                   (one row per thread), written by the chat proxy from the
                   `created` flag comms returns on create-or-get. Never
                   refreshed: a conversation starts once.
      EXTERNAL_ACTIVITY -- something the person did OUTSIDE velo and entered
                   by hand (BE-27). Append-once: editing and deleting an
                   external activity are out of scope, so the source is
                   immutable in practice and the event is never refreshed.
    """

    BOOKING_CONFIRMED = "booking_confirmed"
    BOOKING_CANCELLED_BY_USER = "booking_cancelled_by_user"
    PRACTICE_RESCHEDULED = "practice_rescheduled"
    PRACTICE_CANCELLED_BY_MASTER = "practice_cancelled_by_master"
    PRACTICE_OUTCOME = "practice_outcome"
    CHECKIN = "checkin"
    FEEDBACK = "feedback"
    NOTE = "note"
    DREAM = "dream"
    THREAD_STARTED = "thread_started"
    # BE-27. A NEW KIND, where BE-21 deliberately refused one -- and the
    # difference is the event, not the appetite. BE-21 was adding a DETAIL
    # (who cancelled) to practice_cancelled_by_master, an event that already
    # existed and already rendered correctly, so a kind would have bought a
    # migration, two config lists and five frontend files for a nuance. Here
    # there is no event to attach to: nothing in the diary today comes from
    # outside velo, and no existing kind describes it without lying about
    # where it happened. See upsert_practice_cancelled_events in
    # projections.py for the BE-21 side of this pair.
    EXTERNAL_ACTIVITY = "external_activity"


class DiaryEventSourceType(enum.StrEnum):
    """Originating table for a DiaryEvent's source_id pointer."""

    BOOKING = "booking"
    PRACTICE = "practice"
    CHECKIN = "checkin"
    FEEDBACK = "feedback"
    DIARY_ENTRY = "diary_entry"
    # The source row lives in comms, not here: source_id is the comms
    # thread id. velo keeps its own pointer to it (chats.ChatThread) --
    # this column stays the diary's uniform "what produced me" axis.
    THREAD = "thread"
    # BE-27: the external_activity table. Its own value rather than a reuse
    # of DIARY_ENTRY -- source_id has to point at the row it came from, and
    # a pointer that lands in the wrong table is worse than no pointer.
    EXTERNAL_ACTIVITY = "external_activity"


# ===================================================================
# Checkin (Phase 8.1)
# ===================================================================


class Checkin(UUIDMixin, TimestampMixin, Base):
    """User's mood check-in linked to a booking.

    One pre-check-in per booking. Immutable once submitted: created only
    within the window (scheduled_at - checkin_window_hours .. scheduled_at).
    A resubmission is rejected (409) -- the recorded data point never changes.
    """

    __tablename__ = "checkins"

    # -- References --
    practice_id: Mapped[UUID] = mapped_column(
        ForeignKey("practices.id", ondelete="CASCADE"),
        index=True,
    )
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
    )
    booking_id: Mapped[UUID] = mapped_column(
        ForeignKey("bookings.id", ondelete="CASCADE"),
        index=True,
    )

    # -- Check-in data --
    # mood is a 1..10 score (slider). The zone shown in the UI is derived
    # on read (ScoreZone, boundaries in diary.insights_service.score_zone).
    # Range enforced by ck_checkin_mood below.
    mood: Mapped[int] = mapped_column(
        Integer, nullable=False,
    )
    comment: Mapped[str | None] = mapped_column(
        Text, default=None,
    )

    # -- Type (pre/post rose socket) --
    check_type: Mapped[str] = mapped_column(
        String(10),
        default=CheckType.PRE.value,
        server_default=CheckType.PRE.value,
    )

    __table_args__ = (
        UniqueConstraint(
            "booking_id",
            "check_type",
            name="uq_checkin_booking_type",
        ),
        CheckConstraint(
            "mood BETWEEN 1 AND 10",
            name="ck_checkin_mood",
        ),
        # 11.3 fix: check_type had no DB-level constraint. Non-API write
        # paths could insert arbitrary strings without detection.
        CheckConstraint(
            "check_type IN ('pre', 'post')",
            name="ck_checkin_check_type",
        ),
    )

    def __repr__(self) -> str:
        return (
            f"<Checkin id={self.id} booking={self.booking_id} "
            f"mood={self.mood} type={self.check_type}>"
        )


# ===================================================================
# Feedback (Phase 8.2)
# ===================================================================


class Feedback(UUIDMixin, TimestampMixin, Base):
    """User's feedback after a completed practice.

    One feedback per user per practice. Immutable once submitted: created
    only within the window (practice end .. practice end +
    feedback_window_hours). A resubmission is rejected (409).
    """

    __tablename__ = "feedbacks"

    # -- References --
    practice_id: Mapped[UUID] = mapped_column(
        ForeignKey("practices.id", ondelete="CASCADE"),
        index=True,
    )
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
    )
    booking_id: Mapped[UUID] = mapped_column(
        ForeignKey("bookings.id", ondelete="CASCADE"),
        index=True,
    )

    # -- Feedback data --
    # rating is a 1..10 score (slider). The zone shown in the UI is derived
    # on read (ScoreZone, boundaries in diary.insights_service.score_zone).
    # Range enforced by ck_feedback_rating below.
    rating: Mapped[int] = mapped_column(
        Integer, nullable=False,
    )
    comment: Mapped[str | None] = mapped_column(
        Text, default=None,
    )

    __table_args__ = (
        UniqueConstraint(
            "practice_id",
            "user_id",
            name="uq_feedback_practice_user",
        ),
        CheckConstraint(
            "rating BETWEEN 1 AND 10",
            name="ck_feedback_rating",
        ),
    )

    def __repr__(self) -> str:
        return (
            f"<Feedback id={self.id} practice={self.practice_id} "
            f"user={self.user_id} rating={self.rating}>"
        )


# ===================================================================
# Reflection (BE-108)
# ===================================================================


class Reflection(UUIDMixin, TimestampMixin, Base):
    """What a user shares after a practice he missed (booking no_show).

    One reflection per user per practice, immutable, no time window. The
    comment may be empty: a user who does not want to answer still submits,
    and the row is the record that he was asked and answered (owner ruling).
    Visible to the user alone -- no master, curator or analytics reader.

    The comment's length is validated in the schema, as for Feedback.
    """

    __tablename__ = "reflections"

    # -- References --
    # Declared practice -> user -> booking, the order the migration creates
    # them in. The writer does not rely on it for its lock order: it takes
    # the practice row first itself (diary/service.py::create_reflection).
    practice_id: Mapped[UUID] = mapped_column(
        ForeignKey("practices.id", ondelete="CASCADE"),
        index=True,
    )
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
    )
    booking_id: Mapped[UUID] = mapped_column(
        ForeignKey("bookings.id", ondelete="CASCADE"),
        index=True,
    )

    comment: Mapped[str | None] = mapped_column(
        Text, default=None,
    )

    __table_args__ = (
        UniqueConstraint(
            "practice_id",
            "user_id",
            name="uq_reflection_practice_user",
        ),
    )

    def __repr__(self) -> str:
        return (
            f"<Reflection id={self.id} practice={self.practice_id} "
            f"user={self.user_id}>"
        )


# ===================================================================
# DiaryEntry (Phase 8.3, + redesign: entry_type / practice_phase / soft delete)
# ===================================================================


class DiaryEntry(UUIDMixin, TimestampMixin, Base):
    """Personal journal entry, optionally linked to a practice.

    No time window restrictions. User can create, edit, and (soft) delete
    entries at any time. Soft delete (is_deleted=True) hides the entry and
    its matching DiaryEvent from the feed without dropping rows.
    """

    __tablename__ = "diary_entries"

    # -- Owner --
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
    )

    # -- Optional practice link --
    practice_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("practices.id", ondelete="SET NULL"),
        index=True,
        default=None,
    )

    # -- Type (note / dream) --
    # Redesign: note is the default and only composer-created type for now;
    # dream is wired on the backend ahead of the UI input (sub-flow #3).
    entry_type: Mapped[str] = mapped_column(
        String(10),
        default=DiaryEntryType.NOTE.value,
        server_default=DiaryEntryType.NOTE.value,
    )

    # -- Temporal phase relative to the linked practice --
    # NULL unless the entry is tied to a practice and we know before/after.
    practice_phase: Mapped[str | None] = mapped_column(
        String(10), default=None,
    )

    # -- Content --
    title: Mapped[str | None] = mapped_column(
        String(200), default=None,
    )
    content: Mapped[str] = mapped_column(
        Text, nullable=False,
    )
    # mood is an optional 1..10 score (same scale as Checkin/Feedback).
    # Not yet entered from the composer UI; range enforced when present.
    mood: Mapped[int | None] = mapped_column(
        Integer, default=None,
    )

    # -- Soft delete (redesign) --
    # DELETE hides the entry instead of removing it. The parallel DiaryEvent
    # is hidden too (never dropped) so future relations keep a stable target.
    is_deleted: Mapped[bool] = mapped_column(
        Boolean,
        default=False,
        server_default="false",
        index=True,
    )

    # -- Where it was written (BE-140) --
    # app: the VELO app (every entry before BE-140 too -- the migration
    # backfilled the feed snapshots to say so); mcp: the student's AI client
    # through /mcp. The API returns it (DiaryEntryResponse, the feed
    # snapshot); the app does not show it yet (owner ruling).
    created_via: Mapped[str] = mapped_column(
        String(10),
        default=DiaryEntrySource.APP.value,
        server_default=DiaryEntrySource.APP.value,
    )
    # -- Client retry key (BE-140, save_to_diary; BE-243, POST /diary) --
    # NULL: no key, every call is a new entry. A value: the same student
    # with the same key gets the SAME entry back -- unique per student in
    # the schema (uq_diary_entries_user_request, partial: NULLs excluded,
    # and NULL is distinct from NULL anyway). The empty string is refused
    # before it gets here: inside the index it would be a value, not "no
    # key" (BE-140 gate R2).
    # TWO WRITERS, TWO ALPHABETS (BE-243): /mcp stores the AI client's
    # request_id as it came, [A-Za-z0-9._:-] (mcp/server.py RequestId); the
    # app's POST /diary stores "app/" and the sha256 of its Idempotency-Key
    # (diary/service.py app_request_id). "/" is outside the first alphabet,
    # so no value of one is a value of the other.
    request_id: Mapped[str | None] = mapped_column(
        String(128), default=None,
    )

    __table_args__ = (
        CheckConstraint(
            "mood IS NULL OR mood BETWEEN 1 AND 10",
            name="ck_diary_entry_mood",
        ),
        CheckConstraint(
            "created_via IN ('app', 'mcp')",
            name="ck_diary_entry_created_via",
        ),
        CheckConstraint(
            "request_id IS NULL OR length(request_id) > 0",
            name="ck_diary_entry_request_id_not_empty",
        ),
        Index(
            "uq_diary_entries_user_request",
            "user_id",
            "request_id",
            unique=True,
            postgresql_where=text("request_id IS NOT NULL"),
        ),
        CheckConstraint(
            "entry_type IN ('note', 'dream')",
            name="ck_diary_entry_type",
        ),
        CheckConstraint(
            "practice_phase IS NULL OR practice_phase IN ('before', 'after')",
            name="ck_diary_entry_phase",
        ),
    )

    def __repr__(self) -> str:
        return (
            f"<DiaryEntry id={self.id} user={self.user_id} "
            f"type={self.entry_type} title={self.title!r} "
            f"deleted={self.is_deleted}>"
        )


# ===================================================================
# DiaryEvent (Diary redesign iteration -- unified feed journal)
# ===================================================================


class DiaryEvent(JSONBMixin, UUIDMixin, TimestampMixin, Base):
    """Append-only timeline record powering the unified diary feed.

    One row per user-visible activity. Written by projection functions
    (diary/projections.py) in the SAME transaction as the source mutation
    (P-01: no commit here). See module docstring for append-only vs upsert
    semantics per kind.

    JSONB SAFETY: inherits JSONBMixin -- mutate `snapshot` ONLY via
    set_jsonb("snapshot", deepcopy(...)). NEVER assign self.snapshot = ...
    directly (SQLAlchemy will not detect in-place dict mutation).
    """

    __tablename__ = "diary_events"

    # -- Owner --
    # Every event belongs to exactly one user's diary. A single master action
    # (cancel / reschedule / finalize) fans out into one row per booked user.
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
    )

    # -- Kind --
    kind: Mapped[str] = mapped_column(String(40), nullable=False)

    # -- Timeline axis --
    # The instant the event represents (NOT created_at, which is the write
    # time). For booking_confirmed it is the booking time; for
    # practice_outcome it is the practice finalization time; etc.
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
    )

    # -- Source pointer (deep-link / future relations) --
    source_type: Mapped[str] = mapped_column(String(20), nullable=False)
    source_id: Mapped[UUID] = mapped_column(nullable=False)

    # -- Render snapshot (no-join card rendering) --
    snapshot: Mapped[dict] = mapped_column(
        JSONB,
        default=dict,
        server_default="{}",
    )

    # -- Search (denormalized, ilike) --
    text_search: Mapped[str | None] = mapped_column(
        Text, default=None,
    )

    # -- Soft hide --
    # Mirrors DiaryEntry.is_deleted so a hidden note/dream drops out of the
    # feed while its row (and future relation targets) survive.
    is_hidden: Mapped[bool] = mapped_column(
        Boolean,
        default=False,
        server_default="false",
    )

    __table_args__ = (
        CheckConstraint(
            "kind IN ("
            "'booking_confirmed', 'booking_cancelled_by_user', "
            "'practice_rescheduled', 'practice_cancelled_by_master', "
            "'practice_outcome', 'checkin', 'feedback', 'note', 'dream', "
            "'thread_started', 'external_activity')",
            name="ck_diary_event_kind",
        ),
        CheckConstraint(
            "source_type IN ("
            "'booking', 'practice', 'checkin', 'feedback', 'diary_entry', "
            "'thread', 'external_activity')",
            name="ck_diary_event_source_type",
        ),
        # Primary feed query: WHERE user_id=? [AND ...] ORDER BY occurred_at
        # DESC. Composite index serves both the filter and the sort.
        Index(
            "ix_diary_events_user_occurred",
            "user_id",
            "occurred_at",
        ),
        # Per-object upsert/lookup: find the event for a given source object
        # (refresh the note/dream event on edit; checkin/feedback are looked
        # up once at creation -- they are immutable, never refreshed).
        Index(
            "ix_diary_events_source",
            "source_type",
            "source_id",
        ),
    )

    def __repr__(self) -> str:
        return (
            f"<DiaryEvent id={self.id} user={self.user_id} "
            f"kind={self.kind} occurred_at={self.occurred_at} "
            f"hidden={self.is_hidden}>"
        )


# ===================================================================
# External activity (BE-27)
# ===================================================================


class ExternalActivityType(enum.StrEnum):
    """What the person did outside velo.

    A CLOSED ENUM AND NOT A CONFIG LIST, unlike DiaryEntryType and
    PracticePhase next door (config.py:476 -- "Validated via
    @field_validator -- no Literal in schemas"). The divergence is
    deliberate and buys something those two do not need.

    A config list exists so a value can change without touching code. Here
    that is a false promise: a type the frontend cannot draw is useless, so
    a new activity always ships with a frontend change anyway. Adding one
    through env would produce a feed card with no icon and no caption --
    not flexibility, a quiet break. Typed as an enum, the closed set
    crosses into generated.ts as a union, and adding a value without the
    frontend breaks the build instead of the card.
    """

    VOCAL = "vocal"
    NAIL_STANDING = "nail_standing"
    MEDITATION = "meditation"
    MASSAGE = "massage"
    YOGA = "yoga"
    DANCE = "dance"
    CUSTOM = "custom"


class ExternalActivity(UUIDMixin, TimestampMixin, Base):
    """Something the person did outside velo, entered by hand.

    The only record in the diary the person creates on their own
    initiative about the world outside the product. Not a DiaryEntry, not
    a Checkin: those hang off a practice or a mood prompt inside velo,
    while this one carries its own activity vocabulary and its own feed
    card.

    IMMUTABLE IN PRACTICE, not by constraint: editing and deleting are out
    of BE-27's scope, so nothing writes this row twice. The diary
    projection is append-once for the same reason -- see
    DiaryEventKind.EXTERNAL_ACTIVITY.

    occurred_at IS THE EVENT'S TIME, not the entry's. A massage on Sunday
    entered on Tuesday sorts into Sunday; created_at keeps the write time
    separately. Stored in UTC like every other timestamp here -- the diary
    orders by this column and period boundaries are UTC by decision
    (core/periods.py), which BE-34 revisits.
    """

    __tablename__ = "external_activities"

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )

    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
    )

    activity_type: Mapped[str] = mapped_column(String(30), nullable=False)

    # Set for activity_type='custom' and NULL for every other type -- the
    # two directions are enforced together by ck_external_activity_custom
    # below, so neither "custom with no name" nor "yoga called something"
    # can reach the table through a non-API path.
    custom_activity_name: Mapped[str | None] = mapped_column(
        String(120), default=None,
    )

    mood: Mapped[int] = mapped_column(Integer, nullable=False)

    thoughts: Mapped[str | None] = mapped_column(Text, default=None)

    # The client's Idempotency-Key of the request (BE-243); NULL -- the
    # client sent none, and the constraint counts no NULL.
    idempotency_key: Mapped[str | None] = mapped_column(
        String(IDEMPOTENCY_KEY_MAX), default=None,
    )

    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "idempotency_key",
            name="uq_external_activities_idempotency_key",
        ),
        CheckConstraint(
            "activity_type IN ("
            "'vocal', 'nail_standing', 'meditation', 'massage', "
            "'yoga', 'dance', 'custom')",
            name="ck_external_activity_type",
        ),
        CheckConstraint(
            "mood BETWEEN 1 AND 10",
            name="ck_external_activity_mood",
        ),
        # BOTH DIRECTIONS IN ONE EXPRESSION. Written as an equality of two
        # booleans rather than two separate constraints: the rule is that
        # the name is present exactly when the type is custom, and split in
        # two it reads as two independent rules that could be relaxed one
        # at a time.
        CheckConstraint(
            "(activity_type = 'custom') = (custom_activity_name IS NOT NULL)",
            name="ck_external_activity_custom",
        ),
        # The person's own chronology: WHERE user_id=? ORDER BY occurred_at.
        Index(
            "ix_external_activities_user_occurred",
            "user_id",
            "occurred_at",
        ),
    )

    def __repr__(self) -> str:
        return (
            f"<ExternalActivity id={self.id} user={self.user_id} "
            f"type={self.activity_type} occurred_at={self.occurred_at}>"
        )
