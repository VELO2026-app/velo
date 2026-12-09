# =============================================================================
# VELO Backend -- Admin finance router: prices and rates (BE-246)
# =============================================================================
#
# ENDPOINTS (paths of the frontend's proposed contract, FE-356 / FE-357):
#   GET  /api/v1/admin/finance/prices                       -- the screen
#   POST /api/v1/admin/finance/prices/b2c-consultation      -- B2C tariff
#   POST /api/v1/admin/finance/prices/default-master-rate   -- default rate
#   GET  /api/v1/admin/finance/masters/{master_id}/rate     -- a master's own
#   POST /api/v1/admin/finance/masters/{master_id}/rate
#   GET  /api/v1/admin/finance/companies/{company_id}/price -- a company's
#   POST /api/v1/admin/finance/companies/{company_id}/price
#
# A POST takes {amount_cents, effective_from} and answers the target as it
# now stands (PricedResponse). Refusals: 404 company_not_found /
# master_not_found, 422 not_a_company (a school that is not closed), 422 of
# the body's validation. No "value on a day" endpoint: that is the reports'
# own reading (finance/prices.py), not a screen's (BE-246 gate).
#
# AUTH: get_current_admin -- the admin is the owner, every admin sees the
# money (owner ruling 09.12, BE-301 cancelled).
# SESSION: get_db_reader for a GET; get_db_session for a POST, which answers
# from the same write session after its write.
#
# The prefix /api/v1/admin and the "admin" tag come from admin/router.py.
# =============================================================================

from uuid import UUID

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader, get_db_session
from app.modules.admin.finance.schemas import (
    FinancePricesResponse,
    PriceChangeRequest,
    PricedResponse,
)
from app.modules.admin.finance.service import (
    company_price,
    finance_prices,
    master_rate,
    set_company_price,
    set_instance_price,
    set_master_rate,
)
from app.modules.auth.dependencies import get_current_admin
from app.modules.finance.models import PriceKind
from app.modules.users.models import User

router = APIRouter(prefix="/finance")


@router.get("/prices", response_model=FinancePricesResponse)
async def get_finance_prices(
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> FinancePricesResponse:
    """The B2C tariff, the default rate, the masters by their rate today
    and every company with its price today."""
    return await finance_prices(session)


@router.post("/prices/b2c-consultation", response_model=PricedResponse)
async def set_b2c_consultation(
    body: PriceChangeRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> PricedResponse:
    """The B2C tariff of a consultation from a day on (applied by BE-317)."""
    return await set_instance_price(session, admin, PriceKind.B2C_CONSULTATION, body)


@router.post("/prices/default-master-rate", response_model=PricedResponse)
async def set_default_master_rate(
    body: PriceChangeRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> PricedResponse:
    """The rate of a master without one of their own, from a day on."""
    return await set_instance_price(
        session, admin, PriceKind.DEFAULT_MASTER_RATE, body,
    )


@router.get("/masters/{master_id}/rate", response_model=PricedResponse)
async def get_master_rate(
    master_id: UUID,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> PricedResponse:
    """A master's own rate with its history (the default is not in it)."""
    return await master_rate(session, master_id)


@router.post("/masters/{master_id}/rate", response_model=PricedResponse)
async def post_master_rate(
    master_id: UUID,
    body: PriceChangeRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> PricedResponse:
    """A master's own rate from a day on."""
    return await set_master_rate(session, admin, master_id, body)


@router.get("/companies/{company_id}/price", response_model=PricedResponse)
async def get_company_price(
    company_id: UUID,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> PricedResponse:
    """A company's price of a participant-session with its history."""
    return await company_price(session, company_id)


@router.post("/companies/{company_id}/price", response_model=PricedResponse)
async def post_company_price(
    company_id: UUID,
    body: PriceChangeRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> PricedResponse:
    """A company's price from a day on; a closed school only."""
    return await set_company_price(session, admin, company_id, body)
