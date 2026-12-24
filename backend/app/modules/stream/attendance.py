# =============================================================================
# VELO Backend -- who was at a session, by the services that held it
# (E21, BE-401, BE-407, BE-422)
# =============================================================================
#
# A practice that had a meeting made leaves its CONFIRMED bookings undecided
# when it is finished (bookings/service.py _finalize_practice_core); this
# worker decides them. With the option `stream` off too: a session finished
# while it was on must still be decided.
#
# THE REPORT. A service either tells of itself (a connector's feed), or is
# asked, from report_after on until the deadline; its rows are stored as they
# came, once (meeting_presence).
#
# WHEN. Every service the practice had a meeting at is asked for its account
# of its LATEST meeting there (report_ready): when all have it -- by them; at
# the deadline -- by those that have; by none -- by the proxy, the session's
# joined_at and check-ins (bookings/service.py
# resolve_bookings_via_legacy_proxy). No account by the deadline is no
# evidence of absence.
#
# WHAT. Attended -- half of the practice's own length reached at ONE service,
# by its own count (Connector.seconds). THE TIMES OF TWO SERVICES ARE NEVER
# ADDED (owner, BE-407: "the platforms are independent"); meetings of one
# service are one account. A person no service can speak of (counts_everybody)
# is decided by the proxy: his zero seconds would prove nothing (BE-41, BE-72).
#
# KNOWN CEILING -- a person who could not enter is recorded no_show.
# Mechanics: his registration gave no way in, so he never entered and
#   joined_at is NULL; the proxy rests on his check-in alone, and without one
#   writes no_show (legacy_proxy).
# Status: acknowledged by design.
# Task: none -- the owner chose no new booking outcome for BE-72.
# Thaw trigger: meeting_attendance_proxied in the log with a no_show among
#   the bookings it names.
# Fix: a booking outcome of its own for "could not be judged", every reader of
#   BookingStatus deciding how to show it.
# Rejected: ATTENDED without evidence -- the same verdict nothing backs, from
#   the other side.
# =============================================================================

import asyncio
from collections import defaultdict
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from uuid import UUID

import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import SessionOutcome
from app.modules.bookings.outcome_service import record_session_outcome
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.stream import contract
from app.modules.stream.connected import connection
from app.modules.stream.contract import (
    ServiceDownError,
    ServiceRefusedError,
    held,
)
from app.modules.stream.models import MeetingParticipant, PracticeMeeting

logger = structlog.get_logger()

SERVICE_REPORT = "service_report"

_Outcomes = list[tuple[UUID, UUID, str]]


def threshold_seconds(duration_minutes: int) -> int:
    """Half of the practice's OWN length, whole minutes (owner, PROMPT №585):
    45 -> 22, 75 -> 37. No floor and no cap."""
    return (duration_minutes // 2) * 60


def _ends_at(practice: Practice) -> datetime:
    return practice.scheduled_at + timedelta(minutes=practice.duration_minutes)


def _deadline(practice: Practice) -> datetime:
    return _ends_at(practice) + timedelta(
        minutes=settings.attendance_decision_deadline_minutes
    )


async def _made_meetings(
    practice_id: UUID, session: AsyncSession
) -> list[PracticeMeeting]:
    return list(
        await session.scalars(
            select(PracticeMeeting)
            .where(
                PracticeMeeting.practice_id == practice_id,
                PracticeMeeting.external_id.is_not(None),
            )
            .order_by(PracticeMeeting.generation)
        )
    )


async def was_held(practice_id: UUID, session: AsyncSession) -> bool:
    """Whether the practice ever had a meeting made: then its attendance is
    decided here, not at its end. People may have been in one lost since."""
    return bool(await _made_meetings(practice_id, session))


# ---------------------------------------------------------------------------
# The report
# ---------------------------------------------------------------------------


async def fetch_report(meeting_id: UUID) -> bool:
    """One meeting's report asked for and stored; False -- not given now."""
    async with get_session_factory()() as session:
        row = await session.get(PracticeMeeting, meeting_id)
        service = connection(row.connection)
    if service is None:
        return False
    connector = contract.connector_of(service.connector)
    try:
        rows = await connector.report(service, held(row))
    except (ServiceDownError, ServiceRefusedError) as error:
        logger.info(
            "meeting_report_not_given",
            practice_id=str(row.practice_id),
            connection=service.name,
            error=error.reason,
        )
        return False
    async with get_session_factory()() as session:
        row = await session.get(PracticeMeeting, meeting_id, with_for_update=True)
        if row is None or row.report_ready_at is not None:
            return False
        people = list(
            await session.scalars(
                select(MeetingParticipant).where(
                    MeetingParticipant.meeting_id == meeting_id
                )
            )
        )
        there = connector.presence(rows, people)
        for presence in there:
            presence.meeting_id = meeting_id
        session.add_all(there)
        row.report_ready_at = datetime.now(UTC)
        await session.commit()
    logger.info(
        "meeting_report_stored",
        practice_id=str(row.practice_id),
        connection=service.name,
        rows=len(there),
    )
    return True


async def _ask_for_reports(practice_id: UUID) -> None:
    async with get_session_factory()() as session:
        practice = await session.get(Practice, practice_id)
        meetings = await _made_meetings(practice_id, session)
    now = datetime.now(UTC)
    if now >= _deadline(practice):
        return
    for row in meetings:
        after = contract.connector_of(row.connector).report_after
        if (
            after is not None
            and row.report_ready_at is None
            and _ends_at(practice) + after <= now
        ):
            await fetch_report(row.id)


# ---------------------------------------------------------------------------
# The decision
# ---------------------------------------------------------------------------


async def _confirmed(practice_id: UUID, session: AsyncSession) -> list[Booking]:
    return list(
        await session.scalars(
            select(Booking)
            .where(
                Booking.practice_id == practice_id,
                Booking.status == BookingStatus.CONFIRMED.value,
            )
            .order_by(Booking.id)
            .with_for_update()
        )
    )


async def _by_services(
    practice: Practice,
    bookings: Iterable[Booking],
    accounts: list[list[PracticeMeeting]],
    session: AsyncSession,
) -> tuple[_Outcomes, list[Booking]]:
    """The bookings decided by these services' accounts, and those none of
    them can speak of."""
    told = []
    for meetings in accounts:
        connector = contract.connector_of(meetings[0].connector)
        told.append(
            (
                connector.counts_everybody,
                await connector.seconds(meetings, practice, session),
            )
        )
    threshold = threshold_seconds(practice.duration_minutes)
    outcomes: _Outcomes = []
    unknown = []
    for booking in bookings:
        there = [
            seconds.get(booking.user_id, 0)
            for everybody, seconds in told
            if everybody or booking.user_id in seconds
        ]
        if not there:
            unknown.append(booking)
            continue
        attended = max(there) >= threshold
        booking.minutes_present = max(there) // 60
        booking.attendance_decided_via = SERVICE_REPORT
        booking.status = (
            BookingStatus.ATTENDED if attended else BookingStatus.NO_SHOW
        ).value
        await record_session_outcome(
            session,
            booking,
            practice,
            SessionOutcome.ATTENDED if attended else SessionOutcome.NO_SHOW,
        )
        outcomes.append((booking.user_id, booking.id, booking.status))
    return outcomes, unknown


async def _decide(
    practice: Practice, accounts: list[list[PracticeMeeting]], session: AsyncSession
) -> int:
    """Every CONFIRMED booking decided. The caller holds the practice FOR
    UPDATE and commits."""
    from app.modules.bookings.service import resolve_bookings_via_legacy_proxy
    from app.modules.diary.projections import project_practice_outcome
    from app.modules.masters.service import get_master_display_name

    bookings = await _confirmed(practice.id, session)
    if not bookings:
        return 0
    outcomes, unknown = await _by_services(practice, bookings, accounts, session)
    if unknown:
        outcomes += await resolve_bookings_via_legacy_proxy(
            unknown, practice.id, session
        )
        logger.info(
            "meeting_attendance_proxied",
            practice_id=str(practice.id),
            booking_ids=[str(b.id) for b in unknown],
        )
    await project_practice_outcome(
        session,
        practice=practice,
        master_name=await get_master_display_name(practice.master_id, session),
        outcomes=outcomes,
        occurred_at=datetime.now(UTC),
    )
    return len(outcomes)


async def decide_one(practice_id: UUID) -> list[str] | None:
    """Decide one practice if its time has come: the connections it was
    decided by (none -- the proxy alone), or None, nothing done."""
    await _ask_for_reports(practice_id)
    async with get_session_factory()() as session:
        practice = await session.get(Practice, practice_id, with_for_update=True)
        if practice is None or practice.status != PracticeStatus.COMPLETED.value:
            return None
        accounts: dict[str, list[PracticeMeeting]] = defaultdict(list)
        for row in await _made_meetings(practice_id, session):
            accounts[row.connection].append(row)
        now = datetime.now(UTC)
        ready = [
            meetings
            for meetings in accounts.values()
            if contract.connector_of(meetings[-1].connector).report_ready(
                meetings[-1], now
            )
        ]
        if len(ready) < len(accounts) and now < _deadline(practice):
            return None
        decided = await _decide(practice, ready, session)
        for meetings in accounts.values():
            meetings[-1].attendance_decided_at = now
        await session.commit()
    by = [meetings[-1].connection for meetings in ready]
    logger.info(
        "meeting_attendance_decided",
        practice_id=str(practice_id),
        by=by,
        bookings_decided=decided,
    )
    return by


async def _waiting() -> list[UUID]:
    """Finished practices with a meeting made and a booking undecided."""
    async with get_session_factory()() as session:
        return list(
            await session.scalars(
                select(Practice.id)
                .where(
                    Practice.status == PracticeStatus.COMPLETED.value,
                    select(PracticeMeeting.id)
                    .where(
                        PracticeMeeting.practice_id == Practice.id,
                        PracticeMeeting.external_id.is_not(None),
                    )
                    .exists(),
                    select(Booking.id)
                    .where(
                        Booking.practice_id == Practice.id,
                        Booking.status == BookingStatus.CONFIRMED.value,
                    )
                    .exists(),
                )
                .order_by(Practice.scheduled_at)
            )
        )


async def poll_cycle() -> bool:
    """One pass over the practices waiting. True if any was decided."""
    decided = False
    for practice_id in await _waiting():
        try:
            decided = await decide_one(practice_id) is not None or decided
        except Exception:
            logger.exception("meeting_attendance_error", practice_id=str(practice_id))
    return decided


async def run_attendance_worker() -> None:
    """The lifespan task: passes until cancelled, backs off while idle."""
    base = settings.attendance_poll_interval_seconds
    ceiling = settings.attendance_max_backoff_seconds
    interval = base
    logger.info("attendance_worker_started", poll_interval=base)
    while True:
        try:
            interval = base if await poll_cycle() else min(interval * 2, ceiling)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("attendance_worker_error")
            interval = ceiling
        await asyncio.sleep(interval)
