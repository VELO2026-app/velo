# =============================================================================
# VELO Backend -- the worker of the meetings' life on meet (BE-400)
# =============================================================================
#
# Background asyncio.Task of the lifespan (main.py), with the option `meet`
# on and its own switch (meet_lifecycle_enabled, off in the suite). Each
# cycle, four phases, each row in its own transactions:
#
#   1. CREATE every current meeting not created yet (pending_creation, or
#      create_failed under the cap) -- THE CREATION'S ROUND (BE-372): from
#      the list's start as it stands now (practices/meeting_platform.py):
#        - start meet: meet is called; meet down (no answer, 503, another
#          5xx -- plan decision 73) and Zoom next in the list -> the
#          practice is handed to Zoom (fell_back, practices/
#          meeting_handover.py); Zoom down too -> the round is over, the row
#          create_failed, and the next cycle starts the round again from
#          the start. 401, 422 and the other refusals of meet are not "meet
#          down" (owner at the gate, В-г): create_failed, no fallback;
#        - start zoom (moved since the row was born, "new only"): no call to
#          meet, the practice is handed to Zoom (transferred: an admin's
#          act, not a fallback);
#   2. TRANSFER every practice an admin's move of the start sent to the
#      other platform (meeting_transfers, admin/settings/meeting_platform.py);
#   3. PATCH every created one whose practice changed (patch_seq ahead of
#      patched_seq);
#   4. CLOSE every created one whose practice was cancelled, or handed to
#      Zoom (close_pending) -- a moved one not before its close_after.
#
# A commit that gives this worker work wakes it in its process at once
# (core/wakeup.py): a publication, a change, a cancel, a handover, a move of
# the start.
#
# NO LOCK ACROSS AN HTTP CALL. A phase reads the row (FOR UPDATE, briefly)
# and the practice, commits, calls meet, then writes the outcome in a new
# short transaction -- by comparison with what it read, so whatever another
# writer did meanwhile stands:
#   - creation: the outcome is written only into the same row, still
#     current, still without meet's id. The practice cancelled during the
#     call -> the id is written and close_pending set (the meeting exists in
#     meet and must be closed). Cancelled BEFORE the call -> nothing is
#     created at all.
#   - PATCH: patched_seq rises to the patch_seq the call was built at, never
#     above it and never down -- a change during the call stays ahead.
# The entry route (entry.py) may create the same pending meeting at the same
# time: both send one creation key and meet answers both with one meeting
# (contract §3.1, 200 on a repeat); whoever writes second finds the id
# there and writes nothing.
# =============================================================================

import asyncio
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

import structlog
from sqlalchemy import delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import wakeup
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.instance_settings import read_instance_settings
from app.modules.meet import client as meet
from app.modules.meet.models import (
    HANDED_TO_ZOOM,
    MeetingTransfer,
    MeetMeeting,
    MeetMeetingStatus,
)
from app.modules.meet.service import (
    creation_key,
    current_meeting,
    meeting_closes_at,
    meeting_places,
    new_meeting_row,
)
from app.modules.practices.meeting_handover import mark_is_free
from app.modules.practices.models import Practice, PracticeStatus

logger = structlog.get_logger()

# A practice in these states gets no meeting created for it. A completed
# one is not here: its meeting may still be wanted until it closes, and one
# whose closing time has passed is refused by plan_creation itself.
_NO_MEETING_STATUSES = (
    PracticeStatus.CANCELLED.value,
    PracticeStatus.DELETED.value,
)


def worker_wanted() -> bool:
    """Whether the lifespan starts the worker (main.py)."""
    return settings.meet_lifecycle_enabled and settings.option_meet


async def run_meet_lifecycle_poller() -> None:
    """The lifespan task: cycles until cancelled; backs off while idle."""
    base = settings.meet_lifecycle_poll_interval_seconds
    ceiling = settings.meet_lifecycle_max_backoff_seconds
    interval = base
    logger.info("meet_lifecycle_started", poll_interval=base, max_backoff=ceiling)
    with wakeup.Alarm(wakeup.MEET) as alarm:
        while True:
            try:
                interval = base if await poll_cycle() else min(interval * 2, ceiling)
            except asyncio.CancelledError:
                logger.info("meet_lifecycle_stopped")
                return
            except Exception:
                logger.exception("meet_lifecycle_error")
                interval = ceiling
            try:
                if await alarm.sleep(interval):
                    interval = base
            except asyncio.CancelledError:
                logger.info("meet_lifecycle_stopped")
                return


async def poll_cycle() -> bool:
    """One cycle of the four phases. True if any row was worked on."""
    worked = 0
    for row_id in await _claim(_creatable()):
        worked += await create_one(row_id)
    for practice_id in await _claim_transfers():
        worked += await transfer_one(practice_id)
    for row_id in await _claim(_patchable()):
        worked += await patch_one(row_id)
    for row_id in await _claim(_closable()):
        worked += await close_one(row_id)
    return worked > 0


# ---------------------------------------------------------------------------
# Claims
# ---------------------------------------------------------------------------


def _is_current():
    """The row has the practice's highest generation."""
    newer = MeetMeeting.__table__.alias("newer")
    return ~(
        select(newer.c.id)
        .where(
            newer.c.practice_id == MeetMeeting.practice_id,
            newer.c.generation > MeetMeeting.generation,
        )
        .exists()
    )


def _creatable():
    return select(MeetMeeting.id).where(
        MeetMeeting.status.in_(
            [
                MeetMeetingStatus.PENDING_CREATION.value,
                MeetMeetingStatus.CREATE_FAILED.value,
            ]
        ),
        MeetMeeting.retry_count < settings.meet_meeting_create_max_retries,
        mark_is_free(),
        _is_current(),
    )


def _patchable():
    return select(MeetMeeting.id).where(
        MeetMeeting.status == MeetMeetingStatus.ACTIVE.value,
        MeetMeeting.patch_seq > MeetMeeting.patched_seq,
        MeetMeeting.close_pending.is_(False),
        MeetMeeting.closed_at.is_(None),
        _is_current(),
    )


def _closable():
    return select(MeetMeeting.id).where(
        MeetMeeting.status.in_(_CLOSABLE_STATUSES),
        MeetMeeting.close_pending.is_(True),
        or_(
            MeetMeeting.close_after.is_(None),
            MeetMeeting.close_after <= datetime.now(UTC),
        ),
        MeetMeeting.close_attempts < settings.meet_meeting_create_max_retries,
    )


# A row whose meeting of meet is closed by this worker when marked: of a
# cancelled practice, or of one handed to Zoom by a move or a transfer.
_CLOSABLE_STATUSES = (
    MeetMeetingStatus.ACTIVE.value,
    MeetMeetingStatus.MOVED.value,
    MeetMeetingStatus.TRANSFERRED.value,
)


async def _claim(stmt) -> list[UUID]:
    """The ids `stmt` selects, rows being worked on elsewhere skipped."""
    try:
        async with get_session_factory()() as session:
            ids = list(
                (
                    await session.execute(
                        stmt.order_by(MeetMeeting.created_at.asc()).with_for_update(
                            skip_locked=True
                        )
                    )
                ).scalars()
            )
            await session.rollback()
            return ids
    except Exception:
        logger.exception("meet_lifecycle_claim_error")
        return []


async def _locked_row(session: AsyncSession, row_id: UUID) -> MeetMeeting | None:
    return (
        await session.execute(
            select(MeetMeeting)
            .where(MeetMeeting.id == row_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()


# ---------------------------------------------------------------------------
# Create
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class CreationPlan:
    """What one creation sends, read under the row's lock and kept after."""

    row_id: UUID
    practice_id: UUID
    generation: int
    patch_seq: int
    closes_at: datetime
    max_participants: int


async def plan_creation(session: AsyncSession, row: MeetMeeting) -> CreationPlan | str:
    """The creation of `row` as its practice stands now, or why there is
    none: the practice cancelled (the row becomes cancelled -- nothing is
    created for it, owner's correction at the gate) or its meeting would
    close in the past (contract §3.1: closes_at later than now)."""
    practice = await session.get(Practice, row.practice_id, populate_existing=True)
    if practice is None or practice.status in _NO_MEETING_STATUSES:
        row.status = MeetMeetingStatus.CANCELLED.value
        return "practice_gone"
    closes_at = meeting_closes_at(practice)
    if closes_at <= datetime.now(UTC):
        row.status = MeetMeetingStatus.CREATE_FAILED.value
        row.retry_count = settings.meet_meeting_create_max_retries
        row.last_sync_error = "closes_at passed: no meeting can be created"
        return "closes_at_passed"
    return CreationPlan(
        row_id=row.id,
        practice_id=row.practice_id,
        generation=row.generation,
        patch_seq=row.patch_seq,
        closes_at=closes_at,
        max_participants=await meeting_places(practice, session),
    )


async def send_creation(plan: CreationPlan) -> meet.Meeting | Exception:
    """The call itself, no lock held: the meeting, or the exception."""
    try:
        return await meet.create_meeting(
            closes_at=plan.closes_at,
            max_participants=plan.max_participants,
            creation_key=creation_key(plan.practice_id, plan.generation),
        )
    except (meet.MeetRefusalError, meet.MeetUnavailableError) as exc:
        return exc


async def record_creation(
    session: AsyncSession,
    plan: CreationPlan,
    outcome: meet.Meeting | Exception,
) -> MeetMeeting | None:
    """Write one creation's outcome into its row, if the row is still the
    one the call was for. Returns the row when it now holds meet's id."""
    row = await _locked_row(session, plan.row_id)
    if row is None or row.generation != plan.generation:
        return None
    newer = await current_meeting(plan.practice_id, session)
    if newer is not None and newer.id != row.id:
        return None
    if row.meet_meeting_id is not None:
        # Written by the other creator of this generation (the entry route
        # or the worker): meet gave it one meeting.
        return row
    if row.status in HANDED_TO_ZOOM:
        # Handed to Zoom during the call (BE-372, BE-407): the practice's
        # meeting is Zoom's now, nothing is written. A meeting meet made
        # for it meanwhile closes by its own term.
        if isinstance(outcome, meet.Meeting):
            logger.warning(
                "meet_meeting_created_after_handover",
                practice_id=str(plan.practice_id),
                generation=plan.generation,
            )
        return None
    if isinstance(outcome, meet.Meeting):
        practice = await session.get(Practice, plan.practice_id, populate_existing=True)
        cancelled = row.status == MeetMeetingStatus.CANCELLED.value or (
            practice is None or practice.status in _NO_MEETING_STATUSES
        )
        row.meet_meeting_id = outcome.id
        row.status = MeetMeetingStatus.ACTIVE.value
        row.retry_count += 1
        row.last_sync_error = None
        row.patched_seq = max(row.patched_seq, min(plan.patch_seq, row.patch_seq))
        if cancelled:
            row.close_pending = True
        logger.info(
            "meet_meeting_created",
            practice_id=str(plan.practice_id),
            generation=plan.generation,
            close_pending=row.close_pending,
        )
        return row
    if row.status == MeetMeetingStatus.CANCELLED.value:
        return None
    if (
        isinstance(outcome, meet.MeetRefusalError)
        and outcome.code == "creation_key_reused"
    ):
        # Gate Р-в: the key was used with other parameters -- an earlier
        # attempt reached meet and the practice changed since. The next
        # generation takes the row's place with a new key; the meeting made
        # under the old one closes by its own term.
        row.status = MeetMeetingStatus.REPLACED.value
        row.last_sync_error = "creation_key_reused"
        successor = new_meeting_row(plan.practice_id, plan.generation + 1)
        session.add(successor)
        logger.warning(
            "meet_creation_key_reused",
            practice_id=str(plan.practice_id),
            old_key=creation_key(plan.practice_id, plan.generation),
            new_key=creation_key(plan.practice_id, plan.generation + 1),
        )
        return None
    row.status = MeetMeetingStatus.CREATE_FAILED.value
    row.retry_count += 1
    row.last_sync_error = _describe(outcome)
    logger.warning(
        "meet_meeting_create_failed",
        practice_id=str(plan.practice_id),
        generation=plan.generation,
        error=row.last_sync_error,
        attempt=row.retry_count,
    )
    return None


def _describe(outcome: Exception) -> str:
    if isinstance(outcome, meet.MeetRefusalError):
        field = outcome.facts.get("field")
        return f"{outcome.status} {outcome.code}" + (f" field={field}" if field else "")
    if isinstance(outcome, meet.MeetUnavailableError):
        return f"unavailable: {outcome.reason}"
    return type(outcome).__name__


async def claim_creation(
    session: AsyncSession, row_id: UUID
) -> CreationPlan | str | None:
    """The first transaction of a creation, in `session` (the caller
    commits): the row FOR UPDATE, and its plan -- or why there is none
    (plan_creation), or None when the row is not waiting for a creation any
    more."""
    row = await _locked_row(session, row_id)
    if row is None or row.status not in (
        MeetMeetingStatus.PENDING_CREATION.value,
        MeetMeetingStatus.CREATE_FAILED.value,
    ):
        return None
    return await plan_creation(session, row)


def meet_is_down(outcome: object) -> bool:
    """Whether a creation's outcome is meet down -- the one case the round
    goes on to the next platform (plan decision 73; owner at the gate, В-г:
    401, 422 and meet's other refusals below 500 are not)."""
    if isinstance(outcome, meet.MeetUnavailableError):
        return outcome.meet_is_down
    if isinstance(outcome, meet.MeetRefusalError):
        return outcome.status >= 500
    return False


async def _round_platforms() -> list[str]:
    """The creation's round as the list stands now (meeting_platform.py)."""
    from app.modules.practices.meeting_platform import platform_list

    async with get_session_factory()() as session:
        start = (await read_instance_settings(session)).meeting_platform_start
        await session.rollback()
    return platform_list(start)


async def _hand_to_zoom(row_id: UUID, to_status: str) -> int:
    """The round's step to Zoom for the row's practice."""
    from app.modules.practices.meeting_handover import hand_over

    async with get_session_factory()() as session:
        row = await session.get(MeetMeeting, row_id)
        practice_id = row.practice_id if row is not None else None
        await session.rollback()
    if practice_id is None:
        return 0
    done = await hand_over(
        practice_id,
        from_statuses=(
            MeetMeetingStatus.PENDING_CREATION.value,
            MeetMeetingStatus.CREATE_FAILED.value,
        ),
        to_status=to_status,
    )
    logger.info(
        "meet_creation_round_to_zoom",
        practice_id=str(practice_id),
        how=to_status,
        outcome=done,
    )
    return 1


async def create_one(row_id: UUID) -> int:
    """One creation attempt -- one round of the list (module header). 1
    when attempted (whatever the outcome)."""
    factory = get_session_factory()
    try:
        # The list from a start of 'zoom' with the option `zoom` off is
        # empty: a row born on meet is then created on meet, its platform
        # at its birth -- the worker runs only with `meet` on.
        platforms = await _round_platforms()
        if platforms and platforms[0] == "zoom":
            return await _hand_to_zoom(row_id, MeetMeetingStatus.TRANSFERRED.value)
        async with factory() as session:
            plan = await claim_creation(session, row_id)
            await session.commit()
        if plan is None:
            return 0
        if isinstance(plan, str):
            logger.info("meet_meeting_not_created", row_id=str(row_id), reason=plan)
            return 1
        outcome = await send_creation(plan)
        async with factory() as session:
            await record_creation(session, plan, outcome)
            await session.commit()
        if meet_is_down(outcome) and "zoom" in platforms:
            await _hand_to_zoom(row_id, MeetMeetingStatus.FELL_BACK.value)
        return 1
    except Exception:
        logger.exception("meet_meeting_create_error", row_id=str(row_id))
        return 0


# ---------------------------------------------------------------------------
# Transfer (an admin's move of the start, BE-372)
# ---------------------------------------------------------------------------


async def _claim_transfers() -> list[UUID]:
    """The practices waiting for an admin's move, the oldest first."""
    try:
        async with get_session_factory()() as session:
            ids = list(
                (
                    await session.execute(
                        select(MeetingTransfer.practice_id)
                        .order_by(MeetingTransfer.requested_at.asc())
                        .with_for_update(skip_locked=True)
                    )
                ).scalars()
            )
            await session.rollback()
            return ids
    except Exception:
        logger.exception("meet_transfer_claim_error")
        return []


async def _drop_transfer(session: AsyncSession, practice_id: UUID) -> None:
    await session.execute(
        delete(MeetingTransfer).where(MeetingTransfer.practice_id == practice_id)
    )


async def _transfer_decision(
    session: AsyncSession, practice_id: UUID
) -> tuple[str | None, str]:
    """(the target, or None to drop the row; why), read in `session`."""
    from app.modules.practices.meeting_platform import meeting_platform, platform_on

    transfer = await session.get(MeetingTransfer, practice_id, populate_existing=True)
    if transfer is None:
        return None, "gone"
    practice = await session.get(Practice, practice_id, populate_existing=True)
    if (
        practice is None
        or practice.status != PracticeStatus.SCHEDULED.value
        or practice.scheduled_at <= datetime.now(UTC)
    ):
        return None, "started_or_gone"
    if not platform_on(transfer.target):
        return None, "platform_off"
    platform = await meeting_platform(practice_id, session)
    if platform is None or platform == transfer.target:
        return None, "already_there"
    row = await current_meeting(practice_id, session)
    if row is not None and row.status == MeetMeetingStatus.MOVED.value:
        return None, "moved_by_master"
    return transfer.target, "go"


async def transfer_one(practice_id: UUID) -> int:
    """One admin's move of one practice. 1 when attempted."""
    from app.modules.practices.meeting_handover import hand_over

    factory = get_session_factory()
    try:
        async with factory() as session:
            target, why = await _transfer_decision(session, practice_id)
            if target is None:
                await _drop_transfer(session, practice_id)
                await session.commit()
                logger.info(
                    "meet_transfer_dropped", practice_id=str(practice_id), why=why
                )
                return 1
            await session.rollback()
        if target == "meet":
            return await _transfer_to_meet(practice_id)

        async def _done(record_session: AsyncSession) -> None:
            await _drop_transfer(record_session, practice_id)

        done = await hand_over(
            practice_id,
            from_statuses=(
                MeetMeetingStatus.PENDING_CREATION.value,
                MeetMeetingStatus.CREATE_FAILED.value,
                MeetMeetingStatus.ACTIVE.value,
            ),
            to_status=MeetMeetingStatus.TRANSFERRED.value,
            after_record=_done,
        )
        if done != "done":
            await _transfer_failed(practice_id, done)
        logger.info("meet_transfer_to_zoom", practice_id=str(practice_id), outcome=done)
        return 1
    except Exception:
        logger.exception("meet_transfer_error", practice_id=str(practice_id))
        return 0


async def _transfer_failed(practice_id: UUID, outcome: str) -> None:
    """A move to Zoom that did not happen: Zoom down counts against the cap
    (then the practice stays on meet, the row dropped); a cancelled
    practice drops the row; a handover under way elsewhere is waited for."""
    async with get_session_factory()() as session:
        transfer = await session.get(MeetingTransfer, practice_id, with_for_update=True)
        if transfer is None:
            await session.rollback()
            return
        if outcome in ("practice_cancelled", "not_waiting", "lost"):
            await _drop_transfer(session, practice_id)
        elif outcome == "zoom_failed":
            transfer.attempts += 1
            if transfer.attempts >= settings.zoom_meeting_create_max_retries:
                logger.warning("meet_transfer_given_up", practice_id=str(practice_id))
                await _drop_transfer(session, practice_id)
        await session.commit()


async def _transfer_to_meet(practice_id: UUID) -> int:
    """A practice on Zoom moved to meet: under the practice's lock, a new
    row of meet waiting for its creation -- the next generation of the
    practice's rows (meet/models.py header). Its row of Zoom stays as it is
    (practices/meeting_platform.py header); the creation is this worker's
    next cycle, woken by the commit. No HTTP here."""
    async with get_session_factory()() as session:
        practice = (
            await session.execute(
                select(Practice).where(Practice.id == practice_id).with_for_update()
            )
        ).scalar_one_or_none()
        target, why = await _transfer_decision(session, practice_id)
        if practice is None or target != "meet":
            await _drop_transfer(session, practice_id)
            await session.commit()
            logger.info("meet_transfer_dropped", practice_id=str(practice_id), why=why)
            return 1
        row = await current_meeting(practice_id, session, lock=True)
        session.add(new_meeting_row(practice_id, row.generation + 1 if row else 1))
        await _drop_transfer(session, practice_id)
        wakeup.wake_after_commit(session, wakeup.MEET)
        await session.commit()
    logger.info("meet_transfer_to_meet", practice_id=str(practice_id))
    return 1


# ---------------------------------------------------------------------------
# PATCH
# ---------------------------------------------------------------------------


async def patch_one(row_id: UUID) -> int:
    """One PATCH of a changed practice's meeting. 1 when attempted."""
    factory = get_session_factory()
    try:
        async with factory() as session:
            row = await _locked_row(session, row_id)
            if (
                row is None
                or row.patch_seq <= row.patched_seq
                or row.meet_meeting_id is None
            ):
                await session.rollback()
                return 0
            practice = await session.get(
                Practice, row.practice_id, populate_existing=True
            )
            if practice is None:
                await session.rollback()
                return 0
            meeting_id = row.meet_meeting_id
            sent_seq = row.patch_seq
            closes_at = meeting_closes_at(practice)
            places = await meeting_places(practice, session)
            practice_id = practice.id
            await session.commit()
        done = True
        try:
            await meet.patch_meeting(
                meeting_id, closes_at=closes_at, max_participants=places
            )
            logger.info(
                "meet_meeting_patched", practice_id=str(practice_id), patch_seq=sent_seq
            )
        except meet.MeetRefusalError as exc:
            # 409 closed (owner, gate В2): the meeting stays closed -- the
            # close is final (contract §3.4); the entry answers meet_closed.
            # 404: the meeting is gone, the next entry makes it again with
            # the practice's values. 422: this version of the practice
            # cannot be sent (closes_at in the past) -- repeating it would
            # repeat the refusal. Each: the mark is taken off, logged.
            # 401: our key -- kept, tried again next cycle.
            done = exc.status != 401
            log = logger.warning if done else logger.error
            log(
                "meet_meeting_patch_refused",
                practice_id=str(practice_id),
                status=exc.status,
                code=exc.code,
            )
        except meet.MeetUnavailableError:
            done = False
        if done:
            async with factory() as session:
                await session.execute(
                    update(MeetMeeting)
                    .where(MeetMeeting.id == row_id, MeetMeeting.patched_seq < sent_seq)
                    .values(patched_seq=sent_seq)
                )
                await session.commit()
        return 1
    except Exception:
        logger.exception("meet_meeting_patch_error", row_id=str(row_id))
        return 0


# ---------------------------------------------------------------------------
# Close
# ---------------------------------------------------------------------------


async def close_one(row_id: UUID) -> int:
    """One close of a cancelled practice's meeting. 1 when attempted."""
    factory = get_session_factory()
    try:
        async with factory() as session:
            row = await _locked_row(session, row_id)
            if (
                row is None
                or not row.close_pending
                or row.meet_meeting_id is None
                or (row.close_after is not None and row.close_after > datetime.now(UTC))
            ):
                await session.rollback()
                return 0
            meeting_id = row.meet_meeting_id
            practice_id = row.practice_id
            await session.commit()
        closed = True
        try:
            await meet.close_meeting(meeting_id)
        except meet.MeetRefusalError as exc:
            # 404: nothing left to close (owner decision 11).
            closed = exc.status == 404
            if not closed:
                logger.warning(
                    "meet_meeting_close_refused",
                    practice_id=str(practice_id),
                    status=exc.status,
                    code=exc.code,
                )
        except meet.MeetUnavailableError:
            closed = False
        async with factory() as session:
            values = (
                {"close_pending": False}
                if closed
                else {"close_attempts": MeetMeeting.close_attempts + 1}
            )
            await session.execute(
                update(MeetMeeting)
                .where(MeetMeeting.id == row_id, MeetMeeting.close_pending.is_(True))
                .values(**values)
            )
            await session.commit()
        logger.info(
            "meet_meeting_close_done", practice_id=str(practice_id), closed=closed
        )
        return 1
    except Exception:
        logger.exception("meet_meeting_close_error", row_id=str(row_id))
        return 0
