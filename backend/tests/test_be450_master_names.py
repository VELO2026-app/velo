# =============================================================================
# BE-450 -- the masters' profiles without a name: the migration that fills them
# (migrations/versions/2026_12_28_be450a1b2c3d_master_names.py) and the verb
# that lists them (scripts/master_names_missing.py)
# =============================================================================
#
# telegram_id band: 84320-84439.
#
# The revision itself, on rows of the state before it, in a transaction that is
# rolled back. The suite shares one database, so at the start of each such
# transaction every profile already there is given a name (_world): what is
# without one afterwards is this test's alone.
# =============================================================================

import asyncio
import json
import logging
from collections.abc import AsyncGenerator, Callable
from datetime import UTC, datetime, timedelta
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from types import ModuleType
from uuid import UUID, uuid4

import pytest
import yaml
from alembic.migration import MigrationContext
from alembic.operations import Operations
from httpx import AsyncClient
from pydantic import ValidationError
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.core.database import get_db_reader, get_engine
from app.main import app
from app.modules.users.helpers import full_name
from app.modules.users.models import UserRole
from scripts import master_names_missing as verb
from tests.be254_world import person, practice
from tests.helpers import full_cleanup_range

BAND_MIN, BAND_MAX = 84320, 84439

_ROOT = Path(__file__).resolve().parents[2]
_REVISION = (
    Path(__file__).resolve().parents[1]
    / "migrations/versions/2026_12_28_be450a1b2c3d_master_names.py"
)
_LOGGER = "alembic.runtime.migration"

# Every blank str.strip() cuts is a blank here, the no-break space too.
_BLANKS = " \t\n\u00a0\u2003"

# data.profile of a profile without a name -> what the log and the verb call it.
_ABSENT = object()
WITHOUT = {
    "no profile": (_ABSENT, "no name", "no-name"),
    "profile null": (None, "no name", "no-name"),
    "no key": ({"bio": "b", "methods": ["yoga"]}, "no name", "no-name"),
    "null": ({"display_name": None, "bio": "b"}, "no name", "no-name"),
    "empty": ({"display_name": "", "bio": "b"}, "empty name", "empty-name"),
    "blanks": ({"display_name": _BLANKS, "bio": "b"}, "empty name", "empty-name"),
}

# The account's two parts -> the name; None: an account without one.
ACCOUNTS = {
    "both": ("Ira", "Bondar", "Ira Bondar"),
    "first": ("Ira", None, "Ira"),
    "last": ("", "Bondar", "Bondar"),
    "edges": (" Ira\t", "\u00a0Bondar ", "Ira Bondar"),
    "long": ("x" * 100, "y" * 100, "x" * 100 + " " + "y" * 100),
    "nulls": (None, None, None),
    "empties": ("", "", None),
    "blanks": (_BLANKS, " ", None),
}


@pytest.fixture(scope="module")
def rev() -> ModuleType:
    spec = spec_from_file_location("be450", _REVISION)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    assert (module.revision, module.down_revision) == ("be450a1b2c3d", "be424a1b2c3d")
    return module


@pytest.fixture
async def _band(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    """Asked for before `conn`: its cleaning waits for the rows `conn` holds,
    so `conn` is to go first."""

    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


@pytest.fixture
async def conn() -> AsyncGenerator[AsyncConnection, None]:
    """A connection in a transaction that is rolled back, every profile of the
    database named in it."""
    async with get_engine().connect() as connection:
        tx = await connection.begin()
        try:
            await _name_the_others(connection)
            yield connection
        finally:
            await tx.rollback()


async def _name_the_others(conn: AsyncConnection, *but: UUID) -> None:
    await conn.execute(
        text(
            "UPDATE master_profiles SET data = "
            """'{"profile": {"display_name": "Other"}}' """
            "WHERE NOT user_id = ANY(:but)"
        ),
        {"but": list(but)},
    )


async def _do(conn: AsyncConnection, step: Callable[[], None]) -> None:
    def run(sync: Connection) -> None:
        with Operations.context(MigrationContext.configure(sync)):
            step()

    await conn.run_sync(run)


async def _master(
    conn: AsyncConnection,
    profile: object,
    first: str | None = "Ira",
    last: str | None = "Bondar",
    *,
    status: str | None = "verified",
) -> UUID:
    uid = uuid4()
    await conn.execute(
        text("INSERT INTO users (id, first_name, last_name) VALUES (:i, :f, :l)"),
        {"i": uid, "f": first, "l": last},
    )
    data: dict = {"settings": {"auto_confirm": True}}
    if status is not None:
        data["account"] = {"status": status}
    if profile is not _ABSENT:
        data["profile"] = profile
    await _insert(conn, uid, data)
    return uid


async def _insert(conn: AsyncConnection, uid: UUID, data: dict) -> None:
    await conn.execute(
        text(
            "INSERT INTO master_profiles (user_id, data) VALUES (:i, CAST(:d AS jsonb))"
        ),
        {"i": uid, "d": json.dumps(data)},
    )


async def _data(conn: AsyncConnection, uid: UUID) -> dict:
    return (
        await conn.execute(
            text("SELECT data FROM master_profiles WHERE user_id = :i"), {"i": uid}
        )
    ).scalar_one()


async def _everything(conn: AsyncConnection) -> list[str]:
    """Every row of master_profiles whole, as text."""
    rows = await conn.execute(
        text("SELECT to_jsonb(m)::text FROM master_profiles m ORDER BY user_id")
    )
    return list(rows.scalars())


async def _lines(conn: AsyncConnection) -> list[str]:
    """What the verb prints on this connection's transaction."""
    async with AsyncSession(conn, join_transaction_mode="create_savepoint") as s:
        lines = await verb.report(s)
        await s.rollback()
    return lines


def _logged(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [m for m in caplog.messages if m.startswith("be450")]


# ---------------------------------------------------------------------------
# 1. The migration fills
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("profile", "missing", "kind"), WITHOUT.values(), ids=WITHOUT)
async def test_a_profile_without_a_name_gets_the_accounts(
    rev: ModuleType,
    conn: AsyncConnection,
    caplog: pytest.LogCaptureFixture,
    profile: object,
    missing: str,
    kind: str,
) -> None:
    """The name whole; the other keys of `profile` and of the data as they
    were; one line of the log, without the name."""
    uid = await _master(conn, profile)
    before = await _data(conn, uid)
    with caplog.at_level(logging.INFO, _LOGGER):
        await _do(conn, rev.upgrade)

    rest = dict(profile) if isinstance(profile, dict) else {}
    assert await _data(conn, uid) == {
        **before,
        "profile": {**rest, "display_name": "Ira Bondar"},
    }
    assert _logged(caplog) == [
        f"be450: master profile {uid} (verified) had {missing}: "
        "filled with the account's"
    ]
    assert "Bondar" not in caplog.text


async def test_a_profile_of_empty_data_gets_the_accounts(
    rev: ModuleType, conn: AsyncConnection, caplog: pytest.LogCaptureFixture
) -> None:
    """The column's own default, {}: no `profile` and no status."""
    uid = await _master(conn, _ABSENT)
    await conn.execute(
        text("UPDATE master_profiles SET data = '{}' WHERE user_id = :i"), {"i": uid}
    )
    assert f"no-name|{uid}|-" in await _lines(conn)
    with caplog.at_level(logging.INFO, _LOGGER):
        await _do(conn, rev.upgrade)
    assert await _data(conn, uid) == {"profile": {"display_name": "Ira Bondar"}}
    [line] = _logged(caplog)
    assert f"{uid} (-) had no name" in line


@pytest.mark.parametrize(
    "status", ["pending", "verified", "rejected", "suspended", "cancelled_by_user"]
)
async def test_every_status_is_filled(
    rev: ModuleType, conn: AsyncConnection, status: str
) -> None:
    uid = await _master(conn, {}, status=status)
    assert f"no-name|{uid}|{status}" in await _lines(conn)
    await _do(conn, rev.upgrade)
    data = await _data(conn, uid)
    assert data["profile"]["display_name"] == "Ira Bondar"
    assert data["account"] == {"status": status}


@pytest.mark.parametrize(
    ("first", "last", "name"),
    [v for v in ACCOUNTS.values() if v[2] is not None],
    ids=[k for k, v in ACCOUNTS.items() if v[2] is not None],
)
async def test_the_name_is_the_accounts_whole(
    rev: ModuleType, conn: AsyncConnection, first: str, last: str, name: str
) -> None:
    uid = await _master(conn, {}, first, last)
    await _do(conn, rev.upgrade)
    assert (await _data(conn, uid))["profile"]["display_name"] == name


@pytest.mark.parametrize(("first", "last", "name"), ACCOUNTS.values(), ids=ACCOUNTS)
def test_the_rule_of_the_revision_is_the_apps(
    rev: ModuleType, first: str | None, last: str | None, name: str | None
) -> None:
    """Written out in the revision, which imports nothing of the app; equal on
    the day it is written."""
    assert rev._full_name(first, last) == full_name(first, last) == (name or "")
    assert "app." not in "".join(
        line
        for line in _REVISION.read_text(encoding="utf-8").splitlines()
        if line.startswith(("import", "from"))
    )


async def test_two_people_of_one_name_are_both_filled(
    rev: ModuleType, conn: AsyncConnection
) -> None:
    pair = [await _master(conn, {}), await _master(conn, {"display_name": " "})]
    await _do(conn, rev.upgrade)
    names = [(await _data(conn, uid))["profile"]["display_name"] for uid in pair]
    assert names == ["Ira Bondar"] * 2


async def test_a_profile_with_a_name_is_not_touched(
    rev: ModuleType, conn: AsyncConnection, caplog: pytest.LogCaptureFixture
) -> None:
    """To the byte, the columns too: a name of his own, one with blanks at its
    edges, the old placeholder. The pair: the one beside them is filled, and
    his updated_at stays as well."""
    for name in ("Studio", " Studio ", verb.PLACEHOLDER):
        await _master(conn, {"display_name": name})
    named = await _everything(conn)
    beside = await _master(conn, {})
    with caplog.at_level(logging.INFO, _LOGGER):
        await _do(conn, rev.upgrade)
    after = await _everything(conn)
    assert [row for row in after if str(beside) not in row] == named
    assert len(_logged(caplog)) == 1
    updated = await conn.execute(
        text("SELECT updated_at FROM master_profiles WHERE user_id = :i"),
        {"i": beside},
    )
    assert updated.scalar_one() is None


# ---------------------------------------------------------------------------
# 2. It stops
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("first", "last"),
    [v[:2] for v in ACCOUNTS.values() if v[2] is None],
    ids=[k for k, v in ACCOUNTS.items() if v[2] is None],
)
async def test_an_account_without_a_name_stops_it_and_nothing_is_changed(
    rev: ModuleType,
    conn: AsyncConnection,
    caplog: pytest.LogCaptureFixture,
    first: str | None,
    last: str | None,
) -> None:
    """Every such person is named, with his status; the ones who could be
    filled are neither filled nor named. NO WRITE IS MADE: the state is read in
    the very transaction that failed, not after its rollback."""
    fine = [await _master(conn, {}), await _master(conn, {"display_name": ""})]
    stuck = {
        await _master(conn, {}, first, last): "verified",
        await _master(conn, {"display_name": " "}, first, last, status="pending"): (
            "pending"
        ),
        await _master(conn, _ABSENT, first, last, status=None): "-",
    }
    before = await _everything(conn)
    with (
        caplog.at_level(logging.INFO, _LOGGER),
        pytest.raises(RuntimeError) as stopped,
    ):
        await _do(conn, rev.upgrade)

    assert await _everything(conn) == before
    assert _logged(caplog) == []
    message = str(stopped.value)
    assert message.startswith("be450a1b2c3d: 3 master profile(s) have no name")
    for uid, status in stuck.items():
        assert f"  {uid} ({status})\n" in message
    assert not any(str(uid) in message for uid in fine)
    assert "Nothing is changed. An admin writes the name" in message


async def test_it_passes_once_the_name_is_written(
    rev: ModuleType, conn: AsyncConnection
) -> None:
    """What its message asks for: the admin writes the master's name, the
    rollout is run again."""
    stuck = await _master(conn, {}, None, None)
    beside = await _master(conn, {})
    with pytest.raises(RuntimeError):
        await _do(conn, rev.upgrade)
    await conn.execute(
        text(
            "UPDATE master_profiles SET data = jsonb_set("
            "data, '{profile,display_name}', '\"Written\"') WHERE user_id = :i"
        ),
        {"i": stuck},
    )
    await _do(conn, rev.upgrade)
    names = [
        (await _data(conn, uid))["profile"]["display_name"] for uid in (stuck, beside)
    ]
    assert names == ["Written", "Ira Bondar"]


# ---------------------------------------------------------------------------
# 3. Again, down, a new database, a name written meanwhile
# ---------------------------------------------------------------------------


async def test_a_second_run_changes_nothing_and_down_leaves_the_names(
    rev: ModuleType, conn: AsyncConnection, caplog: pytest.LogCaptureFixture
) -> None:
    for profile, _missing, _kind in WITHOUT.values():
        await _master(conn, profile)
    await _do(conn, rev.upgrade)
    filled = await _everything(conn)
    caplog.clear()
    with caplog.at_level(logging.INFO, _LOGGER):
        await _do(conn, rev.upgrade)
        assert await _everything(conn) == filled
        await _do(conn, rev.downgrade)
        assert await _everything(conn) == filled
    assert _logged(caplog) == []


async def test_a_database_without_masters_passes(
    rev: ModuleType, conn: AsyncConnection
) -> None:
    """Nobody in the table, as on a new one: the rows are out of the way for
    this transaction."""
    await conn.execute(text("ALTER TABLE master_profiles RENAME TO be450_aside"))
    await conn.execute(
        text("CREATE TABLE master_profiles (LIKE be450_aside INCLUDING ALL)")
    )
    await _do(conn, rev.upgrade)
    assert await _everything(conn) == []
    assert (await _lines(conn))[-1] == verb.ZERO


async def test_a_name_written_meanwhile_stays(
    rev: ModuleType, client: AsyncClient, _band: None
) -> None:
    """The master writes his name while the migration has read him as one
    without: it waits for his row, reads it again and leaves his name."""
    who = await person(client, BAND_MIN, "Ira", role=UserRole.MASTER, profile={})
    nameless = text("UPDATE master_profiles SET data = data #- :p WHERE user_id = :i")
    own = text(
        "UPDATE master_profiles SET data = jsonb_set("
        "data, '{profile,display_name}', '\"His own\"') WHERE user_id = :i"
    )
    async with get_engine().begin() as c:
        await c.execute(nameless, {"p": ["profile", "display_name"], "i": who["id"]})

    async with get_engine().connect() as writer, get_engine().connect() as migration:
        written = await writer.begin()
        await writer.execute(own, {"i": who["id"]})
        rolled_back = await migration.begin()
        try:
            await _name_the_others(migration, who["id"])
            pid = (
                await migration.execute(text("SELECT pg_backend_pid()"))
            ).scalar_one()
            upgrade = asyncio.create_task(_do(migration, rev.upgrade))
            await _waits_for_a_lock(pid)
            await written.commit()
            await upgrade
            name = (await _data(migration, who["id"]))["profile"]["display_name"]
        finally:
            await rolled_back.rollback()
    assert name == "His own"


async def _waits_for_a_lock(pid: int) -> None:
    async with get_engine().connect() as watcher:
        for _ in range(200):
            blocked = await watcher.execute(
                text("SELECT cardinality(pg_blocking_pids(:pid)) > 0"), {"pid": pid}
            )
            if blocked.scalar_one():
                return
            await asyncio.sleep(0.05)
    raise AssertionError("the migration did not wait for the writer's row")


# ---------------------------------------------------------------------------
# 4. The verb
# ---------------------------------------------------------------------------


async def test_the_verb_lists_each_kind_with_its_number(conn: AsyncConnection) -> None:
    """Every state, the placeholder with blanks at its edges too; a profile
    with a name is not printed, a name neither. Twice, the same lines."""
    expected = set()
    for profile, _missing, kind in WITHOUT.values():
        expected.add(f"{kind}|{await _master(conn, profile)}|verified")
    bare = await _master(conn, _ABSENT, status=None)
    expected.add(f"no-name|{bare}|-")
    for name in (verb.PLACEHOLDER, f" {verb.PLACEHOLDER}\t"):
        uid = await _master(conn, {"display_name": name}, status="suspended")
        expected.add(f"placeholder-name|{uid}|suspended")
    named = [
        await _master(conn, {"display_name": name})
        for name in ("Studio", f"{verb.PLACEHOLDER} Studio")
    ]

    lines = await _lines(conn)
    assert set(lines[:-3]) == expected
    assert lines[-3:] == [
        "total|no-name|5",
        "total|empty-name|2",
        "total|placeholder-name|2",
    ]
    assert not any(str(uid) in "\n".join(lines) for uid in named)
    assert "Bondar" not in "\n".join(lines)
    kinds = [line.split("|")[0] for line in lines[:-3]]
    assert kinds == sorted(kinds, key=verb.KINDS.index)
    assert await _lines(conn) == lines


async def test_the_verb_says_zero(conn: AsyncConnection) -> None:
    """Nobody without a name. A placeholder is a name, and is still listed."""
    zeroes = ["total|no-name|0", "total|empty-name|0"]
    assert await _lines(conn) == [*zeroes, "total|placeholder-name|0", verb.ZERO]
    uid = await _master(conn, {"display_name": verb.PLACEHOLDER})
    assert await _lines(conn) == [
        f"placeholder-name|{uid}|verified",
        *zeroes,
        "total|placeholder-name|1",
        verb.ZERO,
    ]


async def test_the_verb_cannot_write(conn: AsyncConnection) -> None:
    """The transaction it reads in refuses a write."""
    async with AsyncSession(conn, join_transaction_mode="create_savepoint") as s:
        await verb.report(s)
        with pytest.raises(DBAPIError, match="read-only transaction"):
            await s.execute(text("UPDATE master_profiles SET data = data"))
        await s.rollback()


def test_the_verb_runs_on_every_role_and_wipes_nothing() -> None:
    """Compared whole: a `roles`, a `destructive` or an argument is red."""
    primer = yaml.safe_load((_ROOT / "primer.yaml").read_text(encoding="utf-8"))
    assert primer["verbs"]["master-names-missing"] == {
        "run": "python scripts/master_names_missing.py"
    }


# ---------------------------------------------------------------------------
# 5. After the migration
# ---------------------------------------------------------------------------


async def test_the_feed_of_everybody_answers_again(
    rev: ModuleType, _band: None, conn: AsyncConnection, client: AsyncClient
) -> None:
    """GET /practices with a practice of a master without a name: an error for
    any viewer before, his new name after; the verb says zero then."""
    host = await person(
        client, BAND_MIN + 1, "Ira", "Bondar", role=UserRole.MASTER, profile={}
    )
    viewer = await person(client, BAND_MIN + 2, "Olha")
    await practice(host, "Be450 hour", datetime.now(UTC) + timedelta(days=30))
    await conn.execute(
        text(
            "UPDATE master_profiles SET data = "
            "data #- '{profile,display_name}' WHERE user_id = :i"
        ),
        {"i": host["id"]},
    )

    async def _reader() -> AsyncGenerator[AsyncSession, None]:
        async with AsyncSession(
            conn, join_transaction_mode="create_savepoint", expire_on_commit=False
        ) as s:
            yield s
            await s.rollback()

    async def _feed() -> dict:
        resp = await client.get(
            "/api/v1/practices", headers=viewer["h"], params={"limit": 100}
        )
        assert resp.status_code == 200, resp.text
        return {
            i["title"]: i["master_name"]
            for i in resp.json()["items"]
            if i["master_id"] == str(host["id"])
        }

    app.dependency_overrides[get_db_reader] = _reader
    try:
        with pytest.raises(ValidationError, match="master_name"):
            await _feed()
        await _do(conn, rev.upgrade)
        assert await _feed() == {"Be450 hour": "Ira Bondar"}
    finally:
        del app.dependency_overrides[get_db_reader]
    assert (await _lines(conn))[-1] == verb.ZERO
