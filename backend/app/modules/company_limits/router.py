# =============================================================================
# VELO Backend -- the sessions a company pays: the app's endpoint (BE-317)
# =============================================================================
#
# ENDPOINTS:
#   GET /api/v1/company-sessions/me -- the caller's limit, used and
#       remaining in every company he is an employee of now
#
# What a booking of a practice will cost him is the price preview's
# (payments/purchase_router.py preview-purchase): 0 and company_school_id
# when the company pays it, else the practice's price -- the same decision
# the booking takes (company_limits/service.py decide_payer).
#
# AUTH: get_current_user. SESSION: get_db_reader.
# =============================================================================

from datetime import date

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader
from app.core.instance_time import instance_today
from app.modules.auth.dependencies import get_current_user
from app.modules.company_limits.schemas import (
    CompanySessionsItem,
    CompanySessionsResponse,
)
from app.modules.company_limits.service import sessions_of_employee
from app.modules.users.models import User

router = APIRouter(prefix="/api/v1/company-sessions", tags=["company-sessions"])


@router.get("/me", response_model=CompanySessionsResponse)
async def my_company_sessions_endpoint(
    on: date | None = Query(default=None),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> CompanySessionsResponse:
    """The caller's session limit in each company he is an employee of now,
    in the period of the day `on` -- the instance's today when not sent."""
    found = await sessions_of_employee(
        session, user.id, on if on is not None else instance_today(),
    )
    return CompanySessionsResponse(
        items=[CompanySessionsItem(**vars(item)) for item in found],
    )
