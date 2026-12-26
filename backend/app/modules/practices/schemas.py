# =============================================================================
# VELO Backend -- Practice Schemas (Phase 4.2 + 4.3/4.4 + Frontend Backlog,
#                                   NO-LITERALS, + Calendar taxonomy)
# =============================================================================
#
# VALIDATION:
#   - scheduled_at must be in the future
#   - timezone must be a known IANA name; stored canonical (core/timezones.py)
#   - duration_minutes, max_participants' ceiling and a series' count are
#     checked by the service against the instance's settings (BE-360,
#     practices/service.py check_practice_bounds): a validator here cannot
#     read the database, and an admin changes them on the fly
#   - practice_type validated via @field_validator against settings.practice_allowed_types
#   - difficulty validated via @field_validator against settings.practice_allowed_difficulties
#   - direction / style membership is validated in the SERVICE layer, NOT here
#     (T2, 2026-07-15): Pydantic validators are sync and cannot query the async
#     taxonomy catalog (practice_directions / practice_styles). See
#     practices/service.py: _validate_taxonomy() / _validate_style_choice() --
#     union of settings.practice_allowed_* (config) and the active DB catalog.
#
# PRICING VALIDATION (Phase 4.3/4.4):
#   - is_free=True  -> price_cents forced to 0 in service
#   - is_free=False -> price_cents must be > 0 (validated in service)
#   - the price is in the instance's currency (settings.currency, BE-295): a
#     request carries none, a response gives the instance's
#   - NO-LITERALS: no Literal[...] anywhere -- all allowed values in config.py
#
# CALENDAR TAXONOMY (Calendar iteration):
#   direction / style / difficulty are catalog facets stored in the
#   Practice.data JSONB sandbox under data.taxonomy. They are NOT columns.
#   - CreatePracticeRequest: direction + difficulty are REQUIRED, style optional.
#   - UpdatePracticeRequest: all three optional (partial PATCH); validated if sent.
#   - PracticeResponse: surfaced as top-level fields; the service extracts them
#     from data.taxonomy in practice_to_response().
#   direction / style are validated (in the service, see VALIDATION above)
#   against the active DB catalog alone (BE-303: practice_directions /
#   practice_styles); difficulty has no catalog table and stays config-only:
#     settings.practice_allowed_difficulties         (difficulty, config-only)
#     settings.practice_style_max_length
#
# NO-LITERALS policy:
#   All magic strings and magic numbers are sourced from settings:
#     settings.practice_allowed_types        -- practice_type values
#     settings.practice_allowed_difficulties  -- difficulty values
#     settings.practice_style_max_length      -- style Field limit
#     settings.practice_title_max_length      -- title Field limit
#     settings.practice_description_max_length
#     settings.practice_timezone_max_length
# #   Change any of these in config.py -- schemas update automatically.
#
# PRACTICE SUMMARY (Frontend Backlog A-03):
#   Lightweight practice representation for embedding in booking /
#   waitlist / purchase responses. Contains only the fields needed
#   for list-view cards (title, type, time, duration, timezone, master).
#
# MASTER_NAME (Frontend F3 prep):
#   master_name added to PracticeResponse and PracticeSummary.
#   Not a column of the practice: from_practice() of each takes it from the
#   caller (users/helpers.py, BE-127). Required -- a practice always has a
#   master, and a master a name.
#
# P-02 NOTE:
#   NOT NULL fields are typed as `X | None` in UpdatePracticeRequest
#   so that "not sent" works with exclude_unset. The service layer
#   guards against explicit null.
# =============================================================================

from datetime import date, datetime, timezone
from typing import Any, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    computed_field,
    field_validator,
    model_validator,
)

from app.core.config import settings
from app.core.timezones import UnknownTimezoneError, canonical_timezone
from app.modules.practices.late_changes import LateChangeConfirmation
from app.modules.practices.models import (
    AudienceKind,
    Practice,
    PracticeStatus,
    PracticeType,
)
from app.modules.practices.service_kind_models import SERVICE_KIND_VALUE_LENGTH


# BE-74: the two audiences a school practice may carry. Named once: the
# create schema checks it here, update_practice checks it against the
# STORED school (a PATCH may send only one of the two fields), and the two
# must not drift into two lists.
SCHOOL_PRACTICE_AUDIENCES = frozenset({
    AudienceKind.PUBLIC.value,
    AudienceKind.SCHOOLS.value,
    # BE-368: a «Личная» of a school -- the audience follows the format
    # (check_one_on_one below), the curator of the school sees it.
    AudienceKind.ADDRESSEE.value,
})


def check_one_on_one(
    practice_type: str,
    audience_kind: str,
    *,
    audience_sent: bool,
    addressee_user_id: UUID | None,
    max_participants: int | None,
    parent_practice_id: UUID | None,
) -> tuple[str, int | None]:
    """THE rule of the format «Личная» (BE-368, owner's rulings 49, 56) for
    a practice being created: (the audience, the capacity) to store, or
    ValueError.

    one_on_one -- the audience is 'addressee', set here, never chosen: an
    audience SENT and not 'addressee' is refused; one seat -- 1, set here,
    any other number refused; never a series -- a series parent refused
    (a recurrence is refused for any type but 'series' already,
    _check_recurrence_requires_series).
    Any other format -- neither an addressee nor the audience 'addressee'.

    Raises ValueError (the schema validator turns it into a 422).
    """
    if practice_type == PracticeType.ONE_ON_ONE.value:
        if audience_sent and audience_kind != AudienceKind.ADDRESSEE.value:
            raise ValueError(
                "a one_on_one practice's audience is its addressee and is "
                "not chosen: omit audience_kind"
            )
        if max_participants not in (None, 1):
            raise ValueError("a one_on_one practice has exactly one seat")
        if parent_practice_id is not None:
            raise ValueError("a one_on_one practice cannot be a series")
        return AudienceKind.ADDRESSEE.value, 1
    if addressee_user_id is not None:
        raise ValueError(
            "addressee_user_id is only allowed on a one_on_one practice"
        )
    if audience_kind == AudienceKind.ADDRESSEE.value:
        raise ValueError(
            "audience_kind='addressee' belongs to a one_on_one practice"
        )
    return audience_kind, max_participants


def check_school_audience(
    audience_kind: str, school_id: UUID | None,
) -> None:
    """Raise ValueError when audience_kind and the owning school disagree.

    Two refusals, no third:
      - 'schools' without a school -- "the school's students" of no
        school is an audience nobody is in;
      - a school with 'students' or 'groups' -- a school practice is for
        everyone or for the school's students; the master's own students
        and custom groups are the general section's audiences.

    Raises ValueError (not BadRequestError) because the schema validator
    turns it into a 422; update_practice wraps it into a 400 itself.
    """
    if (
        audience_kind == AudienceKind.SCHOOLS.value
        and school_id is None
    ):
        raise ValueError(
            "audience_kind='schools' requires school_id"
        )
    if (
        school_id is not None
        and audience_kind not in SCHOOL_PRACTICE_AUDIENCES
    ):
        raise ValueError(
            "a school practice's audience_kind must be 'public' or "
            "'schools'"
        )


# -- Recurrence spec (E3, series only) --
# Lives on the series ROOT in Practice.data.recurrence (schema-on-read, the
# same JSONB sandbox as taxonomy) and drives child-occurrence generation when
# the series is published (draft -> scheduled). Closed vocabularies (period /
# end) stay as Literal -- by-design, not config-driven, matching the feed's
# duration_bucket / time_of_day. The occurrence ceiling is the instance's
# settings' practice_series_max_occurrences, checked by the service at
# creation and at the series' birth (BE-360, check_practice_bounds).


class RecurrenceSpec(BaseModel):
    """Recurrence rule for a series practice.

    Fields:
      period     -- daily: every calendar day after the root; weekly: on `days`,
                    every week; biweekly: on `days`, every other week.
      days       -- ISO weekday ints (1=Mon .. 7=Sun) the series recurs on.
                    REQUIRED and non-empty for weekly/biweekly; ignored for
                    daily (generation does not read it).
      end        -- never: generate up to the cap; until_date: occurrences
                    through `until_date` (inclusive, local date); after_count:
                    exactly `count` occurrences.
      count      -- TOTAL occurrences INCLUDING the root (so count=40 yields the
                    root + 39 children). Required for after_count; 1..cap. An
                    explicit count above the cap is a 422 (the user named the
                    number -- we do not silently truncate it; until_date / never
                    are truncated silently instead).
      until_date -- local calendar date of the last allowed occurrence; required
                    for until_date.
    """

    period: Literal["daily", "weekly", "biweekly"]
    days: list[int] = Field(default_factory=list)
    end: Literal["never", "until_date", "after_count"]
    count: int | None = Field(default=None, ge=1)
    until_date: date | None = None

    @field_validator("days")
    @classmethod
    def _days_in_iso_range(cls, v: list[int]) -> list[int]:
        """Each weekday must be an ISO int 1..7; de-duplicate and sort."""
        bad = [d for d in v if d < 1 or d > 7]
        if bad:
            raise ValueError(
                f"recurrence days must be ISO weekday ints 1..7, got {bad}"
            )
        return sorted(set(v))

    @model_validator(mode="after")
    def _check_consistency(self) -> "RecurrenceSpec":
        """Cross-field rules: weekday requirement + end-condition payloads.

        The cap is not here (BE-360): an explicit after_count above it is
        refused by the service (-> 422). daily ignores `days`, so no weekday
        requirement applies.
        """
        if self.period in ("weekly", "biweekly") and not self.days:
            raise ValueError(
                f"recurrence days are required for period '{self.period}'"
            )
        if self.end == "after_count":
            if self.count is None:
                raise ValueError("count is required when end='after_count'")
        elif self.end == "until_date" and self.until_date is None:
            raise ValueError("until_date is required when end='until_date'")
        return self


class CreatePracticeRequest(BaseModel):
    """POST /api/v1/practices -- request body."""

    practice_type: str
    title: str = Field(
        min_length=1, max_length=settings.practice_title_max_length,
    )
    description: str | None = Field(
        default=None, max_length=settings.practice_description_max_length,
    )
    what_to_prepare: str | None = Field(
        default=None, max_length=settings.practice_description_max_length,
    )
    contraindications: str | None = Field(
        default=None, max_length=settings.practice_description_max_length,
    )
    scheduled_at: datetime
    duration_minutes: int
    timezone: str = Field(max_length=settings.practice_timezone_max_length)
    # The ceiling is the service's (BE-360, check_practice_bounds).
    max_participants: int | None = Field(default=None, ge=1)
    parent_practice_id: UUID | None = None

    # -- Pricing (Phase 4.3/4.4) --
    is_free: bool = True
    price_cents: int = Field(default=0, ge=0)

    # -- Calendar taxonomy (stored in data.taxonomy JSONB) --
    # direction + difficulty are required on create; style is optional.
    direction: str
    difficulty: str
    style: str | None = Field(
        default=None, max_length=settings.practice_style_max_length,
    )

    # -- Service kind (BE-318, a column) --
    # Optional HERE: whether it is required depends on the instance's
    # catalog -- required while it has an active kind, refused while it has
    # none -- which only the service can read (practices/service_kinds.py).
    service_kind: str | None = Field(
        default=None, min_length=1, max_length=SERVICE_KIND_VALUE_LENGTH,
    )

    # -- Recurrence (E3, series only) --
    # Optional. When present, practice_type MUST be "series" (enforced below)
    # and the practice is materialized into child occurrences on publication
    # (draft -> scheduled). A series practice WITHOUT a spec is allowed -- it
    # stays a single tagged practice (e.g. the seed's demo series); generation
    # simply no-ops. Persisted into data.recurrence by the service layer.
    recurrence: RecurrenceSpec | None = None

    # -- Audience (Master GROUPS P5, PROMPT №594) --
    # Default 'public' -- matches every practice's behavior before this
    # feature existed (see the migration's backfill note). group_ids is
    # required (non-empty) only when audience_kind='groups'; the service
    # verifies each id is one of THIS master's own CUSTOM groups (rejects
    # another master's group / a system slug with a 400).
    audience_kind: AudienceKind = AudienceKind.PUBLIC
    group_ids: list[UUID] = Field(default_factory=list)
    # BE-74: the school this practice is created IN -- the frontend sends
    # it when the practice is made from a school's section, and the
    # practice then belongs to that school for good (Practice.
    # school_id). ONE id, not a list: a practice belongs to exactly
    # one school (owner ruling, 2026-10-01), so a second school is not a
    # wider audience to validate but a shape this field cannot hold -- a
    # list is refused with 422 by the type itself.
    #
    # A school practice is for everyone ('public') or for the school's
    # students ('schools'); 'schools' without a school is
    # nobody's audience. Both checked below; whether the master may use
    # this school is the service's question (_usable_school_or_400).
    school_id: UUID | None = None

    # BE-102: who LEADS this practice. Absent, null, or the caller's own
    # id -> the caller, the behaviour before this field existed. Another
    # master's id is a school curator creating a practice for a master of
    # that school, and is accepted only when a school is named here, the
    # caller is its curator, and the target is a verified master of it
    # (owner ruling, 2026-10-01). Every condition but "a school is named"
    # needs the database and the caller's id, so all of them live in the
    # service (_effective_master_id_or_4xx), not in a validator here.
    master_id: UUID | None = None

    # BE-368: the ONE person a one_on_one practice is for (path 1 of
    # ruling 49) -- one of the master's «Мои ученики»; omitted or null: the
    # practice waits for its one-time link (paths 2, 3). Refused on any
    # other format (check_one_on_one); whether this person may be the
    # addressee is the service's question (one_on_one_service.py).
    addressee_user_id: UUID | None = None

    @field_validator("audience_kind")
    @classmethod
    def audience_kind_must_be_valid(cls, v: str) -> str:
        """Validate audience_kind against the fixed AudienceKind enum."""
        allowed = {k.value for k in AudienceKind}
        if v not in allowed:
            raise ValueError(
                f"audience_kind must be one of {sorted(allowed)}, got '{v}'"
            )
        return v

    @model_validator(mode="after")
    def _check_one_on_one(self) -> "CreatePracticeRequest":
        """BE-368: the format «Личная» -- check_one_on_one. Runs before the
        audience checks below, which then see the audience it sets.

        A field is assigned ONLY when its value changes -- in pydantic v2
        an assignment puts the field into model_fields_set, and
        create_practice reads "audience_kind sent" from that set (a child
        inherits its parent's audience when none was sent). So the set
        stays what the client sent for every other format; a one_on_one
        that gets 'addressee' or its one seat here does show them as set
        -- truthfully: the validator changed them (and a one_on_one has no
        parent to inherit from: check_one_on_one refuses one)."""
        audience, capacity = check_one_on_one(
            self.practice_type,
            self.audience_kind,
            audience_sent="audience_kind" in self.model_fields_set,
            addressee_user_id=self.addressee_user_id,
            max_participants=self.max_participants,
            parent_practice_id=self.parent_practice_id,
        )
        if audience != self.audience_kind:
            self.audience_kind = audience
        if capacity != self.max_participants:
            self.max_participants = capacity
        return self

    @model_validator(mode="after")
    def _check_group_ids_match_audience_kind(self) -> "CreatePracticeRequest":
        """group_ids only makes sense (and is required) when audience_kind
        ='groups' -- reject a contradiction (group_ids sent with a
        different kind, or 'groups' with an empty list) at the schema
        level, same posture as _check_recurrence_requires_series above."""
        if self.audience_kind == AudienceKind.GROUPS.value:
            if not self.group_ids:
                raise ValueError(
                    "group_ids must be non-empty when audience_kind='groups'"
                )
        elif self.group_ids:
            raise ValueError(
                "group_ids is only allowed when audience_kind='groups'"
            )
        check_school_audience(self.audience_kind, self.school_id)
        return self

    @field_validator("practice_type")
    @classmethod
    def practice_type_must_be_valid(cls, v: str) -> str:
        """Validate practice_type against allowed values from config."""
        allowed = settings.practice_allowed_types
        if v not in allowed:
            raise ValueError(
                f"practice_type must be one of {allowed}, got '{v}'"
            )
        return v

    @field_validator("difficulty")
    @classmethod
    def difficulty_must_be_valid(cls, v: str) -> str:
        """Validate difficulty against allowed values from config."""
        allowed = settings.practice_allowed_difficulties
        if v not in allowed:
            raise ValueError(
                f"difficulty must be one of {allowed}, got '{v}'"
            )
        return v

    # direction / style membership + pairing (taxonomy v2, 2026-05-28) is
    # validated in the SERVICE layer as of T2 (2026-07-15), not here -- see
    # VALIDATION at the top of this file for why.

    @model_validator(mode="after")
    def _check_recurrence_requires_series(self) -> "CreatePracticeRequest":
        """A recurrence spec is only meaningful on a series practice.

        Reject recurrence sent with a non-series type (a contradiction -> 422).
        The reverse is allowed: a series practice may omit recurrence and stay a
        single tagged practice. Generation is gated on the spec's presence, not
        on the type alone.
        """
        if (
            self.recurrence is not None
            and self.practice_type != PracticeType.SERIES.value
        ):
            raise ValueError(
                "recurrence is only allowed when practice_type='series'"
            )
        return self

    @field_validator("scheduled_at")
    @classmethod
    def scheduled_at_must_be_future(
        cls, v: datetime,
    ) -> datetime:
        """Reject practices scheduled in the past."""
        if v.tzinfo is None:
            v = v.replace(tzinfo=timezone.utc)
        if v <= datetime.now(timezone.utc):
            raise ValueError("scheduled_at must be in the future")
        return v

    @field_validator("timezone")
    @classmethod
    def timezone_must_be_iana(cls, v: str) -> str:
        """Accept a known IANA name and return the name to store.

        Canonical spelling, see app/core/timezones.py.
        """
        try:
            return canonical_timezone(v)
        except UnknownTimezoneError:
            raise ValueError(
                f"Invalid IANA timezone: {v}"
            ) from None


class PracticeEditFields(BaseModel):
    """The fields of an edit of a practice that every editor sends: its
    master and the school's curator (UpdatePracticeRequest), and an admin
    (admin/practices/schemas.py AdminUpdatePracticeRequest, BE-398).

    All fields optional. Only provided fields are updated.
    P-02: NOT NULL fields typed as X | None so that "not sent" works
    with exclude_unset. Service layer guards against explicit null.

    Calendar taxonomy (direction / difficulty / style) is optional here:
    "not sent" leaves the stored value untouched; if sent, it is validated
    and written into data.taxonomy by the service layer.

    NOT HERE, on purpose: the status (publication, the draft's move to
    'deleted'), the price and the service kind. They are the master's and
    the curator's edit only (UpdatePracticeRequest): an admin changes the
    price and the service kind by their own routes, each with its own rule
    and its own word to the master (BE-346, BE-318) -- a second path to the
    same field would be a second rule of it -- and publishes nobody's draft
    (BE-398 gate, ruling B2). A subclass cannot take a field away (pydantic
    keeps it in the schema), hence this base.
    """

    practice_type: str | None = None
    title: str | None = Field(
        default=None,
        min_length=1,
        max_length=settings.practice_title_max_length,
    )
    description: str | None = Field(
        default=None, max_length=settings.practice_description_max_length,
    )
    what_to_prepare: str | None = Field(
        default=None, max_length=settings.practice_description_max_length,
    )
    contraindications: str | None = Field(
        default=None, max_length=settings.practice_description_max_length,
    )
    scheduled_at: datetime | None = None
    duration_minutes: int | None = None
    timezone: str | None = Field(
        default=None, max_length=settings.practice_timezone_max_length,
    )
    # The ceiling is the service's (BE-360, check_practice_bounds).
    max_participants: int | None = Field(default=None, ge=1)
    # parent_practice_id is DELIBERATELY absent (C2): it is the series
    # identity, set once by the series generator at creation time, not a
    # mutable attribute. It used to be here and flowed into the update
    # setattr loop -> a client could re-point a practice at another
    # master's series root. The cascade is now owner-scoped (C2 part a),
    # and dropping it from the schema removes the attack surface at the
    # edge: with the model's default extra="ignore", a sent
    # parent_practice_id is silently dropped and never reaches setattr.

    # -- Calendar taxonomy (stored in data.taxonomy JSONB) --
    # Optional on update -- only provided fields are written by the service.
    direction: str | None = None
    difficulty: str | None = None
    style: str | None = Field(
        default=None, max_length=settings.practice_style_max_length,
    )

    # -- Audience (Master GROUPS P5, PROMPT №594) --
    # Both optional (PATCH semantics): omitted = unchanged. group_ids, when
    # SENT, REPLACES the practice's full target-group set (an empty list
    # clears it). Cross-field consistency (audience_kind vs group_ids) is
    # only checked here when BOTH are sent in the SAME request -- when only
    # one is sent, the service validates it against the practice's current
    # STORED audience_kind (same "sent value vs stored value" posture as
    # style's own W-1 note below).
    audience_kind: AudienceKind | None = None
    group_ids: list[UUID] | None = None
    # BE-74: NOT an edit. The owning school is set at creation and never
    # changes; the field is here so a form that resends the whole practice
    # does not have to strip it. The service accepts the stored value as a
    # no-op and refuses anything else -- another school, or null on a
    # school practice, or a school on a practice that has none -- with 400
    # practice_school_immutable. Declared rather than left to the model's
    # extra="ignore", because ignoring it would answer 200 to "move this
    # practice to another school" and leave it where it was.
    school_id: UUID | None = None
    # BE-368: the addressee of a one_on_one practice, changed or removed
    # (null: the practice goes back to waiting for its link). Not sent:
    # unchanged. The rules are the service's (update_practice ->
    # one_on_one_service.change_addressee): one_on_one only, and not while
    # the addressee holds a live booking or a request is open.
    addressee_user_id: UUID | None = None

    @field_validator("audience_kind")
    @classmethod
    def audience_kind_must_be_valid(
        cls, v: str | None,
    ) -> str | None:
        """Validate audience_kind against the fixed AudienceKind enum."""
        if v is None:
            return v
        allowed = {k.value for k in AudienceKind}
        if v not in allowed:
            raise ValueError(
                f"audience_kind must be one of {sorted(allowed)}, got '{v}'"
            )
        return v

    @model_validator(mode="after")
    def _check_group_ids_match_audience_kind(self) -> "PracticeEditFields":
        """Only rejects an outright CONTRADICTION sent in this same request
        -- audience_kind explicitly changed away from 'groups' while
        group_ids is also (non-emptily) sent, or explicitly set TO 'groups'
        with an empty group_ids. See the fields' own docstring for why a
        one-sided send (only audience_kind, or only group_ids) is left to
        the service instead."""
        if self.audience_kind is not None and self.group_ids is not None:
            if self.audience_kind == AudienceKind.GROUPS.value and not self.group_ids:
                raise ValueError(
                    "group_ids must be non-empty when audience_kind='groups'"
                )
            if self.audience_kind != AudienceKind.GROUPS.value and self.group_ids:
                raise ValueError(
                    "group_ids is only allowed when audience_kind='groups'"
                )
        return self

    @field_validator("practice_type")
    @classmethod
    def practice_type_must_be_valid(
        cls, v: str | None,
    ) -> str | None:
        """Validate practice_type against allowed values from config."""
        if v is None:
            return v
        allowed = settings.practice_allowed_types
        if v not in allowed:
            raise ValueError(
                f"practice_type must be one of {allowed}, got '{v}'"
            )
        return v

    @field_validator("difficulty")
    @classmethod
    def difficulty_must_be_valid(
        cls, v: str | None,
    ) -> str | None:
        """Validate difficulty against allowed values from config."""
        if v is None:
            return v
        allowed = settings.practice_allowed_difficulties
        if v not in allowed:
            raise ValueError(
                f"difficulty must be one of {allowed}, got '{v}'"
            )
        return v

    # direction / style membership + pairing (taxonomy v2, 2026-05-28) is
    # validated in the SERVICE layer as of T2 (2026-07-15), not here -- see
    # VALIDATION at the top of this file for why. On UPDATE the service
    # validates style against whichever direction applies: the incoming one
    # if this request also changes direction, else the practice's STORED
    # direction (W-1).

    @field_validator("scheduled_at")
    @classmethod
    def scheduled_at_must_be_future(
        cls, v: datetime | None,
    ) -> datetime | None:
        """Reject practices scheduled in the past."""
        if v is None:
            return v
        if v.tzinfo is None:
            v = v.replace(tzinfo=timezone.utc)
        if v <= datetime.now(timezone.utc):
            raise ValueError("scheduled_at must be in the future")
        return v

    @field_validator("timezone")
    @classmethod
    def timezone_must_be_iana(
        cls, v: str | None,
    ) -> str | None:
        """Accept a known IANA name and return the name to store.

        Canonical spelling, see app/core/timezones.py.
        """
        if v is None:
            return v
        try:
            return canonical_timezone(v)
        except UnknownTimezoneError:
            raise ValueError(
                f"Invalid IANA timezone: {v}"
            ) from None


class UpdatePracticeRequest(PracticeEditFields):
    """PATCH /api/v1/practices/{id} -- request body: the practice's master
    and the curator of its school (BE-63). The fields every editor sends
    (PracticeEditFields), and the three that are this path's own: the
    status (publication; the draft's move to 'deleted'), the price and the
    service kind.
    """

    status: str | None = None

    # -- Pricing (Phase 4.3/4.4) --
    is_free: bool | None = None
    price_cents: int | None = Field(default=None, ge=0)

    # -- Service kind (BE-318, a column) --
    # Not sent: unchanged. Sent: the stored value again is a no-op, a change
    # (null included) is checked against the catalog by the service
    # (practices/service_kinds.py check_service_kind_change).
    service_kind: str | None = Field(
        default=None, min_length=1, max_length=SERVICE_KIND_VALUE_LENGTH,
    )

    # BE-319: the word for a late move of a booked practice, where the
    # instance asks for it (practices/late_changes.py). Not a field of the
    # practice; the admin's edit has none.
    late_change: LateChangeConfirmation | None = None

    @field_validator("status")
    @classmethod
    def status_must_be_patchable(
        cls, v: str | None,
    ) -> str | None:
        """Validate status against patch-allowed values from config.

        I-04: 'cancelled' is excluded from practice_patch_allowed_statuses
        (the only path to cancelled is POST /practices/{id}/cancel, which
        handles refunds). Batch 1: 'live' and 'completed' are excluded too --
        they are driven by the clock by the lifecycle worker, never by PATCH.
        Pydantic raises ValueError here -> FastAPI returns 422, signalling
        schema-level rejection before the service layer.
        """
        if v is None:
            return v
        allowed = settings.practice_patch_allowed_statuses
        if v not in allowed:
            raise ValueError(
                f"status must be one of {allowed}, got '{v}'"
            )
        return v


class AudiencePreviewRequest(BaseModel):
    """POST /api/v1/practices/{id}/audience-preview (owner Q15, PROMPT №613).

    A PROPOSED audience the master hasn't saved yet -- unlike
    UpdatePracticeRequest's own audience_kind/group_ids, both are REQUIRED
    here (no partial-update ambiguity to model): the frontend always has a
    complete proposed state in hand before it ever calls this, since it's
    evaluating "what if I save the form as it stands right now", not a
    partial PATCH.
    """

    audience_kind: AudienceKind
    group_ids: list[UUID] = []

    @model_validator(mode="after")
    def _check_group_ids_match_audience_kind(self) -> "AudiencePreviewRequest":
        # BE-74: no school field. The school a 'schools' audience
        # means is the practice's own, which a preview cannot change any
        # more than a PATCH can; the service reads it off the practice.
        if self.audience_kind == AudienceKind.GROUPS.value and not self.group_ids:
            raise ValueError(
                "group_ids must be non-empty when audience_kind='groups'"
            )
        if self.audience_kind != AudienceKind.GROUPS.value and self.group_ids:
            raise ValueError(
                "group_ids is only allowed when audience_kind='groups'"
            )
        return self


class AudiencePreviewResponse(BaseModel):
    """POST /api/v1/practices/{id}/audience-preview -- read-only, never
    persists anything. `stranded_count` is how many of this practice's
    ACTIVE (pending/confirmed) bookers would fall OUTSIDE the proposed
    audience -- the frontend warns and requires confirmation when this is
    above zero, saves silently when it's zero (owner-ruled)."""

    stranded_count: int


class CancelPracticeRequest(BaseModel):
    """POST /api/v1/practices/{id}/cancel -- optional request body.

    `scope` selects how far a cancellation reaches for a SERIES practice:
      "this"            -- cancel only this occurrence (the default, and the
                           behavior when no body is sent -- preserving the
                           pre-series contract for existing callers).
      "this_and_future" -- cancel this occurrence and every later occurrence of
                           the same series. A non-series practice has no
                           siblings, so it behaves like "this".

    Closed, by-design vocabulary -> Literal (no config indirection), matching
    the feed's duration_bucket / time_of_day.
    """

    scope: Literal["this", "this_and_future"] = "this"


class MasterCancelPracticeRequest(CancelPracticeRequest):
    """POST /api/v1/practices/{id}/cancel by its master or the curator of its
    school: the scope, and (BE-319) the word for a late cancellation of a
    booked practice, where the instance asks for it. An admin's cancellation
    takes the scope alone."""

    late_change: LateChangeConfirmation | None = None


# The values of stream/entry.py EntryState, as the contract writes them.
MeetingState = Literal[
    "ready", "pending", "failed", "no_place", "unavailable", "none"
]


class _NamedPractice:
    """A practice row together with its master's name -- one object for
    from_attributes: the name has no column on the row."""

    def __init__(self, practice: Practice, master_name: str) -> None:
        self._practice = practice
        self.master_name = master_name

    def __getattr__(self, field: str) -> Any:
        return getattr(self._practice, field)


class PracticeResponse(BaseModel):
    """Practice representation returned by all endpoints.

    Calendar taxonomy (direction / style / difficulty) is surfaced here as
    top-level optional fields. The service extracts them from the
    data.taxonomy JSONB sandbox in practice_to_response(). They are optional
    because practices created before the Calendar iteration have an empty
    data sandbox (-> None), and model_validate() on a raw ORM object would
    not populate them otherwise.
    """

    id: UUID
    master_id: UUID
    master_name: str
    # Master avatar (User.avatar_url, synced from Telegram photo_url on login).
    # Populated only by the detail endpoint via _practice_row(); list endpoints
    # leave it None (avatars are not shown on feed cards).
    master_avatar_url: str | None = None
    master_methods: list[str] = []
    practice_type: PracticeType
    status: PracticeStatus
    title: str
    description: str | None
    what_to_prepare: str | None = None
    contraindications: str | None = None
    scheduled_at: datetime
    duration_minutes: int
    timezone: str
    max_participants: int | None
    current_participants: int
    parent_practice_id: UUID | None

    # -- Pricing --
    is_free: bool
    price_cents: int

    @computed_field  # type: ignore[prop-decorator]
    @property
    def currency(self) -> str:
        """The instance's currency (BE-295): a practice has none of its own."""
        return settings.currency

    # -- Calendar taxonomy (extracted from data.taxonomy by the service) --
    direction: str | None = None
    style: str | None = None
    difficulty: str | None = None

    # -- Service kind (BE-318): the column, read by model_validate --
    service_kind: str | None = None

    # -- Audience (Master GROUPS P5, PROMPT №594) --
    # audience_kind: model_validate() auto-populates this from the ORM
    # column (default 'public', same as every practice before this feature).
    # audience_group_names: NOT auto-populated (no ORM relationship) -- the
    # service fills it from practice_audience_group only when audience_kind
    # ='groups'; empty otherwise. Static per-practice data (which groups
    # this practice targets), not a per-viewer flag -- the frontend uses it
    # to compose the "Вы не состоите в группе «...»" check-in error message
    # without a second round-trip.
    #
    # The owning school (BE-74) and the dark-audience flag (P5/GT-12).
    #
    # school_id: the school the practice belongs to, or null.
    # Auto-populated from the column (from_attributes), for every audience
    # -- a public practice of a school is still that school's.
    #
    # school_name: that school's name, or null. NOT auto-populated:
    # filled at the same three call sites as audience_group_names, see
    # school_name_for_practice. Seen by everyone who can read the
    # practice, public ones included (owner ruling, 2026-10-01).
    #
    # audience_unavailable: TRUE when this practice reaches nobody through
    # its school -- the master left it, it was frozen, or it was deleted.
    # It is a fact about the PRACTICE, not about the viewer asking:
    # the same value goes to everyone who can read the response, because
    # "this practice is dark" is not a per-person answer. Always false for
    # the other three kinds; never null, so no consumer has to handle a
    # state that cannot occur.
    #
    # The two are independent on purpose: a frozen school leaves the flag
    # true AND the name set. Without the name the master learns that
    # something is wrong and not what.
    audience_kind: AudienceKind = AudienceKind.PUBLIC
    audience_group_names: list[str] = []
    school_id: UUID | None = None
    school_name: str | None = None
    audience_unavailable: bool = False

    # -- Addressee (BE-368) --
    # addressee_user_id: the one person of a one_on_one practice, or null
    # (any other format; a one_on_one practice still waiting for its
    # link). From the column. Everyone who reads a one_on_one practice may
    # see it: its master, its curator, the addressee himself, the holder of
    # its link -- the practice is nobody else's to read (404).
    # addressee_name: his name -- filled by the detail endpoint for the
    # practice's master and the curator of its school; null otherwise.
    addressee_user_id: UUID | None = None
    addressee_name: str | None = None

    # -- Series meta (E3 batch 2; computed by the service for series roots) --
    # Populated only for a `series` practice whose ROOT carries a recurrence
    # spec; None otherwise (a non-series practice, or a series tag without a
    # spec). The values describe the SERIES (root + children), so every
    # occurrence of one series reports the same trio. recurrence_days are ISO
    # weekday ints (1=Mon..7=Sun); daily is surfaced as the full week [1..7].
    # total_sessions counts the series' occurrences excluding cancelled;
    # completed_sessions is those with status=completed. The master list +
    # detail endpoints fill these; the public feed leaves them None.
    recurrence_days: list[int] | None = None
    total_sessions: int | None = None
    completed_sessions: int | None = None

    # -- Attendance / check-in counts (E12 + aggregate; computed by the
    # service, OWNER-ONLY) --
    # checkin_count is the number of DISTINCT participants who left a PRE
    # check-in for the practice -- the numerator of the card's check-in badge
    # ("N of M"). POST check-ins are a future socket and are not counted.
    # attended / no_show are the booking counts in the ATTENDED / NO_SHOW
    # statuses. All three are filled only where the requester owns the
    # practice: the master's own list (list_master_practices) and the OWNER's
    # detail. The public feed and a non-owner's detail leave them None --
    # no_show is sensitive and is never exposed to a non-owner (the one
    # deviation from the series-meta trio above, which is shown to everyone).
    checkin_count: int | None = None
    attended: int | None = None
    no_show: int | None = None

    # -- Per-user state (computed by the service for the requesting user) --
    # Ephemeral, NOT stored in data JSONB. Default False so model_validate()
    # on a raw ORM object is safe; the service overrides them in feed/detail
    # responses. On master-facing list endpoints they stay False (the master
    # is not a booker of their own practices).
    is_booked: bool = False
    is_paid: bool = False

    created_at: datetime
    updated_at: datetime | None

    # T-35: OUR public link for this practice -- https://<domains.api>/z/{code}.
    # No service's own address leaves the API on any path, so the master's
    # "Копировать" button cannot hand anyone a link that bypasses attendance.
    # Owner-only: populated on the owner's responses alone.
    #
    # That gate is NOT a security boundary, and nothing may be built as if
    # it were: the code is base64url(practice.id.bytes) -- a deterministic
    # function of an id any authenticated user already sees in the feed, so
    # the wrapper adds zero entropy. The one real protection is that the
    # anonymous branch never returns a personal way in, and it rests on the
    # request being anonymous (stream/entry.py's resolve_entry).
    public_link: str | None = None

    # BE-406: whom that link lets in -- "guests" (whoever has it: a free open
    # practice, a company event), "booked" (a paid open one: the page shows
    # it, booking opens it), "own" (for the master's own people: the page
    # names nothing of it). The rule of the page itself (stream/links.py
    # LinkAccess), of what the practice is, not of its state. Null wherever
    # the link is.
    link_access: Literal["guests", "booked", "own"] | None = None

    # BE-422: the practice's meeting, whatever service holds it -- by it a
    # screen decides whether there is anything to press.
    #   ready       -- it can be entered;
    #   pending     -- it is being made;
    #   failed      -- it could not be made; the master may ask again;
    #   no_place    -- no service had a place at this time: the owner alone
    #                  hears it (to others `failed`) and may ask again;
    #   unavailable -- its service is not connected any more;
    #   none        -- the practice has no meeting.
    # Not of the person who looks: his own way in is
    # BookingWithPracticeResponse.entry_state, and GET /{id}/entry.
    entry_state: MeetingState = "none"
    # The practice went on at a later service than the one it began with: the
    # first was down at the creation, or the psychologist moved it (FE-448
    # tells people so).
    meeting_fallback: bool = False
    # Which meeting it is, and whether there is a service further down the
    # list for its master to move it to: POST /{id}/meeting/move takes the
    # generation the button was pressed on.
    meeting_generation: int = 0
    meeting_can_move: bool = False

    # A4 V6 (PROMPT №572): True when create_practice returned an EXISTING
    # practice instead of creating a new one -- either the window-scoped
    # duplicate-submit check (_find_recent_duplicate_practice, PROMPT №559)
    # or the TOCTOU race-lost path (uq_practice_master_title_scheduled_
    # recurrence, A4 V7). Before this field existed, both paths returned a
    # bare PracticeResponse indistinguishable from a freshly created one --
    # the master had no signal that their second submission (a timeout
    # retry, or the losing side of a genuine concurrent double-tap) did NOT
    # create anything new. Only ever True on the create endpoint's
    # response; every other builder call site (update/delete/cancel/list/
    # detail) leaves the schema default.
    deduplicated: bool = False

    model_config = {"from_attributes": True}

    @classmethod
    def from_practice(
        cls, practice: Practice, *, master_name: str,
    ) -> "PracticeResponse":
        """The row with its master's name; the fields without a column keep
        their defaults for the caller to fill."""
        return cls.model_validate(_NamedPractice(practice, master_name))


class PaginatedPracticesResponse(BaseModel):
    """GET /api/v1/practices -- paginated public list."""

    items: list[PracticeResponse]
    total: int
    limit: int
    offset: int


# -- Frontend Backlog A-03: Lightweight practice summary -------------------


class PracticeSummary(BaseModel):
    """Compact practice representation for embedding in related responses.

    Used inside BookingWithPracticeResponse, WaitlistWithPracticeResponse,
    and PurchaseWithPracticeResponse to give the frontend enough data
    for list-view cards without a separate GET /practices/{id} call.

    CR-01: timezone added -- Practice ORM has timezone as NOT NULL,
    model_validate() picks it up automatically via from_attributes.
    Without this field, frontend fell back to Europe/Berlin for all
    practices regardless of actual timezone.

    status added -- lets list views (my bookings, dashboard nearest card)
    tell a live practice from a scheduled one without a separate
    GET /practices/{id} call. Picked up automatically via from_attributes
    (Practice ORM status is NOT NULL with a default).
    """

    id: UUID
    title: str
    practice_type: PracticeType
    status: PracticeStatus
    scheduled_at: datetime
    duration_minutes: int
    timezone: str
    master_id: UUID
    master_name: str
    # B-1 (2026-05-28): direction surfaced so list-view consumers (booking /
    # waitlist / purchase responses) can render the practice icon without a
    # separate GET /practices/{id}. Lives in JSONB data.taxonomy → picked up
    # via from_attributes through the Practice ORM property.
    direction: str | None = None
    # Free/paid signal for list-view cards (dashboard "nearest", my bookings).
    # purchase_id can't distinguish free from paid — create_booking always opens
    # a Purchase, even for free practices — so surface the practice's own price
    # flags. ORM-backed NOT NULL columns, picked up via from_attributes; no
    # population code needed.
    is_free: bool
    price_cents: int

    @computed_field  # type: ignore[prop-decorator]
    @property
    def currency(self) -> str:
        """The instance's currency (BE-295): a practice has none of its own."""
        return settings.currency

    # As PracticeResponse.meeting_fallback; set by from_practice().
    meeting_fallback: bool = False

    model_config = {"from_attributes": True}

    @classmethod
    def from_practice(
        cls,
        practice: Practice,
        *,
        master_name: str,
        meeting_fallback: bool = False,
    ) -> "PracticeSummary":
        """Build a summary from a Practice ORM row -- the single construction
        point for all list-view consumers (bookings / waitlist / purchases).

        Nothing here enters a meeting: a list's button reads whether the
        person can (BookingWithPracticeResponse.entry_state) and opens the
        practice screen.
        """
        summary = cls.model_validate(_NamedPractice(practice, master_name))
        summary.meeting_fallback = meeting_fallback
        return summary


class EntryResolveResponse(BaseModel):
    """GET /api/v1/practices/{id}/entry -- the SERVER's answer to "how does
    this person enter this practice right now", whatever service holds it
    (stream/entry.py, resolve_entry).

    The client renders `kind` and never decides. No URL: 'personal' and 'host'
    enter by POST .../meeting/entry at the moment of entering; 'guest' means
    "not booked -- book first" inside the app; 'no_place' only its master
    hears.

    connector: whose screen shows the call, for 'host' and 'personal' -- a name
    the frontend looks up in its registry; one it does not know is a newer
    server, not an error. meeting_fallback, meeting_generation,
    meeting_can_move: as in PracticeResponse. A person whose call closed asks
    this route again: a greater generation -- the session went on elsewhere;
    the same -- it is over. POST .../meeting/move answers with this schema
    too.
    """

    kind: Literal[
        "personal", "host", "guest", "pending", "failed", "no_place",
        "cancelled", "unavailable", "none",
    ]
    connector: str | None = None
    meeting_fallback: bool = False
    meeting_generation: int = 0
    meeting_can_move: bool = False


class MeetingEntryResponse(BaseModel):
    """POST /api/v1/practices/{id}/meeting/entry -- an entry for THIS person,
    made on this press and stored nowhere.

    connector: as in GET .../entry -- another one when the meeting moved
    between the two. data: what that screen needs, as the connector made it:
    the core and the generic frontend do not look inside. It holds
    credentials: Cache-Control: no-store, and no log.
    """

    connector: str
    data: dict[str, Any]


class MoveMeetingRequest(BaseModel):
    """POST /api/v1/practices/{id}/meeting/move: the generation of the meeting
    the button was pressed on -- a second press moves nothing further."""

    model_config = ConfigDict(extra="forbid")

    meeting_generation: int = Field(ge=1)


class GuestMeetingEntryRequest(BaseModel):
    """POST /api/v1/guest/practices/{code}/meeting/entry: the name the guest
    typed (required) and, on a reconnect, the guest_id the first entry gave."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(max_length=200)
    guest_id: str | None = Field(default=None, max_length=64)


class GuestMeetingEntryResponse(MeetingEntryResponse):
    """The entry and the guest's own id: sent back on every reconnect, so the
    guest stays one person to the service."""

    guest_id: str | None
