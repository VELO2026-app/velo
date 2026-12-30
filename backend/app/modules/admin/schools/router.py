# =============================================================================
# VELO Backend -- Admin Schools Router (P4, GT-9)
# =============================================================================
#
# ENDPOINTS:
#   GET   /api/v1/admin/schools        -- every school, active or frozen;
#         searched and filtered by kind and is_active (BE-331)
#   GET   /api/v1/admin/schools/{id}   -- one school or company (BE-331)
#   PATCH /api/v1/admin/schools/{id}   -- close or open it (BE-247)
#   PUT   /api/v1/admin/schools/{id}/share -- its share of payments (BE-302)
#   PUT   /api/v1/admin/schools/{id}/session-limit -- the consultations a
#         company pays per employee and period (BE-317)
#   GET   /api/v1/admin/schools/{id}/session-limit -- the limit and its
#         employees' use of it (BE-317)
#   PUT   /api/v1/admin/schools/{id}/requisites -- a company's contact
#         address and contract, all three at once (BE-365)
#   POST  /api/v1/admin/schools/{id}/invite -- a company's one link, made
#         when there is none (BE-375)
#   POST  /api/v1/admin/schools/{id}/invite/rotate -- a new link in its
#         place (BE-375)
#   The company's employees -- GET, POST, DELETE
#   /api/v1/admin/schools/{id}/employees and PUT .../{user_id}/note -- are in
#   employees_router.py (BE-315, BE-392).
#
# NO DELETE AND NO RENAME, BY DECISION (TZ 1, Q-ADMINDEL): a school belongs
# to its curator, and the admin's job is to see it, not to run it. The one
# write is a decision taken on purpose (owner 07.12, BE-247): whether the
# school is CLOSED -- its students see and book its own practices only. The
# second (owner 07.12, BE-302): the school's share of what its practices
# are paid -- the platform's terms with the school, not the curator's. The
# third (owner 10.12, BE-317): a closed school's -- a company's -- session
# limit. The fourth (owner 21.12, BE-365): a company's requisites. The
# fifth (BE-375): a company's link, which Goodo hands to the company itself.
#
# SCHOOLS OFF (owner 28.12, BE-120): the list and the card stay -- the admin
# sees what is switched off; everything else here answers 404, as the
# schools' own endpoints do.
#
# AUTH: get_current_admin, like every other endpoint under this prefix.
# SESSION: get_db_reader for the reads; get_db_session for the writes.
#
# The prefix and the "admin" tag are inherited from admin/router.py.
# =============================================================================

from datetime import date
from uuid import UUID

import structlog
from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader, get_db_session
from app.core.instance_time import instance_today
from app.core.options import option_dependency
from app.core.search import SearchText
from app.modules.admin.schools.schemas import (
    AdminSchoolKind,
    AdminSchoolListItem,
    PaginatedAdminSchoolsResponse,
    SchoolSessionLimitResponse,
    SchoolShareResponse,
    SessionLimitUsageResponse,
    SetSchoolClosedRequest,
    SetSchoolClosedResponse,
    SetSchoolRequisitesRequest,
    SetSchoolSessionLimitRequest,
    SetSchoolShareRequest,
)
from app.modules.admin.schools.service import (
    change_company_invite,
    get_company_invite,
    get_school_for_admin,
    get_school_session_limit,
    list_schools_for_admin,
    set_school_closed,
    set_school_requisites,
    set_school_session_limit,
    set_school_share,
)
from app.modules.auth.dependencies import get_current_admin
from app.modules.schools.schemas import SchoolInviteResponse
from app.modules.users.models import User

logger = structlog.get_logger()

router = APIRouter(prefix="/schools")

# Every endpoint here but the list and the card (the header, SCHOOLS OFF).
_SCHOOLS_ON = [option_dependency("schools")]


@router.get("", response_model=PaginatedAdminSchoolsResponse)
async def list_schools_endpoint(
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    search: SearchText = None,
    kind: AdminSchoolKind | None = Query(default=None),
    is_active: bool | None = Query(default=None),
) -> PaginatedAdminSchoolsResponse:
    """Every school on the platform, including the frozen ones.

    For its own members a frozen school is a 404 (I-6), and this listing is
    the only place it can be seen at all; is_active is a field of every row
    and, when the admin asks for it, a filter (BE-331).

    search -- a part of the school's name or of the curator's name, any
    case; %, _ are matched as themselves; trimmed, and empty or blank is no
    search; at most 100 characters, a NUL is refused (core/search.py).
    kind -- school or company (a closed school). total counts what the filters
    let through.
    """
    return await list_schools_for_admin(
        session,
        limit=limit,
        offset=offset,
        search=search,
        kind=kind,
        is_active=is_active,
    )


@router.get("/{school_id}", response_model=AdminSchoolListItem)
async def get_school_endpoint(
    school_id: UUID,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> AdminSchoolListItem:
    """One school or company, active or frozen, in the shape of its row in
    the list (BE-331). 404 school_not_found."""
    return await get_school_for_admin(school_id, session)


@router.patch(
    "/{school_id}", response_model=SetSchoolClosedResponse,
    dependencies=_SCHOOLS_ON,
)
async def set_school_closed_endpoint(
    school_id: UUID,
    body: SetSchoolClosedRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> SetSchoolClosedResponse:
    """Close or open a school (BE-247): a closed school's students see and
    book its own practices only. The answer carries the school as it is now
    and how many confirmed future bookings its students hold outside it --
    they stay; no new ones can be made there. Opening a school clears its
    session limit (BE-317)."""
    return await set_school_closed(school_id, body.is_closed, admin, session)


@router.put(
    "/{school_id}/share", response_model=SchoolShareResponse,
    dependencies=_SCHOOLS_ON,
)
async def set_school_share_endpoint(
    school_id: UUID,
    body: SetSchoolShareRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> SchoolShareResponse:
    """Set the school's share of every paid practice of the school (BE-302).

    It reaches the purchases made from now on; a purchase already made
    keeps the share it took. 404 school_not_found; 422 share_over_100 when
    the school's share and the platform's are over 100 together. The same
    share again writes nothing.
    """
    return await set_school_share(school_id, body.share_percent, admin, session)


@router.put(
    "/{school_id}/session-limit", response_model=SchoolSessionLimitResponse,
    dependencies=_SCHOOLS_ON,
)
async def set_school_session_limit_endpoint(
    school_id: UUID,
    body: SetSchoolSessionLimitRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> SchoolSessionLimitResponse:
    """Set, change or remove the consultations the company pays per
    employee and calendar period (BE-317).

    It reaches the bookings made from now on; a booking made keeps what it
    was decided. 404 school_not_found; 409 school_not_closed -- an open
    school is no company; 422 limit_period_mismatch -- one of the two
    without the other. The same limit again writes nothing.
    """
    return await set_school_session_limit(
        school_id,
        body.session_limit,
        body.period.value if body.period is not None else None,
        admin,
        session,
    )


@router.put(
    "/{school_id}/requisites", response_model=AdminSchoolListItem,
    dependencies=_SCHOOLS_ON,
)
async def set_school_requisites_endpoint(
    school_id: UUID,
    body: SetSchoolRequisitesRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> AdminSchoolListItem:
    """Write down what a company is known by (BE-365): its contact's
    address and its contract's number and day, all three at once; null
    clears one. Any school -- the console shows them for a company. The
    answer is the school's row, as GET /admin/schools/{id} gives it.

    404 school_not_found; 422 address_invalid -- not an address; 422 -- a
    key missing or not of the body, a number over 100 characters, a day
    not YYYY-MM-DD. The same requisites again write nothing.
    """
    return await set_school_requisites(school_id, body, admin, session)


@router.get(
    "/{school_id}/session-limit", response_model=SessionLimitUsageResponse,
    dependencies=_SCHOOLS_ON,
)
async def get_school_session_limit_endpoint(
    school_id: UUID,
    on: date | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> SessionLimitUsageResponse:
    """The company's limit and its employees' use of it in the period of
    the day `on` -- the instance's today when not sent (BE-317). 404
    school_not_found; 409 school_not_closed."""
    return await get_school_session_limit(
        school_id,
        on if on is not None else instance_today(),
        session,
        limit=limit,
        offset=offset,
    )


@router.post(
    "/{school_id}/invite", response_model=SchoolInviteResponse,
    dependencies=_SCHOOLS_ON,
)
async def get_company_invite_endpoint(
    school_id: UUID,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> SchoolInviteResponse:
    """The company's one invite link (BE-375): the very url its curator has
    in the app. A POST, not a GET: a company without a link gets one here.

    404 school_not_found; 409 school_not_closed -- an open school is no
    company; 503 bot_url_not_configured."""
    return SchoolInviteResponse(
        invite_url=await get_company_invite(school_id, admin, session),
    )


@router.post(
    "/{school_id}/invite/rotate", response_model=SchoolInviteResponse,
    dependencies=_SCHOOLS_ON,
)
async def change_company_invite_endpoint(
    school_id: UUID,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> SchoolInviteResponse:
    """Change the company's invite link (BE-375): the old one opens nothing
    from now on, who joined by it stays, the curator gets the new one. Every
    call is a change. Without a link -- one is made. The refusals are the
    link's own (POST .../invite) and leave the old link working."""
    return SchoolInviteResponse(
        invite_url=await change_company_invite(school_id, admin, session),
    )
