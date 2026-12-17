# =============================================================================
# VELO -- BE-384: setrole is for admins only (roles A and U)
# =============================================================================
# Band 80940-80979 (the BE-384 handoff, telegram_id_bands.py).
#
# The owner's ruling (17.12): the verb setrole grants and takes away the
# admin role; masters are made and taken away the ordinary way, in the
# console. What is under test, on scripts/set_role.py:
#   1. THE LETTER. M (any spelling) is an argument error, exit 2, before the
#      database; the message names A and U.
#   2. U ON A VERIFIED MASTER -- at any role, with the switched-away marker
#      or without -- is refused, exit 1, nothing written, no question asked,
#      and the refusal comes before the last-admin count.
#   3. U ON EVERYONE ELSE takes the admin capability away: a profile that
#      is not verified stays byte for byte, money on it included; a user
#      without the admin capability is "nothing to do", whatever profile.
#   4. THE RACE with revoke_master: the refusal reads the profile revoke
#      committed, not the one before it.
#
# THE SOLE WORLD for the two last-admin tests: refuse_last_admin_drop
# counts holders across the whole users table, and other files leave
# holders behind. _sole_world parks every holder outside this band and
# puts each row back afterwards -- the mechanism of
# test_be202_last_admin.py, there for the whole file, here for two tests.
# =============================================================================

import sys
from collections.abc import AsyncGenerator
from uuid import UUID

import pytest
from sqlalchemy import or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session_factory
from app.core.events import EVENT_GROUP_CHANGED, GROUP_ADMINS
from app.core.events.models import OutboxEvent
from app.modules.admin.masters import service as admin_masters_service
from app.modules.masters.models import MasterProfile
from app.modules.users.models import User, UserRole
from app.modules.users.schemas import credentials_without_admin_home, has_admin_home
from app.modules.users.service import admin_capability_clause
from scripts import set_role
from tests.helpers import full_cleanup_range
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 80940, 80979

_MARKER = {"role_switch": {"home_role": UserRole.ADMIN.value}}
_KEEPER = BAND_MAX
_REFUSAL = "Is a verified master"


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------


@pytest.fixture(autouse=True)
async def _band(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()


@pytest.fixture
def setrole(monkeypatch: pytest.MonkeyPatch):
    """Run `set_role.py <args>` through main, as the machine's verb does;
    the engine stays up."""

    async def _keep_engine() -> None:
        return None

    monkeypatch.setattr(set_role, "dispose_engine", _keep_engine)

    async def _run(*args: str) -> int:
        monkeypatch.setattr(sys, "argv", ["set_role.py", *args])
        return await set_role.main()

    return _run


@pytest.fixture
def no_question(monkeypatch: pytest.MonkeyPatch) -> None:
    """input() fails the test: a path that asks y/n where it must not."""

    def _asked(prompt: str = "") -> str:
        raise AssertionError(f"asked: {prompt!r}")

    monkeypatch.setattr("builtins.input", _asked)


def _outside_band():
    return or_(
        User.telegram_id.is_(None),
        User.telegram_id < BAND_MIN,
        User.telegram_id > BAND_MAX,
    )


@pytest.fixture
async def _sole_world() -> AsyncGenerator[None, None]:
    """Park every admin-capability holder outside the band; restore after."""
    factory = get_session_factory()
    async with factory() as s:
        parked = (
            await s.execute(
                select(
                    User.id, User.role, User.credentials, User.updated_at,
                    User.snapshot_version,
                ).where(admin_capability_clause(), _outside_band())
            )
        ).all()
        for row in parked:
            await s.execute(
                update(User)
                .where(User.id == row.id)
                .values(
                    role=UserRole.USER.value,
                    credentials=credentials_without_admin_home(row.credentials),
                    updated_at=row.updated_at,
                )
            )
        await s.commit()
    try:
        yield
    finally:
        async with factory() as s:
            for row in parked:
                await s.execute(
                    update(User)
                    .where(User.id == row.id)
                    .values(
                        role=row.role,
                        credentials=row.credentials,
                        updated_at=row.updated_at,
                    )
                )
            await s.commit()
            for row in parked:
                back = (
                    await s.execute(
                        select(
                            User.role, User.credentials, User.updated_at,
                            User.snapshot_version,
                        ).where(User.id == row.id)
                    )
                ).one()
                assert tuple(back) == (
                    row.role, row.credentials, row.updated_at,
                    row.snapshot_version,
                ), f"parked row {row.id} did not come back as it was"


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


async def _make_user(
    tid: int, *, role: str, credentials: dict | None = None
) -> UUID:
    async with get_session_factory()() as s:
        user = User(
            telegram_id=tid,
            first_name="Admins Only",
            role=role,
            credentials=dict(credentials or {}),
        )
        s.add(user)
        await s.commit()
        return user.id


async def _add_profile(uid: UUID, status: str, *, available_cents: int = 0) -> None:
    async with get_session_factory()() as s:
        s.add(
            MasterProfile(
                user_id=uid,
                data={
                    "account": {"status": status},
                    "profile": {"display_name": "BE-384 Master", "methods": []},
                    "availability": {"is_accepting": status == "verified"},
                },
            )
        )
        await s.commit()
        if available_cents:
            await s.execute(
                update(MasterProfile)
                .where(MasterProfile.user_id == uid)
                .values(available_cents=available_cents)
            )
            await s.commit()


async def _keeper() -> UUID:
    """Another admin in the band: a drop here is never the last one."""
    return await _make_user(_KEEPER, role=UserRole.ADMIN.value)


async def _row(uid: UUID) -> User:
    async with get_session_factory()() as s:
        return (await s.execute(select(User).where(User.id == uid))).scalar_one()


def _state(row: User) -> tuple:
    return (row.role, row.credentials, row.updated_at, row.snapshot_version)


async def _profile_state(uid: UUID) -> tuple | None:
    async with get_session_factory()() as s:
        profile = await s.get(MasterProfile, uid)
        if profile is None:
            return None
        return (
            profile.data,
            profile.available_cents,
            profile.frozen_cents,
            profile.updated_at,
        )


async def _events(uid: UUID) -> list[OutboxEvent]:
    p = OutboxEvent.payload
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(OutboxEvent)
                    .where(
                        or_(
                            p["recipient_id"].astext == str(uid),
                            p["operator_id"].astext == str(uid),
                        )
                    )
                    .order_by(OutboxEvent.id)
                )
            ).scalars()
        )


async def _groups(uid: UUID) -> list[tuple[str, bool]]:
    return [
        (e.payload["group_key"], e.payload["member"])
        for e in await _events(uid)
        if e.event_type == EVENT_GROUP_CHANGED
    ]


async def _holders() -> set[UUID]:
    async with get_session_factory()() as s:
        return set(
            (
                await s.execute(select(User.id).where(admin_capability_clause()))
            ).scalars()
        )


async def _snapshot(uid: UUID) -> tuple:
    """Everything a refusal must leave as it was."""
    return (_state(await _row(uid)), await _profile_state(uid), len(await _events(uid)))


# ---------------------------------------------------------------------------
# 1. The letter
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("letter", ["M", "m", "master", "Master", " m ", ""])
async def test_a_master_letter_is_exit_2_before_the_database(
    setrole, monkeypatch: pytest.MonkeyPatch, capsys, letter: str
) -> None:
    """M in any spelling, and an empty letter, is an argument error: exit 2
    from argparse, and the session factory is never asked for -- the
    database is not reached. The message names A and U."""

    def _no_database():
        raise AssertionError("the database was reached")

    monkeypatch.setattr(set_role, "get_session_factory", _no_database)
    with pytest.raises(SystemExit) as exc:
        await setrole(str(BAND_MIN), letter, "--yes")
    assert exc.value.code == 2
    err = capsys.readouterr().err
    assert f"Unknown role '{letter}'" in err
    assert "Use A or U" in err


async def test_a_master_letter_writes_nothing_for_a_real_account(setrole) -> None:
    """Pair of the one above on an account that exists: still 2, and the
    row is as it was."""
    tid = BAND_MIN + 1
    uid = await _make_user(tid, role=UserRole.USER.value)
    before = await _snapshot(uid)
    with pytest.raises(SystemExit) as exc:
        await setrole(str(tid), "M", "--yes")
    assert exc.value.code == 2
    assert await _snapshot(uid) == before
    assert await _profile_state(uid) is None


# ---------------------------------------------------------------------------
# 2. U on a verified master: refused
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("role", "credentials"),
    [
        pytest.param(UserRole.MASTER.value, None, id="master"),
        pytest.param(UserRole.MASTER.value, _MARKER, id="admin-in-master-mode"),
        pytest.param(UserRole.ADMIN.value, None, id="admin-with-profile"),
        pytest.param(UserRole.USER.value, None, id="approved-applicant"),
        pytest.param(UserRole.USER.value, _MARKER, id="admin-in-user-mode"),
    ],
)
async def test_u_on_a_verified_master_is_refused_and_writes_nothing(
    setrole, capsys, role: str, credentials: dict | None
) -> None:
    """Exit 1, the console's button named, and the row, the profile and
    the outbox as they were -- at every role, marker or not."""
    await _keeper()
    tid = BAND_MIN + 2
    uid = await _make_user(tid, role=role, credentials=credentials)
    await _add_profile(uid, "verified")
    before = await _snapshot(uid)

    assert await setrole(str(tid), "U", "--yes") == 1
    out = capsys.readouterr().out
    assert _REFUSAL in out
    assert '"Отозвать мастера"' in out
    assert await _snapshot(uid) == before


async def test_the_refusal_asks_nothing(setrole, no_question) -> None:
    """Without --yes the refusal comes before the y/n question: input() is
    never called (no_question fails the test if it is)."""
    await _keeper()
    tid = BAND_MIN + 3
    uid = await _make_user(tid, role=UserRole.ADMIN.value)
    await _add_profile(uid, "verified")
    before = await _snapshot(uid)

    assert await setrole(str(tid), "U") == 1
    assert await _snapshot(uid) == before


async def test_a_refusal_repeated_is_the_same_refusal(setrole) -> None:
    """POVTOR: twice, 1 both times, nothing written either time."""
    await _keeper()
    tid = BAND_MIN + 4
    uid = await _make_user(tid, role=UserRole.MASTER.value)
    await _add_profile(uid, "verified")
    before = await _snapshot(uid)

    assert await setrole(str(tid), "U", "--yes") == 1
    assert await setrole(str(tid), "U", "--yes") == 1
    assert await _snapshot(uid) == before


async def test_the_refusal_comes_through_to_user_itself() -> None:
    """The handler, not only main: to_user raises RoleChangeRefused, and
    the session it ran in wrote nothing to flush."""
    await _keeper()
    tid = BAND_MIN + 5
    uid = await _make_user(tid, role=UserRole.ADMIN.value)
    await _add_profile(uid, "verified")
    async with get_session_factory()() as s:
        user = await set_role._find_user(s, ("telegram_id", tid))
        with pytest.raises(set_role.RoleChangeRefused, match=_REFUSAL):
            await set_role.to_user(s, user, assume_yes=False)
        assert not s.dirty and not s.new
        await s.rollback()
    assert (await _row(uid)).role == UserRole.ADMIN.value


# ---------------------------------------------------------------------------
# 3. U on everyone else
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("status", "money"),
    [
        pytest.param(None, 0, id="no-profile"),
        pytest.param("pending", 0, id="pending"),
        pytest.param("rejected", 0, id="rejected"),
        pytest.param("cancelled_by_user", 0, id="cancelled_by_user"),
        pytest.param("suspended", 0, id="suspended"),
        pytest.param("suspended", 100, id="suspended-with-money"),
    ],
)
async def test_u_on_an_admin_takes_the_admin_away_and_leaves_the_profile(
    setrole, status: str | None, money: int
) -> None:
    """Exit 0, role user, no marker, group:admins left -- and a profile
    that is not verified exactly as it was. The money on a suspended
    profile (a revoked master's) no longer stops U: the guard that read it
    protected the master side, which setrole does not touch any more."""
    await _keeper()
    tid = BAND_MIN + 6
    uid = await _make_user(tid, role=UserRole.ADMIN.value)
    if status is not None:
        await _add_profile(uid, status, available_cents=money)
    profile_before = await _profile_state(uid)

    assert await setrole(str(tid), "U", "--yes") == 0
    row = await _row(uid)
    assert row.role == UserRole.USER.value
    assert not has_admin_home(row.credentials)
    assert await _groups(uid) == [(GROUP_ADMINS, False)]
    assert await _profile_state(uid) == profile_before


@pytest.mark.parametrize(
    "role",
    [
        pytest.param(UserRole.USER.value, id="user-mode"),
        pytest.param(UserRole.MASTER.value, id="master-mode"),
    ],
)
async def test_u_on_a_switched_away_admin_takes_the_marker(setrole, role: str) -> None:
    """NEKHVATKA: the admin capability without role admin -- the marker
    alone. In user mode this used to be "nothing to do" when there was no
    profile; the command takes the capability away now, in either mode."""
    await _keeper()
    tid = BAND_MIN + 7
    uid = await _make_user(tid, role=role, credentials=_MARKER)

    assert await setrole(str(tid), "U", "--yes") == 0
    row = await _row(uid)
    assert row.role == UserRole.USER.value
    assert not has_admin_home(row.credentials)
    assert await _groups(uid) == [(GROUP_ADMINS, False)]


@pytest.mark.parametrize("status", [None, "pending", "suspended"])
async def test_u_on_a_user_without_the_admin_capability_is_nothing_to_do(
    setrole, capsys, status: str | None
) -> None:
    """Role user, no marker: 0 and "nothing to do", whatever profile --
    nothing written, nothing sent."""
    tid = BAND_MIN + 8
    uid = await _make_user(tid, role=UserRole.USER.value)
    if status is not None:
        await _add_profile(uid, status)
    before = await _snapshot(uid)

    assert await setrole(str(tid), "U", "--yes") == 0
    assert "nothing to do" in capsys.readouterr().out
    assert await _snapshot(uid) == before


async def test_u_repeated_drops_once(setrole, capsys) -> None:
    """POVTOR: the first U commits the drop, the second finds a user
    without the capability -- 0, and nothing new in the outbox."""
    await _keeper()
    tid = BAND_MIN + 9
    uid = await _make_user(tid, role=UserRole.ADMIN.value)

    assert await setrole(str(tid), "U", "--yes") == 0
    events = len(await _events(uid))
    capsys.readouterr()
    assert await setrole(str(tid), "U", "--yes") == 0
    assert "nothing to do" in capsys.readouterr().out
    assert len(await _events(uid)) == events


@pytest.mark.parametrize(("answer", "code"), [("y", 0), ("n", 1)])
async def test_u_without_yes_asks_and_obeys(
    setrole, monkeypatch: pytest.MonkeyPatch, answer: str, code: int
) -> None:
    """The y/n question stays for an admin: "y" drops, "n" refuses with 1
    and writes nothing."""
    await _keeper()
    tid = BAND_MIN + 10
    uid = await _make_user(tid, role=UserRole.ADMIN.value)
    await _add_profile(uid, "pending")
    before = await _snapshot(uid)
    monkeypatch.setattr("builtins.input", lambda prompt="": answer)

    assert await setrole(str(tid), "U") == code
    if code == 0:
        assert (await _row(uid)).role == UserRole.USER.value
    else:
        assert await _snapshot(uid) == before


async def test_a_on_a_pending_applicant_leaves_the_profile(setrole) -> None:
    """A is as it was: the role flips, the profile is not touched."""
    tid = BAND_MIN + 11
    uid = await _make_user(tid, role=UserRole.USER.value)
    await _add_profile(uid, "pending")
    profile_before = await _profile_state(uid)

    assert await setrole(str(tid), "A", "--yes") == 0
    assert (await _row(uid)).role == UserRole.ADMIN.value
    assert await _profile_state(uid) == profile_before


# ---------------------------------------------------------------------------
# The last admin
# ---------------------------------------------------------------------------


async def test_the_last_admin_without_a_profile_is_last_admin(
    _sole_world, setrole, capsys
) -> None:
    tid = BAND_MIN + 12
    uid = await _make_user(tid, role=UserRole.ADMIN.value)
    before = await _snapshot(uid)

    assert await setrole(str(tid), "U", "--yes") == 1
    assert "Refused (last_admin)" in capsys.readouterr().out
    assert await _snapshot(uid) == before
    assert await _holders() == {uid}


async def test_the_last_admin_who_is_a_verified_master_gets_the_master_refusal(
    _sole_world, setrole, capsys
) -> None:
    """The master refusal comes before the last-admin count: the only
    holder, a verified master, is told about the master."""
    tid = BAND_MIN + 13
    uid = await _make_user(tid, role=UserRole.ADMIN.value)
    await _add_profile(uid, "verified")
    before = await _snapshot(uid)

    assert await setrole(str(tid), "U", "--yes") == 1
    out = capsys.readouterr().out
    assert _REFUSAL in out
    assert "last_admin" not in out
    assert await _snapshot(uid) == before
    assert await _holders() == {uid}


# ---------------------------------------------------------------------------
# 4. The race with revoke_master
# ---------------------------------------------------------------------------


async def test_u_waits_for_revoke_and_reads_the_profile_it_committed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """revoke_master of an admin who is a verified master holds the roster
    lock, the users row and the profile; `setrole U` of the same person
    comes in. It waits (the roster lock), then reads the profile revoke
    committed -- suspended -- and takes the admin away. Read before the
    wait, it would have refused a master who no longer is one.
    Invariant: no deadlock, the two met, both committed, the profile is
    revoke's, the role is the CLI's."""
    keeper = await _keeper()
    tid = BAND_MIN + 14
    uid = await _make_user(tid, role=UserRole.ADMIN.value)
    await _add_profile(uid, "verified")

    async def holder(s: AsyncSession) -> None:
        actor = await s.get(User, keeper)
        await admin_masters_service.revoke_master(uid, actor, s)

    async def rival(s: AsyncSession) -> None:
        user = await set_role._find_user(s, ("telegram_id", tid))
        assert await set_role.to_user(s, user, True)

    result = await race(
        monkeypatch,
        holder=holder,
        pause_in=(admin_masters_service, "_build_revoke_advisory"),
        pause="after",
        rival=rival,
    )

    assert_no_deadlock(result)
    assert result.rival_waited, "the two never met -- the test proves nothing"
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error
    row = await _row(uid)
    assert row.role == UserRole.USER.value
    assert not has_admin_home(row.credentials)
    profile = await _profile_state(uid)
    assert profile is not None and profile[0]["account"]["status"] == "suspended"
    assert uid not in await _holders()

