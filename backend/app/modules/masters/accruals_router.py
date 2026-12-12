# =============================================================================
# VELO Backend -- a master's accruals in his cabinet (BE-306)
# =============================================================================
#
# ENDPOINT:
#   GET /api/v1/masters/me/accruals?month=  -- my month's tiles
#
# What the instance owes the master for a month, at the rates agreed: the
# same tiles the admin sees on his card (admin/finance/accruals_router.py),
# counted by the same finance/accruals.py master_month_accrual -- one form,
# finance/accruals_schemas.py MasterMonthAccrual. Every paid session counts,
# in a school of a company or outside any school, whoever got the client's
# money (owner's ruling 33, 12.12); the wallet is another account.
#
# THE MONTH is a calendar month of the instance (owner's ruling 34, 12.12):
# not sent -- the month of the instance's today (core/instance_time.py
# instance_today), which the client cannot know, its zone being the
# instance's; any month `YYYY-MM` of 2000..2100 may be asked
# (finance/accruals.py MONTH_PATTERN), else 422 -- November's total is
# there on the 1st of December, when December is still empty.
#
# NO OPTION closes it: the accruals are counted from the sessions' outcomes
# and the rates, which an instance has with payments off too, paying its
# masters outside velo -- as the admin's accruals are open.
#
# AUTH: get_current_master -- a verified master in the master's mode. A
# revoked one is a user again (admin/masters/service.py revoke_master) and
# is refused like any user; the admin still sees what he was owed.
# SESSION: get_db_reader -- reads only.
# =============================================================================

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader
from app.core.instance_time import instance_today
from app.modules.auth.dependencies import get_current_master
from app.modules.finance.accruals import MONTH_PATTERN, master_month_accrual
from app.modules.finance.accruals_schemas import MasterMonthAccrual
from app.modules.masters.models import MasterProfile
from app.modules.users.models import User

router = APIRouter(prefix="/api/v1/masters", tags=["master-finance"])


@router.get("/me/accruals", response_model=MasterMonthAccrual)
async def my_accruals_endpoint(
    month: str | None = Query(
        default=None,
        pattern=MONTH_PATTERN,
        description="YYYY-MM, 2000-01..2100-12; the instance's current month "
        "when not sent",
    ),
    master_tuple: tuple[User, MasterProfile] = Depends(get_current_master),
    session: AsyncSession = Depends(get_db_reader),
) -> MasterMonthAccrual:
    """My month's tiles, against the month before."""
    user, _ = master_tuple
    asked = month if month is not None else instance_today().strftime("%Y-%m")
    return await master_month_accrual(session, user.id, asked)
