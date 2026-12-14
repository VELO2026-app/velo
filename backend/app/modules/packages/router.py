# =============================================================================
# VELO Backend -- packages of sessions: the client's and the admin's routes
# (BE-307)
# =============================================================================
#
# ENDPOINTS:
#   POST /api/v1/packages                            -- buy a package
#   GET  /api/v1/packages/mine                       -- my packages
#   GET  /api/v1/admin/packages?user_id=             -- a person's packages
#   POST /api/v1/admin/packages/{package_id}/refund-remainder
#                                                    -- the rest to the wallet
#
# Two routers, both in main.py with their full prefixes: router (the
# client's, /api/v1/packages) and admin_router (/api/v1/admin/packages). The
# option `payments` closes both, as it closes the wallet and the purchase
# (core/options.py): without it there is no money to buy a package with.
# The admin's is not under admin/router.py: its routers carry paths
# relative to /api/v1/admin, and the census of what an option closes
# (tests/test_options.py CLOSED) reads a router's own paths -- a closed
# admin router is one with its full path.
#
# POST /packages: the header Idempotency-Key names the press, as a top-up's
# (packages/service.py, ONE PACKAGE PER PRESS) -- 201 for a new package,
# 200 for the same press again.
#
# Refusals:
#   404 not_found              -- no such practice, or one the client
#                                 cannot see
#   400 own_practice           -- the practice's master himself
#   400 practice_not_available -- a draft, cancelled, deleted, completed or
#                                 started practice
#   400 practice_free          -- a free practice
#   409 company_pays           -- the company pays this client's sessions
#                                 of the practice
#   409 master_not_verified    -- the master cannot take sessions
#   400 package_sessions_over_limit -- more than package_max_sessions
#                                 (extra.max_sessions)
#   400 insufficient_balance   -- the wallet holds less than N x price
#   409 idempotency_conflict   -- the key bought another package
#   422 idempotency_key_invalid -- no key, blank or longer than 200
#   404 package_not_found, 409 package_refunded, 409 package_empty -- the
#                                 admin's refund of the rest
#
# AUTH: get_current_user; the admin's -- get_current_admin.
# SESSION: the writes get_db_session, the reads get_db_reader.
# =============================================================================

from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.comms import IDEMPOTENCY_HEADER
from app.core.config import settings
from app.core.database import get_db_reader, get_db_session
from app.core.options import option_dependency
from app.modules.auth.dependencies import get_current_admin, get_current_user
from app.modules.packages.schemas import PackagePurchaseRequest, PackageResponse
from app.modules.packages.service import (
    PackageView,
    packages_of,
    purchase_package,
    refund_remainder,
    view_of,
)
from app.modules.users.models import User
from app.modules.velpay.invoices import check_idempotency_key

router = APIRouter(
    prefix="/api/v1/packages",
    tags=["packages"],
    dependencies=[option_dependency("payments")],
)
admin_router = APIRouter(
    prefix="/api/v1/admin/packages",
    tags=["admin-packages"],
    dependencies=[option_dependency("payments")],
)


def _response(view: PackageView) -> PackageResponse:
    package = view.package
    return PackageResponse(
        id=package.id,
        user_id=package.user_id,
        master_id=package.master_id,
        practice_id=package.practice_id,
        price_cents=package.price_cents,
        currency=settings.currency,
        sessions_bought=package.sessions_bought,
        sessions_available=package.sessions_available,
        sessions_booked=view.sessions_booked,
        sessions_left=view.sessions_left,
        status=package.status,
        created_at=package.created_at,
        refunded_at=package.refunded_at,
    )


@router.post(
    "",
    response_model=PackageResponse,
    status_code=status.HTTP_201_CREATED,
    responses={
        status.HTTP_200_OK: {
            "model": PackageResponse,
            "description": "The same press again: the package it bought",
        },
    },
)
async def buy_package_endpoint(
    body: PackagePurchaseRequest,
    response: Response,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    idempotency_key: str | None = Header(default=None, alias=IDEMPOTENCY_HEADER),
) -> PackageResponse:
    """Buy a package of sessions from the wallet, from the page of a
    practice (module header)."""
    package, created = await purchase_package(
        session,
        user=user,
        practice_id=body.practice_id,
        sessions=body.sessions,
        idempotency_key=check_idempotency_key(idempotency_key),
    )
    await session.flush()
    await session.refresh(package)
    if not created:
        response.status_code = status.HTTP_200_OK
    return _response(await view_of(session, package))


@router.get("/mine", response_model=list[PackageResponse])
async def my_packages_endpoint(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> list[PackageResponse]:
    """My packages, active and refunded, the newest first."""
    return [_response(view) for view in await packages_of(session, user.id)]


@admin_router.get("", response_model=list[PackageResponse])
async def admin_packages_endpoint(
    user_id: UUID = Query(),
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> list[PackageResponse]:
    """A person's packages, active and refunded, the newest first."""
    return [_response(view) for view in await packages_of(session, user_id)]


@admin_router.post(
    "/{package_id}/refund-remainder",
    response_model=PackageResponse,
)
async def admin_refund_remainder_endpoint(
    package_id: UUID,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> PackageResponse:
    """Return what is available of a package to its buyer's wallet and
    close it (packages/service.py refund_remainder)."""
    package = await refund_remainder(session, admin=admin, package_id=package_id)
    await session.refresh(package)
    return _response(await view_of(session, package))
