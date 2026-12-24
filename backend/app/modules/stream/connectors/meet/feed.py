# =============================================================================
# VELO Backend -- the reader of meet's feed of events (BE-401, BE-422)
# =============================================================================
#
# ONE reader a connection for all the processes of the instance: each starts
# the task, the one holding the session advisory lock below reads, the others
# wait -- velpay/reader.py's pattern.
#
# One read (contract §5): GET /v1/events?after=<bookmark>&limit&wait -- a long
# poll; then, in ONE transaction, the events and the new bookmark:
#   - an event is stored by its connection and event_id, a repeat dropped by
#     the key: the feed may repeat after a failure, and a reread from the
#     start repeats everything;
#   - `closed` writes closed_at / closed_by into the meeting's row, the first
#     one only;
#   - a kind velo does not know is stored and skipped (contract §8);
#   - an event not of the form (no event_id) is skipped with an error.
#
# Refusals:
#   - 410 cursor_lost -- meet no longer knows the bookmark (its database was
#     restored): the feed is read again from the start, repeats fall on the
#     key;
#   - 422, field `after` -- a bookmark spoiled: OUR defect -- not read from the
#     start, which would hide it; logged, the long pause, as 401 (our key);
#   - 503 or no answer -- a pause, doubling from the first up to the ceiling,
#     back to none after a good read.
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

from app.core.database import get_engine, get_session_factory
from app.modules.stream.connections import Connection
from app.modules.stream.connectors.meet import client as meet
from app.modules.stream.connectors.meet.models import MeetEvent, MeetFeedCursor
from app.modules.stream.models import PracticeMeeting

logger = structlog.get_logger()

# The class of the readers' advisory locks, the connection's name the object:
# the two-int4 key space, where velo has one class more, the finance lock of a
# company (finance/locks.py FINANCE_COMPANY_LOCK_CLASS 4_701_248, BE-248).
_FEED_LOCK_CLASS = 4_701_401

_LOCK_RETRY_SECONDS = 15.0
WAIT_SECONDS = 25
PAGE_LIMIT = 500
FIRST_PAUSE_SECONDS = 5.0
MAX_PAUSE_SECONDS = 300.0

_KNOWN_KINDS = ("entered", "left", "closed")


class Pauses:
    """The pause after a failed read: the first, doubling up to the ceiling;
    none after a good read."""

    def __init__(self) -> None:
        self.current = 0.0

    def ok(self) -> float:
        self.current = 0.0
        return 0.0

    def failed(self) -> float:
        self.current = (
            FIRST_PAUSE_SECONDS
            if self.current == 0
            else min(self.current * 2, MAX_PAUSE_SECONDS)
        )
        return self.current

    def refused(self) -> float:
        self.current = MAX_PAUSE_SECONDS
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


def event_row(connection: str, event: Any) -> dict[str, Any] | None:
    """The row of one event, or None for one not of the form."""
    if not isinstance(event, dict):
        return None
    event_id = _text(event.get("event_id"))
    kind = _text(event.get("kind"))
    if event_id is None or kind is None:
        return None
    return {
        "connection": connection,
        "event_id": event_id,
        "kind": kind,
        "meeting_id": _text(event.get("meeting_id")),
        "room_id": _text(event.get("room_id")),
        "participant_id": _text(event.get("participant_id")),
        "at": _moment(event.get("at")),
        "closed_by": _text(event.get("closed_by")),
    }


async def stored_cursor(connection: str) -> str | None:
    async with get_session_factory()() as session:
        return await session.scalar(
            select(MeetFeedCursor.cursor).where(MeetFeedCursor.connection == connection)
        )


async def store_events(
    session: AsyncSession, connection: str, events: list[Any], cursor: str | None
) -> int:
    """The page's events and the bookmark, in `session` (the caller commits).
    Returns how many events were new."""
    rows = []
    for index, event in enumerate(events):
        row = event_row(connection, event)
        if row is None:
            logger.error("meet_event_not_of_form", index=index)
            continue
        if row["kind"] not in _KNOWN_KINDS:
            logger.info("meet_event_kind_unknown", kind=row["kind"][:64])
        rows.append(row)
    new: set[str] = set()
    if rows:
        new = set(
            await session.scalars(
                insert(MeetEvent)
                .values(rows)
                .on_conflict_do_nothing(index_elements=["connection", "event_id"])
                .returning(MeetEvent.event_id)
            )
        )
    for row in rows:
        if (
            row["kind"] != "closed"
            or row["event_id"] not in new
            or row["meeting_id"] is None
        ):
            continue
        await session.execute(
            update(PracticeMeeting)
            .where(
                PracticeMeeting.connection == connection,
                PracticeMeeting.external_id == row["meeting_id"],
                PracticeMeeting.closed_at.is_(None),
            )
            .values(closed_at=row["at"] or func.now(), closed_by=row["closed_by"])
        )
    await session.execute(
        insert(MeetFeedCursor)
        .values(connection=connection, cursor=cursor)
        .on_conflict_do_update(
            index_elements=["connection"],
            set_={"cursor": cursor, "updated_at": func.now()},
        )
    )
    return len(new)


async def read_once(service: Connection, pauses: Pauses) -> float:
    """One read of the feed and its storing. Returns how long to wait before
    the next (0 -- at once: the read itself waits for events)."""
    try:
        try:
            page = await meet.read_events(
                service,
                after=await stored_cursor(service.name),
                limit=PAGE_LIMIT,
                wait=WAIT_SECONDS,
            )
        except meet.MeetRefusalError as exc:
            if exc.status != 410 or exc.code != "cursor_lost":
                raise
            logger.warning("meet_feed_cursor_lost", connection=service.name)
            page = await meet.read_events(service, after=None, limit=PAGE_LIMIT, wait=0)
    except meet.MeetUnavailableError:
        return pauses.failed()
    except meet.MeetRefusalError as exc:
        logger.error(
            "meet_feed_refused",
            connection=service.name,
            status=exc.status,
            code=exc.code,
            field=exc.facts.get("field"),
        )
        return pauses.refused()
    async with get_session_factory()() as session:
        new = await store_events(session, service.name, page.events, page.cursor)
        await session.commit()
    if page.events:
        logger.info(
            "meet_feed_page", connection=service.name, events=len(page.events), new=new
        )
    return pauses.ok()


def _key(service: Connection):
    return _FEED_LOCK_CLASS, func.hashtext(service.name)


async def try_lock(conn: AsyncConnection, service: Connection) -> bool:
    got = await conn.scalar(select(func.pg_try_advisory_lock(*_key(service))))
    await conn.commit()
    return bool(got)


async def _release(conn: AsyncConnection, service: Connection) -> None:
    try:
        await conn.execute(select(func.pg_advisory_unlock(*_key(service))))
        await conn.commit()
    except Exception:  # a dead connection took the lock with it
        with suppress(Exception):
            await conn.invalidate()


async def _still_holding(conn: AsyncConnection) -> None:
    await conn.execute(text("SELECT 1"))
    await conn.commit()


async def run_feed_reader(service: Connection) -> None:
    """Become the active reader when the lock is free, and read until
    cancelled."""
    logger.info("meet_feed_reader_started", connection=service.name)
    while True:
        try:
            async with get_engine().connect() as conn:
                if not await try_lock(conn, service):
                    await asyncio.sleep(_LOCK_RETRY_SECONDS)
                    continue
                logger.info("meet_feed_reader_active", connection=service.name)
                pauses = Pauses()
                try:
                    while True:
                        await _still_holding(conn)
                        pause = await read_once(service, pauses)
                        if pause:
                            await asyncio.sleep(pause)
                finally:
                    await _release(conn, service)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # the loop must survive
            logger.warning("meet_feed_reader_error", error=type(exc).__name__)
            await asyncio.sleep(FIRST_PAUSE_SECONDS)
