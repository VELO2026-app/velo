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

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class AdminSchoolCuratorRef(BaseModel):
    """The school's owner, as the admin list shows them.

    Two fields, not the member-facing three: the admin list is a table, and
    avatar_url would cost a column nobody reads at this density. The admin
    who needs more opens the master's own page.
    """

    user_id: UUID
    display_name: str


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
