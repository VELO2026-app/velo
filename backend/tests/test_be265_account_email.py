# =============================================================================
# VELO -- Tests: the account's address as data (BE-265)
# =============================================================================
#
# telegram_id band: 72000-72019.
#
# BAND PROVENANCE. On 2026-11-29 72000-72019 lay inside the free window
# 71400-72769 of free_windows() over ALLOWED_SPACE.
#
# What is pinned (migration be265a1b2c3d, User.email):
#   1. The schema, read from pg_catalog: the three constraints by name and
#      the trigger function watching the column.
#   2. What the schema refuses: a second account with the address taken, a
#      blank address, half of the pair (an address without its time, a
#      time without an address) -- an unconfirmed address has no place.
#   3. The trigger: the column raises the version; the confirmation time
#      alone and the old place, credentials->'email', do not.
#   4. The revision's data step on rows of the old shape: the key gone
#      from every row, the version risen exactly where it was -- the order
#      the revision exists for (its docstring).
#   5. The readers: the comms snapshot and Zoom take the column, never a
#      key left in credentials.
# PATCH /users/me ignoring `email` is pinned in test_users.py.
# =============================================================================

import importlib.util
from collections.abc import AsyncGenerator
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_engine, get_session_factory
from app.core.events.models import OutboxEvent
from app.core.events.service import EVENT_USER_UPSERTED
from app.modules.users.models import User
from app.modules.zoom.service import _registration_email_for
from tests.helpers import full_cleanup_range, login_user, sent_data

_TID_MIN = 72000
_TID_MAX = 72019

_REVISION = (
    Path(__file__).resolve().parent.parent
    / "migrations"
    / "versions"
    / "2026_11_29_be265a1b2c3d_users_email.py"
)


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()


async def _sql(statement: str, **params) -> None:
    async with get_session_factory()() as s:
        await s.execute(text(statement), params)
        await s.commit()


async def _one(statement: str, **params):
    async with get_session_factory()() as s:
        return (await s.execute(text(statement), params)).one()


def _constraint_of(exc: IntegrityError) -> str | None:
    orig = getattr(exc, "orig", None)
    for candidate in (orig, getattr(orig, "__cause__", None)):
        name = getattr(candidate, "constraint_name", None)
        if name:
            return name
    return None


async def _write_refused(statement: str, **params) -> str | None:
    """Run a write in its own session; the name of the constraint that
    refused it, or None when it went through (then it is committed)."""
    async with get_session_factory()() as s:
        try:
            await s.execute(text(statement), params)
            await s.commit()
            return None
        except IntegrityError as exc:
            await s.rollback()
            return _constraint_of(exc)


async def _user(client: AsyncClient, tid: int) -> str:
    return (await login_user(client, telegram_id=tid))["user"]["id"]


async def _snapshots(user_id: str) -> list[dict]:
    async with get_session_factory()() as s:
        rows = (
            (
                await s.execute(
                    select(OutboxEvent)
                    .where(
                        OutboxEvent.event_type == EVENT_USER_UPSERTED,
                        OutboxEvent.payload["recipient_id"].astext == user_id,
                    )
                    .order_by(OutboxEvent.id)
                )
            )
            .scalars()
            .all()
        )
        return [sent_data(row) for row in rows]


# ===========================================================================
# 1. The schema, from pg_catalog
# ===========================================================================


@pytest.mark.asyncio
async def test_the_constraints_and_the_trigger_function_are_in_the_schema(
    db_session: AsyncSession,
) -> None:
    """The names the model carries are the names the database has, and
    the function compares the column -- no credentials left in it."""
    rows = (
        await db_session.execute(
            text(
                "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint"
                " WHERE conrelid = 'users'::regclass AND contype IN ('u', 'c')"
            )
        )
    ).all()
    defs = dict(rows)
    assert defs["uq_users_email"] == "UNIQUE (email)"
    assert "email" in defs["ck_users_email_not_blank"]
    assert "email_verified_at IS NULL" in defs["ck_users_email_verified_pair"]

    body = (
        await db_session.execute(
            text("SELECT pg_get_functiondef('users_bump_snapshot_version'::regproc)")
        )
    ).scalar_one()
    assert "NEW.email" in body and "OLD.email" in body
    assert "credentials" not in body


# ===========================================================================
# 2. What the schema refuses
# ===========================================================================


@pytest.mark.asyncio
async def test_an_address_taken_by_another_account_is_refused(
    client: AsyncClient,
) -> None:
    """POVTOR: the same address on a second account. Pair: the first
    keeps it."""
    first = await _user(client, _TID_MIN + 1)
    second = await _user(client, _TID_MIN + 2)
    confirm = "UPDATE users SET email = :e, email_verified_at = now() WHERE id = :id"
    assert await _write_refused(confirm, e="taken@example.com", id=first) is None
    assert (
        await _write_refused(confirm, e="taken@example.com", id=second)
        == "uq_users_email"
    )
    row = await _one("SELECT email FROM users WHERE id = :id", id=first)
    assert row.email == "taken@example.com"
    row = await _one("SELECT email FROM users WHERE id = :id", id=second)
    assert row.email is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("assignment", "params", "constraint"),
    [
        pytest.param(
            "email = :e, email_verified_at = now()",
            {"e": ""},
            "ck_users_email_not_blank",
            id="blank",
        ),
        pytest.param(
            "email = :e",
            {"e": "half@example.com"},
            "ck_users_email_verified_pair",
            id="address-without-time",
        ),
        pytest.param(
            "email_verified_at = now()",
            {},
            "ck_users_email_verified_pair",
            id="time-without-address",
        ),
    ],
)
async def test_a_blank_or_unconfirmed_address_is_refused(
    client: AsyncClient,
    assignment: str,
    params: dict,
    constraint: str,
) -> None:
    """PUSTOTA and NEHVATKA: an empty address, and either half of the pair
    alone -- an unconfirmed address cannot be stored. Pair: the row is as
    it was, and the complete pair does go in."""
    uid = await _user(client, _TID_MIN + 3)
    assert (
        await _write_refused(
            f"UPDATE users SET {assignment} WHERE id = :id", id=uid, **params
        )
        == constraint
    )
    row = await _one(
        "SELECT email, email_verified_at FROM users WHERE id = :id", id=uid
    )
    assert (row.email, row.email_verified_at) == (None, None)

    assert (
        await _write_refused(
            "UPDATE users SET email = :e, email_verified_at = now() WHERE id = :id",
            e="whole@example.com",
            id=uid,
        )
        is None
    )


# ===========================================================================
# 3. The trigger
# ===========================================================================


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("assignment", "raises"),
    [
        pytest.param(
            "email = 'v@example.com', email_verified_at = now()",
            True,
            id="the-column",
        ),
        pytest.param(
            "email_verified_at = email_verified_at + interval '1 day'",
            False,
            id="the-time-alone",
        ),
        pytest.param(
            'credentials = credentials || \'{"email": "old@example.com"}\'',
            False,
            id="the-old-place",
        ),
    ],
)
async def test_what_raises_the_snapshot_version(
    client: AsyncClient,
    assignment: str,
    raises: bool,
) -> None:
    """The address in the column is a snapshot field; its confirmation
    time is not (the snapshot carries no time), and credentials->'email'
    is no longer the address. The user starts confirmed, so a change of
    the time alone is a real write of a real value."""
    uid = await _user(client, _TID_MIN + 4)
    await _sql(
        "UPDATE users SET email = 'start@example.com',"
        " email_verified_at = now() WHERE id = :id",
        id=uid,
    )
    before = (
        await _one("SELECT snapshot_version FROM users WHERE id = :id", id=uid)
    ).snapshot_version

    await _sql(f"UPDATE users SET {assignment} WHERE id = :id", id=uid)

    after = (
        await _one("SELECT snapshot_version FROM users WHERE id = :id", id=uid)
    ).snapshot_version
    assert after == before + (1 if raises else 0)


# ===========================================================================
# 4. The revision's data step
# ===========================================================================


def _revision_module():
    spec = importlib.util.spec_from_file_location("rev_be265", _REVISION)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# What the old profile field held: an address, the "" of "cleared", a
# value that is not a string, and a row without the key. credentials is
# NOT NULL (server_default '{}'), so `{}` is the reachable empty blob.
_OLD_ROWS = [
    ({"email": "Old@Example.com", "phone": "+4930000000"}, True),
    ({"email": ""}, True),
    ({"email": 5}, True),
    ({}, False),
]


@pytest.mark.asyncio
async def test_the_revision_drops_the_key_and_raises_the_version_where_it_was(
    db_session: AsyncSession,
) -> None:
    """Rows of the old shape, then the revision. The key is gone from every
    row and nothing is carried into the column; the version is one higher
    on exactly the rows that had the key, so the snapshot without the
    address reaches comms as NEWER, not as a conflict at the version comms
    already holds. Pair: the other keys stay."""
    import json

    await db_session.commit()
    rev = _revision_module()
    ids = [uuid4() for _ in _OLD_ROWS]

    def run(conn) -> list:
        with Operations.context(MigrationContext.configure(conn)):
            rev.downgrade()
            for n, (uid, (credentials, _had)) in enumerate(
                zip(ids, _OLD_ROWS, strict=True)
            ):
                conn.execute(
                    text(
                        "INSERT INTO users (id, telegram_id, credentials)"
                        " VALUES (:id, :tid, CAST(:c AS jsonb))"
                    ),
                    {"id": uid, "tid": _TID_MIN + 10 + n, "c": json.dumps(credentials)},
                )
            rev.upgrade()
        return [
            conn.execute(
                text(
                    "SELECT credentials, email, email_verified_at,"
                    " snapshot_version FROM users WHERE id = :id"
                ),
                {"id": uid},
            ).one()
            for uid in ids
        ]

    async with get_engine().connect() as conn:
        tx = await conn.begin()
        try:
            got = await conn.run_sync(run)
        finally:
            await tx.rollback()

    for row, (credentials, had) in zip(got, _OLD_ROWS, strict=True):
        assert "email" not in row.credentials
        assert (row.email, row.email_verified_at) == (None, None)
        assert row.snapshot_version == (2 if had else 1), credentials
    assert got[0].credentials == {"phone": "+4930000000"}


# ===========================================================================
# 5. The readers
# ===========================================================================


@pytest.mark.asyncio
async def test_the_snapshot_carries_the_column_and_never_a_key_in_credentials(
    client: AsyncClient,
) -> None:
    """A key `email` in credentials -- written past every endpoint -- does
    not reach comms; the confirmed column does. Each read off the
    snapshot a login emits."""
    uid = await _user(client, _TID_MIN + 5)
    await _sql(
        "UPDATE users SET credentials = credentials"
        ' || \'{"email": "raw@example.com"}\' WHERE id = :id',
        id=uid,
    )
    await login_user(client, telegram_id=_TID_MIN + 5)
    assert (await _snapshots(uid))[-1]["email"] is None

    await _sql(
        "UPDATE users SET email = 'confirmed@example.com',"
        " email_verified_at = now() WHERE id = :id",
        id=uid,
    )
    await login_user(client, telegram_id=_TID_MIN + 5)
    last = (await _snapshots(uid))[-1]
    assert last["email"] == "confirmed@example.com"
    # Pair: the other fields of the snapshot are there.
    assert last["telegram_id"] == _TID_MIN + 5
    assert last["locale"] == "en"


@pytest.mark.parametrize(
    ("email", "credentials", "expected"),
    [
        pytest.param(
            "a@example.com",
            {"email": "raw@example.com"},
            "a@example.com",
            id="the-column",
        ),
        pytest.param(
            None,
            {"email": "raw@example.com"},
            None,
            id="only-the-old-key",
        ),
        pytest.param(None, {}, None, id="none"),
    ],
)
def test_zoom_registers_the_confirmed_address_or_the_placeholder(
    email,
    credentials,
    expected,
) -> None:
    """Zoom takes the column; without it, the placeholder -- a key left
    in credentials is not an address."""
    uid = UUID(int=_TID_MIN)
    user = User(id=uid, email=email, credentials=credentials)
    assert _registration_email_for(user) == (
        expected or f"user-{uid}@users.velo.invalid"
    )
