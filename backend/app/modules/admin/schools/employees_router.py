# =============================================================================
# VELO Backend -- Admin: a company's employees (BE-315)
# =============================================================================
#
# ENDPOINTS:
#   GET    /api/v1/admin/schools/{id}/employees           -- the company's
#          students, members and excluded, with their addresses
#   POST   /api/v1/admin/schools/{id}/employees           -- bind a person
#          by his confirmed email
#   DELETE /api/v1/admin/schools/{id}/employees/{user_id} -- exclude one
#
# A company is a closed school (BE-247): every endpoint here answers 404
# school_not_found and 409 school_not_closed for anything else. The list
# and the binding are not the school's edits, which the admin does not
# make (admin/schools/router.py, Q-ADMINDEL): they are the platform's
# decisions about a person in a company, as closing a school (BE-247) and
# its share (BE-302) are about the school.
#
# AUTH: get_current_admin, like every other endpoint under this prefix.
# SESSION: get_db_reader for the read; get_db_session for the writes.
#
# The prefix and the "admin" tag are inherited from admin/router.py.
# =============================================================================

from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader, get_db_session
from app.modules.admin.schools.employees_schemas import (
    AdminEmployeeStatus,
    BindEmployeeRequest,
    BindEmployeeResponse,
    PaginatedAdminCompanyEmployees,
)
from app.modules.admin.schools.service import (
    bind_company_employee,
    exclude_company_employee,
    list_company_employees,
)
from app.modules.auth.dependencies import get_current_admin
from app.modules.users.models import User

router = APIRouter(prefix="/schools")


@router.get(
    "/{school_id}/employees", response_model=PaginatedAdminCompanyEmployees,
)
async def list_company_employees_endpoint(
    school_id: UUID,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    search: str | None = Query(default=None, max_length=100),
    status: AdminEmployeeStatus | None = Query(default=None),
) -> PaginatedAdminCompanyEmployees:
    """The company's employees -- its students -- newest first: name,
    confirmed email, Telegram, the day they joined, member or excluded
    (BE-315). search -- a part of the name or of the address, any case;
    %, _ matched as themselves; trimmed, empty or blank is no search; at
    most 100 characters. status -- member or excluded. total counts what
    the filters let through."""
    return await list_company_employees(
        school_id,
        session,
        limit=limit,
        offset=offset,
        search=search,
        status=status,
    )


@router.post("/{school_id}/employees", response_model=BindEmployeeResponse)
async def bind_company_employee_endpoint(
    school_id: UUID,
    body: BindEmployeeRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> BindEmployeeResponse:
    """Bind the person with this confirmed email to the company as its
    student (BE-315). outcome: joined; already_member -- nothing written;
    restored -- an excluded employee back as he was. 422 address_invalid;
    404 email_not_registered -- nobody has this address, the person signs
    up first; 409 own_school -- the curator; 409 already_master -- a master
    of the school; 409 blocked_as_master -- blocked here as a master."""
    return await bind_company_employee(school_id, body.email, admin, session)


@router.delete("/{school_id}/employees/{user_id}", status_code=204)
async def exclude_company_employee_endpoint(
    school_id: UUID,
    user_id: UUID,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> Response:
    """Exclude an employee (BE-315): blocked in the company, his future
    bookings of its practices cancelled and what he paid himself refunded
    in full; the company's sessions are 0 to refund. 204 for an employee
    already excluded too. 404 employee_not_found -- no student of this
    company (a master of the school included); 409 cannot_block_curator."""
    await exclude_company_employee(school_id, user_id, admin, session)
    return Response(status_code=204)
