# =============================================================================
# VELO Backend -- Admin Practices Service (E9 / 4c)
# =============================================================================
#
# Read-only global practices oversight.
#
# LIST (GET /admin/practices?scope=all|upcoming|past):
#   All platform practices except draft/deleted (matches the public
#   practices_count definition), joined to their master for name + verified
#   badge. scope filters on scheduled_at vs now; booked = non-cancelled
#   bookings per practice (one grouped query for the page). Newest first.
#
# DETAIL (GET /admin/practices/{id}):
#   Practice + master + booked/attended counts + full non-cancelled roster
#   (each entry carries its booking status; the frontend buckets attended /
#   no_show for past practices). 404 when missing or soft-deleted.
#
# SERVICE KIND (PATCH /admin/practices/{id}/service-kind, BE-318):
#   the one write of this module -- the admin sets the kind of one practice,
#   by the rule every writer of the column reads (practices/service_kinds.py),
#   with an audit row. The practice is taken FOR UPDATE: update_practice
#   takes it the same way, so the two writers of the column queue, and this
#   path takes no other row.
#
# PRICE (PATCH /admin/practices/{id}/price, BE-346): the admin sets the
#   price of one practice by the one price rule (practices/service.py
#   resolve_price_change -- CQ-05, the pricing invariant, BE-182), with an
#   audit row, and tells the practice's master -- never when the admin is
#   that master. FOR UPDATE on the practice and no other row: a booking
#   (create_booking, confirm_waitlist) takes the same row before it buys,
#   so the active-booking count of CQ-05 is read with no booking in
#   flight, and a booking after the change buys at the new price. The lock
#   order cannot cycle: the booking paths take a school-member key first,
#   then the practice; this path takes the practice alone.
#
# SESSION RULES: no commit (P-01), ORM-only; read-only but for the above.
# =============================================================================

from datetime import UTC, datetime
from uuid import UUID, uuid4

import structlog
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import record_audit
from app.core.events.notify import emit_notification
from app.core.events.reminders import (
    PRICE_SET_REVOKES,
    format_event_time,
    practice_correlation,
    revoke_practice_state,
)
from app.core.exceptions import NotFoundError
from app.modules.admin.practices.schemas import (
    AdminPracticeDetailResponse,
    AdminPracticeListItem,
    AdminRosterEntry,
    AdminZoomAttendanceResponse,
    AdminZoomBookingAttendance,
    AdminZoomUnmatchedRow,
    PaginatedAdminPracticesResponse,
)
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import SessionOutcomeRow
from app.modules.masters.models import MasterProfile
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.practices.service import resolve_price_change
from app.modules.practices.service_kinds import check_service_kind_change
from app.modules.users.helpers import display_name
from app.modules.users.models import User
from app.modules.zoom.models import ZoomAttendanceSegment, ZoomMeeting

logger = structlog.get_logger()

# Statuses never shown in the admin list (not "real" practices).
_HIDDEN_STATUSES = (
    PracticeStatus.DRAFT.value,
    PracticeStatus.DELETED.value,
)


def _temporal_status(scheduled_at: datetime, now: datetime) -> str:
    """upcoming if the practice has not happened yet, else past."""
    return "upcoming" if scheduled_at >= now else "past"


def _master_name(profile: MasterProfile, user: User) -> str:
    """Master display name: profile display_name -> first_name -> fallback."""
    display = profile.data.get("profile", {}).get("display_name")
    return display or user.first_name or "Мастер"


def _master_verified(profile: MasterProfile) -> bool:
    return profile.data.get("account", {}).get("status") == "verified"


async def list_admin_practices(
    session: AsyncSession,
    *,
    scope: str = "all",
    limit: int = 20,
    offset: int = 0,
) -> PaginatedAdminPracticesResponse:
    """List all platform practices (except draft/deleted), newest first."""
    now = datetime.now(UTC)

    conditions = [Practice.status.notin_(_HIDDEN_STATUSES)]
    if scope == "upcoming":
        conditions.append(Practice.scheduled_at >= now)
    elif scope == "past":
        conditions.append(Practice.scheduled_at < now)

    total = (
        await session.execute(
            select(func.count(Practice.id)).where(*conditions)
        )
    ).scalar_one()

    rows = (
        await session.execute(
            select(Practice, MasterProfile, User)
            .join(MasterProfile, Practice.master_id == MasterProfile.user_id)
            .join(User, MasterProfile.user_id == User.id)
            .where(*conditions)
            .order_by(Practice.scheduled_at.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()

    page_ids = [practice.id for practice, _profile, _user in rows]
    booked_map: dict[UUID, int] = {}
    if page_ids:
        booked_rows = (
            await session.execute(
                select(Booking.practice_id, func.count(Booking.id))
                .where(
                    Booking.practice_id.in_(page_ids),
                    Booking.status != BookingStatus.CANCELLED.value,
                )
                .group_by(Booking.practice_id)
            )
        ).all()
        booked_map = {pid: count for pid, count in booked_rows}

    items = [
        AdminPracticeListItem(
            id=practice.id,
            title=practice.title,
            direction=practice.direction,
            master_name=_master_name(profile, user),
            master_verified=_master_verified(profile),
            scheduled_at=practice.scheduled_at,
            duration_minutes=practice.duration_minutes,
            booked=booked_map.get(practice.id, 0),
            capacity=practice.max_participants,
            status=_temporal_status(practice.scheduled_at, now),
            timezone=practice.timezone,
        )
        for practice, profile, user in rows
    ]

    return PaginatedAdminPracticesResponse(
        items=items, total=total, limit=limit, offset=offset,
    )


async def get_admin_practice_detail(
    practice_id: UUID,
    session: AsyncSession,
) -> AdminPracticeDetailResponse:
    """Practice detail + attendance counts + non-cancelled roster.

    Raises:
        NotFoundError: when the practice does not exist or is soft-deleted.
    """
    now = datetime.now(UTC)

    row = (
        await session.execute(
            select(Practice, MasterProfile, User)
            .join(MasterProfile, Practice.master_id == MasterProfile.user_id)
            .join(User, MasterProfile.user_id == User.id)
            .where(Practice.id == practice_id)
        )
    ).one_or_none()

    if row is None:
        raise NotFoundError("Practice not found")
    practice, profile, user = row
    if practice.status == PracticeStatus.DELETED.value:
        raise NotFoundError("Practice not found")

    # booked (non-cancelled) + attended in a single query via FILTER.
    booked, attended = (
        await session.execute(
            select(
                func.count(Booking.id).filter(
                    Booking.status != BookingStatus.CANCELLED.value
                ),
                func.count(Booking.id).filter(
                    Booking.status == BookingStatus.ATTENDED.value
                ),
            ).where(Booking.practice_id == practice_id)
        )
    ).one()

    # BE-245: every booking, the cancelled ones too, with its outcome.
    roster_rows = (
        await session.execute(
            select(
                Booking.id,
                Booking.user_id,
                Booking.status,
                User.first_name,
                User.last_name,
                User.avatar_url,
                SessionOutcomeRow.outcome,
                SessionOutcomeRow.decided_by,
                SessionOutcomeRow.reason,
                SessionOutcomeRow.service_kind,
            )
            .join(User, Booking.user_id == User.id)
            .outerjoin(
                SessionOutcomeRow, SessionOutcomeRow.booking_id == Booking.id,
            )
            .where(Booking.practice_id == practice_id)
            .order_by(Booking.created_at)
        )
    ).all()

    roster = [
        AdminRosterEntry(
            booking_id=booking_id,
            user_id=user_id,
            name=display_name(first_name, last_name),
            avatar_url=avatar_url,
            status=booking_status,
            outcome=outcome,
            outcome_decided_by=decided_by,
            outcome_reason=reason,
            outcome_service_kind=outcome_service_kind,
        )
        for (
            booking_id, user_id, booking_status, first_name, last_name,
            avatar_url, outcome, decided_by, reason, outcome_service_kind,
        ) in roster_rows
    ]
    return AdminPracticeDetailResponse(
        id=practice.id,
        title=practice.title,
        direction=practice.direction,
        service_kind=practice.service_kind,
        master_name=_master_name(profile, user),
        master_verified=_master_verified(profile),
        scheduled_at=practice.scheduled_at,
        duration_minutes=practice.duration_minutes,
        booked=booked,
        capacity=practice.max_participants,
        status=_temporal_status(practice.scheduled_at, now),
        timezone=practice.timezone,
        attended=attended,
        roster=roster,
    )


# -- Service kind (BE-318) --


async def set_practice_service_kind(
    practice_id: UUID,
    service_kind: str | None,
    admin: User,
    session: AsyncSession,
) -> Practice:
    """The admin sets the service kind of one practice (module header).

    404 -- no such practice, or a deleted one. The stored kind sent again
    writes nothing and audits nothing; a change is checked by the one rule
    (400 service_kind_not_active / service_kind_required) and audited from
    -> to. One practice: a series root's kind does not reach its children
    already born (owner, BE-318 gate), each is set on its own.
    """
    practice = (
        await session.execute(
            select(Practice).where(Practice.id == practice_id).with_for_update()
        )
    ).scalar_one_or_none()
    if practice is None or practice.status == PracticeStatus.DELETED.value:
        raise NotFoundError("Practice not found")

    before = practice.service_kind
    if not await check_service_kind_change(before, service_kind, session):
        return practice
    practice.service_kind = service_kind
    await session.flush()
    await record_audit(
        event="practice_service_kind_set",
        actor_id=admin.id,
        actor_type="admin",
        target_type="practice",
        target_id=practice.id,
        data={"from": before, "to": service_kind},
        session=session,
    )
    logger.info(
        "practice_service_kind_set",
        practice_id=str(practice.id),
        admin_id=str(admin.id),
        service_kind=service_kind,
    )
    return practice


# The notification of a price an admin set (BE-346): its type, and the key
# prefix -- one job per change (uuid4), as each change is a fact of its own.
PRICE_SET_TYPE = "practice.price_set_by_admin"
_PRICE_SET_KEY = "practice-price-set-by-admin"


async def set_practice_price(
    practice_id: UUID,
    is_free: bool,
    price_cents: int,
    admin: User,
    session: AsyncSession,
) -> Practice:
    """The admin sets the price of one practice (module header).

    404 -- no such practice, or a deleted one; every other status may have
    its price changed, as in update_practice. The stored pair sent again
    writes nothing, audits nothing and tells nobody -- even with active
    bookings, as nothing changes. A change goes by the one price rule
    (400 active bookings, 400 a paid practice at 0, 409
    payments_unavailable), is audited from -> to and told to the master.
    One practice: a series root's price does not reach its children
    already born, each is set on its own.
    """
    practice = (
        await session.execute(
            select(Practice).where(Practice.id == practice_id).with_for_update()
        )
    ).scalar_one_or_none()
    if practice is None or practice.status == PracticeStatus.DELETED.value:
        raise NotFoundError("Practice not found")

    before = {"is_free": practice.is_free, "price_cents": practice.price_cents}
    if before == {"is_free": is_free, "price_cents": price_cents}:
        return practice
    price = await resolve_price_change(
        practice, {"is_free": is_free, "price_cents": price_cents}, session,
    )
    practice.is_free = is_free
    practice.price_cents = price
    await session.flush()
    await record_audit(
        event="practice_price_set",
        actor_id=admin.id,
        actor_type="admin",
        target_type="practice",
        target_id=practice.id,
        data={
            "from": before,
            "to": {"is_free": practice.is_free, "price_cents": practice.price_cents},
        },
        session=session,
    )
    if practice.master_id != admin.id:
        await _tell_master_of_price(practice, session)
    logger.info(
        "practice_price_set",
        practice_id=str(practice.id),
        admin_id=str(admin.id),
        is_free=practice.is_free,
        price_cents=practice.price_cents,
    )
    return practice


async def _tell_master_of_price(practice: Practice, session: AsyncSession) -> None:
    """Tell the practice's master an admin changed its price, in the
    request's transaction (a notification about a change a rollback undid
    would announce what did not happen). The words are the brands'
    templates; the job carries the practice's title and time, no amounts.

    BE-171: the new price is the practice's current one for the master --
    an earlier price notification not yet delivered is revoked first, so
    the master is not told a superseded price last."""
    # The reader is the master -> the practice's zone (BE-102 notification time).
    when_text = format_event_time(practice.scheduled_at, practice.timezone)
    await revoke_practice_state(
        session, practice_id=str(practice.id), types=PRICE_SET_REVOKES,
    )
    await emit_notification(
        session,
        idempotency_key=f"{_PRICE_SET_KEY}:{practice.id}:{uuid4()}",
        type=PRICE_SET_TYPE,
        correlation=practice_correlation(str(practice.id)),
        target_type="user",
        target_value=str(practice.master_id),
        action_data={
            "action": "open_practice",
            "params": {"practice_id": str(practice.id)},
            "practice_title": practice.title,
            "scheduled_at": when_text,
        },
    )


# -- Zoom attendance (E21 step G, PROMPT №521) --


async def get_admin_zoom_attendance(
    practice_id: UUID,
    session: AsyncSession,
) -> AdminZoomAttendanceResponse:
    """Per-booking Zoom-derived attendance totals + the raw unmatched bucket
    for reconciliation. Not masked (E21 plan sec 6/7) -- an authenticated
    admin surface, unlike the throwaway probe script's chat-paste output.

    Raises:
        NotFoundError: when the practice does not exist or is soft-deleted.
    """
    practice = await session.get(Practice, practice_id)
    if practice is None or practice.status == PracticeStatus.DELETED.value:
        raise NotFoundError("Practice not found")

    zoom_meeting = (
        await session.execute(
            select(ZoomMeeting).where(ZoomMeeting.practice_id == practice_id)
        )
    ).scalar_one_or_none()

    if zoom_meeting is None:
        return AdminZoomAttendanceResponse(
            practice_id=practice_id,
            zoom_meeting_status=None,
            report_ingested=False,
            bookings=[],
            unmatched=[],
            unmatched_count=0,
            last_sync_error=None,
        )

    booking_rows = (
        await session.execute(
            select(Booking, User.first_name, User.last_name)
            .join(User, Booking.user_id == User.id)
            .where(
                Booking.practice_id == practice_id,
                Booking.status != BookingStatus.CANCELLED.value,
            )
            .order_by(Booking.created_at)
        )
    ).all()

    bookings = [
        AdminZoomBookingAttendance(
            booking_id=booking.id,
            user_id=booking.user_id,
            user_name=display_name(first_name, last_name),
            status=booking.status,
            zoom_minutes_present=booking.zoom_minutes_present,
            attendance_decided_via=booking.attendance_decided_via,
        )
        for booking, first_name, last_name in booking_rows
    ]

    unmatched_rows = (
        await session.execute(
            select(ZoomAttendanceSegment)
            .where(
                ZoomAttendanceSegment.zoom_meeting_id == zoom_meeting.id,
                ZoomAttendanceSegment.matched_registrant_row_id.is_(None),
            )
            .order_by(ZoomAttendanceSegment.created_at)
        )
    ).scalars().all()

    unmatched = [
        AdminZoomUnmatchedRow(
            segment_id=seg.id,
            user_email=(seg.raw_row or {}).get("user_email"),
            join_time=seg.join_time,
            leave_time=seg.leave_time,
            duration_seconds=seg.duration_seconds,
        )
        for seg in unmatched_rows
    ]

    return AdminZoomAttendanceResponse(
        practice_id=practice_id,
        zoom_meeting_status=zoom_meeting.status,
        report_ingested=zoom_meeting.report_ingested_at is not None,
        bookings=bookings,
        unmatched=unmatched,
        unmatched_count=len(unmatched),
        last_sync_error=zoom_meeting.last_sync_error,
    )
