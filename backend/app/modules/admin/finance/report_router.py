# =============================================================================
# VELO Backend -- Admin finance: the month report router (BE-250)
# =============================================================================
#
# ENDPOINT:
#   GET /api/v1/admin/finance/report?month=YYYY-MM
#
# The count is admin/finance/report.py's. A month of another form, or out of
# 2000-01..2100-12 (finance/accruals.py MONTH_PATTERN), is
# 422; a month without anything is 200 with zeros.
#
# AUTH: get_current_admin -- every admin sees the money (owner ruling 09.12).
# SESSION: get_db_reader -- read-only.
# The prefix /api/v1/admin and the "admin" tag come from admin/router.py;
# /finance/report is this module's own (plan of the line, section 4).
# =============================================================================

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader
from app.modules.admin.finance.report import month_report
from app.modules.admin.finance.report_schemas import MonthReport
from app.modules.auth.dependencies import get_current_admin
from app.modules.finance.accruals import MONTH_PATTERN
from app.modules.users.models import User

router = APIRouter(prefix="/finance/report")


@router.get("", response_model=MonthReport)
async def get_month_report(
    month: str = Query(
        pattern=MONTH_PATTERN, description="YYYY-MM, 2000-01..2100-12",
    ),
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> MonthReport:
    """Revenue B2B and B2C, the masters' costs and the margin of a month,
    with the series of the six months it ends."""
    return await month_report(session, month)
