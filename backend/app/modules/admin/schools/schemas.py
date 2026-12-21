# =============================================================================
# VELO Backend -- Admin Schools Schemas (P4, GT-9)
# =============================================================================
#
# Response shapes for the admin's read-only view of every school on the
# platform. tz-curator-groups.md 5.2 gives the admin six fields and no
# transfer: a hand-over is a deal between two people and the admin is not
# one of them (TZ 1), so a pending offer is deliberately absent here rather
# than shown "in the shadow".
# =============================================================================

import enum
import re
from datetime import date, datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.modules.schools.models import SessionLimitPeriod


class AdminSchoolCuratorRef(BaseModel):
    """The school's owner, as the admin list and card show them.

    Three fields, and not the member-facing avatar_url: the admin list is a
    table, and an avatar would cost a column nobody reads at this density.
    The admin who needs more opens the master's own page.

    telegram_username is how the admin reaches the curator of a company
    (BE-331) -- the person a company is run by. There is no job title, by
    the owner's decision (13.12): no position is kept for a curator, his
    Telegram is shown instead. The username as Telegram gave it at the
    last sign-in (users.credentials), without "@"; null when there is none
    -- no username in Telegram, or an account that signs in by mail only.
    """

    user_id: UUID
    display_name: str
    telegram_username: str | None


class AdminSchoolKind(enum.StrEnum):
    """The kind filter of GET /admin/schools (BE-331). A company is a
    closed school (BE-247, School.is_closed): the screen asks for a school
    or a company, and that a company is a closed school stays the backend's
    rule."""

    SCHOOL = "school"
    COMPANY = "company"


class AdminSchoolListItem(BaseModel):
    """One school in the admin list.

    is_active IS A FIELD, NOT A FILTER, and this is the only place in the
    system where a frozen school is visible at all. For its own members an
    inactive school is indistinguishable from a deleted one (404, I-6) --
    which is right for them and useless for an admin, who is the person
    being asked "why has my school gone quiet". Both kinds live in one
    listing precisely so that question has an answer on screen.

    masters_count counts VISIBLE masters only (kind='master' whose profile
    is verified right now, I-4); students_count counts every kind='student'
    row. Same rule the school page reports, so the two cannot disagree about
    the same school.
    """

    id: UUID
    name: str
    curator: AdminSchoolCuratorRef
    masters_count: int
    students_count: int
    is_active: bool
    # BE-247: a closed school isolates its students -- they see and book
    # the school's own practices only (practices/audience_service.py,
    # closed_school_clause). Set by PATCH /admin/schools/{id}.
    is_closed: bool
    created_at: datetime
    # BE-365: the requisites a company is written down with -- its contact's
    # address, its contract's number and day; null -- not written down. Set
    # by PUT /admin/schools/{id}/requisites, all three at once. Any school
    # may hold them (opening a company keeps them); the console shows them
    # for a company.
    contact_email: str | None
    contract_number: str | None
    contract_date: date | None


# The bound of a contract's number, the column's (schools/models.py).
CONTRACT_NUMBER_MAX_CHARS = 100

# The one form of a contract's day in the body.
_DAY = re.compile(r"\d{4}-\d{2}-\d{2}")


class SetSchoolRequisitesRequest(BaseModel):
    """PUT /admin/schools/{id}/requisites (BE-365): the requisites of a
    company, all three at once -- each key required, null allowed (null
    clears what was written down), nothing else taken (422).

    contact_email -- the address of the company's contact person, by the
    account's rule (auth/email_login.py check_address: trimmed,
    lower-cased, one address; 422 address_invalid), checked by the service;
    empty or blank is null. The bound here is the rule's request bound
    (EmailAddressRequest), the rule's own is ADDRESS_MAX_CHARS.
    contract_number -- trimmed, empty or blank is null, at most 100
    characters after trimming.
    contract_date -- a day, YYYY-MM-DD only: a moment or a number of seconds
    is refused, not read as a day (pydantic's date takes both; its strict
    mode would take neither form of a JSON body, which FastAPI validates in
    python mode -- hence the form checked here, the day then pydantic's)."""

    model_config = ConfigDict(extra="forbid")

    contact_email: str | None = Field(max_length=320)
    contract_number: str | None
    contract_date: date | None

    @field_validator("contract_number")
    @classmethod
    def _contract_number(cls, value: str | None) -> str | None:
        """Trimmed; blank is null; the bound counts what is kept."""
        if value is None:
            return None
        value = value.strip()
        if not value:
            return None
        if len(value) > CONTRACT_NUMBER_MAX_CHARS:
            raise ValueError(
                f"contract_number is at most {CONTRACT_NUMBER_MAX_CHARS} "
                "characters"
            )
        return value

    @field_validator("contract_date", mode="before")
    @classmethod
    def _contract_date(cls, value: object) -> object:
        """A day written YYYY-MM-DD, or null -- nothing else is read."""
        if value is None:
            return None
        if not isinstance(value, str) or not _DAY.fullmatch(value):
            raise ValueError("contract_date is a day, YYYY-MM-DD")
        return value


class PaginatedAdminSchoolsResponse(BaseModel):
    """GET /api/v1/admin/schools."""

    items: list[AdminSchoolListItem]
    total: int
    limit: int
    offset: int


class SetSchoolClosedRequest(BaseModel):
    """PATCH /admin/schools/{id} (BE-247): close or open a school."""

    is_closed: bool


class SetSchoolClosedResponse(BaseModel):
    """The school as it is now, and what closing it leaves behind.

    bookings_outside -- the confirmed, future bookings the school's students
    hold on practices outside this school. Closing does not cancel them (a
    booking already held stays, policy B); from now on the students can make
    no new ones outside the school. The admin sees the number at the moment
    of the decision rather than discovering it later. 0 when opening.
    """

    school: AdminSchoolListItem
    bookings_outside: int


class SetSchoolShareRequest(BaseModel):
    """PUT /admin/schools/{id}/share (BE-302): the school's share of every
    paid practice of the school, whole percent of what the participant
    paid. Strict: a JSON integer (no 10.0, no "10", no true); 0..100, and
    with the platform's share at most 100 (share_over_100)."""

    model_config = ConfigDict(extra="forbid")

    share_percent: int = Field(strict=True, ge=0, le=100)


class SchoolShareResponse(BaseModel):
    """The school's share as it is now, and the platform's beside it: the
    master of the school's practice gets the rest of 100."""

    school_id: UUID
    share_percent: int
    platform_share_percent: int


# -- The session limit of a company (BE-317) --

class SetSchoolSessionLimitRequest(BaseModel):
    """PUT /admin/schools/{id}/session-limit (BE-317): how many
    consultations the company pays per employee and calendar period.

    Both keys are required, nothing else is taken: {session_limit: N,
    period: P} sets the limit, {session_limit: null, period: null} removes
    it -- the company pays every consultation. One without the other is
    422 limit_period_mismatch (admin/schools/service.py
    set_school_session_limit). session_limit is a JSON integer (no 3.0, no
    "3", no true), 0..1000; 0 is a value -- the company pays its events
    only."""

    model_config = ConfigDict(extra="forbid")

    session_limit: int | None = Field(strict=True, ge=0, le=1000)
    period: SessionLimitPeriod | None


class SchoolSessionLimitResponse(BaseModel):
    """The company's session limit as it is now; both null -- none."""

    school_id: UUID
    session_limit: int | None
    period: SessionLimitPeriod | None


class SessionLimitEmployee(BaseModel):
    """One employee's use of the company's limit in the period asked.

    is_student false -- no longer the school's student, but holding a seat
    of the period. used is what the count gives, above the limit included;
    remaining is never below 0. Both null without a limit."""

    user_id: UUID
    display_name: str
    is_student: bool
    used: int | None
    remaining: int | None


class PaginatedSessionLimitEmployees(BaseModel):
    """A page of a company's employees, by name."""

    items: list[SessionLimitEmployee]
    total: int
    limit: int
    offset: int


class SessionLimitUsageResponse(BaseModel):
    """GET /admin/schools/{id}/session-limit (BE-317): the company's limit,
    the period of the day asked, and its employees' use of it. Without a
    limit the period's bounds are null."""

    school_id: UUID
    session_limit: int | None
    period: SessionLimitPeriod | None
    period_start: date | None
    period_end: date | None
    employees: PaginatedSessionLimitEmployees
