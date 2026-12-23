# =============================================================================
# VELO Backend -- Purchase Router (Phase 6.4 + Backlog, updated 6.7 Batch 4)
# =============================================================================
#
# ENDPOINTS:
#   POST /api/v1/practices/{practice_id}/purchase          -- purchase
#   POST /api/v1/practices/{practice_id}/preview-purchase   -- preview pricing
#   GET  /api/v1/purchases/me                               -- my purchases
#
# Two routers:
#   router                -- prefix /api/v1/practices (purchase + preview)
#   purchases_user_router -- prefix /api/v1/purchases (user-facing list)
#
# AUTH: get_current_user.
# SESSION: POST purchase = get_db_session (write).
#          POST preview  = get_db_reader (read-only, no side effects).
#          GET list       = get_db_reader (read).
#
# 6.1 fix: removed redundant inline `from app.core.exceptions import
#   NotFoundError` inside preview_purchase_endpoint. NotFoundError is
#   already imported at module level.
# =============================================================================

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db_reader, get_db_session
from app.core.exceptions import ForbiddenError, NotFoundError
from app.core.options import option_dependency
from app.modules.auth.dependencies import get_current_user
from app.modules.bookings.service import create_booking
from app.modules.company_limits.service import decide_payer
from app.modules.packages.service import pick_package
from app.modules.payments.models import Purchase
from app.modules.payments.purchase import list_user_purchases
from app.modules.payments.schemas import (
    PaginatedPurchasesResponse,
    PreviewPurchaseRequest,
    PreviewPurchaseResponse,
    PurchaseRequest,
    PurchaseResponse,
    PurchaseWithPracticeResponse,
)
from app.modules.practices.audience_service import assert_viewer_can_access_practice
from app.modules.practices.models import Practice
from app.modules.practices.schemas import PracticeSummary
from app.modules.practices.service import closed_practice_refusal
from app.modules.promos.models import Promo
from app.modules.promos.validation import calculate_discount, validate_promo
from app.modules.users.models import User

router = APIRouter(
    prefix="/api/v1/practices",
    tags=["purchases"],
    # BE-182: the option `payments` closes this router (app/core/options.py).
    dependencies=[option_dependency("payments")],
)

purchases_user_router = APIRouter(
    prefix="/api/v1/purchases",
    tags=["purchases"],
    # BE-182: the option `payments` closes this router (app/core/options.py).
    dependencies=[option_dependency("payments")],
)


@router.post(
    "/{practice_id}/purchase",
    response_model=PurchaseResponse,
    status_code=status.HTTP_201_CREATED,
)
async def purchase_practice_endpoint(
    practice_id: UUID,
    body: PurchaseRequest | None = None,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> PurchaseResponse:
    """Purchase a practice -- creates Booking + Purchase.

    Optional promo_code in request body to apply a discount.
    For free practices: paid_cents=0, ledger entries with amount=0.
    For paid practices: checks balance, deducts from user, freezes at master.

    Returns full purchase details including financial info.
    """
    # Validate promo if provided.
    promo: Promo | None = None
    if body and body.promo_code:
        # Load practice for validation (need master_id for scope check).
        practice = await session.get(Practice, practice_id)
        if not practice:
            raise NotFoundError("Practice not found")
        promo = await validate_promo(
            code=body.promo_code,
            practice=practice,
            user_id=user.id,
            session=session,
        )

    booking = await create_booking(user, practice_id, session, promo=promo)
    await session.flush()

    # Load the Purchase created inside create_booking.
    purchase = await session.get(Purchase, booking.purchase_id)
    await session.refresh(purchase)

    return PurchaseResponse.model_validate(purchase)


@router.post(
    "/{practice_id}/preview-purchase",
    response_model=PreviewPurchaseResponse,
)
async def preview_purchase_endpoint(
    practice_id: UUID,
    body: PreviewPurchaseRequest | None = None,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> PreviewPurchaseResponse:
    """Preview purchase pricing with optional promo code.

    Read-only endpoint -- no booking, no purchase, no ledger entries.
    Shows what the user would pay with/without a promo code -- 0 and the
    company when his company would pay the booking (BE-317); the price and
    the package when a package of his would pay it (BE-307).
    """
    stmt = select(Practice).where(Practice.id == practice_id)
    result = await session.execute(stmt)
    practice = result.scalar_one_or_none()

    if not practice:
        raise NotFoundError("Practice not found")

    # BE-247: the price of a practice is the practice's -- shown only to
    # whom may book it (the one mechanism, practices/audience_service.py).
    # A viewer outside the audience, blocked, or kept out by a closed school
    # gets what get_practice_detail answers him -- the 404 of a practice he
    # cannot see, or whose it is (BE-374, closed_practice_refusal). Before BE-247 this read any practice by id.
    try:
        await assert_viewer_can_access_practice(user.id, practice, session)
    except ForbiddenError as exc:
        raise await closed_practice_refusal(exc, practice, session) from None

    price_cents = practice.price_cents
    promo: Promo | None = None

    if body and body.promo_code:
        promo = await validate_promo(
            code=body.promo_code,
            practice=practice,
            user_id=user.id,
            session=session,
        )

    # BE-317: who would pay a booking made now -- the decision the booking
    # takes (company_limits/service.py decide_payer), here without the
    # buyer's lock: a preview, not a promise. The company pays: 0, and the
    # promo, checked above as at the purchase, is not applied.
    company_school_id = await decide_payer(
        session, user_id=user.id, practice=practice,
    )
    if company_school_id is not None:
        return PreviewPurchaseResponse(
            practice_id=practice.id,
            amount_cents=0,
            discount_cents=0,
            paid_cents=0,
            currency=settings.currency,
            company_school_id=company_school_id,
            package_id=None,
        )

    # BE-307: a package of the user would pay it -- the purchase's figures,
    # the promo not applied (purchase.py WHO PAYS); read without its lock.
    package = await pick_package(
        session, user_id=user.id, practice=practice, lock=False,
    )
    if package is not None:
        return PreviewPurchaseResponse(
            practice_id=practice.id,
            amount_cents=price_cents,
            discount_cents=0,
            paid_cents=price_cents,
            currency=settings.currency,
            package_id=package.id,
        )

    if promo:
        amount_cents, discount_cents, paid_cents = calculate_discount(
            promo, price_cents,
        )
        return PreviewPurchaseResponse(
            practice_id=practice.id,
            amount_cents=amount_cents,
            discount_cents=discount_cents,
            paid_cents=paid_cents,
            currency=settings.currency,
            promo_code=promo.code,
            promo_type=promo.type,
            discount_percent=promo.discount_percent,
            package_id=None,
        )

    return PreviewPurchaseResponse(
        practice_id=practice.id,
        amount_cents=price_cents,
        discount_cents=0,
        paid_cents=price_cents,
        currency=settings.currency,
        package_id=None,
    )


# ===================================================================
# Frontend Backlog: GET /me -- my purchases
# ===================================================================


@purchases_user_router.get(
    "/me",
    response_model=PaginatedPurchasesResponse,
)
async def list_my_purchases_endpoint(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
    status_filter: Literal["pending", "completed", "refunded", "cancelled"] | None = Query(
        default=None, alias="status",
    ),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> PaginatedPurchasesResponse:
    """List purchases for the current user.

    Returns paginated list with embedded PracticeSummary so the
    frontend can render purchase history cards.

    Optional ``status`` filter (e.g. ``?status=completed``).
    """
    items, total = await list_user_purchases(
        user,
        session,
        status_filter=status_filter,
        limit=limit,
        offset=offset,
    )

    # Resolve master display names for this page. The embedded PracticeSummary
    # has no ORM source for master_name (it lives on a different row), so
    # model_validate leaves it None -> list cards showed a "Мастер" fallback.
    # Fill it here with the same helper the single-booking/detail responses use.
    # Dedup by master_id so a master repeated across the page is looked up once.
    from app.modules.masters.service import get_master_display_name

    master_names: dict[UUID, str] = {}
    for row in items:
        mid = row[1].master_id
        if mid not in master_names:
            master_names[mid] = await get_master_display_name(mid, session)
    # BE-400: the platform of each practice's meeting, one query a table.
    from app.modules.practices.meeting_platform import (
        meeting_fallbacks,
        meeting_platforms,
    )
    platforms = await meeting_platforms([row[1].id for row in items], session)
    fallbacks = await meeting_fallbacks([row[1].id for row in items], session)

    return PaginatedPurchasesResponse(
        items=[
            PurchaseWithPracticeResponse(
                id=p.id,
                practice_id=p.practice_id,
                booking_id=p.booking_id,
                user_id=p.user_id,
                amount_cents=p.amount_cents,
                discount_cents=p.discount_cents,
                paid_cents=p.paid_cents,
                currency=p.currency,
                commission_cents=p.commission_cents,
                company_school_id=p.company_school_id,
                status=p.status,
                promo_id=p.promo_id,
                completed_at=p.completed_at,
                created_at=p.created_at,
                updated_at=p.updated_at,
                # T-35: purchase history is not a Zoom entry point, and the
                # summary no longer carries a Zoom URL of any kind (the
                # zoom_link column and its fail-closed gate are gone).
                practice=PracticeSummary.from_practice(
                    practice,
                    master_name=master_names[practice.master_id],
                    meeting_platform=platforms.get(practice.id),
                    meeting_fallback=practice.id in fallbacks,
                ),
            )
            for p, practice in items
        ],
        total=total,
        limit=limit,
        offset=offset,
    )
