# =============================================================================
# VELO Backend -- Admin Practices Schemas (E9 / 4c)
# =============================================================================
#
# Global practices oversight for the admin dashboard.
#
# AdminPracticeListItem:           one row in GET /admin/practices.
# PaginatedAdminPracticesResponse: paginated list.
# AdminRosterEntry:                one participant in the detail roster.
# AdminOutcomeCounts:              the roster's outcomes counted (BE-339).
# AdminPracticeDetailResponse:     GET /admin/practices/{id} (detail + roster).
# SetPracticeServiceKindRequest /
# PracticeServiceKindResponse:     PATCH /admin/practices/{id}/service-kind
#                                  (BE-318).
# SetPracticePriceRequest /
# PracticePriceResponse:           PATCH /admin/practices/{id}/price (BE-346).
# AdminCreatePracticeRequest:      POST /admin/practices -- the master's
#                                  create body, master_id required (BE-373);
#                                  the answer is the master's PracticeResponse.
# AdminUpdatePracticeRequest:      PATCH /admin/practices/{id} -- the fields
#                                  every editor sends, nothing else (BE-398);
#                                  the answer is the master's PracticeResponse.
#
# status is a temporal split ("upcoming" if scheduled_at >= now, else "past").
# Times are raw (scheduled_at + duration_minutes); the frontend formats them.
# roster carries each participant's booking status; the frontend buckets it
# (upcoming -> registered = all; past -> present=attended / absent=no_show).
# Class names are Admin-prefixed to avoid OpenAPI component-name collisions.
# =============================================================================

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.modules.practices.late_changes import LateChangeItem
from app.modules.practices.models import PracticeType
from app.modules.practices.schemas import (
    CreatePracticeRequest,
    PracticeEditFields,
)
from app.modules.practices.service_kind_models import SERVICE_KIND_VALUE_LENGTH


class AdminPracticeListItem(BaseModel):
    """One practice in the global admin list."""

    id: UUID
    title: str
    direction: str | None
    master_name: str
    master_verified: bool
    scheduled_at: datetime
    duration_minutes: int
    booked: int
    capacity: int | None
    # "upcoming" | "past" by its time; "draft" for a draft -- only
    # scope=draft lists one (BE-404).
    status: str
    timezone: str  # IANA tz of the practice; FE renders local wall-clock time
    # BE-254. master_id: two masters may share a name, the filter takes the
    # id. practice_type: the format (practices/models.py PracticeType).
    # price_cents: 0 -- free; currency: the instance's.
    master_id: UUID
    practice_type: PracticeType
    price_cents: int
    currency: str


class PaginatedAdminPracticesResponse(BaseModel):
    """GET /api/v1/admin/practices -- paginated, scope-filtered list."""

    items: list[AdminPracticeListItem]
    total: int
    limit: int
    offset: int


class AdminPracticeCounts(BaseModel):
    """GET /api/v1/admin/practices/counts -- the tabs of the practices list,
    under its filters (BE-254). all holds no drafts: they are a tab of their
    own."""

    all: int
    upcoming: int
    past: int
    draft: int


class AdminRosterEntry(BaseModel):
    """One booking of a practice's roster -- cancelled ones too since BE-245:
    a late cancel is a paid session, an early one is not, and the admin sees
    both with the outcome that says which."""

    booking_id: UUID
    user_id: UUID
    name: str
    avatar_url: str | None
    status: str  # booking status: confirmed / attended / no_show / cancelled
    # BE-245: the session's outcome -- attended / late_cancel / no_show /
    # not_billable -- or null while it is not decided yet (the practice has
    # not ended, its service has not told). decided_by: system / admin; reason:
    # the admin's, when corrected.
    outcome: str | None
    outcome_decided_by: str | None
    outcome_reason: str | None
    # BE-318: the service kind the outcome snapshotted -- the practice's at
    # that moment, not now; null while there is no outcome, or for a
    # practice that had no kind. Defaulted, so optional in generated.ts:
    # the console's typed fixtures of this entry predate it and are the
    # frontend line's to extend.
    outcome_service_kind: str | None = None
    # BE-339 -- what the session card shows without computing anything; no
    # defaults: each is in every answer, so required in generated.ts.
    # billable: the outcome is one of BILLABLE_OUTCOMES (attended,
    # late_cancel, no_show); null while there is no outcome, and for every
    # booking of a company event (owner ruling 41: the company pays the
    # event as a whole, the mark of one booking means nothing for money).
    billable: bool | None
    # segment: the outcome's snapshot, b2b / b2c; null while no outcome.
    segment: Literal["b2b", "b2c"] | None
    # company_name: the company of the snapshot (a b2b outcome's school),
    # its name now -- a deleted school's from its latest invoice mark that
    # holds one (admin/finance/invoices.py company_names); null for b2c, no
    # outcome, or a deleted company no mark names.
    company_name: str | None
    # cancelled_at: when the booking was cancelled; null if it was not.
    cancelled_at: datetime | None
    # telegram_username: users.credentials.telegram_username, trimmed,
    # without "@" (the screen adds it); null when the key is missing, null,
    # blank or not a string. The same field, the same form, as the curator's
    # Telegram of the admin's schools (BE-331).
    telegram_username: str | None


class CorrectOutcomeRequest(BaseModel):
    """PATCH /admin/bookings/{id}/outcome (BE-245): an admin's correction."""

    outcome: Literal["attended", "late_cancel", "no_show", "not_billable"]
    reason: str = Field(min_length=1, max_length=1000)

    @field_validator("reason")
    @classmethod
    def _reason_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("a correction names its reason")
        return value.strip()


class CorrectOutcomeResponse(BaseModel):
    booking_id: UUID
    outcome: str
    decided_by: str
    reason: str | None


class AdminOutcomeCounts(BaseModel):
    """The outcomes of a practice's roster counted (BE-339), cancelled
    bookings' too. billable -- the bookings whose billable is true; null
    for a company event, where every booking's billable is null (owner
    ruling 41)."""

    attended: int
    late_cancel: int
    no_show: int
    not_billable: int
    billable: int | None


class AdminPracticeDetailResponse(BaseModel):
    """GET /api/v1/admin/practices/{id} -- detail + attendance + roster."""

    id: UUID
    title: str
    direction: str | None
    # BE-318: the practice's service kind now; null -- none. Defaulted for
    # the same reason as AdminRosterEntry.outcome_service_kind.
    service_kind: str | None = None
    master_name: str
    master_verified: bool
    scheduled_at: datetime
    duration_minutes: int
    booked: int
    capacity: int | None
    status: str  # "upcoming" | "past"
    timezone: str  # IANA tz of the practice; FE renders local wall-clock time
    attended: int
    roster: list[AdminRosterEntry]
    # BE-339. outcome_counts: null while no booking has an outcome.
    outcome_counts: AdminOutcomeCounts | None
    # company_event: the practice is an event for a company NOW
    # (finance/events.py company_of_event -- the predicate of the company's
    # invoice and the accruals): billed per event, its school closed.
    company_event: bool
    # late_cancel_threshold_hours: the instance's settings now
    # (cancellation_deadline_hours) -- the rule the next cancel is judged by.
    late_cancel_threshold_hours: int
    # BE-319: the late cancellation and moves of a booked practice by its
    # master or curator, with the reasons given; [] -- none.
    late_changes: list[LateChangeItem]


class SetPracticeServiceKindRequest(BaseModel):
    """PATCH /admin/practices/{id}/service-kind (BE-318): the admin sets the
    kind of one practice. The key is required; null is "no kind", which the
    rule refuses while the catalog has an active one."""

    model_config = ConfigDict(extra="forbid")

    service_kind: str | None = Field(
        min_length=1, max_length=SERVICE_KIND_VALUE_LENGTH,
    )


class PracticeServiceKindResponse(BaseModel):
    practice_id: UUID
    service_kind: str | None


# The column practice.price_cents is an int4 (practices/models.py): a price
# above it is not a price the database can hold.
PRICE_CENTS_MAX = 2_147_483_647


class SetPracticePriceRequest(BaseModel):
    """PATCH /admin/practices/{id}/price (BE-346): the admin sets the price
    of one practice -- the whole pricing state, both keys required, by type
    (strict: no "500", no 1.0, no 1 for true). A free practice costs 0: a
    body that is free AND names a price above 0 contradicts itself and is
    refused here (422), not resolved to 0 as the master's edit resolves it
    -- this route is new and has no client to keep."""

    model_config = ConfigDict(extra="forbid", strict=True)

    is_free: bool
    price_cents: int = Field(ge=0, le=PRICE_CENTS_MAX)

    @model_validator(mode="after")
    def _free_costs_nothing(self) -> "SetPracticePriceRequest":
        if self.is_free and self.price_cents != 0:
            raise ValueError("a free practice has price_cents 0")
        return self


class PracticePriceResponse(BaseModel):
    practice_id: UUID
    is_free: bool
    price_cents: int


# -- Attendance by the services (E21 step G, PROMPT №521; BE-401, BE-422) --


class AdminBookingAttendance(BaseModel):
    """One booking's attendance by the services that held the practice, for
    reconciliation."""

    booking_id: UUID
    user_id: UUID
    user_name: str
    status: str  # confirmed / attended / no_show / cancelled
    minutes_present: int | None
    attendance_decided_via: str | None  # service_report / legacy_proxy / null


class AdminUnmatchedRow(BaseModel):
    """One row of a service's report nobody of ours was recognized in, made
    visible (E21 plan sec 6). Not masked: this is an authenticated admin
    surface."""

    presence_id: UUID
    contact_email: str | None
    joined_at: datetime | None
    left_at: datetime | None
    duration_seconds: int | None


class AdminPracticeMeeting(BaseModel):
    """One meeting of the practice, the first to the current one.

    connection, connector: the service of the passport it is at, null while no
    place was taken. status: stream/models.py MeetingStatus. last_sync_error:
    what the service last refused, in words with no secret in them."""

    generation: int
    connection: str | None
    connector: str | None
    status: str
    last_sync_error: str | None


class AdminAttendanceResponse(BaseModel):
    """GET /api/v1/admin/practices/{id}/attendance.

    meetings: empty -- the practice never asked for one. report_ingested: the
    attendance was decided by its services or at the deadline
    (stream/attendance.py)."""

    practice_id: UUID
    meetings: list[AdminPracticeMeeting]
    report_ingested: bool
    bookings: list[AdminBookingAttendance]
    unmatched: list[AdminUnmatchedRow]
    unmatched_count: int


# -- The stream services (BE-422) --


class AdminStreamService(BaseModel):
    """One connected service. limit: practices at once, null -- no limit;
    now: practices running on it now."""

    name: str
    order: int
    connector: str
    limit: int | None
    now: int


class AdminStreamServicesResponse(BaseModel):
    """GET /api/v1/admin/stream-services: what the passport connected, the
    main service first. Read only: a service is added, removed and reordered
    in the passport. problems: the connections that are off, each by its name
    -- never a value of its settings."""

    services: list[AdminStreamService]
    problems: list[str]


class AdminCreatePracticeRequest(CreatePracticeRequest):
    """POST /admin/practices -- the master's own create body, the same
    rules (BE-373, owner 15.12: what a master may create, an admin may
    create for any master), and the master it is for, required."""

    # The verified master the practice is for -- never the admin himself
    # (400 admin_own_practice: his own goes by the master's path).
    master_id: UUID


class AdminUpdatePracticeRequest(PracticeEditFields):
    """PATCH /admin/practices/{id} -- an admin edits any master's practice
    (BE-398; owner 15.12, ruling 51: what a master may do with his
    practice, an admin may do with any master's), by the master's rules.

    The fields every editor sends (practices/schemas.py PracticeEditFields)
    and nothing else: the status, the price and the service kind are 422
    here, not dropped. The price and the service kind have the admin's own
    routes (PATCH .../price, BE-346; PATCH .../service-kind, BE-318), each
    with its rule and its word to the master; an admin publishes nobody's
    draft and deletes one by DELETE /admin/practices/{id}."""

    model_config = ConfigDict(extra="forbid")
