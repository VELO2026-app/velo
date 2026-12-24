# =============================================================================
# VELO Backend -- the reader of velpay's feed (BE-311)
# =============================================================================
#
# velpay -- contract for products, section 4: velo takes the facts from its
# copy of velpay itself, velpay sends nothing. The feed gives every fact not
# yet acknowledged, in order of seq; an acknowledgement covers every fact up
# to the seq it names (4.3); the cursor is velpay's (4.4).
#
# ONE ACTIVE READER. Every uvicorn worker starts run_reader (main.py, with
# the option payments on); each tries a SESSION-level advisory lock on a
# dedicated connection, and only the one that gets it reads -- the others
# try again every _LOCK_RETRY_SECONDS. As the comms push listener
# (core/comms_listener.py): a read waits up to 30 s for facts (4.2), and a
# transaction held open across it would idle in transaction. A round trip
# on the lock's connection before every read stops a reader whose lock went
# with a dropped connection. Between the drop and that round trip two
# readers may take the same fact; facts.py makes that harmless (the claim).
#
# ON BECOMING ACTIVE: the profile first (4.7 -- at a cold start and after
# the base was restored, when the stored row may be old), then the feed;
# while the profile is not read, the feed is not either. Facts of the feed
# older than that read do no harm: any later change of the profile is a
# later fact, still unacknowledged behind them, so the last write is the
# last state.
#
# A BATCH: each fact in a transaction of its own -- apply, commit; then ONE
# acknowledgement up to the seq of the last fact committed (7.2: record,
# commit, acknowledge). A fact held or skipped counts as handled: held facts
# are acknowledged too (4.3), the feed does not stop on them.
#
# A DATABASE ERROR ON FACT N: N is rolled back, the batch stops, the facts
# before N are acknowledged, and the next read starts at N. If the error
# repeats, the feed stands at N and says so in the log on every pass: money
# is never acknowledged before it is recorded. This is the design -- a fact
# acknowledged without its record would be money velpay holds as delivered
# and velo never credited.
#
# NOTHING TO ACKNOWLEDGE: a batch whose facts have no seq of their form
# (held by their digest) would come back at once and spin the loop; the
# reader waits _LONG_PAUSE_SECONDS then. Such a fact is acknowledged with
# the next good one after it (an ack covers every seq up to its own).
#
# PAUSES: 503, a broken connection, a timeout -- _SHORT_PAUSE_SECONDS; 401,
# 422, a body not of the contract's form -- _LONG_PAUSE_SECONDS, an error in
# the log (client.py).
# =============================================================================

import asyncio
from collections.abc import Sequence
from contextlib import suppress
from dataclasses import dataclass
from typing import Any

import httpx
import structlog
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncConnection

from app.core.config import settings
from app.core.database import get_engine, get_session_factory
from app.modules.velpay import client as feed
from app.modules.velpay.facts import (
    Applied,
    apply_fact,
    fact_seq,
    profile_problem,
    store_profile,
)

logger = structlog.get_logger()

# BE-311: the advisory-lock key of the reader of velpay's feed. A NAMED
# constant, like the relay's (core/events/relay.py _RELAY_ADVISORY_LOCK_KEY
# 4_701_047_000_047), the push listener's (core/comms_listener.py
# _LISTENER_ADVISORY_LOCK_KEY 4_701_134_000_134), the admin roster lock's
# (users/service.py ADMIN_ROSTER_LOCK_KEY 4_701_202_000_202) and the places
# at the stream services (stream/places.py _PLACES_LOCK_KEY
# 4_220_422_000_001, BE-422), which name this one back: any other lock on
# this number would keep the reader idle while held. Five advisory locks
# exist in this database; a new one picks another number and says so in all
# five places. Beside them, in the
# two-int4 key space Postgres keeps apart from this one, the finance lock
# of a company (finance/locks.py FINANCE_COMPANY_LOCK_CLASS 4_701_248,
# BE-248) and the readers of a connector's feed
# (stream/connectors/meet/feed.py _FEED_LOCK_CLASS 4_701_401).
_READER_ADVISORY_LOCK_KEY = 4_701_311_000_311

_LOCK_RETRY_SECONDS = 15.0
_SHORT_PAUSE_SECONDS = 5.0
_LONG_PAUSE_SECONDS = 60.0


def reader_wanted() -> bool:
    """Whether the lifespan starts the reader (main.py): the option payments
    on -- velpay is installed with it alone (primer.yaml) -- and the task's
    own switch, which the suite turns off (conftest.py)."""
    return settings.velpay_feed_enabled and settings.option_payments


@dataclass(frozen=True)
class BatchResult:
    """What one batch came to: the seq to acknowledge (None -- nothing
    handled has a seq), and whether a fact failed before its end."""

    ack_up_to: int | None
    failed: bool


async def process_batch(facts: Sequence[Any]) -> BatchResult:
    """Each fact in its own transaction, in order; stop at the first that
    fails. Nothing is acknowledged here."""
    ack_up_to: int | None = None
    factory = get_session_factory()
    for index, fact in enumerate(facts):
        try:
            async with factory() as session:
                applied = await apply_fact(session, fact)
                await session.commit()
        except Exception as exc:
            # The class only: a database error's text may carry the fact.
            logger.error(
                "velpay_fact_failed",
                index=index,
                seq=fact_seq(fact),
                error=type(exc).__name__,
            )
            return BatchResult(ack_up_to=ack_up_to, failed=True)
        seq = fact_seq(fact)
        if seq is not None:
            ack_up_to = seq if ack_up_to is None else max(ack_up_to, seq)
        if applied is not Applied.SKIPPED:
            logger.info("velpay_fact_done", seq=seq, outcome=applied.value)
    return BatchResult(ack_up_to=ack_up_to, failed=False)


async def read_once(client: httpx.AsyncClient) -> float:
    """One read of the feed, its facts applied and acknowledged. Returns how
    long to wait before the next read (0 -- read again at once: the read
    itself waits for facts, 4.2)."""
    try:
        batch = await feed.read_facts(client)
    except feed.FeedUnavailableError:
        return _SHORT_PAUSE_SECONDS
    except feed.FeedRefusedError:
        return _LONG_PAUSE_SECONDS
    if not batch.facts:
        return 0.0
    result = await process_batch(batch.facts)
    if result.ack_up_to is not None:
        try:
            await feed.acknowledge(client, result.ack_up_to)
        except feed.FeedUnavailableError:
            return _SHORT_PAUSE_SECONDS
        except feed.FeedRefusedError:
            return _LONG_PAUSE_SECONDS
    if result.failed:
        return _SHORT_PAUSE_SECONDS
    if result.ack_up_to is None:
        logger.error("velpay_batch_without_seq", facts=len(batch.facts))
        return _LONG_PAUSE_SECONDS
    return 0.0


async def read_profile_once(client: httpx.AsyncClient) -> float | None:
    """The profile by GET /v1/profile, stored. None -- read (stored, or not
    of the form of 4.7: an error in the log, the stored row kept); else how
    long to wait before trying again."""
    try:
        body = await feed.read_profile(client)
    except feed.FeedUnavailableError:
        return _SHORT_PAUSE_SECONDS
    except feed.FeedRefusedError:
        return _LONG_PAUSE_SECONDS
    problem = profile_problem(body)
    if problem is not None:
        logger.error("velpay_profile_not_of_form", problem=problem, via="get")
        return None
    async with get_session_factory()() as session:
        await store_profile(session, body, None)
        await session.commit()
    return None


# ---------------------------------------------------------------------------
# One active reader
# ---------------------------------------------------------------------------


async def try_lock(conn: AsyncConnection) -> bool:
    """Take the reader's session-level lock on this connection, or not; the
    statement's own transaction is committed at once."""
    got = (
        await conn.execute(select(func.pg_try_advisory_lock(_READER_ADVISORY_LOCK_KEY)))
    ).scalar()
    await conn.commit()
    return bool(got)


async def _release(conn: AsyncConnection) -> None:
    try:
        await conn.execute(select(func.pg_advisory_unlock(_READER_ADVISORY_LOCK_KEY)))
        await conn.commit()
    except Exception:  # a dead connection took the lock with it
        with suppress(Exception):
            await conn.invalidate()


async def _still_holding(conn: AsyncConnection) -> None:
    """A round trip on the lock's connection; raises when it is gone."""
    await conn.execute(text("SELECT 1"))
    await conn.commit()


async def _pause(seconds: float) -> None:
    await asyncio.sleep(seconds)


async def read(conn: AsyncConnection, client: httpx.AsyncClient) -> None:
    """The profile, then the feed, while holding the lock on `conn`; never
    returns on its own."""
    while True:
        await _still_holding(conn)
        pause = await read_profile_once(client)
        if pause is None:
            break
        await _pause(pause)
    while True:
        await _still_holding(conn)
        pause = await read_once(client)
        if pause:
            await _pause(pause)


async def run_reader() -> None:
    """The lifespan task (main.py): become the active reader when the lock
    is free, and read until cancelled."""
    logger.info("velpay_reader_started")
    while True:
        try:
            async with get_engine().connect() as conn:
                if not await try_lock(conn):
                    await asyncio.sleep(_LOCK_RETRY_SECONDS)
                    continue
                logger.info("velpay_reader_active")
                try:
                    async with feed.make_client() as client:
                        await read(conn, client)
                finally:
                    await _release(conn)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # the loop must survive
            logger.warning("velpay_reader_error", error=type(exc).__name__)
            await asyncio.sleep(_SHORT_PAUSE_SECONDS)
