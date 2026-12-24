# =============================================================================
# VELO Backend -- Admin Practices Service (E9 / 4c)
# =============================================================================
#
# Read-only global practices oversight.
#
# LIST (GET /admin/practices?scope=all|upcoming|past|draft):
#   all / upcoming / past: every platform practice except draft/deleted
#   (matches the public practices_count definition), joined to their
#   master for name + verified badge; upcoming and past filter on
#   scheduled_at vs now; newest scheduled_at first, upcoming the nearest
#   first (BE-257). Filters: PracticeFilters (BE-254); the tabs' counters
#   (GET /admin/practices/counts) read the same clauses. draft (BE-404): the
#   drafts of every master, the admin's own too, newest created first --
#   a draft has no "when" yet that a list could keep. booked =
#   non-cancelled bookings per practice (one grouped query for the page).
#
# RECORD (GET /admin/practices/{id}/record, BE-404): the practice as those
#   who run it are answered (practices/service.py
#   managed_practice_response) -- every stored field and the real status,
#   for any audience and for a draft. A read: a plain SELECT, no lock, on
#   the reader session. 404 when missing or soft-deleted, as the detail.
#
# DETAIL (GET /admin/practices/{id}):
#   Practice + master + booked/attended counts + the roster of every
#   booking, the cancelled ones too (BE-245), each with its booking status
#   and its outcome. 404 when missing or soft-deleted. BE-339: all a session
#   card shows without computing -- per booking billable, segment, company,
#   cancel time, Telegram; per practice the outcomes counted, whether it is
#   a company event now, and the late-cancel threshold of the settings.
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

from collections import Counter
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Literal
from uuid import UUID, uuid4

import structlog
from sqlalchemy import ColumnElement, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import record_audit
from app.core.config import settings
from app.core.events.notify import emit_notification
from app.core.events.reminders import (
    PRICE_SET_REVOKES,
    format_event_time,
    practice_correlation,
    revoke_practice_state,
)
from app.core.exceptions import NotFoundError
from app.core.instance_settings import read_instance_settings
from app.core.instance_time import instance_day_bounds
from app.core.search import contains, search_needle
from app.modules.admin.finance.invoices import company_names
from app.modules.admin.practices.schemas import (
    AdminOutcomeCounts,
    AdminPracticeCounts,
    AdminPracticeDetailResponse,
    AdminPracticeListItem,
    AdminPracticeMeeting,
    AdminRosterEntry,
    AdminStreamService,
    AdminStreamServicesResponse,
    AdminUnmatchedRow,
    AdminAttendanceResponse,
    AdminBookingAttendance,
    PaginatedAdminPracticesResponse,
)
from app.modules.admin.taxonomy.usage import practice_direction
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import (
    BILLABLE_OUTCOMES,
    SessionOutcome,
    SessionOutcomeRow,
)
from app.modules.finance.events import company_of_event
from app.modules.masters.models import MasterProfile
from app.modules.practices.late_changes import list_late_changes
from app.modules.practices.models import Practice, PracticeStatus, PracticeType
from app.modules.practices.schemas import PracticeResponse
from app.modules.practices.service import (
    managed_practice_response,
    resolve_price_change,
)
from app.modules.practices.service_kinds import check_service_kind_change
from app.modules.stream import connected
from app.modules.stream.models import MeetingPresence, PracticeMeeting
from app.modules.stream.places import running_now
from app.modules.users.helpers import display_name, telegram_username
from app.modules.users.models import User

logger = structlog.get_logger()

# Statuses never shown in the admin list (not "real" practices).
_HIDDEN_STATUSES = (
    PracticeStatus.DRAFT.value,
    PracticeStatus.DELETED.value,
)


def _outcome_counts(
    roster: list[AdminRosterEntry], company_event: bool,
) -> AdminOutcomeCounts | None:
    """The roster's outcomes counted (BE-339): None while none is decided;
    billable None for a company event (owner ruling 41), else the bookings
    whose billable is true."""
    decided = [entry for entry in roster if entry.outcome is not None]
    if not decided:
        return None
    count = Counter(entry.outcome for entry in decided)
    return AdminOutcomeCounts(
        attended=count[SessionOutcome.ATTENDED],
        late_cancel=count[SessionOutcome.LATE_CANCEL],
        no_show=count[SessionOutcome.NO_SHOW],
        not_billable=count[SessionOutcome.NOT_BILLABLE],
        billable=(
            None if company_event else sum(1 for e in decided if e.billable)
        ),
    )


def _temporal_status(scheduled_at: datetime, now: datetime) -> str:
    """upcoming if the practice has not happened yet, else past."""
    return "upcoming" if scheduled_at >= now else "past"


def _list_status(practice: Practice, now: datetime) -> str:
    """A list item's status: "draft" for a draft (only scope=draft lists
    one, BE-404), else upcoming or past by its time."""
    if practice.status == PracticeStatus.DRAFT.value:
        return PracticeStatus.DRAFT.value
    return _temporal_status(practice.scheduled_at, now)


def _master_name(profile: MasterProfile, user: User) -> str:
    """Master display name: profile display_name -> first_name -> fallback."""
    display = profile.data.get("profile", {}).get("display_name")
    return display or user.first_name or "Мастер"


def _master_verified(profile: MasterProfile) -> bool:
    return profile.data.get("account", {}).get("status") == "verified"


Scope = Literal["all", "upcoming", "past", "draft"]


def _scope_clauses(scope: Scope, now: datetime) -> list[ColumnElement[bool]]:
    """The WHERE of one tab (module header)."""
    if scope == "draft":
        return [Practice.status == PracticeStatus.DRAFT.value]
    shown = Practice.status.notin_(_HIDDEN_STATUSES)
    if scope == "upcoming":
        return [shown, Practice.scheduled_at >= now]
    if scope == "past":
        return [shown, Practice.scheduled_at < now]
    return [shown]


@dataclass(frozen=True)
class PracticeFilters:
    """The filters of the practices list (BE-254); None -- not set."""

    q: str | None = None
    direction: str | None = None
    master_id: UUID | None = None
    practice_type: PracticeType | None = None
    # Days of the instance (core/instance_time.py), both included.
    date_from: date | None = None
    date_to: date | None = None


def _filter_clauses(filters: PracticeFilters) -> list[ColumnElement[bool]]:
    """The WHERE of the filters -- for the page, its total and the tabs'
    counters alike."""
    clauses: list[ColumnElement[bool]] = []
    needle = search_needle(filters.q)
    if needle is not None:
        clauses.append(contains(Practice.title, needle))
    if filters.direction is not None:
        clauses.append(practice_direction() == filters.direction)
    if filters.master_id is not None:
        clauses.append(Practice.master_id == filters.master_id)
    if filters.practice_type is not None:
        clauses.append(Practice.practice_type == filters.practice_type.value)
    if filters.date_from is not None:
        start, _ = instance_day_bounds(filters.date_from, filters.date_from)
        clauses.append(Practice.scheduled_at >= start)
    if filters.date_to is not None:
        _, end = instance_day_bounds(filters.date_to, filters.date_to)
        clauses.append(Practice.scheduled_at < end)
    return clauses


async def count_admin_practices(
    session: AsyncSession, filters: PracticeFilters,
) -> AdminPracticeCounts:
    """The tabs of the practices list under its filters, one query."""
    now = datetime.now(UTC)

    def of(scope: Scope) -> ColumnElement[int]:
        return (
            func.count(Practice.id)
            .filter(*_scope_clauses(scope, now))
            .label(scope)
        )

    row = (
        await session.execute(
            select(of("all"), of("upcoming"), of("past"), of("draft")).where(
                *_filter_clauses(filters)
            )
        )
    ).one()
    return AdminPracticeCounts(**row._mapping)


async def list_admin_practices(
    session: AsyncSession,
    *,
    scope: Scope = "all",
    filters: PracticeFilters | None = None,
    limit: int = 20,
    offset: int = 0,
) -> PaginatedAdminPracticesResponse:
    """List the platform's practices by scope (module header): upcoming --
    the nearest first (BE-257); all / past -- newest scheduled first, every
    one but drafts and deleted; draft -- the drafts of every master, newest
    created first. The id breaks a tie in each: practices of one moment would
    change places between two pages.

    KNOWN CEILING (a practice starts between two pages of `upcoming`):
      1. Mechanics: the page is an OFFSET into a list whose first rows leave
         it as they start. When the nearest practice starts after page 1 was
         read, every row moves one place up, and the row that was first on
         page 2 is on neither page the reader sees.
      2. Status: acknowledged by design.
      3. Task: none -- the console reads the list again on every visit, and
         the skipped practice is back at the next read.
      4. Trigger: an admin reports a practice missing from "upcoming" that
         its own card shows as upcoming, or a reader appears that walks the
         pages of `upcoming` to act on every row.
      5. Agreed fix: a page after a (scheduled_at, id) key in place of the
         offset.
      6. Rejected: "upcoming" as of the first page's moment, sent back by the
         client -- a practice under way would stand among the upcoming ones.
    """
    now = datetime.now(UTC)
    conditions = [
        *_scope_clauses(scope, now),
        *_filter_clauses(filters or PracticeFilters()),
    ]
    if scope == "draft":
        order = (Practice.created_at.desc(), Practice.id.desc())
    elif scope == "upcoming":
        order = (Practice.scheduled_at.asc(), Practice.id.asc())
    else:
        order = (Practice.scheduled_at.desc(), Practice.id.desc())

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
            .order_by(*order)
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
            status=_list_status(practice, now),
            timezone=practice.timezone,
            master_id=practice.master_id,
            practice_type=practice.practice_type,
            price_cents=practice.price_cents,
            currency=settings.currency,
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
    """Practice detail + attendance counts + the roster of every booking.

    The roster holds the cancelled bookings too (BE-245). BE-339:
      - billable is the outcome's (BILLABLE_OUTCOMES), null with no outcome
        and for every booking of a company event (owner ruling 41);
      - segment and company are the outcome's snapshot; the company's name
        is read now by the one rule of it (invoices.py company_names);
      - outcome_counts are counted from the same rows -- null while none
        has an outcome; their billable is null for a company event;
      - company_event is read now (finance/events.py company_of_event), as
        the company's invoice and the accruals read it;
      - the late-cancel threshold is the instance's settings now.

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
                SessionOutcomeRow.segment,
                SessionOutcomeRow.school_id,
                Booking.cancelled_at,
                User.credentials["telegram_username"],
            )
            .join(User, Booking.user_id == User.id)
            .outerjoin(
                SessionOutcomeRow, SessionOutcomeRow.booking_id == Booking.id,
            )
            .where(Booking.practice_id == practice_id)
            .order_by(Booking.created_at)
        )
    ).all()

    company_event = await company_of_event(session, practice) is not None
    companies = {row.school_id for row in roster_rows if row.school_id is not None}
    # No half here: a deleted company's name comes from its latest mark.
    names = await company_names(session, companies, {}) if companies else {}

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
            billable=(
                None
                if outcome is None or company_event
                else outcome in BILLABLE_OUTCOMES
            ),
            segment=segment,
            company_name=names[school_id] if school_id is not None else None,
            cancelled_at=cancelled_at,
            telegram_username=telegram_username(username),
        )
        for (
            booking_id, user_id, booking_status, first_name, last_name,
            avatar_url, outcome, decided_by, reason, outcome_service_kind,
            segment, school_id, cancelled_at, username,
        ) in roster_rows
    ]
    instance = await read_instance_settings(session)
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
        outcome_counts=_outcome_counts(roster, company_event),
        company_event=company_event,
        late_cancel_threshold_hours=instance.cancellation_deadline_hours,
        late_changes=await list_late_changes(practice_id, session),
    )


async def get_admin_practice_record(
    practice_id: UUID,
    admin: User,
    session: AsyncSession,
) -> PracticeResponse:
    """The whole record of a practice for the admin (BE-404): what its
    master and the acts are answered with (managed_practice_response),
    whatever its audience, a draft too -- GET /practices/{id} answers the
    admin as anyone (404 for a closed one, owner ruling 57), and the
    console needs the real status and every stored field to act.

    A read: a plain SELECT without a lock, nothing flushed or written. The
    admin's own practice is answered too (he is its owner, so with its
    public link); acting on it is refused elsewhere (admin_own_practice).

    Raises:
        NotFoundError: when the practice does not exist or is soft-deleted.
    """
    practice = (
        await session.execute(
            select(Practice).where(Practice.id == practice_id)
        )
    ).scalar_one_or_none()
    if practice is None or practice.status == PracticeStatus.DELETED.value:
        raise NotFoundError("Practice not found")
    return await managed_practice_response(practice, admin, False, session)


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


# -- Attendance by the services (E21 step G, PROMPT №521; BE-422) --


async def get_admin_attendance(
    practice_id: UUID,
    session: AsyncSession,
) -> AdminAttendanceResponse:
    """Per-booking attendance by the services that held the practice, and the
    raw rows nobody of ours was recognized in, for reconciliation. Not masked
    (E21 plan sec 6/7) -- an authenticated admin surface.

    Raises:
        NotFoundError: when the practice does not exist or is soft-deleted.
    """
    practice = await session.get(Practice, practice_id)
    if practice is None or practice.status == PracticeStatus.DELETED.value:
        raise NotFoundError("Practice not found")

    meetings = list(
        await session.scalars(
            select(PracticeMeeting)
            .where(PracticeMeeting.practice_id == practice_id)
            .order_by(PracticeMeeting.generation)
        )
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
    ).all() if meetings else []
    unmatched = list(
        await session.scalars(
            select(MeetingPresence)
            .where(
                MeetingPresence.meeting_id.in_([m.id for m in meetings]),
                MeetingPresence.participant_id.is_(None),
            )
            .order_by(MeetingPresence.created_at, MeetingPresence.id)
        )
    )
    return AdminAttendanceResponse(
        practice_id=practice_id,
        meetings=[
            AdminPracticeMeeting(
                generation=m.generation,
                connection=m.connection,
                connector=m.connector,
                status=m.status,
                last_sync_error=m.last_sync_error,
            )
            for m in meetings
        ],
        report_ingested=any(m.attendance_decided_at is not None for m in meetings),
        bookings=[
            AdminBookingAttendance(
                booking_id=booking.id,
                user_id=booking.user_id,
                user_name=display_name(first_name, last_name),
                status=booking.status,
                minutes_present=booking.minutes_present,
                attendance_decided_via=booking.attendance_decided_via,
            )
            for booking, first_name, last_name in booking_rows
        ],
        unmatched=[
            AdminUnmatchedRow(
                presence_id=row.id,
                contact_email=row.contact_email,
                joined_at=row.joined_at,
                left_at=row.left_at,
                duration_seconds=row.duration_seconds,
            )
            for row in unmatched
        ],
        unmatched_count=len(unmatched),
    )


async def list_stream_services(session: AsyncSession) -> AdminStreamServicesResponse:
    """The connected services as the process read them at its start."""
    running = await running_now(session)
    return AdminStreamServicesResponse(
        services=[
            AdminStreamService(
                name=service.name,
                order=service.order,
                connector=service.connector,
                limit=service.limit,
                now=running.get(service.name, 0),
            )
            for service in connected.connections()
        ],
        problems=list(connected.problems()),
    )
