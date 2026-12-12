# =============================================================================
# VELO Backend -- Tests: BE-325 -- every person's snapshot to comms again
# =============================================================================
#
# telegram_id band: 80200-80209 (of BE-325's 80180-80219). The people here
# are inserted with chosen ids at the very top of the uuid order (above
# _FLOOR), so a request whose cursor is _FLOOR walks them alone; the test
# asserts nobody else is there before it starts.
#
# app/core/events/resync.py: a row of comms_resyncs asks for it, the app
# sends it at its start in batches by users.id, one transaction a batch.
#
# THE TABLE IS SHARED with the rest of the suite (be325a1b2c3d's request
# `be325-roles` is in it): the fixture keeps every row as it found it,
# marks them done for the test -- so the requests here are the only ones
# pending -- and puts them back afterwards. Committed state on purpose: a
# second process is a second connection, and sees only what was committed.
#
# Coverage:
#   - batches in id order, every person once, an inactive one too; the last
#     batch shorter -> done; exactly a batch left -> one empty batch more;
#     nobody after the cursor -> done at once; the oldest request first;
#   - a batch that fails is rolled back whole and the next goes on from the
#     cursor; run_resyncs logs it and leaves the request pending;
#   - a second process skips the request in hand without waiting and goes
#     on from where the first left it;
#   - run_resyncs ends every request; the app starts it by its setting;
#   - the table refuses a blank reason and a negative count.
# =============================================================================

import asyncio
import functools
from collections import Counter
from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.core.config import Settings
from app.core.database import get_session_factory
from app.core.events import resync
from app.core.events.models import CommsResync, OutboxEvent
from app.core.events.resync import resync_batch, run_resyncs
from tests.helpers import full_cleanup_range

_TID_MIN = 80200
_TID_MAX = 80209

_PREFIX = "test-be325-"
_FLOOR = UUID("ffffffff-ffff-4fff-8fff-ff8020000000")
_TOP = UUID("ffffffff-ffff-ffff-ffff-ffffffffffff")


def _uid(n: int) -> UUID:
    return UUID(f"ffffffff-ffff-4fff-8fff-ff80200{n:05d}")


async def _sql(statement: str, **params) -> list:
    async with get_session_factory()() as s:
        result = await s.execute(text(statement), params)
        rows = result.all() if result.returns_rows else []
        await s.commit()
        return rows


@pytest.fixture(autouse=True)
async def table(db_session: AsyncSession) -> AsyncGenerator[list, None]:
    """The requests as they were (returned), all marked done for the test,
    put back after it."""
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    kept = await _sql("SELECT reason, cursor, sent, done_at FROM comms_resyncs")
    await _sql("UPDATE comms_resyncs SET done_at = now() WHERE done_at IS NULL")
    yield kept
    await _sql("DELETE FROM comms_resyncs WHERE reason LIKE :p", p=_PREFIX + "%")
    for reason, cursor, sent, done_at in kept:
        await _sql(
            "UPDATE comms_resyncs SET cursor = :c, sent = :s, done_at = :d "
            "WHERE reason = :r",
            c=cursor,
            s=sent,
            d=done_at,
            r=reason,
        )
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()


async def _people(count: int, *, inactive: tuple[int, ...] = ()) -> list[UUID]:
    """`count` people above _FLOOR, ids in their order."""
    above = await _sql("SELECT count(*) FROM users WHERE id > :f", f=_FLOOR)
    assert above[0][0] == 0, "someone else sits above the floor"
    ids = [_uid(n) for n in range(1, count + 1)]
    for n, user_id in enumerate(ids, start=1):
        await _sql(
            "INSERT INTO users (id, telegram_id, is_active) VALUES (:i, :t, :a)",
            i=user_id,
            t=_TID_MIN + n,
            a=n not in inactive,
        )
    return ids


async def _ask(
    name: str, *, cursor: UUID | None = _FLOOR, at: datetime | None = None
) -> str:
    reason = _PREFIX + name
    await _sql(
        "INSERT INTO comms_resyncs (reason, cursor, requested_at) "
        "VALUES (:r, :c, coalesce(:at, now()))",
        r=reason,
        c=cursor,
        at=at,
    )
    return reason


async def _state(reason: str) -> tuple[UUID | None, int, bool]:
    async with get_session_factory()() as s:
        row = await s.get(CommsResync, reason)
        assert row is not None
        return row.cursor, row.sent, row.done_at is not None


async def _batch(size: int) -> bool:
    async with get_session_factory()() as s:
        more = await resync_batch(s, batch=size)
        await s.commit()
        return more


async def _snapshots() -> Counter:
    """user_upserted events of the people here, by person."""
    async with get_session_factory()() as s:
        rows = (
            await s.execute(
                select(OutboxEvent.payload).where(
                    OutboxEvent.event_type == "user_upserted",
                    OutboxEvent.payload["recipient_id"].astext > str(_FLOOR),
                )
            )
        ).scalars()
        return Counter(UUID(p["recipient_id"]) for p in rows)


# ---------------------------------------------------------------------------
# The request and its batches
# ---------------------------------------------------------------------------


def test_the_migration_asked_for_be325_roles(table: list) -> None:
    assert "be325-roles" in {row[0] for row in table}


async def test_batches_walk_the_people_by_id_to_the_end_inactive_included() -> None:
    ids = await _people(5, inactive=(3,))
    reason = await _ask("walk")

    assert await _batch(2) is True
    assert await _state(reason) == (ids[1], 2, False)
    assert await _snapshots() == Counter(ids[:2])
    assert await _batch(2) is True
    assert await _state(reason) == (ids[3], 4, False)
    assert await _batch(2) is True  # one left: the last batch
    assert await _state(reason) == (ids[4], 5, True)
    assert await _batch(2) is False  # nothing pending

    assert await _snapshots() == Counter(ids)
    async with get_session_factory()() as s:
        inactive = (
            await s.execute(
                select(OutboxEvent.payload).where(
                    OutboxEvent.payload["recipient_id"].astext == str(ids[2])
                )
            )
        ).scalar_one()
    assert inactive["active"] is False


async def test_exactly_a_batch_left_ends_with_one_empty_batch() -> None:
    ids = await _people(2)
    reason = await _ask("exact")
    assert await _batch(2) is True
    assert await _state(reason) == (ids[1], 2, False)
    assert await _batch(2) is True
    assert await _state(reason) == (ids[1], 2, True)
    assert await _batch(2) is False
    assert await _snapshots() == Counter(ids)


async def test_nobody_after_the_cursor_is_done_at_once() -> None:
    reason = await _ask("nobody", cursor=_TOP)
    assert await _batch(500) is True
    assert await _state(reason) == (_TOP, 0, True)
    assert await _snapshots() == Counter()


async def test_the_oldest_request_goes_first() -> None:
    await _people(1)
    newer = await _ask("newer", at=datetime(2026, 12, 2, tzinfo=UTC))
    older = await _ask("older", at=datetime(2026, 12, 1, tzinfo=UTC))
    assert await _batch(500) is True
    assert (await _state(older))[2] is True
    assert (await _state(newer))[2] is False


# ---------------------------------------------------------------------------
# Failure and resumption
# ---------------------------------------------------------------------------


def _failing_on(user_id: UUID):
    real = resync.emit_user_upserted

    async def emit(session: AsyncSession, person) -> None:
        if person.id == user_id:
            raise RuntimeError("the outbox insert failed")
        await real(session, person)

    return emit


async def test_a_failed_batch_is_rolled_back_whole_and_the_next_goes_on(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ids = await _people(4)
    reason = await _ask("fail")
    assert await _batch(2) is True

    monkeypatch.setattr(resync, "emit_user_upserted", _failing_on(ids[3]))
    with pytest.raises(RuntimeError):
        await _batch(2)
    # Person 3's snapshot was inserted before person 4 failed: gone with it.
    assert await _state(reason) == (ids[1], 2, False)
    assert await _snapshots() == Counter(ids[:2])

    monkeypatch.undo()
    assert await _batch(2) is True
    assert await _batch(2) is True
    assert await _state(reason) == (ids[3], 4, True)
    assert await _snapshots() == Counter(ids)


async def test_run_resyncs_logs_a_failure_and_leaves_the_request_pending(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ids = await _people(1)
    reason = await _ask("logged")
    monkeypatch.setattr(resync, "emit_user_upserted", _failing_on(ids[0]))
    with capture_logs() as logs:
        await run_resyncs()  # does not raise: the app's start goes on
    assert [e["event"] for e in logs if e["event"].startswith("comms_resync")] == [
        "comms_resync_failed"
    ]
    assert await _state(reason) == (_FLOOR, 0, False)


# ---------------------------------------------------------------------------
# Two processes
# ---------------------------------------------------------------------------


async def test_a_second_process_skips_the_request_in_hand_and_goes_on_after_it() -> (
    None
):
    ids = await _people(4)
    reason = await _ask("two")
    factory = get_session_factory()
    async with factory() as first:
        assert await resync_batch(first, batch=2) is True  # holds the row
        # The second does not wait for the first: SKIP LOCKED, nothing free.
        assert await asyncio.wait_for(_batch(2), timeout=5) is False
        await first.commit()
    # The second goes on from the first one's cursor.
    assert await _batch(2) is True
    assert await _state(reason) == (ids[3], 4, False)
    assert await _batch(2) is True
    assert (await _state(reason))[2] is True
    assert await _snapshots() == Counter(ids)


# ---------------------------------------------------------------------------
# The task and its start
# ---------------------------------------------------------------------------


async def test_run_resyncs_ends_every_pending_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ids = await _people(3)
    first = await _ask("first", at=datetime(2026, 12, 1, tzinfo=UTC))
    second = await _ask("second", at=datetime(2026, 12, 2, tzinfo=UTC))
    monkeypatch.setattr(
        resync, "resync_batch", functools.partial(resync_batch, batch=2)
    )
    with capture_logs() as logs:
        # Bounded: a walk that does not move its cursor never ends.
        await asyncio.wait_for(run_resyncs(), timeout=30)
    assert await _state(first) == (ids[2], 3, True)
    assert await _state(second) == (ids[2], 3, True)
    assert await _snapshots() == Counter({i: 2 for i in ids})
    done = [e["reason"] for e in logs if e["event"] == "comms_resync_done"]
    assert done == [first, second]


def test_the_app_starts_the_task_by_its_setting_alone() -> None:
    """The lifespan is not run here (it starts every worker); its source is
    read, the BE-311 way: one start, under the setting, on by default."""
    main = (Path(__file__).parents[1] / "app" / "main.py").read_text(encoding="utf-8")
    assert main.count("run_resyncs()") == 1
    block = main[
        main.index("if settings.comms_resync_enabled:") : main.index("run_resyncs()")
    ]
    assert "create_task(" in block
    assert Settings.model_fields["comms_resync_enabled"].default is True


# ---------------------------------------------------------------------------
# The table
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("statement", "constraint"),
    [
        ("INSERT INTO comms_resyncs (reason) VALUES ('  ')", "ck_comms_resyncs_reason"),
        (
            f"INSERT INTO comms_resyncs (reason, sent) VALUES ('{_PREFIX}neg', -1)",
            "ck_comms_resyncs_sent",
        ),
        (
            "INSERT INTO comms_resyncs (reason) VALUES ('be325-roles')",
            "comms_resyncs_pkey",
        ),
    ],
)
async def test_the_table_refuses_a_blank_reason_a_negative_count_and_a_repeat(
    statement: str, constraint: str
) -> None:
    with pytest.raises(IntegrityError, match=constraint):
        await _sql(statement)
