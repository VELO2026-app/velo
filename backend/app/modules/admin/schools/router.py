# =============================================================================
# VELO Backend -- Admin Schools Router (P4, GT-9)
# =============================================================================
#
# ENDPOINTS:
#   GET   /api/v1/admin/schools        -- every school, active or frozen
#   PATCH /api/v1/admin/schools/{id}   -- close or open it (BE-247)
#
# NO DELETE AND NO RENAME, BY DECISION (TZ 1, Q-ADMINDEL): a school belongs
# to its curator, and the admin's job is to see it, not to run it. The one
# write is a decision taken on purpose (owner 07.12, BE-247): whether the
# school is CLOSED -- its students see and book its own practices only.
#
# AUTH: get_current_admin, like every other endpoint under this prefix.
# SESSION: get_db_reader for the listing; get_db_session for the PATCH.
#
# The prefix and the "admin" tag are inherited from admin/router.py.
# =============================================================================

from uuid import UUID

import structlog
from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader, get_db_session
from app.modules.admin.schools.schemas import (
    PaginatedAdminSchoolsResponse,
    SetSchoolClosedRequest,
    SetSchoolClosedResponse,
)
from app.modules.admin.schools.service import (
    list_schools_for_admin,
    set_school_closed,
)
from app.modules.auth.dependencies import get_current_admin
from app.modules.users.models import User

logger = structlog.get_logger()

router = APIRouter(prefix="/schools")


@router.get("", response_model=PaginatedAdminSchoolsResponse)
async def list_schools_endpoint(
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> PaginatedAdminSchoolsResponse:
    """Every school on the platform, including the frozen ones.

    is_active carries the difference instead of a filter: for its own
    members a frozen school is a 404 (I-6), and this listing is the only
    place it can be seen at all.
    """
    return await list_schools_for_admin(
        session, limit=limit, offset=offset,
    )


@router.patch("/{school_id}", response_model=SetSchoolClosedResponse)
async def set_school_closed_endpoint(
    school_id: UUID,
    body: SetSchoolClosedRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> SetSchoolClosedResponse:
    """Close or open a school (BE-247): a closed school's students see and
    book its own practices only. The answer carries the school as it is now
    and how many confirmed future bookings its students hold outside it --
    they stay; no new ones can be made there."""
    return await set_school_closed(school_id, body.is_closed, admin, session)
