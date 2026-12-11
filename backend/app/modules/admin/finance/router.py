# =============================================================================
# VELO Backend -- Admin finance router: prices and rates (BE-246)
# =============================================================================
#
# ENDPOINTS (paths of the frontend's proposed contract, FE-356 / FE-357):
#   GET  /api/v1/admin/finance/prices                       -- the screen
#   POST /api/v1/admin/finance/prices/default-practice-price -- a new paid
#                                                            practice's price
#   POST /api/v1/admin/finance/prices/default-master-rate   -- default rate
#   GET  /api/v1/admin/finance/masters/{master_id}/rate     -- a master's own
#   POST /api/v1/admin/finance/masters/{master_id}/rate
#   GET  /api/v1/admin/finance/companies/{company_id}/price -- a company's
#   POST /api/v1/admin/finance/companies/{company_id}/price
#   GET  /api/v1/admin/finance/invoices?month=&half=        -- BE-248
#   GET  /api/v1/admin/finance/invoices/{company_id}?month=&half=
#   PUT  /api/v1/admin/finance/invoices/{company_id}?month=&half=
# The terms of an event for a company (BE-323) are served by
# admin/finance/events_router.py: /api/v1/admin/finance/events/{practice_id}.
#
# INVOICES (BE-248, admin/finance/invoices.py): month `YYYY-MM` of the years
# 2000..2100, half 1 or 2, else 422. Refusals: 404 company_not_found (an
# id no school, outcome or mark knows), 404 invoice_not_found (marking an
# invoice with no billable session and no event, BE-323), 409 period_open
# (the half still runs),
# 409 price_missing (marking an invoice a price is missing from).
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

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader, get_db_session
from app.modules.admin.finance.invoices import (
    Half,
    company_invoice,
    half_of,
    list_invoices,
    set_invoice_issued,
)
from app.modules.admin.finance.schemas import (
    CompanyInvoiceDetail,
    CompanyInvoiceRow,
    CompanyInvoices,
    FinancePricesResponse,
    PriceChangeRequest,
    PricedResponse,
    SetInvoiceIssuedRequest,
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
    """The default price of a practice, the default rate, the masters by
    their rate today and every company with its price today."""
    return await finance_prices(session)


@router.post("/prices/default-practice-price", response_model=PricedResponse)
async def set_default_practice_price(
    body: PriceChangeRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> PricedResponse:
    """The price a new paid practice starts with, from a day on (BE-344).
    The master reads it for his form (masters/finance_router.py); a
    practice already made keeps its own price."""
    return await set_instance_price(
        session, admin, PriceKind.DEFAULT_PRACTICE_PRICE, body,
    )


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


# -- Invoices to companies (BE-248) -------------------------------------------

# The years a month may name: local midnights beyond them would leave the
# range of datetime (core/instance_time.py instance_day_bounds).
_MONTH = r"^(20\d{2}|2100)-(0[1-9]|1[0-2])$"


def _half(
    month: str = Query(pattern=_MONTH, description="YYYY-MM, 2000-01..2100-12"),
    # A string of one digit, not an int: lax int parsing would take "1.0".
    half: str = Query(
        pattern=r"^[12]$", description="1: days 1-15; 2: day 16 to the end",
    ),
) -> Half:
    return half_of(month, int(half))


@router.get("/invoices", response_model=CompanyInvoices)
async def get_invoices(
    period: Half = Depends(_half),
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> CompanyInvoices:
    """Every company's invoice of a half-month, with the totals."""
    return await list_invoices(session, period)


@router.get("/invoices/{company_id}", response_model=CompanyInvoiceDetail)
async def get_invoice(
    company_id: UUID,
    period: Half = Depends(_half),
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> CompanyInvoiceDetail:
    """One company's invoice of a half-month with every billable session."""
    return await company_invoice(session, company_id, period)


@router.put("/invoices/{company_id}", response_model=CompanyInvoiceRow)
async def put_invoice_issued(
    company_id: UUID,
    body: SetInvoiceIssuedRequest,
    period: Half = Depends(_half),
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> CompanyInvoiceRow:
    """Mark a company's invoice of a half-month issued, or take it back."""
    return await set_invoice_issued(session, admin, company_id, period, body.issued)
