# =============================================================================
# VELO Backend -- Admin Practices Router (E9 / 4c)
# =============================================================================
#
# ENDPOINTS:
#   GET /api/v1/admin/practices?scope=all|upcoming|past|draft -- global
#                                                    list (draft: BE-404),
#                                                    searched and filtered
#                                                    (BE-254)
#   GET /api/v1/admin/practices/counts               -- its tabs, counted
#   GET /api/v1/admin/practices/{practice_id}            -- detail + roster
#   GET /api/v1/admin/practices/{practice_id}/record     -- the whole
#                                                    record, a read (BE-404)
#   PATCH /api/v1/admin/practices/{practice_id}/service-kind -- its service
#                                                    kind (BE-318)
#   PATCH /api/v1/admin/practices/{practice_id}/price -- its price (BE-346)
#   POST /api/v1/admin/practices                     -- a practice for any
#                                                    verified master (BE-373)
#   PATCH /api/v1/admin/practices/{practice_id}      -- edit any master's
#                                                    practice (BE-398)
#   POST /api/v1/admin/practices/{practice_id}/audience-preview -- who would
#                                                    lose it, before (BE-398)
#   POST /api/v1/admin/practices/{practice_id}/cancel -- cancel it, refunds
#                                                    as the master's (BE-398)
#   DELETE /api/v1/admin/practices/{practice_id}     -- delete a master's
#                                                    draft (BE-398)
#
# The four BE-398 routes are the master's own functions with as_admin=True
# (practices/service.py, cancel_service.py): decided by the route, not by
# the role. Each answers 400 admin_own_practice for the admin's own
# practice -- he acts on it on the master's path.
#
# ROUTE ORDER: static /practices, /practices/counts before /practices/{id}.
# AUTH: get_current_admin. SESSION: get_db_reader for a GET, get_db_session
# for a PATCH.
# =============================================================================

from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status
from pydantic import AfterValidator
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader, get_db_session
from app.core.search import DirectionValue, SearchText
from app.modules.admin.practices.schemas import (
    AdminCreatePracticeRequest,
    AdminPracticeCounts,
    AdminPracticeDetailResponse,
    AdminUpdatePracticeRequest,
    AdminAttendanceResponse,
    AdminStreamServicesResponse,
    CorrectOutcomeRequest,
    CorrectOutcomeResponse,
    PaginatedAdminPracticesResponse,
    PracticePriceResponse,
    PracticeServiceKindResponse,
    SetPracticePriceRequest,
    SetPracticeServiceKindRequest,
)
from app.modules.admin.practices.service import (
    PracticeFilters,
    count_admin_practices,
    get_admin_practice_detail,
    get_admin_practice_record,
    get_admin_attendance,
    list_stream_services,
    list_admin_practices,
    set_practice_price,
    set_practice_service_kind,
)
from app.modules.auth.dependencies import get_current_admin
from app.modules.bookings.outcome_models import SessionOutcome
from app.modules.bookings.outcome_service import correct_session_outcome
from app.modules.practices.cancel_service import cancel_practice
from app.modules.practices.models import PracticeType
from app.modules.practices.schemas import (
    AudiencePreviewRequest,
    AudiencePreviewResponse,
    CancelPracticeRequest,
    PracticeResponse,
)
from app.modules.practices.service import (
    create_practice,
    created_practice_response,
    delete_practice,
    preview_audience_change,
    update_practice,
)
from app.modules.users.models import User

router = APIRouter()


# The days a filter may name: a bound outside them may not fit a timestamp.
_FIRST_DAY = date(2000, 1, 1)
_LAST_DAY = date(2100, 12, 31)


def _day_in_bounds(value: date | None) -> date | None:
    if value is not None and not _FIRST_DAY <= value <= _LAST_DAY:
        raise ValueError(f"must be from {_FIRST_DAY} to {_LAST_DAY}")
    return value


_FilterDay = Annotated[date | None, Query(), AfterValidator(_day_in_bounds)]


def _filters(
    q: SearchText = None,
    direction: DirectionValue = None,
    master_id: UUID | None = Query(default=None),
    practice_type: PracticeType | None = Query(default=None),
    date_from: _FilterDay = None,
    date_to: _FilterDay = None,
) -> PracticeFilters:
    """The filters of the practices list and of its counters (BE-254).

    q -- a part of the title, at most 100 characters. direction -- the value
    of a direction, hidden ones too. date_from, date_to -- days of the
    instance, both included, 2000...2100; a range that ends before it starts
    holds nothing.
    """
    return PracticeFilters(
        q=q,
        direction=direction,
        master_id=master_id,
        practice_type=practice_type,
        date_from=date_from,
        date_to=date_to,
    )


@router.get("/practices", response_model=PaginatedAdminPracticesResponse)
async def list_practices_endpoint(
    scope: Literal["all", "upcoming", "past", "draft"] = Query(default="all"),
    filters: PracticeFilters = Depends(_filters),
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> PaginatedAdminPracticesResponse:
    """List the platform's practices: upcoming -- the nearest first; all /
    past -- newest scheduled first, every one but drafts and deleted; draft --
    the drafts of every master, newest created first (BE-404; service
    list_admin_practices). Filters: _filters."""
    return await list_admin_practices(
        session, scope=scope, filters=filters, limit=limit, offset=offset,
    )


@router.get("/practices/counts", response_model=AdminPracticeCounts)
async def count_practices_endpoint(
    filters: PracticeFilters = Depends(_filters),
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> AdminPracticeCounts:
    """How many practices each tab of the list holds under its filters."""
    return await count_admin_practices(session, filters)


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
    "/practices/{practice_id}/record", response_model=PracticeResponse,
)
async def practice_record_endpoint(
    practice_id: UUID,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> PracticeResponse:
    """The whole record of any practice, a draft too, with its real status
    (BE-404): the body its master and the acts are answered with, the
    addressee's name of a «Личная» included. A read on the reader session,
    no lock. 404 if the practice does not exist or is soft-deleted
    (service get_admin_practice_record)."""
    return await get_admin_practice_record(practice_id, admin, session)


@router.patch("/practices/{practice_id}", response_model=PracticeResponse)
async def update_practice_for_master_endpoint(
    practice_id: UUID,
    body: AdminUpdatePracticeRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> PracticeResponse:
    """Edit any master's practice (BE-398; owner 15.12: «Админ -- вообще
    везде»): the master's own edit (practices/service.py update_practice)
    with the admin as the one who acted -- the same rules and the same
    words to the participants (a move, the waitlist, the addressee); the
    master is told once (practice.edited_by_admin) when the edit wrote
    something, and an edit that wrote nothing tells nobody. 404 -- no such
    practice; 400 admin_own_practice -- the admin's own; 400 -- a deleted
    practice and the master's refusals; 422 -- a field of the body's form
    or not of it (the status, the price, the service kind)."""
    practice = await update_practice(
        practice_id, admin, body, session, as_admin=True,
    )
    return await created_practice_response(practice, admin, False, session)


@router.post(
    "/practices/{practice_id}/audience-preview",
    response_model=AudiencePreviewResponse,
)
async def preview_audience_change_for_master_endpoint(
    practice_id: UUID,
    body: AudiencePreviewRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> AudiencePreviewResponse:
    """How many of the practice's active bookers a proposed audience would
    leave outside -- the master's preview (owner Q15) before the admin's
    edit, read-only (BE-398). 404 -- no such practice; 400
    admin_own_practice -- the admin's own; 400 -- a group not the master's,
    an audience the practice's school refuses."""
    stranded_count = await preview_audience_change(
        practice_id,
        admin,
        body.audience_kind.value,
        body.group_ids,
        session,
        as_admin=True,
    )
    return AudiencePreviewResponse(stranded_count=stranded_count)


@router.post(
    "/practices/{practice_id}/cancel", response_model=PracticeResponse,
)
async def cancel_practice_for_master_endpoint(
    practice_id: UUID,
    body: CancelPracticeRequest | None = None,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> PracticeResponse:
    """Cancel any master's practice (BE-398): the master's cancellation
    (cancel_service.py cancel_practice) -- the same refunds, the same words
    to the participants and the queue, the same scope ("this", the
    default, or "this_and_future" for a series) -- and the master told
    once per action (practice.cancelled_by_admin). 404 -- no such practice;
    400 admin_own_practice -- the admin's own; 400 -- not scheduled or
    live."""
    scope = (body or CancelPracticeRequest()).scope
    practice = await cancel_practice(
        practice_id, admin, session, scope=scope, as_admin=True,
    )
    return await created_practice_response(practice, admin, False, session)


@router.delete("/practices/{practice_id}", response_model=PracticeResponse)
async def delete_practice_for_master_endpoint(
    practice_id: UUID,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> PracticeResponse:
    """Delete a master's draft (BE-398): the master's deletion
    (practices/service.py delete_practice), the master told
    (practice.deleted_by_admin). 404 -- no such practice; 400
    admin_own_practice -- the admin's own; 400 -- not a draft (a published
    practice is cancelled), nothing written."""
    practice = await delete_practice(
        practice_id, admin, session, as_admin=True,
    )
    return await created_practice_response(practice, admin, False, session)


@router.get(
    "/practices/{practice_id}/attendance",
    response_model=AdminAttendanceResponse,
)
async def practice_attendance_endpoint(
    practice_id: UUID,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> AdminAttendanceResponse:
    """Per-booking attendance by the services that held the practice, and the
    raw rows nobody of ours was recognized in, for reconciliation (E21 step
    G, PROMPT №521; BE-422).

    404 if the practice does not exist or is soft-deleted. No meetings: the
    practice was published while no service was connected, or not at all.
    """
    return await get_admin_attendance(practice_id, session)


@router.get("/stream-services", response_model=AdminStreamServicesResponse)
async def stream_services_endpoint(
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> AdminStreamServicesResponse:
    """The stream services connected on this instance, in their order, and
    what is wrong with the connections that are off (BE-422). Read only: they
    are the passport's."""
    return await list_stream_services(session)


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
