# =============================================================================
# VELO Backend -- Admin: a master's «Мои ученики» (BE-398)
# =============================================================================
#
# ENDPOINTS:
#   GET /api/v1/admin/masters/{master_id}/students -- the master's own list
#       «Мои ученики», as he sees it himself (GET /masters/me/students):
#       the same people, the same form, the same search and pages.
#
# WHY. An admin creates a «Личная» for a master's client (POST
# /admin/practices with addressee_user_id, BE-373, BE-368); its addressee
# is one of the master's «Мои ученики» (owner's ruling 54, checked by
# one_on_one_service.check_addressee -> is_my_student), so the admin picks
# him from that very list -- one definition (masters/students_service.py
# my_students_select), no second copy.
#
# A FILE OF ITS OWN beside admin/masters/router.py: the master's list is
# read as it is (list_master_students), and a master is the verified one
# by his profile, not by users.role (masters/service.py
# is_master_verified) -- anybody else, no such user included, is one 404
# master_not_found, as the admin's other per-master route answers
# (POST /admin/masters/{id}/students-invite).
#
# AUTH: get_current_admin. SESSION: get_db_reader (read-only, P-01).
# =============================================================================

from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader
from app.core.exceptions import NotFoundError
from app.modules.auth.dependencies import get_current_admin
from app.modules.masters.service import is_master_verified
from app.modules.masters.students_schemas import (
    PaginatedStudentsResponse,
    StudentListItem,
)
from app.modules.masters.students_service import list_master_students
from app.modules.users.models import User

router = APIRouter(prefix="/masters")


@router.get(
    "/{master_id}/students", response_model=PaginatedStudentsResponse,
)
async def list_master_students_for_admin_endpoint(
    master_id: UUID,
    search: str | None = Query(default=None, min_length=1, max_length=100),
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> PaginatedStudentsResponse:
    """The master's «Мои ученики» (BE-398): who attended a practice of his
    and who joined by his link, most-attended first -- the list he sees
    himself, for the admin to pick the addressee of a «Личная» from. 404
    master_not_found -- no such user, no master profile, not verified."""
    if not await is_master_verified(master_id, session):
        raise NotFoundError("Master not found", code="master_not_found")
    items, total = await list_master_students(
        master_id, session, search=search, limit=limit, offset=offset,
    )
    return PaginatedStudentsResponse(
        items=[StudentListItem(**item) for item in items],
        total=total,
        limit=limit,
        offset=offset,
    )
