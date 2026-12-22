# =============================================================================
# VELO Backend -- Payments Router (Phase 6.3; the top-up through velpay, BE-312)
# =============================================================================
#
# ENDPOINTS:
#   GET  /api/v1/payments/topup/options       -- velpay's channels and limits
#   POST /api/v1/payments/topup               -- the invoice of one press
#   GET  /api/v1/payments/topup/{invoice_id}  -- the person's invoice's state
#
# Top-up goes through velpay (velpay -- contract for products, /v1): velo
# issues and signs an invoice (velpay/invoices.py), the person pays on
# velpay's page in a window over the app, and velo credits by a fact of
# velpay's feed (velpay/facts.py) -- the waiting screen asks the invoice's
# state here, never velpay. There is no stub and no test credit: test
# servers and previews top up through velpay with a test profile (owner,
# 06.12.2026).
#
# REFUSALS (code -> status):
#   no_payment_service 503 -- no stored profile of velpay, or one in another
#     currency than the instance's (options and issue);
#   no_payment_method 503  -- no channel takes any amount now (issue);
#   amount_out_of_range 422 -- outside the profile's [min, max] (issue);
#   idempotency_key_invalid 422 -- no Idempotency-Key, blank, over 200;
#   idempotency_conflict 409 -- the key of an invoice of another amount;
#   topup_invoice_not_found 404 -- not the person's invoice, or none.
# The option `payments` off closes the router (404).
#
# AUTH: get_current_user on every endpoint.
# =============================================================================

from uuid import UUID

from fastapi import APIRouter, Depends, Header, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.comms import IDEMPOTENCY_HEADER
from app.core.config import settings
from app.core.database import get_db_reader, get_db_session
from app.core.idempotency import check_idempotency_key
from app.core.options import option_dependency
from app.modules.auth.dependencies import get_current_user
from app.modules.payments.schemas import (
    TopupChannel,
    TopupFee,
    TopupInvoiceResponse,
    TopupInvoiceStatusResponse,
    TopupOptionsResponse,
    TopupRequest,
)
from app.modules.users.models import User
from app.modules.velpay import invoices
from app.modules.velpay.models import TopupInvoice

router = APIRouter(
    prefix="/api/v1/payments", tags=["payments"],
    # BE-182: the option `payments` closes this router (app/core/options.py).
    dependencies=[option_dependency("payments")],
)

_NO_SERVICE = {
    "description": "No stored profile of velpay, or one in another currency "
    "(no_payment_service)",
}


def _invoice_response(invoice: TopupInvoice) -> TopupInvoiceResponse:
    return TopupInvoiceResponse(
        invoice_id=invoice.id,
        status=invoice.status,
        amount_cents=invoice.amount_cents,
        currency=invoice.currency,
        url=invoices.page_url(invoice),
        expires_at=invoice.expires_at,
    )


# Declared before /topup/{invoice_id}: "options" is not an invoice's id.
@router.get(
    "/topup/options",
    response_model=TopupOptionsResponse,
    responses={status.HTTP_503_SERVICE_UNAVAILABLE: _NO_SERVICE},
)
async def topup_options(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> TopupOptionsResponse:
    """velpay's channels of top-up and its limits, from the stored profile
    (velpay -- contract for products 4.7): shown before the amount is
    chosen. No channel now -- min_cents and max_cents null, no channels."""
    profile = await invoices.usable_profile(session)
    window = invoices.limits(profile)
    return TopupOptionsResponse(
        currency=settings.currency,
        min_cents=window.min_cents if window is not None else None,
        max_cents=window.max_cents if window is not None else None,
        channels=[
            TopupChannel(
                id=channel["id"],
                kind=channel["kind"],
                min_cents=channel.get("min"),
                max_cents=channel.get("max"),
                fee=TopupFee(
                    percent=channel["fee"]["percent"],
                    fixed_cents=channel["fee"]["fixed"],
                    payer=channel["fee"]["payer"],
                ),
            )
            for channel in invoices.topup_channels(profile)
        ],
        external_hosts=list(profile.get("external_hosts", [])),
    )


@router.post(
    "/topup",
    response_model=TopupInvoiceResponse,
    responses={
        status.HTTP_409_CONFLICT: {
            "description": "The Idempotency-Key of another amount "
            "(idempotency_conflict)",
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "Outside the limits (amount_out_of_range), or no "
            "valid Idempotency-Key (idempotency_key_invalid)",
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "No payment service (no_payment_service), or no "
            "channel takes a top-up now (no_payment_method)",
        },
    },
)
async def topup_endpoint(
    body: TopupRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    idempotency_key: str | None = Header(default=None, alias=IDEMPOTENCY_HEADER),
) -> TopupInvoiceResponse:
    """The invoice of one press of "Top up": the same Idempotency-Key, the
    same invoice -- issued now, or before, in whatever state it is; the page
    of velpay to open is its `url` (velpay/invoices.py)."""
    invoice = await invoices.issue(
        session,
        user_id=user.id,
        language=user.language,
        amount_cents=body.amount_cents,
        idempotency_key=check_idempotency_key(idempotency_key),
    )
    return _invoice_response(invoice)


@router.get(
    "/topup/{invoice_id}",
    response_model=TopupInvoiceStatusResponse,
    responses={
        status.HTTP_404_NOT_FOUND: {
            "description": "Not the person's invoice, or none "
            "(topup_invoice_not_found)",
        },
    },
)
async def topup_invoice_status(
    invoice_id: UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> TopupInvoiceStatusResponse:
    """The person's own invoice's state, as velpay's feed left it -- what
    the waiting screen asks; another's invoice is not found."""
    invoice = await invoices.own_invoice(
        session, user_id=user.id, invoice_id=invoice_id,
    )
    return TopupInvoiceStatusResponse(
        invoice_id=invoice.id,
        status=invoice.status,
        last_code=invoice.last_code,
        amount_cents=invoice.amount_cents,
        currency=invoice.currency,
    )
