# =============================================================================
# VELO Backend -- the held velpay facts for the admin (BE-330)
# =============================================================================
#
# ENDPOINTS:
#   GET /api/v1/admin/velpay/held-facts?reason=&refunded=&refundable=&limit=&offset=
#       -- one page of the held facts, newest first
#   PUT /api/v1/admin/velpay/held-facts/{held_id}   {refunded: bool}
#       -- the mark "refund made", set or taken back; the fact whole back
#
# What is read and shown, the mark and its rule -- velpay/held.py.
#
# The router is in main.py with its full prefix, under the option
# `payments`: without it velpay is not installed and nothing is held. It is
# not under admin/router.py: those routers carry paths relative to
# /api/v1/admin, and the census of what an option closes
# (tests/test_options.py CLOSED) reads a router's own paths -- as the
# admin's router of packages (packages/router.py, BE-307).
#
# The list: reason -- one HeldReason, none -- every one; refunded -- with
# or without the mark; refundable -- by the rule of the mark ("what is
# left to refund": refundable=true&refunded=false). limit 1..100 (20),
# offset >= 0 -- as GET /admin/schools; else 422.
#
# Refusals of the mark:
#   404 held_fact_not_found        -- no such held fact
#   409 held_fact_not_refundable   -- a fact with no mark, whatever the body
#   422                            -- the body not {refunded: bool}
#
# AUTH: get_current_admin -- every admin sees the money (owner, 09.12).
# SESSION: the list get_db_reader, the mark get_db_session.
# =============================================================================

from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader, get_db_session
from app.core.options import option_dependency
from app.modules.auth.dependencies import get_current_admin
from app.modules.users.models import User
from app.modules.velpay.held import list_held_facts, set_refunded
from app.modules.velpay.held_schemas import (
    AdminHeldFact,
    AdminHeldFactsPage,
    SetHeldFactRefundedRequest,
)
from app.modules.velpay.models import HeldReason

router = APIRouter(
    prefix="/api/v1/admin/velpay/held-facts",
    tags=["admin-velpay"],
    dependencies=[option_dependency("payments")],
)


@router.get("", response_model=AdminHeldFactsPage)
async def list_held_facts_endpoint(
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
    reason: HeldReason | None = Query(default=None),
    refunded: bool | None = Query(default=None),
    refundable: bool | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> AdminHeldFactsPage:
    """The facts velpay sent that velo did not apply, newest first."""
    return await list_held_facts(
        session,
        reason=reason,
        refunded=refunded,
        refundable=refundable,
        limit=limit,
        offset=offset,
    )


@router.put("/{held_id}", response_model=AdminHeldFact)
async def set_held_fact_refunded_endpoint(
    held_id: UUID,
    body: SetHeldFactRefundedRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> AdminHeldFact:
    """Mark a held fact's money refunded at the agent, or take it back."""
    return await set_refunded(session, admin, held_id, body.refunded)
