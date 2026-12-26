# =============================================================================
# VELO Backend -- the worker of the meetings' life (BE-422)
# =============================================================================
#
# Background task of the lifespan, one per process, woken by a commit that
# gives it work (core/wakeup.py) and by its own clock. Each cycle, in order:
#
#   1. PLACE   -- a waiting meeting with no service takes a place at the first
#                 that has one, or learns that none has (places.py);
#   2. CREATE  -- a meeting with a service and no id there is made. The
#                 service DOWN: the next one with a place takes it over, once a
#                 cycle -- a choice of the service, not a move: nobody has been
#                 anywhere yet. A refusal stays where it is, up to the cap;
#   3. CHANGE  -- the practice changed (patch_seq ahead): first whether the
#                 meeting keeps its place at the new time -- if not, the next
#                 generation starts over -- then the service is told;
#   4. CLOSE   -- the meetings marked for it, not before their close_after;
#   5. PEOPLE  -- for a service that registers them (people.py): registrations
#                 to be taken back, then those to be made. Back first: a
#                 person who booked again has one address there, and a late
#                 cancel of his old registration would take the new one.
#
# NO LOCK AND NO TRANSACTION ACROSS A CALL. A step reads the row FOR UPDATE,
# commits, calls, and writes the outcome in a new transaction by comparison
# with what it read. ONE CALLER AT A TIME: work_until is set in the first
# transaction and is the caller's own; another worker passes such a row by,
# and an outcome is written only under the caller's mark. A service may know
# no repeat, and two calls would leave a meeting nobody knows of. A person's
# registration needs no such mark: his address asked twice is one registration.
#
# A practice cancelled, or moved on, during a creation: the id is written and
# the meeting marked to be closed -- it is there, and somebody must end it.
# =============================================================================

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID

import structlog
from sqlalchemy import Select, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core import wakeup
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.instance_settings import read_instance_settings
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.stream import contract, people
from app.modules.stream.connected import connection
from app.modules.stream.connections import Connection
from app.modules.stream.contract import (
    Changed,
    Made,
    Registered,
    ServiceDownError,
    ServiceRefusedError,
    Terms,
    held,
)
from app.modules.stream.models import (
    HOLDS_PLACE,
    MeetingParticipant,
    MeetingStatus,
    ParticipantStatus,
    PracticeMeeting,
)
from app.modules.stream.places import keep_place, take_place
from app.modules.users.models import User

logger = structlog.get_logger()

# Longer than a connector's calls for one step can take.
WORK_HOLD = timedelta(minutes=2)

GONE = (PracticeStatus.CANCELLED.value, PracticeStatus.DELETED.value)
_WAITS = (MeetingStatus.PENDING_CREATION.value, MeetingStatus.CREATE_FAILED.value)
_UNREGISTERED = (
    ParticipantStatus.PENDING.value,
    ParticipantStatus.CREATE_FAILED.value,
)


async def terms_of(row: PracticeMeeting, practice: Practice, session) -> Terms:
    """The practice as it stands, for the service. A practice with no limit of
    its own gets the instance's ceiling of places as it stands now."""
    places = practice.max_participants
    if places is None:
        places = (await read_instance_settings(session)).practice_max_participants_limit
    return Terms(
        practice_id=practice.id,
        generation=row.generation,
        title=practice.title,
        starts_at=practice.scheduled_at,
        duration_minutes=practice.duration_minutes,
        timezone=practice.timezone,
        places=places,
    )


@dataclass(frozen=True)
class _Work:
    """One call, read under the row's lock and kept after it."""

    row_id: UUID
    mark: datetime
    service: Connection
    terms: Terms
    patch_seq: int
    meeting: Made


async def _locked(row_id: UUID, session: AsyncSession) -> PracticeMeeting | None:
    return (
        await session.execute(
            select(PracticeMeeting)
            .where(PracticeMeeting.id == row_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()


def _busy(row: PracticeMeeting, now: datetime) -> bool:
    return any(
        until is not None and until > now for until in (row.work_until, row.move_until)
    )


async def _begin(
    row: PracticeMeeting, practice: Practice, session: AsyncSession
) -> _Work | None:
    """Mark the row as this caller's; None when its service is not connected."""
    service = connection(row.connection)
    if service is None:
        return None
    row.work_until = datetime.now(UTC) + WORK_HOLD
    return _Work(
        row_id=row.id,
        mark=row.work_until,
        service=service,
        terms=await terms_of(row, practice, session),
        patch_seq=row.patch_seq,
        meeting=held(row),
    )


async def _ours(work: _Work, session: AsyncSession) -> PracticeMeeting | None:
    """The row under its lock, its mark taken off; None when the mark is not
    this caller's any more: what it learned is not written."""
    row = await _locked(work.row_id, session)
    if row is None or row.work_until != work.mark:
        return None
    row.work_until = None
    return row


# ---------------------------------------------------------------------------
# 1. Place
# ---------------------------------------------------------------------------


async def place_one(row_id: UUID) -> bool:
    """A place for one waiting meeting, or the word that there is none."""
    async with get_session_factory()() as session:
        await take_place(row_id, session)
        await session.commit()
    return True


# ---------------------------------------------------------------------------
# 2. Create
# ---------------------------------------------------------------------------


async def _claim_creation(row_id: UUID) -> _Work | None:
    async with get_session_factory()() as session:
        row = await _locked(row_id, session)
        if (
            row is None
            or row.status not in _WAITS
            or row.connection is None
            or _busy(row, datetime.now(UTC))
        ):
            return None
        practice = await session.get(Practice, row.practice_id, populate_existing=True)
        if practice is None or practice.status in GONE:
            row.status = MeetingStatus.CANCELLED.value
            work = None
        elif connection(row.connection) is None:
            # Its service left the passport before the meeting was made: it
            # waits for a place anew.
            row.status = MeetingStatus.PENDING_CREATION.value
            row.connection = row.connector = None
            work = None
        else:
            work = await _begin(row, practice, session)
        await session.commit()
        return work


async def _record_creation(work: _Work, outcome: Made | Exception) -> None:
    async with get_session_factory()() as session:
        row = await _ours(work, session)
        if row is None:
            if isinstance(outcome, Made):
                logger.warning(
                    "meeting_made_for_nobody", practice_id=str(work.terms.practice_id)
                )
            return
        later = getattr(outcome, "later", False)
        row.retry_count += not later
        if isinstance(outcome, Made):
            practice = await session.get(
                Practice, row.practice_id, populate_existing=True
            )
            row.external_id = outcome.external_id
            row.set_jsonb("connector_data", dict(outcome.data))
            row.patched_seq = work.patch_seq
            row.last_sync_error = None
            # Cancelled or moved away during the call: the meeting is there
            # and nobody's, the row keeps what it says and only ends it.
            off = row.status not in _WAITS or practice.status in GONE
            if off:
                if row.status in _WAITS:
                    row.status = MeetingStatus.CANCELLED.value
                row.close_pending = True
            else:
                row.status = MeetingStatus.ACTIVE.value
                await people.everybody_comes(row, practice, session)
            logger.info(
                "meeting_made",
                practice_id=str(row.practice_id),
                connection=work.service.name,
                to_close=off,
            )
        elif row.status in _WAITS:
            row.last_sync_error = getattr(outcome, "reason", type(outcome).__name__)
            if getattr(outcome, "anew", False):
                row.status = MeetingStatus.REPLACED.value
                session.add(
                    PracticeMeeting(
                        practice_id=row.practice_id, generation=row.generation + 1
                    )
                )
            elif not later:
                row.status = MeetingStatus.CREATE_FAILED.value
                if getattr(outcome, "final", False):
                    row.retry_count = max(
                        row.retry_count, settings.stream_create_max_retries
                    )
            logger.warning(
                "meeting_not_made",
                practice_id=str(row.practice_id),
                connection=work.service.name,
                error=row.last_sync_error,
                attempt=row.retry_count,
            )
        await session.commit()


async def create_one(row_id: UUID) -> bool:
    """One meeting made, down the list while services are down."""
    while True:
        work = await _claim_creation(row_id)
        if work is None:
            return False
        try:
            outcome: Made | Exception = await contract.connector_of(
                work.service.connector
            ).create(work.service, work.terms)
        except (ServiceDownError, ServiceRefusedError) as error:
            outcome = error
        except Exception as error:
            logger.exception("meeting_create_error", row_id=str(row_id))
            outcome = error
        await _record_creation(work, outcome)
        if not isinstance(outcome, ServiceDownError):
            return True
        async with get_session_factory()() as session:
            further = await take_place(row_id, session, after=work.service.name)
            await session.commit()
        if further is None:
            return True


# ---------------------------------------------------------------------------
# 3. Change
# ---------------------------------------------------------------------------


async def change_one(row_id: UUID) -> bool:
    """One changed practice's meeting: its place, then its service."""
    async with get_session_factory()() as session:
        row = await _locked(row_id, session)
        if (
            row is None
            or row.status not in HOLDS_PLACE
            or row.patch_seq <= row.patched_seq
            or _busy(row, datetime.now(UTC))
        ):
            return False
        work = None
        if row.connection is None:
            row.patched_seq = row.patch_seq  # its place is taken by the new time
        elif await keep_place(row_id, session):
            if row.external_id is None:
                row.patched_seq = row.patch_seq  # its creation reads the practice
            else:
                practice = await session.get(Practice, row.practice_id)
                work = await _begin(row, practice, session)
                if work is None:
                    row.patched_seq = row.patch_seq  # nobody to tell
        await session.commit()
    if work is None:
        return True
    told = True
    changed = Changed()
    try:
        changed = await contract.connector_of(work.service.connector).change(
            work.service, work.meeting, work.terms
        )
    except ServiceDownError:
        told = False
    except ServiceRefusedError as error:
        # `final`: this version of the practice cannot be told, a repeat would
        # repeat the refusal.
        told = error.final or error.gone
        logger.warning(
            "meeting_change_refused",
            practice_id=str(work.terms.practice_id),
            error=error.reason,
        )
    except Exception:
        told = False
        logger.exception("meeting_change_error", row_id=str(row_id))
    async with get_session_factory()() as session:
        row = await _ours(work, session)
        if row is not None and told:
            row.patched_seq = max(row.patched_seq, work.patch_seq)
            if changed.data is not None:
                row.set_jsonb("connector_data", dict(changed.data))
            for external_id, url in changed.entry_urls.items():
                await session.execute(
                    update(MeetingParticipant)
                    .where(
                        MeetingParticipant.meeting_id == row.id,
                        MeetingParticipant.external_id == external_id,
                    )
                    .values(entry_url=url)
                )
        await session.commit()
    return True


# ---------------------------------------------------------------------------
# 4. Close
# ---------------------------------------------------------------------------


async def close_one(row_id: UUID) -> bool:
    """One meeting marked for it is closed at its service."""
    now = datetime.now(UTC)
    async with get_session_factory()() as session:
        row = await _locked(row_id, session)
        if (
            row is None
            or not row.close_pending
            or row.external_id is None
            or (row.close_after is not None and row.close_after > now)
            or _busy(row, now)
        ):
            return False
        practice = await session.get(Practice, row.practice_id)
        work = await _begin(row, practice, session)
        if work is None:
            # Not connected any more: there is nobody to tell.
            row.close_pending = False
        await session.commit()
    if work is None:
        return True
    closed, later = True, False
    try:
        await contract.connector_of(work.service.connector).close(
            work.service, work.meeting
        )
    except ServiceRefusedError as error:
        closed, later = error.gone, error.later
    except ServiceDownError:
        closed = False
    except Exception:
        closed = False
        logger.exception("meeting_close_error", row_id=str(row_id))
    async with get_session_factory()() as session:
        row = await _ours(work, session)
        if row is not None:
            if closed:
                row.close_pending = False
            else:
                row.close_attempts += not later
        await session.commit()
    logger.info(
        "meeting_closed" if closed else "meeting_not_closed",
        practice_id=str(work.terms.practice_id),
        connection=work.service.name,
    )
    return True


# ---------------------------------------------------------------------------
# 5. People
# ---------------------------------------------------------------------------


async def unregister_one(person_id: UUID) -> bool:
    """One registration taken back at the service."""
    async with get_session_factory()() as session:
        person = await session.get(MeetingParticipant, person_id, with_for_update=True)
        if person is None or not person.cancel_pending:
            return False
        row = await session.get(PracticeMeeting, person.meeting_id)
        service = connection(row.connection)
        if person.external_id is None or service is None:
            # The service does not know him, or there is nobody to tell.
            person.cancel_pending = False
            await session.commit()
            return True
        meeting, external_id = held(row), person.external_id
        email = person.contact_email
        await session.rollback()
    done, later, reason = True, False, None
    try:
        await contract.connector_of(service.connector).unregister(
            service, meeting, external_id, email
        )
    except ServiceRefusedError as error:
        done, later, reason = error.gone, error.later, error.reason
    except ServiceDownError as error:
        done, reason = False, error.reason
    except Exception as error:
        done, reason = False, type(error).__name__
        logger.exception("meeting_person_back_error", person_id=str(person_id))
    async with get_session_factory()() as session:
        person = await session.get(MeetingParticipant, person_id, with_for_update=True)
        if person is not None:
            person.cancel_pending = not done
            person.cancel_attempts += not (done or later)
            person.last_sync_error = None if done else reason
        await session.commit()
    logger.info("meeting_person_back", person_id=str(person_id), done=done)
    return True


async def register_one(person_id: UUID) -> bool:
    """One person registered with the service of his meeting."""
    async with get_session_factory()() as session:
        registration = await session.get(MeetingParticipant, person_id)
        if registration is None or registration.status not in _UNREGISTERED:
            return False
        row = await session.get(PracticeMeeting, registration.meeting_id)
        service = connection(row.connection)
        if service is None:
            return False
        user = await session.get(User, registration.user_id)
        meeting = held(row)
        person = await people.person_of(registration, user, session)
    try:
        outcome: Registered | Exception = await contract.connector_of(
            service.connector
        ).register(service, meeting, person)
    except (ServiceDownError, ServiceRefusedError) as error:
        outcome = error
    except Exception as error:
        logger.exception("meeting_person_error", person_id=str(person_id))
        outcome = error
    async with get_session_factory()() as session:
        registration = await session.get(
            MeetingParticipant, person_id, with_for_update=True
        )
        if registration is None or registration.status == (
            ParticipantStatus.REGISTERED.value
        ):
            return True
        gone = registration.status == ParticipantStatus.CANCELLED.value
        if isinstance(outcome, Registered):
            registration.external_id = outcome.external_id
            registration.entry_url = outcome.entry_url
            registration.last_sync_error = None
            if gone:
                # He left during the call: the service is to forget him.
                registration.cancel_pending = outcome.external_id is not None
            else:
                registration.status = ParticipantStatus.REGISTERED.value
                registration.retry_count += 1
        elif not gone:
            registration.last_sync_error = getattr(
                outcome, "reason", type(outcome).__name__
            )
            if not getattr(outcome, "later", False):
                registration.status = ParticipantStatus.CREATE_FAILED.value
                registration.retry_count += 1
            logger.warning(
                "meeting_person_not_registered",
                person_id=str(person_id),
                error=registration.last_sync_error,
                attempt=registration.retry_count,
            )
        await session.commit()
    return True


# ---------------------------------------------------------------------------
# The cycle
# ---------------------------------------------------------------------------


def _free(now: datetime):
    return (
        or_(PracticeMeeting.work_until.is_(None), PracticeMeeting.work_until <= now),
        or_(PracticeMeeting.move_until.is_(None), PracticeMeeting.move_until <= now),
    )


def _current():
    newer = aliased(PracticeMeeting)
    return ~(
        select(newer.id)
        .where(
            newer.practice_id == PracticeMeeting.practice_id,
            newer.generation > PracticeMeeting.generation,
        )
        .exists()
    )


def _to_place(now: datetime) -> Select:
    return select(PracticeMeeting.id).where(
        PracticeMeeting.status == MeetingStatus.PENDING_CREATION.value,
        PracticeMeeting.connection.is_(None),
        _current(),
    )


def _to_create(now: datetime) -> Select:
    return select(PracticeMeeting.id).where(
        PracticeMeeting.status.in_(_WAITS),
        PracticeMeeting.connection.is_not(None),
        PracticeMeeting.retry_count < settings.stream_create_max_retries,
        *_free(now),
        _current(),
    )


def _to_change(now: datetime) -> Select:
    return select(PracticeMeeting.id).where(
        PracticeMeeting.status.in_(HOLDS_PLACE),
        PracticeMeeting.patch_seq > PracticeMeeting.patched_seq,
        PracticeMeeting.close_pending.is_(False),
        PracticeMeeting.closed_at.is_(None),
        *_free(now),
        _current(),
    )


def _to_close(now: datetime) -> Select:
    return select(PracticeMeeting.id).where(
        PracticeMeeting.close_pending.is_(True),
        PracticeMeeting.external_id.is_not(None),
        PracticeMeeting.close_attempts < settings.stream_close_max_retries,
        or_(PracticeMeeting.close_after.is_(None), PracticeMeeting.close_after <= now),
        *_free(now),
    )


def _to_unregister(now: datetime) -> Select:
    return select(MeetingParticipant.id).where(
        MeetingParticipant.cancel_pending.is_(True),
        MeetingParticipant.cancel_attempts < settings.stream_register_max_retries,
    )


def _to_register(now: datetime) -> Select:
    earlier = aliased(MeetingParticipant)
    still_there = (
        select(earlier.id)
        .where(
            earlier.meeting_id == MeetingParticipant.meeting_id,
            earlier.user_id == MeetingParticipant.user_id,
            earlier.cancel_pending.is_(True),
            earlier.cancel_attempts < settings.stream_register_max_retries,
        )
        .exists()
    )
    return (
        select(MeetingParticipant.id)
        .join(PracticeMeeting, PracticeMeeting.id == MeetingParticipant.meeting_id)
        .where(
            MeetingParticipant.status.in_(_UNREGISTERED),
            MeetingParticipant.retry_count < settings.stream_register_max_retries,
            PracticeMeeting.status == MeetingStatus.ACTIVE.value,
            PracticeMeeting.close_pending.is_(False),
            ~still_there,
        )
    )


# A change goes before a creation: a waiting meeting whose practice changed is
# asked for its place at the new time first.
_STEPS: tuple[
    tuple[
        Callable[[datetime], Select],
        type[PracticeMeeting | MeetingParticipant],
        Callable[[UUID], Awaitable[bool]],
    ],
    ...,
] = (
    (_to_change, PracticeMeeting, change_one),
    (_to_place, PracticeMeeting, place_one),
    (_to_create, PracticeMeeting, create_one),
    (_to_close, PracticeMeeting, close_one),
    (_to_unregister, MeetingParticipant, unregister_one),
    (_to_register, MeetingParticipant, register_one),
)


async def poll_cycle() -> bool:
    """One cycle. True when anything was worked on. One row's failure does not
    stop the others."""
    worked = False
    for wanted, of, step in _STEPS:
        async with get_session_factory()() as session:
            ids = list(
                await session.scalars(
                    wanted(datetime.now(UTC)).order_by(of.created_at, of.id)
                )
            )
        for row_id in ids:
            try:
                worked = await step(row_id) or worked
            except Exception:
                logger.exception("meeting_step_error", row_id=str(row_id))
    return worked


async def run_meeting_worker() -> None:
    """The lifespan task: cycles until cancelled, backs off while idle."""
    base = settings.stream_poll_interval_seconds
    ceiling = settings.stream_max_backoff_seconds
    interval = base
    logger.info("meeting_worker_started", poll_interval=base, max_backoff=ceiling)
    with wakeup.Alarm(wakeup.STREAM) as alarm:
        while True:
            try:
                interval = base if await poll_cycle() else min(interval * 2, ceiling)
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("meeting_worker_error")
                interval = ceiling
            if await alarm.sleep(interval):
                interval = base
