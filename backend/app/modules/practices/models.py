# =============================================================================
# VELO Backend -- Practice Model (Phase 4.1, updated DS-sprint + Calendar)
# =============================================================================
#
# A wellness practice session created by a verified master.
#
# JSONB DATA SANDBOX (Calendar iteration):
#   `data` is a JSONB schema-on-read sandbox, mirroring User.credentials and
#   MasterProfile.data. New, not-yet-stabilized fields live here first; once
#   the DB design settles they migrate to typed columns / external tables.
#
#   data.taxonomy -- catalog facets used by the Calendar filter:
#     {
#       "direction":  "meditation" | "yoga" | ...,  # practice_directions
#                     .value (BE-303)
#       "style":      str | null,                            # free-form, e.g. "Кундалини йога"
#       "difficulty": "beginner" | "medium" | "high"         # PracticeDifficulty
#     }
#
#   JSONB SAFETY: inherits JSONBMixin -- mutate ONLY via set_jsonb("data", ...)
#   after a deepcopy. NEVER assign self.data = ... directly (SQLAlchemy will
#   not detect in-place dict mutation -> silent lost update). See core/mixins.py.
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
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.mixins import JSONBMixin, TimestampMixin, UUIDMixin
from app.modules.practices.service_kind_models import SERVICE_KIND_VALUE_LENGTH


class PracticeType(enum.StrEnum):
    """Format of a practice session.

    NOTE: this is the *format*, not the content direction. The content
    direction (meditation / yoga / breathwork) lives in data.taxonomy.
    """

    LIVE = "live"
    SERIES = "series"
    ONE_ON_ONE = "one_on_one"
    REPLAY = "replay"


class PracticeStatus(enum.StrEnum):
    """Practice lifecycle statuses."""

    DRAFT = "draft"
    SCHEDULED = "scheduled"
    LIVE = "live"
    COMPLETED = "completed"
    CANCELLED = "cancelled"
    DELETED = "deleted"  # Phase 4.2: soft delete for drafts


class PracticeDifficulty(enum.StrEnum):
    """Difficulty level of a practice -- the Calendar "Сложность" facet.

    Stored inside data.taxonomy.difficulty (JSONB schema-on-read sandbox).
    Rendered as filled dots in the UI: beginner ●○○ / medium ●●○ / high ●●●.
    """

    BEGINNER = "beginner"
    MEDIUM = "medium"
    HIGH = "high"


class AudienceKind(enum.StrEnum):
    """Who can see/book a practice (Master GROUPS P5, PROMPT №594).

    PUBLIC:   everyone (default -- matches every practice's behavior before
              this column existed, see the migration's backfill).
    STUDENTS: anyone with >= 1 non-cancelled booking on this master's
              practices (the same "derived «Ученики»" rule groups_service.py
              already uses).
    GROUPS:   members of at least one of the practice's target CUSTOM groups
              (practice_audience_group).
    SCHOOLS: the curator and every member of the school the
              practice BELONGS TO (Practice.school_id, BE-74) -- AND
              only while the master still belongs to that school. That
              second half has no counterpart in the three kinds above and
              is the point of this one: a school's audience is lent to a
              teacher, not given. A master who leaves or is removed stops
              broadcasting to a room that is no longer theirs, without
              anyone editing the practice. Requires an owning school: a
              practice without one cannot carry this kind.

    A blocked student is EXCLUDED from all of them -- see
    practices/audience_service.py, the single shared predicate every
    enforcement point reuses.
    """

    PUBLIC = "public"
    STUDENTS = "students"
    GROUPS = "groups"
    SCHOOLS = "schools"
    # BE-368 (owner's rulings 49, 56): the audience of the format
    # «Личная» (PracticeType.ONE_ON_ONE) and of nothing else -- one person,
    # Practice.addressee_user_id, or the holder of the practice's one-time
    # link before the master's decision (practices/one_on_one_models.py).
    # NEVER CHOSEN: the server sets it from the format (CHECK
    # ck_practices_one_on_one_audience below, and the schemas); for anyone
    # else the practice does not exist -- 404, the answer of a practice
    # that is not there (practices/audience_service.py).
    ADDRESSEE = "addressee"


# BE-424: a practice holds its slot -- (master, title, start, recurrence) --
# while it is still to come or running; one that was cancelled, completed or
# deleted gives it back. The ONE list: the unique index below and the search
# for a repeat (practices/service.py _find_duplicate_practice) read it, and
# the index in the base is built by the same words (migration be424a1b2c3d).
SLOT_HOLDING_STATUSES = (
    PracticeStatus.DRAFT.value,
    PracticeStatus.SCHEDULED.value,
    PracticeStatus.LIVE.value,
)
SLOT_INDEX = "uq_practice_master_title_scheduled_recurrence"


def is_slot_taken(exc: IntegrityError) -> bool:
    """The write failed because another practice holds the slot -- this
    index and no other constraint of the table."""
    return SLOT_INDEX in str(exc.orig)


class Practice(JSONBMixin, UUIDMixin, TimestampMixin, Base):
    """A wellness practice session created by a verified master.

    One master can have many practices. Users book practices in Phase 5.
    """

    __tablename__ = "practices"

    # A4 V7: excludes the practice-creation TOCTOU race (two concurrent
    # POST /practices for the same master both passing the in-app dedup
    # SELECT before either commits, see practices/service.py's
    # create_practice) at the DB level, mirroring
    # uq_meeting_participants_user_active / uq_booking_practice_user_
    # active. COALESCE(...) is required: a one-off practice has no
    # data.recurrence key at all, and SQL NULL <> NULL would silently
    # exempt every non-recurring practice from this guard otherwise.
    __table_args__ = (
        Index(
            SLOT_INDEX,
            "master_id",
            "title",
            "scheduled_at",
            text("(COALESCE(data -> 'recurrence', 'null'::jsonb))"),
            unique=True,
            postgresql_where=text(
                "status IN ("
                + ", ".join(f"'{s}'" for s in SLOT_HOLDING_STATUSES)
                + ")"
            ),
        ),
        # BE-74: "for the school's students" needs a school. The rule that
        # keeps this true when a practice loses its school lives in ONE
        # place, the trigger of migration be74a1b2c3d4 (see school_id
        # below); this CHECK is the state it rules out, declared by the same
        # name so compare_metadata has nothing to report on it.
        CheckConstraint(
            "audience_kind <> 'schools' OR school_id IS NOT NULL",
            name="ck_practices_school_audience_has_school",
        ),
        # BE-368: the format «Личная» and its audience go together, both
        # ways -- the audience is never chosen, it follows the format.
        CheckConstraint(
            "(practice_type = 'one_on_one') = (audience_kind = 'addressee')",
            name="ck_practices_one_on_one_audience",
        ),
        # BE-368: one person, one seat, one session -- never a series.
        CheckConstraint(
            "practice_type <> 'one_on_one' OR "
            "(max_participants = 1 AND parent_practice_id IS NULL)",
            name="ck_practices_one_on_one_single",
        ),
        CheckConstraint(
            "addressee_user_id IS NULL OR practice_type = 'one_on_one'",
            name="ck_practices_addressee_one_on_one",
        ),
    )

    # -- Owner --
    # R-07: index=True synced with existing ix_practices_master_id in DB.
    master_id: Mapped[UUID] = mapped_column(
        ForeignKey("master_profiles.user_id", ondelete="CASCADE"),
        index=True,
    )

    # -- Core fields --
    practice_type: Mapped[str] = mapped_column(String(20))
    status: Mapped[str] = mapped_column(
        String(20),
        default=PracticeStatus.DRAFT.value,
        server_default=PracticeStatus.DRAFT.value,
    )

    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str | None] = mapped_column(
        Text, default=None,
    )
    what_to_prepare: Mapped[str | None] = mapped_column(
        Text, default=None,
    )
    contraindications: Mapped[str | None] = mapped_column(
        Text, default=None,
    )

    # -- Scheduling --
    scheduled_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
    )
    duration_minutes: Mapped[int] = mapped_column(Integer)
    timezone: Mapped[str] = mapped_column(String(50))

    # -- Capacity --
    max_participants: Mapped[int | None] = mapped_column(
        Integer, default=None,
    )
    # Cached counter -- updated by recalculate_participants() after
    # booking status changes. Capacity checks use COUNT(bookings);
    # this field is for display in PracticeResponse (TD-034).
    current_participants: Mapped[int] = mapped_column(
        Integer,
        default=0,
        server_default="0",
    )

    # -- Pricing (Phase 4.3/4.4) --
    is_free: Mapped[bool] = mapped_column(
        Boolean,
        default=True,
        server_default="true",
    )
    price_cents: Mapped[int] = mapped_column(
        Integer,
        default=0,
        server_default="0",
    )
    # The price is in the instance's currency (settings.currency, BE-295):
    # one per instance, so a practice carries no currency of its own.

    # -- Audience (Master GROUPS P5, PROMPT №594) --
    audience_kind: Mapped[str] = mapped_column(
        String(20),
        default=AudienceKind.PUBLIC.value,
        server_default=AudienceKind.PUBLIC.value,
    )

    # -- Owning school (BE-74) --
    # The school this practice BELONGS TO, or NULL for a practice created
    # outside any school. THE ONE RECORD OF THE FACT: audience_kind
    # 'schools' ("students of the school") reads this column, and
    # there is no second table naming the school (practice_audience_
    # school is gone, BE-74 -- one practice, exactly one school,
    # owner ruling 2026-10-01).
    #
    # SET ONCE, AT CREATION, NEVER REWRITTEN BY A USER. update_practice
    # refuses any other value (practice_school_immutable); series children
    # copy it from their root at birth. The only writer after creation is
    # the school's own deletion, which sets it NULL (delete_school,
    # explicitly and in the order of app/core/lock_order.py; ondelete="SET NULL" is
    # the backstop for a row that reaches the column without passing
    # through that function). What NULL then means (owner ruling,
    # 2026-10-01): the practice becomes, or stays, an ordinary public
    # practice of its master -- a 'schools' one is turned 'public' by
    # the trigger of migration be74a1b2c3d4 on whichever path clears the
    # column, and the CHECK above forbids the other outcome.
    #
    # The FK is NAMED so the migration and the model carry the same name
    # and compare_metadata has nothing to report on it.
    school_id: Mapped[UUID | None] = mapped_column(
        ForeignKey(
            "school.id",
            ondelete="SET NULL",
            name="fk_practices_school_id_school",
        ),
        default=None,
        index=True,
    )

    # -- Addressee (BE-368) --
    # The ONE person a «Личная» (one_on_one) practice is for (owner's
    # ruling 49): chosen at creation from the master's «Мои ученики» (path
    # 1), or the holder of its one-time link once the master accepts his
    # request (paths 2 and 3). NULL: nobody yet -- the practice waits for
    # its link. Only a one_on_one practice carries it (CHECK above).
    # Writers: create_practice and update_practice (path 1, the change of
    # the addressee while he holds no live booking and no request is open)
    # and accept_request (practices/one_on_one_service.py). ON DELETE SET
    # NULL: a person who is gone leaves the practice without an addressee.
    addressee_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey(
            "users.id",
            ondelete="SET NULL",
            name="fk_practices_addressee_user_id_users",
        ),
        default=None,
        index=True,
    )

    # -- Service kind (BE-318) --
    # What the session is sold as -- a consultation, a webinar, ... -- the
    # VALUE of a practice_service_kinds row (service_kind_models.py), no FK:
    # a retired kind stays on the practices that took it. NULL: no kind --
    # the instance has none, or the practice predates them. A column, not a
    # key of data.taxonomy: it is not a facet of the calendar, and every
    # PracticeResponse built from the row carries it.
    #
    # WRITERS: create_practice and update_practice (the master, or a
    # curator for him), the admin's set_practice_service_kind -- all three
    # under the one rule of practices/service_kinds.py -- and the series
    # generator, which copies the root's at a child's birth. A later change
    # of the root's kind does not reach the children already born, as for
    # the direction (owner, BE-318 gate): each session keeps its own.
    service_kind: Mapped[str | None] = mapped_column(
        String(SERVICE_KIND_VALUE_LENGTH), default=None,
    )

    # No address of a meeting is kept here: a hand-typed one was removed
    # (T-35), attendance was never written for who joined by it. The
    # practice's meetings are rows of their own (stream/models.py).

    # -- Series support (self-referential FK) --
    parent_practice_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("practices.id", ondelete="SET NULL"),
        default=None,
    )

    # -- JSONB sandbox (Calendar iteration) --
    # Schema-on-read facets (data.taxonomy: direction / style / difficulty).
    # Mutate ONLY via set_jsonb("data", deepcopy(...)). See class docstring.
    data: Mapped[dict] = mapped_column(
        JSONB,
        default=dict,
        server_default="{}",
    )

    # -- JSONB-derived read-only properties (B-1, 2026-05-28) --
    # Expose data.taxonomy.direction as a plain Python attribute so that
    # Pydantic schemas with from_attributes=True (PracticeSummary etc.) can
    # pick it up without a separate hand-written extractor in each router.
    # practice_to_response() still overrides these for PracticeResponse to
    # keep the legacy single source of truth in service.py.
    @property
    def direction(self) -> str | None:
        return (self.data or {}).get("taxonomy", {}).get("direction")

    def __repr__(self) -> str:
        return (
            f"<Practice id={self.id} type={self.practice_type} "
            f"status={self.status} title={self.title!r} "
            f"is_free={self.is_free} price_cents={self.price_cents}>"
        )


class PracticeAudienceGroup(UUIDMixin, Base):
    """One of a practice's target CUSTOM groups (audience_kind='groups' only).

    UNIQUE (practice_id, group_id) -- a group is listed at most once per
    practice; POST/PATCH practice's group_ids write is idempotent-safe
    against this constraint. ondelete=CASCADE both ways: deleting the
    practice OR the group drops the row, nothing else to reconcile (mirrors
    master_group_membership's identical CASCADE-both-ways shape).

    group_id references masters/groups_models.py's MasterGroup by table name
    only (no Python import -- same cross-module FK-by-string-name pattern
    MasterGroupMembership already uses for its own FKs) to avoid a
    practices <-> masters import cycle.
    """

    __tablename__ = "practice_audience_group"
    __table_args__ = (
        Index(
            "uq_practice_audience_group_practice_group",
            "practice_id", "group_id",
            unique=True,
        ),
    )

    practice_id: Mapped[UUID] = mapped_column(
        ForeignKey("practices.id", ondelete="CASCADE"),
        nullable=False,
    )
    group_id: Mapped[UUID] = mapped_column(
        ForeignKey("master_group.id", ondelete="CASCADE"),
        nullable=False,
    )

    def __repr__(self) -> str:
        return (
            f"<PracticeAudienceGroup practice_id={self.practice_id} "
            f"group_id={self.group_id}>"
        )
