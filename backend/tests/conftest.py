# =============================================================================
# VELO Backend — Test Fixtures
# =============================================================================
#
# Solves three problems that broke tests before:
#   1. Event loop — single loop for all tests (no "Future attached to different loop")
#   2. Lifespan — init_redis() and engine are ready before tests run
#   3. Migrations — tables exist before tests run (alembic upgrade head)
#
# 7.1 fix: db_session rolls back before closing.
#   If a test crashes mid-operation and leaves uncommitted state in the
#   session (e.g. flushed but not committed), the rollback ensures that
#   state is discarded and does not bleed into the next test.
#   Tests that need data to persist use explicit session.commit() calls,
#   which are unaffected by the rollback (only uncommitted state is cleared).
#
# WARNING-4 / CRITICAL-4 fix: flush_auth_redis_keys runs before every test.
#   check_init_data_replay() writes init_data_used:{hash} with TTL=300s.
#   check_auth_rate_limit() writes auth_rate:{telegram_id} with TTL=60s.
#   Tests that call login_user() share telegram_ids and would collide:
#   the second login within the TTL window gets 400 "already used".
#   Deleting those key prefixes before each test prevents the cascade.
#
# BE-174: notification_guard checks every notification the suite writes
#   into the outbox against the comms profile and, since BE-269, the texts
#   contract (tests/notification_guard.py)
#   and fails the test that wrote a broken one, at its teardown. Every run
#   ends with the list of declared types no test emitted -- the guard's
#   blind spots.
#
# BE-324: comms_contract_guard checks every event the suite writes into the
#   outbox, every fake of comms a test puts in place (its requests and its
#   answers) and every push the listener takes, against comms'
#   deploy/contract files at the tag of primer.lock (tests/comms_contract.py),
#   and fails the test that broke the form, at its teardown.
# =============================================================================

import os
import subprocess
from collections.abc import AsyncGenerator, Awaitable, Callable
from functools import cache

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import dispose_engine, get_session_factory
from app.core.instance_settings import read_instance_settings
from app.core.redis import close_redis, get_redis, init_redis
from app.main import app
from tests import pg_isolation
from tests.ci_environment import STORAGE_MODE, storage_gate, storage_reachable
from tests.comms_contract import (
    CONTRACT_DIR,
    CONTRACT_MODE,
    OFF_CONTRACT_MARK,
    Contract,
    contract_environment,
)
from tests.comms_contract import GUARD as CONTRACT_GUARD
from tests.comms_contract import verdict as contract_verdict
from tests.notification_guard import GUARD
from tests.pg_isolation import (
    PgIsolationError,
    acquire_session_lock,
    reset_schema,
    test_database_url,
)
from tests.redis_isolation import RedisIsolationError, isolated_redis_url


@pytest.fixture(scope="session", autouse=True)
async def setup_infrastructure():
    """Initialize Redis, run migrations, and clean up after all tests.

    Runs ONCE before any test. Alembic is called as subprocess because
    its env.py uses asyncio.run() which can't nest inside pytest's loop.
    """
    # Disable the background workers for the entire suite.
    # The app lifespan (started lazily by the ASGI client on first request,
    # which is always after this session-scoped fixture) reads these flags and
    # skips create_task(run_autofinalizer) and friends. Tests drive
    # auto_start_practice / auto_finalize_practice (and the comms relay's
    # relay_pending_batch) manually; a live background loop would race them
    # via FOR UPDATE SKIP LOCKED and cause flaky results (e.g. a test
    # practice finalized out from under an assertion).
    settings.practice_autofinalize_enabled = False
    settings.zoom_retry_enabled = False
    settings.zoom_report_enabled = False
    # BE-400, BE-401: meet's three workers -- the tests drive them by hand.
    settings.meet_lifecycle_enabled = False
    settings.meet_feed_enabled = False
    settings.meet_attendance_enabled = False
    settings.support_spam_purge_enabled = False  # BE-162 delivery 2
    # Phase 6 / T0: relay tests drive relay_pending_batch manually --
    # the same no-background-race rationale as the workers above.
    settings.comms_relay_enabled = False
    # BE-325: the start's resync of snapshots -- its tests drive
    # resync_batch; a live task would emit snapshots under every test.
    settings.comms_resync_enabled = False
    # BE-311: the reader of velpay's feed -- its tests drive the reader on a
    # fake feed; a live loop would read velpay's address in the suite.
    settings.velpay_feed_enabled = False
    # PROMPT №543: pin Zoom to stub mode for the whole suite. Several tests
    # once asserted on a server that happened to have no Zoom keys instead of
    # pinning the stub, and took the opposite branch the day real keys
    # arrived. Since BE-192 the stub exists for the suite alone (no role runs
    # it, owner ruling) and every instance -- velo-test, whose environment
    # the deploy machine runs this suite with, included -- carries real Zoom
    # keys, so the pin is what keeps every test away from Zoom. A test that
    # explicitly wants non-stub Zoom (e.g. test_zoom_attendance_decision.py's
    # test_zoom_tracked_practice_defers_instead_of_deciding_immediately)
    # monkeypatches _zoom_stub to False itself -- monkeypatch snapshots and
    # restores whatever was here before it ran.
    settings._zoom_stub = True
    # BE-196: every product language on, en the default -- for the reason of
    # the Zoom pin above: a test's branch must not depend on the environment
    # it happens to run in. On the deploy machine the suite runs with velo-test's
    # passport, whose languages may be any subset; a test that PATCHes uk or
    # expects a person's language to read as en must not turn on which. A
    # test of another set monkeypatches these two itself. The support
    # language is not pinned: it is the instance's settings' (BE-360), which
    # the migration starts at the environment's DEFAULT_LANGUAGE; the support
    # tests read it from the store as they find it (test_support_t1.py says
    # why), and it is among the product's languages whatever it is.
    settings.languages = ("en", "ru", "uk")
    settings.default_language = "en"

    # BE-86 / BE-191: the suite runs in the `*_test` database it is GIVEN
    # (DATABASE_URL, made by the deploy machine), never in the application's,
    # and never creates or drops a database (tests/pg_isolation.py says
    # why). Before anything touches the lazy engine: the name is checked,
    # this run takes its lock on the database (held to the end of the
    # session), and the content is emptied -- `public` dropped and created
    # again -- for alembic to build from zero. Any refusal stops the whole
    # run, with exit code 3, before any statement that changes anything.
    try:
        suite_database_url = test_database_url(settings.database_url)
        session_lock = await acquire_session_lock(suite_database_url)
    except PgIsolationError as refusal:
        pytest.exit(f"BE-191 Postgres isolation: {refusal}", returncode=3)
    try:
        pg_isolation.session_reset_xact_id = await reset_schema(
            suite_database_url,
        )
    except PgIsolationError as refusal:
        await session_lock.release()
        pytest.exit(f"BE-191 Postgres isolation: {refusal}", returncode=3)

    # Run Alembic migrations (ensures tables exist).
    result = subprocess.run(
        ["python", "-m", "alembic", "upgrade", "head"],
        capture_output=True,
        text=True,
        env={**os.environ, "DATABASE_URL": suite_database_url},
    )
    if result.returncode != 0:
        raise RuntimeError(
            f"Alembic migration failed:\n{result.stderr}\n{result.stdout}"
        )

    # BE-82: the suite runs in a Redis database of its own, emptied once
    # here -- never in the application's (tests/redis_isolation.py says
    # why, and why the number is fixed). The URL is moved BEFORE init_redis
    # so every client of the session -- get_redis(), the relay test's own
    # from_url -- lands in the test database. A collision with the
    # application's database stops the whole run, loudly, before any flush.
    try:
        settings.redis_url = isolated_redis_url(settings.redis_url)
    except RedisIsolationError as refusal:
        pytest.exit(f"BE-82 Redis isolation: {refusal}", returncode=3)

    # Initialize Redis client.
    await init_redis()
    await get_redis().flushdb()

    yield

    # Cleanup.
    await close_redis()
    await dispose_engine()
    await session_lock.release()


@pytest.fixture(autouse=True)
async def flush_auth_redis_keys() -> AsyncGenerator[None, None]:
    """Delete anti-replay and rate-limit Redis keys before each test.

    WARNING-4: check_init_data_replay() stores init_data_used:{hash} TTL=300s.
    CRITICAL-4: check_auth_rate_limit() stores auth_rate:{id} TTL=60s.

    Tests that call login_user() with the same telegram_id would get
    400 "already used" on the second call within the TTL window.
    Deleting these keys before each test eliminates the collision.
    """
    redis = get_redis()
    for pattern in ("init_data_used:*", "auth_rate:*"):
        keys = await redis.keys(pattern)
        if keys:
            await redis.delete(*keys)
    yield


def pytest_configure(config: pytest.Config) -> None:
    config.addinivalue_line(
        "markers",
        "notification_by_hand: the test hands emit_notification a payload of "
        "its own making to test the emitting mechanism; the notification "
        "guard (BE-174) does not check it. Never for a product site.",
    )
    config.addinivalue_line(
        "markers",
        "storage: the test talks to the live storage (velo-storage); with none "
        "reachable it skips, or ends the run where VELO_TESTS_STORAGE=required "
        "(CI) -- BE-194 part 10.",
    )
    config.addinivalue_line(
        "markers",
        f"{OFF_CONTRACT_MARK}(reason): the test's fake of comms answers, or it "
        "hands velo an event or a push, in a form comms never sends -- to test "
        "velo against it; the comms contract guard (BE-324) records and does "
        "not fail it, and fails the test when it records nothing.",
    )
    GUARD.install()
    gate, where = contract_environment()
    if gate == "exit":
        pytest.exit(f"{CONTRACT_MODE}=required and {where}", returncode=3)
    if gate == "run":
        CONTRACT_GUARD.install(Contract(where))
    config.stash[_CONTRACT_GATE] = (gate, where)


_CONTRACT_GATE = pytest.StashKey[tuple[str, str]]()


@cache
def _storage_reachable() -> bool:
    """One probe a session: the deploy machine's test run has no storage."""
    return storage_reachable(settings.storage_endpoint)


def pytest_runtest_setup(item: pytest.Item) -> None:
    if item.get_closest_marker("storage") is None:
        return
    required = os.environ.get(STORAGE_MODE) == "required"
    gate = storage_gate(_storage_reachable(), required)
    if gate == "exit":
        pytest.exit(
            f"{STORAGE_MODE}=required and no storage answers at "
            f"{settings.storage_endpoint}",
            returncode=3,
        )
    if gate == "skip":
        pytest.skip(
            f"no storage in this test run ({settings.storage_endpoint} does not "
            "answer): the deploy machine runs the tests without velo-storage"
        )


@pytest.fixture(autouse=True)
def notification_guard(request: pytest.FixtureRequest):
    """Fail the test that wrote a notification its profile cannot fill.

    The listener records while the test runs, its fixtures included; the
    check is here, at teardown, so neither an outbox cleanup nor an emit
    wrapped in try/except can hide a broken row. Nothing is cleared at
    setup: a row written outside any test (a session fixture) fails the
    next test rather than vanishing.
    """
    GUARD.by_hand = (
        request.node.get_closest_marker("notification_by_hand") is not None
    )
    yield
    found, GUARD.violations = GUARD.violations, []
    GUARD.by_hand = False
    if found:
        pytest.fail(
            "notification guard (BE-174) -- a sheet reads what the job does "
            "not carry:\n  " + "\n  ".join(found),
            pytrace=False,
        )


@pytest.fixture(autouse=True)
def comms_contract_guard(request: pytest.FixtureRequest):
    """Fail the test that sent comms, or faked comms, out of its contract.

    The findings are recorded while the test runs, its fixtures included,
    and judged here, at teardown (tests/comms_contract.py says why). A test
    marked comms_off_contract(reason) fails only when nothing was found.
    """
    marker = request.node.get_closest_marker(OFF_CONTRACT_MARK)
    if marker is not None and not (marker.args and str(marker.args[0]).strip()):
        pytest.fail(f"@pytest.mark.{OFF_CONTRACT_MARK} needs its reason", pytrace=False)
    # A module imported since the last test (a lazy import) is covered too.
    CONTRACT_GUARD.cover_modules()
    yield
    found, CONTRACT_GUARD.findings = CONTRACT_GUARD.findings, []
    if CONTRACT_GUARD.contract is None:
        return
    failure = contract_verdict(found, marked=marker is not None)
    if failure is not None:
        pytest.fail(failure, pytrace=False)


def pytest_terminal_summary(terminalreporter, config: pytest.Config) -> None:
    """The guard's blind spots: types of the texts contract this run never
    emitted (BE-269: the contract, not the sheets, is what it holds). And
    whether the comms contract was checked at all (BE-324)."""
    gate, where = config.stash.get(_CONTRACT_GATE, ("skip", "not configured"))
    terminalreporter.section("comms contract (BE-324)")
    terminalreporter.write_line(
        f"checked against {where}" if gate == "run"
        else f"NOT CHECKED: {where} ({CONTRACT_DIR} names comms' deploy/contract)"
    )
    missing = GUARD.never_emitted()
    terminalreporter.section("notification guard (BE-174, BE-269)")
    terminalreporter.write_line(
        f"types of contracts/comms-texts.yaml that no test emitted: {len(missing)}"
    )
    for type_key in missing:
        terminalreporter.write_line(f"  {type_key}")


@pytest.fixture
async def client() -> AsyncGenerator[AsyncClient, None]:
    """Async HTTP client — requests go directly to FastAPI in memory."""
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac


@pytest.fixture
async def instance_values() -> AsyncGenerator[
    Callable[..., Awaitable[None]], None
]:
    """BE-360: put values of the instance's settings for one test.

    `await instance_values(platform_share_percent=15, ...)` writes them into
    the one row in a session of its own and COMMITS -- the code under test
    reads the row in its own sessions, other processes' way -- and each
    value is put back as it was at teardown, so no test leaves the suite a
    store it did not find. The values go in one UPDATE: a pair of them
    (min and max duration, say) is checked by the database on the final
    row, not on a half-written one. A test that puts the same name twice
    gets back the value from before its first put.
    """
    before: dict[str, object] = {}

    async def _write(values: dict[str, object]) -> None:
        async with get_session_factory()() as session:
            row = await read_instance_settings(session, lock="update")
            for name, value in values.items():
                before.setdefault(name, getattr(row, name))
                setattr(row, name, value)
            await session.commit()

    async def put(**values: object) -> None:
        await _write(values)

    yield put
    if before:
        await _write(dict(before))


@pytest.fixture
async def db_session() -> AsyncGenerator[AsyncSession, None]:
    """Direct database session for test setup/assertions.

    7.1 fix: rolls back before closing to discard any uncommitted state
    left behind by a failing test. Prevents state from bleeding into
    subsequent tests that share the same DB connection pool.

    Tests that need data to persist must call session.commit() explicitly —
    those commits are permanent and unaffected by this rollback.
    """
    factory = get_session_factory()
    session = factory()
    try:
        yield session
    finally:
        await session.rollback()  # discard any uncommitted state (7.1)
        await session.close()
