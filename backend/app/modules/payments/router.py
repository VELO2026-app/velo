# =============================================================================
# VELO Backend -- Payments Router (Phase 6.3)
# =============================================================================
#
# ENDPOINTS:
#   POST /api/v1/payments/topup -- top-up request; refused while no payment
#       service is connected
#
# Top-up goes through velpay (the product contract of velpay, /v1): velo
# issues and signs an invoice, the person pays in a velpay window over the
# app, velo credits by a fact from the velpay feed. Until that path is in
# place no payment service works on any server, so the endpoint answers 503
# no_payment_service. There is no stub and no test credit: test servers and
# previews top up through velpay with a test profile (owner, 06.12.2026).
#
# AUTH: get_current_user -- the endpoint writes nothing.
# =============================================================================

from fastapi import APIRouter, Depends, status

from app.core.exceptions import VeloError
from app.core.options import option_dependency
from app.modules.auth.dependencies import get_current_user
from app.modules.payments.schemas import TopupRequest

router = APIRouter(
    prefix="/api/v1/payments", tags=["payments"],
    # BE-182: the option `payments` closes this router (app/core/options.py).
    dependencies=[option_dependency("payments")],
)

NO_PAYMENT_SERVICE = "no_payment_service"


@router.post(
    "/topup",
    dependencies=[Depends(get_current_user)],
    responses={
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "No payment service is available (no_payment_service)",
        },
    },
)
async def topup_endpoint(body: TopupRequest) -> None:
    """Refuse a top-up: no payment service is connected yet.

    The body is still validated: a malformed request gets 422, not 503.
    """
    raise VeloError(
        "No payment service is available",
        code=NO_PAYMENT_SERVICE,
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
    )
