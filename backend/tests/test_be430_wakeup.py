# =============================================================================
# BE-430 -- a worker wakes after the commit of the session's transaction, and
# of nothing less (app/core/wakeup.py)
# =============================================================================
#
# On a real database: the events of the ORM come from its real transactions.
# An Alarm is what a worker sleeps on; `heard` counts the rings of each name.
#
#   1. a savepoint released while its transaction is open rings nobody, nested
#      savepoints alike; the commit rings;
#   2. a savepoint rolled back loses no name, one given inside it included;
#   3. the commit rings exactly the names given, each once; without names,
#      nobody; also when a savepoint is still open at the commit;
#   4. a rollback, a commit refused by the database and a session closed
#      without a commit ring nobody -- then or at the session's next commit.
#
# No rows are written: no telegram_id band.
# =============================================================================

from collections import Counter
from collections.abc import AsyncGenerator, Iterator

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import wakeup
from app.core.database import get_session_factory

ONE, TWO, THIRD = "be430-one", "be430-two", "be430-third"


@pytest.fixture
def heard(monkeypatch: pytest.MonkeyPatch) -> Iterator[Counter[str]]:
    """Three workers asleep, and how many times each was rung."""
    rings: Counter[str] = Counter()
    ring = wakeup.Alarm.ring

    def counted(alarm: wakeup.Alarm) -> None:
        rings[alarm.name] += 1
        ring(alarm)

    monkeypatch.setattr(wakeup.Alarm, "ring", counted)
    with wakeup.Alarm(ONE), wakeup.Alarm(TWO), wakeup.Alarm(THIRD):
        yield rings


@pytest.fixture
async def session() -> AsyncGenerator[AsyncSession, None]:
    async with get_session_factory()() as session:
        await session.execute(text("SELECT 1"))
        yield session


async def _fails(session: AsyncSession) -> None:
    with pytest.raises(DBAPIError):
        async with session.begin_nested():
            await session.execute(text("SELECT 1/0"))


# -- 1. A savepoint released ----------------------------------------------------


async def test_a_savepoint_released_rings_nobody_before_the_commit(
    session: AsyncSession, heard: Counter[str]
) -> None:
    wakeup.wake_after_commit(session, ONE)
    async with session.begin_nested():
        await session.execute(text("SELECT 1"))
    assert heard == {}
    await session.commit()
    assert heard == {ONE: 1}


async def test_a_name_given_inside_a_savepoint_waits_for_the_commit(
    session: AsyncSession, heard: Counter[str]
) -> None:
    async with session.begin_nested():
        async with session.begin_nested():
            wakeup.wake_after_commit(session, ONE)
        assert heard == {}
    assert heard == {}
    await session.commit()
    assert heard == {ONE: 1}


# -- 2. A savepoint rolled back -------------------------------------------------


async def test_a_savepoint_rolled_back_loses_no_name(
    session: AsyncSession, heard: Counter[str]
) -> None:
    wakeup.wake_after_commit(session, ONE)
    await _fails(session)
    assert heard == {}
    await session.commit()
    assert heard == {ONE: 1}


async def test_a_name_given_inside_a_savepoint_rolled_back_still_rings(
    session: AsyncSession, heard: Counter[str]
) -> None:
    """By decision: the names are not counted by savepoint; it costs the
    worker one empty cycle."""
    with pytest.raises(DBAPIError):
        async with session.begin_nested():
            wakeup.wake_after_commit(session, ONE)
            await session.execute(text("SELECT 1/0"))
    assert heard == {}
    await session.commit()
    assert heard == {ONE: 1}


# -- 3. The commit --------------------------------------------------------------


async def test_the_commit_rings_exactly_the_names_given_each_once(
    session: AsyncSession, heard: Counter[str]
) -> None:
    wakeup.wake_after_commit(session, ONE)
    wakeup.wake_after_commit(session, ONE, TWO)
    assert heard == {}
    await session.commit()
    assert heard == {ONE: 1, TWO: 1}
    # They are spent: the next commit of the session rings nobody.
    await session.execute(text("SELECT 1"))
    await session.commit()
    assert heard == {ONE: 1, TWO: 1}


async def test_a_commit_without_names_rings_nobody(
    session: AsyncSession, heard: Counter[str]
) -> None:
    await session.commit()
    assert heard == {}


async def test_a_commit_with_a_savepoint_still_open_rings_once(
    session: AsyncSession, heard: Counter[str]
) -> None:
    wakeup.wake_after_commit(session, ONE)
    await session.begin_nested()
    await session.commit()
    assert heard == {ONE: 1}


# -- 4. No commit ---------------------------------------------------------------


async def _next_commit_is_silent(session: AsyncSession, heard: Counter[str]) -> None:
    assert heard == {}
    await session.execute(text("SELECT 1"))
    await session.commit()
    assert heard == {}


async def test_a_rollback_rings_nobody(
    session: AsyncSession, heard: Counter[str]
) -> None:
    wakeup.wake_after_commit(session, ONE)
    await session.rollback()
    await _next_commit_is_silent(session, heard)


async def test_a_session_closed_without_a_commit_rings_nobody(
    session: AsyncSession, heard: Counter[str]
) -> None:
    wakeup.wake_after_commit(session, ONE)
    await session.close()
    await _next_commit_is_silent(session, heard)


async def test_a_commit_the_database_refuses_rings_nobody(
    session: AsyncSession, heard: Counter[str]
) -> None:
    """A deferred constraint: the rows are taken, the COMMIT is refused."""
    await session.execute(
        text(
            "CREATE TEMP TABLE be430 (n int UNIQUE DEFERRABLE INITIALLY DEFERRED)"
            " ON COMMIT DROP"
        )
    )
    await session.execute(text("INSERT INTO be430 VALUES (1), (1)"))
    wakeup.wake_after_commit(session, ONE)
    with pytest.raises(IntegrityError):
        await session.commit()
    await session.rollback()
    await _next_commit_is_silent(session, heard)
