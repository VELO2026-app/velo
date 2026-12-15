# =============================================================================
# VELO Backend -- Admin Practices Router (E9 / 4c)
# =============================================================================
#
# ENDPOINTS:
#   GET /api/v1/admin/practices?scope=all|upcoming|past  -- global list
#   GET /api/v1/admin/practices/{practice_id}            -- detail + roster
#   PATCH /api/v1/admin/practices/{practice_id}/service-kind -- its service
#                                                    kind (BE-318)
#   PATCH /api/v1/admin/practices/{practice_id}/price -- its price (BE-346)
#   POST /api/v1/admin/practices                     -- a practice for any
#                                                    verified master (BE-373)
#
# ROUTE ORDER: static /practices before dynamic /practices/{id}.
# AUTH: get_current_admin. SESSION: get_db_reader for a GET, get_db_session
# for a PATCH.
# =============================================================================

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader, get_db_session
from app.modules.admin.practices.schemas import (
    AdminCreatePracticeRequest,
    AdminPracticeDetailResponse,
    AdminZoomAttendanceResponse,
    CorrectOutcomeRequest,
    CorrectOutcomeResponse,
    PaginatedAdminPracticesResponse,
    PracticePriceResponse,
    PracticeServiceKindResponse,
    SetPracticePriceRequest,
    SetPracticeServiceKindRequest,
)
from app.modules.admin.practices.service import (
    get_admin_practice_detail,
    get_admin_zoom_attendance,
    list_admin_practices,
    set_practice_price,
    set_practice_service_kind,
)
from app.modules.auth.dependencies import get_current_admin
from app.modules.bookings.outcome_models import SessionOutcome
from app.modules.bookings.outcome_service import correct_session_outcome
from app.modules.practices.schemas import PracticeResponse
from app.modules.practices.service import (
    create_practice,
    created_practice_response,
)
from app.modules.users.models import User

router = APIRouter()


@router.get("/practices", response_model=PaginatedAdminPracticesResponse)
async def list_practices_endpoint(
    scope: Literal["all", "upcoming", "past"] = Query(default="all"),
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> PaginatedAdminPracticesResponse:
    """List all platform practices (except draft/deleted), newest first."""
    return await list_admin_practices(
        session, scope=scope, limit=limit, offset=offset,
    )


@router.post(
    "/practices",
    response_model=PracticeResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_practice_for_master_endpoint(
    body: AdminCreatePracticeRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> PracticeResponse:
    """Create a practice for any verified master (BE-373; owner 15.12:
    «Админ -- вообще везде»).

    The master's own create (practices/service.py create_practice) with
    the admin as the one who acted: the same rules, born published, one
    audit row and one message to the master -- _admin_target_or_4xx says
    for whom and its refusals. A duplicate in the master's window returns
    his existing practice, deduplicated, and tells nobody.
    """
    practice, deduplicated = await create_practice(
        admin, body, session, as_admin=True,
    )
    return await created_practice_response(
        practice, admin, deduplicated, session,
    )


@router.get(
    "/practices/{practice_id}", response_model=AdminPracticeDetailResponse,
)
async def practice_detail_endpoint(
    practice_id: UUID,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> AdminPracticeDetailResponse:
    """Practice detail, attendance counts, and the roster of every booking,
    the cancelled ones too (BE-245), with what the session card shows
    (BE-339; service get_admin_practice_detail).

    404 if the practice does not exist or is soft-deleted.
    """
    return await get_admin_practice_detail(practice_id, session)


@router.get(
    "/practices/{practice_id}/zoom-attendance",
    response_model=AdminZoomAttendanceResponse,
)
async def practice_zoom_attendance_endpoint(
    practice_id: UUID,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> AdminZoomAttendanceResponse:
    """Per-booking Zoom-derived attendance totals + the raw unmatched
    bucket, for reconciliation (E21 step G, PROMPT №521).

    404 if the practice does not exist or is soft-deleted. An empty
    zoom_meeting_status (null) means no Zoom meeting was ever created for
    this practice at all (pre-E21, or creation never succeeded).
    """
    return await get_admin_zoom_attendance(practice_id, session)


@router.patch(
    "/practices/{practice_id}/service-kind",
    response_model=PracticeServiceKindResponse,
)
async def set_practice_service_kind_endpoint(
    practice_id: UUID,
    body: SetPracticeServiceKindRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> PracticeServiceKindResponse:
    """Set the service kind of one practice (BE-318), by the rule every
    writer of it reads, with an audit row. 404 -- no such practice or a
    deleted one; 400 service_kind_not_active -- not an active kind of the
    catalog; 400 service_kind_required -- null while the catalog has an
    active kind. The stored kind sent again changes nothing."""
    practice = await set_practice_service_kind(
        practice_id, body.service_kind, admin, session,
    )
    return PracticeServiceKindResponse(
        practice_id=practice.id, service_kind=practice.service_kind,
    )


@router.patch(
    "/practices/{practice_id}/price",
    response_model=PracticePriceResponse,
)
async def set_practice_price_endpoint(
    practice_id: UUID,
    body: SetPracticePriceRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> PracticePriceResponse:
    """Set the price of one practice (BE-346) by the one price rule, with
    an audit row and a notification to its master (none when the admin is
    that master). 404 -- no such practice or a deleted one; 400 -- an
    active booking, or a paid practice at 0; 409 payments_unavailable --
    free -> paid with payments off; 422 -- a body not of the form, a free
    practice with a price. The stored pair sent again changes nothing."""
    practice = await set_practice_price(
        practice_id, body.is_free, body.price_cents, admin, session,
    )
    return PracticePriceResponse(
        practice_id=practice.id,
        is_free=practice.is_free,
        price_cents=practice.price_cents,
    )


@router.patch("/bookings/{booking_id}/outcome", response_model=CorrectOutcomeResponse)
async def correct_session_outcome_endpoint(
    booking_id: UUID,
    body: CorrectOutcomeRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> CorrectOutcomeResponse:
    """Correct the outcome of a booking's session (BE-245): a reason, an
    audit row per correction that changes it, the snapshots kept; its money
    follows the outcome (BE-336, bookings/outcome_service.py). 404 -- no
    such booking; 409 -- it has no outcome yet (a correction corrects, it
    does not decide in the system's place); 409 outcome_money_refunded,
    409 refund_exceeds_available (BE-336)."""
    row = await correct_session_outcome(
        session, booking_id, SessionOutcome(body.outcome), body.reason, admin,
    )
    return CorrectOutcomeResponse(
        booking_id=row.booking_id,
        outcome=row.outcome,
        decided_by=row.decided_by,
        reason=row.reason,
    )
