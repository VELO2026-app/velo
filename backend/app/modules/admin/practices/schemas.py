# =============================================================================
# VELO Backend -- Admin Practices Schemas (E9 / 4c)
# =============================================================================
#
# Global practices oversight for the admin dashboard.
#
# AdminPracticeListItem:           one row in GET /admin/practices.
# PaginatedAdminPracticesResponse: paginated list.
# AdminRosterEntry:                one participant in the detail roster.
# AdminPracticeDetailResponse:     GET /admin/practices/{id} (detail + roster).
# SetPracticeServiceKindRequest /
# PracticeServiceKindResponse:     PATCH /admin/practices/{id}/service-kind
#                                  (BE-318).
# SetPracticePriceRequest /
# PracticePriceResponse:           PATCH /admin/practices/{id}/price (BE-346).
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
    status: str  # "upcoming" | "past"
    timezone: str  # IANA tz of the practice; FE renders local wall-clock time


class PaginatedAdminPracticesResponse(BaseModel):
    """GET /api/v1/admin/practices -- paginated, scope-filtered list."""

    items: list[AdminPracticeListItem]
    total: int
    limit: int
    offset: int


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
    # not ended, Zoom has not reported). decided_by: system / admin; reason:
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


# -- Zoom attendance (E21 step G, PROMPT №521) --


class AdminZoomBookingAttendance(BaseModel):
    """One booking's Zoom-derived attendance totals, for reconciliation."""

    booking_id: UUID
    user_id: UUID
    user_name: str
    status: str  # confirmed / attended / no_show / cancelled
    zoom_minutes_present: int | None
    attendance_decided_via: str | None  # zoom_report / legacy_proxy / null


class AdminZoomUnmatchedRow(BaseModel):
    """One raw report row Zoom sent us that we could not attribute to any
    known registrant -- the unmatched bucket, made visible (E21 plan sec 6).
    Not masked: this is an authenticated admin surface, not the throwaway
    probe's chat-paste output."""

    segment_id: UUID
    user_email: str | None
    join_time: datetime | None
    leave_time: datetime | None
    duration_seconds: int | None


class AdminZoomAttendanceResponse(BaseModel):
    """GET /api/v1/admin/practices/{id}/zoom-attendance."""

    practice_id: UUID
    zoom_meeting_status: str | None  # null if no ZoomMeeting row exists at all
    report_ingested: bool
    bookings: list[AdminZoomBookingAttendance]
    unmatched: list[AdminZoomUnmatchedRow]
    unmatched_count: int
    # PK-Z2: ZoomMeeting.last_sync_error, previously write-only (16 assignment
    # sites, zero readers). Raw, whatever English the backend recorded --
    # this project has no error-translation layer (B8) and this is a
    # trusted admin-only surface, not a user-facing one.
    last_sync_error: str | None
