# =============================================================================
# VELO Backend -- Withdrawal Router (Phase 6.6)
# =============================================================================
#
# Master-facing endpoints for withdrawal requests.
#
# ENDPOINTS:
#   POST /api/v1/masters/me/withdraw      -- create withdrawal request
#   GET  /api/v1/masters/me/withdrawals   -- list my withdrawals (paginated)
#
# AUTH: get_current_master on all endpoints (verified master only).
# =============================================================================

import structlog
from fastapi import APIRouter, Depends, Header, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.comms import IDEMPOTENCY_HEADER
from app.core.database import get_db_reader, get_db_session
from app.core.idempotency import optional_idempotency_key
from app.core.options import option_dependency
from app.modules.auth.dependencies import get_current_master
from app.modules.masters.models import MasterProfile
from app.modules.users.models import User
from app.modules.withdrawals.schemas import (
    CreateWithdrawalRequest,
    PaginatedWithdrawalsResponse,
    WithdrawalResponse,
)
from app.modules.withdrawals.service import (
    create_withdrawal,
    list_my_withdrawals,
)

logger = structlog.get_logger()

router = APIRouter(
    prefix="/api/v1/masters",
    tags=["withdrawals"],
    # BE-182: the option `payments` closes this router (app/core/options.py).
    dependencies=[option_dependency("payments")],
)


@router.post(
    "/me/withdraw",
    response_model=WithdrawalResponse,
    status_code=status.HTTP_201_CREATED,
    responses={
        status.HTTP_200_OK: {
            "model": WithdrawalResponse,
            "description": "The same press again: the request it made",
        },
    },
)
async def create_withdrawal_endpoint(
    body: CreateWithdrawalRequest,
    response: Response,
    master_tuple: tuple[User, MasterProfile] = Depends(
        get_current_master,
    ),
    session: AsyncSession = Depends(get_db_session),
    idempotency_key: str | None = Header(default=None, alias=IDEMPOTENCY_HEADER),
) -> WithdrawalResponse:
    """Create a withdrawal request.

    Freezes the requested amount from available balance.
    Requires payout details to be configured first.

    An optional Idempotency-Key names one press (BE-243): the same key and
    amount again -- 200 and the first request; another amount -- 409
    idempotency_conflict; blank or over 200 characters -- 422
    idempotency_key_invalid.
    """
    user, _profile = master_tuple
    withdrawal, created = await create_withdrawal(
        user=user,
        amount_cents=body.amount_cents,
        session=session,
        idempotency_key=optional_idempotency_key(idempotency_key),
    )
    await session.flush()
    await session.refresh(withdrawal)
    if not created:
        response.status_code = status.HTTP_200_OK
    return WithdrawalResponse.model_validate(
        withdrawal, from_attributes=True,
    )


@router.get(
    "/me/withdrawals",
    response_model=PaginatedWithdrawalsResponse,
)
async def list_my_withdrawals_endpoint(
    master_tuple: tuple[User, MasterProfile] = Depends(
        get_current_master,
    ),
    session: AsyncSession = Depends(get_db_reader),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> PaginatedWithdrawalsResponse:
    """List my withdrawal requests (newest first, paginated)."""
    user, _profile = master_tuple
    return await list_my_withdrawals(
        user_id=user.id,
        session=session,
        limit=limit,
        offset=offset,
    )
