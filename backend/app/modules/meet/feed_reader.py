# =============================================================================
# VELO Backend -- the reader of meet's feed of events (BE-401)
# =============================================================================
#
# ONE reader for all the workers of the instance: a background task of the
# lifespan (main.py) in every worker, of which the one holding the session
# advisory lock below reads, the others wait -- velpay/reader.py's pattern.
# With the option `meet` on and its own switch (meet_feed_enabled, off in
# the suite, which drives read_once by hand).
#
# One read (contract §5): GET /v1/events?after=<bookmark>&limit&wait -- a
# long poll; then, in ONE transaction, the events and the new bookmark:
#   - every event is stored by its event_id, a repeat dropped by the key
#     (ON CONFLICT DO NOTHING) -- the feed may repeat after a failure, and a
#     reread from the start repeats everything;
#   - `closed` writes closed_at / closed_by into the row of its meeting, the
#     first `closed` only;
#   - a kind velo does not know is stored and skipped (contract §8);
#   - an event not of the form (no event_id) is skipped with an error.
# The bookmark is written with the events it came with, so a crash between
# the two is impossible: either both or neither.
#
# Refusals (meet's letter №12, to enter the contract with DM-363):
#   - 410 cursor_lost -- meet no longer knows the bookmark (a restore of its
#     database): the feed is read again from the start (no `after`), the
#     repeats fall on the key. The only refusal 410 carries in the feed;
#   - 422 invalid, field `after` -- a bookmark spoiled or not meet's: OUR
#     defect -- not read from the start (that would hide it); logged, the
#     long pause, as 401 (our key);
#   - 503 or no answer -- a pause, doubling from the first up to the
#     ceiling, back to none after a good read.
# event_id is compared for equality only, never parsed.
# =============================================================================

import asyncio
from contextlib import suppress
from datetime import datetime
from typing import Any

import structlog
from sqlalchemy import func, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.core.config import settings
from app.core.database import get_engine, get_session_factory
from app.modules.meet import client as meet
from app.modules.meet.models import MeetEvent, MeetFeedCursor, MeetMeeting

logger = structlog.get_logger()

# BE-401: the advisory-lock key of the reader of meet's feed. A NAMED
# constant, like the relay's (core/events/relay.py _RELAY_ADVISORY_LOCK_KEY
# 4_701_047_000_047), the push listener's (core/comms_listener.py
# _LISTENER_ADVISORY_LOCK_KEY 4_701_134_000_134), the admin roster lock's
# (users/service.py ADMIN_ROSTER_LOCK_KEY 4_701_202_000_202) and the reader
# of velpay's feed (velpay/reader.py _READER_ADVISORY_LOCK_KEY
# 4_701_311_000_311), which name this one back: any other lock on this
# number would keep the reader idle while held. Five advisory locks exist
# in this database; a new one picks another number and says so in all five
# places. Beside them, in the two-int4 key space Postgres keeps apart from
# this one, the finance lock of a company (finance/locks.py
# FINANCE_COMPANY_LOCK_CLASS 4_701_248, BE-248).
_MEET_FEED_ADVISORY_LOCK_KEY = 4_701_401_000_401

_LOCK_RETRY_SECONDS = 15.0

_KNOWN_KINDS = ("entered", "left", "closed")


def reader_wanted() -> bool:
    """Whether the lifespan starts the reader (main.py)."""
    return settings.meet_feed_enabled and settings.option_meet


class Pauses:
    """The pause after a failed read: the first, doubling up to the ceiling;
    none after a good read."""

    def __init__(self) -> None:
        self.current = 0.0

    def ok(self) -> float:
        self.current = 0.0
        return 0.0

    def failed(self) -> float:
        first = float(settings.meet_feed_first_pause_seconds)
        self.current = (
            first
            if self.current == 0
            else min(
                self.current * 2,
                float(settings.meet_feed_max_pause_seconds),
            )
        )
        return self.current

    def refused(self) -> float:
        self.current = float(settings.meet_feed_max_pause_seconds)
        return self.current


def _text(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


def _moment(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def event_row(event: Any) -> dict[str, Any] | None:
    """The row of one event, or None for one not of the form."""
    if not isinstance(event, dict):
        return None
    event_id = _text(event.get("event_id"))
    kind = _text(event.get("kind"))
    if event_id is None or kind is None:
        return None
    return {
        "event_id": event_id,
        "kind": kind,
        "meeting_id": _text(event.get("meeting_id")),
        "room_id": _text(event.get("room_id")),
        "participant_id": _text(event.get("participant_id")),
        "at": _moment(event.get("at")),
        "closed_by": _text(event.get("closed_by")),
    }


async def stored_cursor() -> str | None:
    async with get_session_factory()() as session:
        return (
            await session.execute(
                select(MeetFeedCursor.cursor).where(MeetFeedCursor.id == 1)
            )
        ).scalar_one_or_none()


async def store_page(events: list[Any], cursor: str | None) -> int:
    """The page's events and the bookmark, one transaction. Returns how
    many events were new."""
    async with get_session_factory()() as session:
        new = await store_events(session, events, cursor)
        await session.commit()
    return new


async def store_events(
    session: AsyncSession, events: list[Any], cursor: str | None
) -> int:
    """store_page's work in `session` (the caller commits)."""
    rows = []
    for index, event in enumerate(events):
        row = event_row(event)
        if row is None:
            logger.error("meet_event_not_of_form", index=index)
            continue
        if row["kind"] not in _KNOWN_KINDS:
            logger.info("meet_event_kind_unknown", kind=row["kind"][:64])
        rows.append(row)
    new_ids: list[str] = []
    if rows:
        new_ids = list(
            (
                await session.execute(
                    insert(MeetEvent)
                    .values(rows)
                    .on_conflict_do_nothing(index_elements=["event_id"])
                    .returning(MeetEvent.event_id)
                )
            ).scalars()
        )
    new = set(new_ids)
    for row in rows:
        if (
            row["kind"] != "closed"
            or row["event_id"] not in new
            or row["meeting_id"] is None
        ):
            continue
        await session.execute(
            update(MeetMeeting)
            .where(
                MeetMeeting.meet_meeting_id == row["meeting_id"],
                MeetMeeting.closed_at.is_(None),
            )
            .values(closed_at=row["at"] or func.now(), closed_by=row["closed_by"])
        )
    await session.execute(
        insert(MeetFeedCursor)
        .values(id=1, cursor=cursor)
        .on_conflict_do_update(
            index_elements=["id"],
            set_={"cursor": cursor, "updated_at": func.now()},
        )
    )
    return len(new)


async def read_once(pauses: Pauses) -> float:
    """One read of the feed and its storing. Returns how long to wait
    before the next read (0 -- at once: the read itself waits for events)."""
    after = await stored_cursor()
    try:
        page = await meet.read_events(
            after=after,
            limit=settings.meet_feed_page_limit,
            wait=settings.meet_feed_wait_seconds,
        )
    except meet.MeetUnavailableError:
        return pauses.failed()
    except meet.MeetRefusalError as exc:
        if exc.status == 410 and exc.code == "cursor_lost":
            logger.warning("meet_feed_cursor_lost")
            try:
                page = await meet.read_events(
                    after=None,
                    limit=settings.meet_feed_page_limit,
                    wait=0,
                )
            except meet.MeetUnavailableError:
                return pauses.failed()
            except meet.MeetRefusalError as again:
                logger.error("meet_feed_refused", status=again.status, code=again.code)
                return pauses.refused()
        else:
            logger.error(
                "meet_feed_refused",
                status=exc.status,
                code=exc.code,
                field=exc.facts.get("field"),
            )
            return pauses.refused()
    new = await store_page(page.events, page.cursor)
    if page.events:
        logger.info("meet_feed_page", events=len(page.events), new=new)
    return pauses.ok()


async def try_lock(conn: AsyncConnection) -> bool:
    got = (
        await conn.execute(
            select(func.pg_try_advisory_lock(_MEET_FEED_ADVISORY_LOCK_KEY))
        )
    ).scalar()
    await conn.commit()
    return bool(got)


async def _release(conn: AsyncConnection) -> None:
    try:
        await conn.execute(
            select(func.pg_advisory_unlock(_MEET_FEED_ADVISORY_LOCK_KEY))
        )
        await conn.commit()
    except Exception:  # a dead connection took the lock with it
        with suppress(Exception):
            await conn.invalidate()


async def _still_holding(conn: AsyncConnection) -> None:
    await conn.execute(text("SELECT 1"))
    await conn.commit()


async def run_meet_feed_reader() -> None:
    """The lifespan task: become the active reader when the lock is free,
    and read until cancelled."""
    logger.info("meet_feed_reader_started")
    while True:
        try:
            async with get_engine().connect() as conn:
                if not await try_lock(conn):
                    await asyncio.sleep(_LOCK_RETRY_SECONDS)
                    continue
                logger.info("meet_feed_reader_active")
                pauses = Pauses()
                try:
                    while True:
                        await _still_holding(conn)
                        pause = await read_once(pauses)
                        if pause:
                            await asyncio.sleep(pause)
                finally:
                    await _release(conn)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # the loop must survive
            logger.warning("meet_feed_reader_error", error=type(exc).__name__)
            await asyncio.sleep(float(settings.meet_feed_first_pause_seconds))
