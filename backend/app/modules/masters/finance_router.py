# =============================================================================
# VELO Backend -- Master Finance Router (E2)
# =============================================================================
#
# Master-facing income + transactions, projected from master_ledger; and
# the price a new paid practice starts with (BE-344).
#
# ENDPOINTS:
#   GET /api/v1/masters/me/income        -- period income + delta vs previous
#   GET /api/v1/masters/me/transactions  -- title-tagged transaction feed
#   GET /api/v1/masters/me/default-practice-price -- the form's starting price
#
# AUTH: get_current_master on all endpoints (verified master only).
# SESSION: get_db_reader -- read-only.
# =============================================================================

from typing import Literal

import structlog
from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db_reader
from app.core.instance_time import instance_today
from app.core.options import option_dependency
from app.modules.auth.dependencies import get_current_master
from app.modules.finance.models import PriceKind
from app.modules.finance.prices import price_on
from app.modules.masters.finance_schemas import (
    DefaultPracticePriceResponse,
    IncomeResponse,
    MasterTransactionItem,
    PaginatedTransactionsResponse,
)
from app.modules.masters.finance_service import (
    get_master_income,
    list_master_transactions,
)
from app.modules.masters.models import MasterProfile
from app.modules.users.models import User

logger = structlog.get_logger()

router = APIRouter(
    prefix="/api/v1/masters",
    tags=["master-finance"],
    # BE-182: the option `payments` closes this router (app/core/options.py).
    dependencies=[option_dependency("payments")],
)


@router.get("/me/income", response_model=IncomeResponse)
async def get_my_income_endpoint(
    period: Literal["week", "month", "quarter"] = Query(default="week"),
    master_tuple: tuple[User, MasterProfile] = Depends(get_current_master),
    session: AsyncSession = Depends(get_db_reader),
) -> IncomeResponse:
    """Income for the current calendar period + delta against the previous one.

    The signed sum of the tagged movements (finance_service.py, THE TAGGED
    MOVEMENTS). The period is
    a calendar week (Mon..Sun), month or quarter -- bounds come from
    core.periods, same as the dashboard grid; delta_pct is null on the first
    period.
    """
    user, _profile = master_tuple
    data = await get_master_income(user.id, period, session)
    return IncomeResponse(**data)


@router.get("/me/transactions", response_model=PaginatedTransactionsResponse)
async def list_my_transactions_endpoint(
    master_tuple: tuple[User, MasterProfile] = Depends(get_current_master),
    session: AsyncSession = Depends(get_db_reader),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> PaginatedTransactionsResponse:
    """List my transactions (title-tagged ledger movements, newest first)."""
    user, _profile = master_tuple
    items, total = await list_master_transactions(
        user.id, session, limit=limit, offset=offset,
    )
    return PaginatedTransactionsResponse(
        items=[MasterTransactionItem(**row) for row in items],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/me/default-practice-price", response_model=DefaultPracticePriceResponse,
)
async def get_default_practice_price_endpoint(
    master_tuple: tuple[User, MasterProfile] = Depends(get_current_master),
    session: AsyncSession = Depends(get_db_reader),
) -> DefaultPracticePriceResponse:
    """The price the admin set for a new paid practice, holding on the
    instance's today (BE-344, finance/prices.py); null when none holds yet.

    The form of a new practice starts its price with it -- the master's,
    or a curator's for a master of his school (a curator is a verified
    master). Closed with the router while the option `payments` is off: no
    practice becomes paid then (practices/service.py). A value of 0 is
    returned as it is -- the admin's only way to stop the starting value
    once set, since a price is never removed -- and a paid practice takes
    a price above 0 (practices/service.py _enforce_pricing): the form does
    not start with 0.
    """
    return DefaultPracticePriceResponse(
        currency=settings.currency,
        amount_cents=await price_on(
            session, PriceKind.DEFAULT_PRACTICE_PRICE, None, instance_today(),
        ),
    )
