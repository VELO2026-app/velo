# =============================================================================
# VELO -- BE-370: the master's reusable link into «Мои ученики»
# =============================================================================
# Band 80780-80819 (the BE-370 handoff, telegram_id_bands.py).
#
# Owner's ruling 50: one constant link of the master, any number of joins;
# whoever comes by it is his student -- in the four rules of "who is his
# student": the link for an action by id (has_master_link, every action),
# the group «Ученики», the right to his students-only practices, and the
# screen «Мои ученики» with 0 practices (owner's ruling 54). A reset kills
# the old link and keeps who came; a block deletes the join, an unblock does
# not bring it back. The master's link row is the meeting point of a join,
# a block and a reset (LOCK ORDER, masters/groups_service.py).
#
# Every answer is read from the database in a new session or from the
# routes' answers.
# =============================================================================

import sys
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from httpx import AsyncClient
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.masters.groups_service as groups_module
from app.core.config import settings
from app.core.database import get_engine, get_session_factory
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.chats.models import ChatThread
from app.modules.masters.groups_models import (
    MasterStudent,
    MasterStudentInvite,
    MasterStudentJoin,
)
from app.modules.masters.groups_service import (
    MasterLinkAction,
    block_student,
    get_or_create_student_invite,
    has_master_link,
    join_student_invite,
    reset_student_invite,
)
from app.modules.masters.models import MasterProfile
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 80780, 80819

_BOT_URL = "https://t.me/be370_bot"
_REVISION = (
    Path(__file__).resolve().parent.parent
    / "migrations/versions/2026_12_15_be370a1b2c3d_master_student_invite.py"
)
MASTERS = "/api/v1/masters"
INVITE = f"{MASTERS}/me/students/invite"
RESET = f"{MASTERS}/me/students/invite/reset"
JOIN = f"{MASTERS}/students/join"
STUDENTS = f"{MASTERS}/me/students"
PRACTICES = "/api/v1/practices"
BOOKINGS = "/api/v1/bookings"
ACTIONS = tuple(MasterLinkAction)
THIS = sys.modules[__name__]


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


@pytest.fixture(autouse=True)
async def _cleanup(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> AsyncGenerator[None, None]:
    monkeypatch.setattr(settings, "telegram_bot_url", _BOT_URL)
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()


class _Tids:
    def __init__(self) -> None:
        self.next = BAND_MIN

    def take(self) -> int:
        tid = self.next
        self.next += 1
        assert tid <= BAND_MAX
        return tid


@pytest.fixture
def tids() -> _Tids:
    return _Tids()


async def _person(
    client: AsyncClient,
    tids: _Tids,
    first: str,
    last: str | None = None,
    *,
    master: bool = False,
) -> dict:
    auth = await login_user(client, telegram_id=tids.take(), first_name=first)
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        user = await s.get(User, uid)
        user.last_name = last
        if master:
            user.role = UserRole.MASTER.value
            s.add(
                MasterProfile(
                    user_id=uid,
                    data={"account": {"status": "verified"}, "profile": {"bio": "m"}},
                )
            )
        await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


@pytest.fixture
async def world(client: AsyncClient, tids: _Tids) -> dict:
    """Master M (Iryna Bondar), person P, a stranger S."""
    return {
        "m": await _person(client, tids, "Iryna", "Bondar", master=True),
        "p": await _person(client, tids, "Pavlo", "Kovalenko"),
        "s": await _person(client, tids, "Sofiia"),
    }


def _token(url: str) -> str:
    return url.rsplit("students__", 1)[1]


async def _link(client: AsyncClient, master: dict) -> str:
    resp = await client.post(INVITE, headers=master["h"])
    assert resp.status_code == 200, resp.text
    return resp.json()["invite_url"]


async def _join(client: AsyncClient, person: dict, token: str):
    return await client.post(JOIN, json={"token": token}, headers=person["h"])


async def _joined(client: AsyncClient, world: dict, person: dict | None = None) -> None:
    resp = await _join(
        client, person or world["p"], _token(await _link(client, world["m"]))
    )
    assert resp.status_code == 200, resp.text


async def _joins(master: dict, person: dict) -> int:
    async with get_session_factory()() as s:
        return (
            await s.execute(
                select(func.count())
                .select_from(MasterStudentJoin)
                .where(
                    MasterStudentJoin.master_id == master["id"],
                    MasterStudentJoin.student_user_id == person["id"],
                )
            )
        ).scalar_one()


async def _invites(master: dict) -> list[str]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(MasterStudentInvite.token).where(
                        MasterStudentInvite.master_id == master["id"]
                    )
                )
            ).scalars()
        )


async def _linked(master: dict, person: dict) -> dict:
    async with get_session_factory()() as s:
        return {
            action.value: await has_master_link(
                master["id"], person["id"], s, action=action
            )
            for action in ACTIONS
        }


async def _students(client: AsyncClient, master: dict, **params) -> dict:
    resp = await client.get(STUDENTS, params=params, headers=master["h"])
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _group(client: AsyncClient, master: dict, slug: str) -> set[str]:
    resp = await client.get(
        f"{MASTERS}/me/groups/{slug}/members",
        params={"limit": 100},
        headers=master["h"],
    )
    assert resp.status_code == 200, resp.text
    return {row["id"] for row in resp.json()["items"]}


async def _conversation(master: dict, person: dict) -> None:
    async with get_session_factory()() as s:
        s.add(
            ChatThread(
                comms_thread_id=uuid4(),
                client_user_id=person["id"],
                operator_user_id=master["id"],
            )
        )
        await s.commit()


async def _students_only_practice(client: AsyncClient, master: dict) -> UUID:
    return await _practice(client, master, audience="students")


async def _practice(client: AsyncClient, master: dict, *, audience: str) -> UUID:
    body = {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": f"BE-370 {uuid4().hex[:8]}",
        "scheduled_at": (datetime.now(UTC) + timedelta(days=7)).isoformat(),
        "duration_minutes": 60,
        "timezone": "UTC",
        "is_free": True,
        "price_cents": 0,
        "audience_kind": audience,
    }
    resp = await client.post(PRACTICES, json=body, headers=master["h"])
    assert resp.status_code == 201, resp.text
    practice_id = UUID(resp.json()["id"])
    resp = await client.patch(
        f"{PRACTICES}/{practice_id}", json={"status": "scheduled"}, headers=master["h"]
    )
    assert resp.status_code == 200, resp.text
    return practice_id


async def _in_catalog(
    client: AsyncClient, person: dict, master: dict, practice_id
) -> bool:
    resp = await client.get(
        PRACTICES, params={"master_id": str(master["id"])}, headers=person["h"]
    )
    assert resp.status_code == 200, resp.text
    return str(practice_id) in {row["id"] for row in resp.json()["items"]}


async def _block(client: AsyncClient, master: dict, person: dict) -> None:
    resp = await client.post(f"{STUDENTS}/{person['id']}/block", headers=master["h"])
    assert resp.status_code == 200, resp.text


async def _suspend(master: dict) -> None:
    async with get_session_factory()() as s:
        profile = await s.get(MasterProfile, master["id"])
        profile.data = {**profile.data, "account": {"status": "suspended"}}
        await s.commit()


# ---------------------------------------------------------------------------
# Storage: the migration and the constraints
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("filled", [False, True], ids=["empty", "filled"])
async def test_the_migration_goes_down_and_up(
    client: AsyncClient, world: dict, filled: bool
) -> None:
    """Down drops both tables -- with a link and a join in them, or none;
    up makes them again, empty. In one transaction rolled back: the suite's
    base is not touched."""
    if filled:
        await _joined(client, world)
    spec = spec_from_file_location("be370", _REVISION)
    rev = module_from_spec(spec)
    spec.loader.exec_module(rev)

    def steps(conn) -> list:
        def count(table: str) -> int:
            return conn.execute(text(f"SELECT count(*) FROM {table}")).scalar_one()

        with Operations.context(MigrationContext.configure(conn)):
            before = [count("master_student_invite"), count("master_student_join")]
            rev.downgrade()
            gone = [
                conn.execute(text(f"SELECT to_regclass('{t}')")).scalar_one()
                for t in ("master_student_invite", "master_student_join")
            ]
            rev.upgrade()
            back = [count("master_student_invite"), count("master_student_join")]
            return [before, gone, back]

    async with get_engine().connect() as conn:
        tx = await conn.begin()
        try:
            before, gone, back = await conn.run_sync(steps)
        finally:
            await tx.rollback()
    assert before == ([1, 1] if filled else [0, 0])
    assert gone == [None, None]
    assert back == [0, 0]


async def _refused(row) -> str:
    async with get_session_factory()() as s:
        s.add(row)
        with pytest.raises(IntegrityError) as refused:
            await s.flush()
        await s.rollback()
    return str(refused.value.orig)


async def test_every_constraint_is_the_bases_refusal(world: dict) -> None:
    m, p, s = world["m"]["id"], world["p"]["id"], world["s"]["id"]
    async with get_session_factory()() as db:
        db.add(MasterStudentInvite(master_id=m, token="t" * 43))
        db.add(MasterStudentJoin(master_id=m, student_user_id=p))
        await db.commit()
    assert "uq_master_student_invite_master" in await _refused(
        MasterStudentInvite(master_id=m, token="u" * 43)
    )
    assert "uq_master_student_invite_token" in await _refused(
        MasterStudentInvite(master_id=s, token="t" * 43)
    )
    assert "uq_master_student_join_pair" in await _refused(
        MasterStudentJoin(master_id=m, student_user_id=p)
    )
    assert "ck_master_student_join_not_self" in await _refused(
        MasterStudentJoin(master_id=m, student_user_id=m)
    )
    assert (
        "foreign key"
        in (
            await _refused(MasterStudentJoin(master_id=m, student_user_id=uuid4()))
        ).lower()
    )
    assert (
        "foreign key"
        in (
            await _refused(MasterStudentInvite(master_id=uuid4(), token="v" * 43))
        ).lower()
    )


# ---------------------------------------------------------------------------
# The link: get, reset
# ---------------------------------------------------------------------------


async def test_the_link_is_one_and_the_same_on_every_call(
    client: AsyncClient, world: dict
) -> None:
    first, second = await _link(client, world["m"]), await _link(client, world["m"])
    assert first == second
    assert first.startswith(f"{settings.api_origin}/i/students__")
    assert len(first.rsplit("/i/", 1)[1]) == len("students__") + 43
    assert await _invites(world["m"]) == [_token(first)]


async def test_the_service_gives_the_routes_link_by_master_id(
    client: AsyncClient, world: dict
) -> None:
    """get_or_create_student_invite(master_id, session) -- the form BE-373
    calls for an admin -- answers the url the master's route gives."""
    url = await _link(client, world["m"])
    async with get_session_factory()() as s:
        assert await get_or_create_student_invite(world["m"]["id"], s) == url
        await s.rollback()


async def test_a_reset_kills_the_old_link_and_keeps_who_came(
    client: AsyncClient, world: dict
) -> None:
    old = _token(await _link(client, world["m"]))
    assert (await _join(client, world["p"], old)).status_code == 200
    resp = await client.post(RESET, headers=world["m"]["h"])
    assert resp.status_code == 200, resp.text
    new = _token(resp.json()["invite_url"])
    assert new != old
    assert await _invites(world["m"]) == [new]
    assert _token(await _link(client, world["m"])) == new
    refused = await _join(client, world["s"], old)
    assert refused.status_code == 404
    assert (await _join(client, world["s"], new)).status_code == 200
    assert await _joins(world["m"], world["p"]) == 1
    assert await _joins(world["m"], world["s"]) == 1


async def test_a_reset_without_a_link_makes_one(
    client: AsyncClient, world: dict
) -> None:
    resp = await client.post(RESET, headers=world["m"]["h"])
    assert resp.status_code == 200, resp.text
    assert await _invites(world["m"]) == [_token(resp.json()["invite_url"])]


@pytest.mark.parametrize("url", [INVITE, RESET])
async def test_no_bot_no_link(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch, url: str
) -> None:
    monkeypatch.setattr(settings, "telegram_bot_url", "")
    resp = await client.post(url, headers=world["m"]["h"])
    assert resp.status_code == 503
    assert resp.json()["error"] == "bot_url_not_configured"
    assert await _invites(world["m"]) == []


@pytest.mark.parametrize("url", [INVITE, RESET])
async def test_only_a_verified_master_has_a_link(
    client: AsyncClient, world: dict, url: str
) -> None:
    assert (await client.post(url, headers=world["p"]["h"])).status_code == 403
    await _suspend(world["m"])
    assert (await client.post(url, headers=world["m"]["h"])).status_code == 403
    assert (await client.post(url)).status_code == 401
    assert await _invites(world["m"]) == []


# ---------------------------------------------------------------------------
# The join
# ---------------------------------------------------------------------------


async def test_a_join_makes_a_student_and_a_repeat_changes_nothing(
    client: AsyncClient, world: dict
) -> None:
    token = _token(await _link(client, world["m"]))
    first = await _join(client, world["p"], token)
    second = await _join(client, world["p"], token)
    assert first.status_code == second.status_code == 200
    assert (
        first.json()
        == second.json()
        == {
            "master_id": str(world["m"]["id"]),
            "master_name": "Iryna Bondar",
        }
    )
    assert await _joins(world["m"], world["p"]) == 1


async def test_a_person_fresh_from_sign_in_joins(
    client: AsyncClient, world: dict, tids: _Tids
) -> None:
    """get_current_user does not ask for the onboarding: a person just
    signed in, onboarding not done, joins."""
    auth = await login_user(client, telegram_id=tids.take(), first_name="New")
    async with get_session_factory()() as s:
        user = await s.get(User, UUID(auth["user"]["id"]))
        assert not (user.credentials or {}).get("onboarding_completed")
    resp = await _join(
        client,
        {"h": auth_headers(auth["session_token"])},
        _token(await _link(client, world["m"])),
    )
    assert resp.status_code == 200, resp.text


@pytest.mark.parametrize(
    ("token", "status"),
    [
        ("x" * 43, 404),
        ("short", 422),
        ("", 422),
        ("x" * 129, 422),
    ],
    ids=["unknown", "too-short", "empty", "too-long"],
)
async def test_a_token_no_link_has_is_refused(
    client: AsyncClient, world: dict, token: str, status: int
) -> None:
    await _link(client, world["m"])
    assert (await _join(client, world["p"], token)).status_code == status
    assert await _joins(world["m"], world["p"]) == 0


async def test_a_join_needs_a_session(client: AsyncClient, world: dict) -> None:
    token = _token(await _link(client, world["m"]))
    assert (await client.post(JOIN, json={"token": token})).status_code == 401


async def test_the_link_of_a_master_no_longer_verified_is_404(
    client: AsyncClient, world: dict
) -> None:
    token = _token(await _link(client, world["m"]))
    assert (await _join(client, world["s"], token)).status_code == 200
    await _suspend(world["m"])
    assert (await _join(client, world["p"], token)).status_code == 404
    assert await _joins(world["m"], world["p"]) == 0
    assert await _joins(world["m"], world["s"]) == 1


async def test_a_master_browsing_as_a_user_keeps_his_link(
    client: AsyncClient, world: dict
) -> None:
    """The link follows the capability (a verified profile), not the role
    the master browses in."""
    token = _token(await _link(client, world["m"]))
    async with get_session_factory()() as s:
        await s.execute(
            update(User)
            .where(User.id == world["m"]["id"])
            .values(role=UserRole.USER.value)
        )
        await s.commit()
    assert (await _join(client, world["p"], token)).status_code == 200


async def test_the_master_is_no_student_of_his_own_link(
    client: AsyncClient, world: dict
) -> None:
    resp = await _join(client, world["m"], _token(await _link(client, world["m"])))
    assert resp.status_code == 409 and resp.json()["error"] == "own_invite"
    assert await _joins(world["m"], world["m"]) == 0


async def test_a_blocked_person_is_not_brought_back_by_the_link(
    client: AsyncClient, world: dict
) -> None:
    await _joined(client, world)
    await _block(client, world["m"], world["p"])
    resp = await _join(client, world["p"], _token(await _link(client, world["m"])))
    assert resp.status_code == 403
    assert await _joins(world["m"], world["p"]) == 0


async def test_a_student_by_another_tie_and_another_master_join_too(
    client: AsyncClient, world: dict, tids: _Tids
) -> None:
    """A person already the master's student by a booking gets the join row
    too; a master of his own may be somebody else's student."""
    practice = await _practice(client, world["m"], audience="public")
    booked = await client.post(
        BOOKINGS, json={"practice_id": str(practice)}, headers=world["p"]["h"]
    )
    assert booked.status_code == 201, booked.text
    await _joined(client, world)
    assert await _joins(world["m"], world["p"]) == 1
    other = await _person(client, tids, "Bohdan", master=True)
    await _joined(client, world, other)
    assert await _joins(world["m"], other) == 1
    assert (await _linked(world["m"], other))["grant_access"] is True


# ---------------------------------------------------------------------------
# The four rules of "who is his student"
# ---------------------------------------------------------------------------


async def test_a_join_links_the_person_for_every_action(
    client: AsyncClient, world: dict
) -> None:
    assert await _linked(world["m"], world["p"]) == dict.fromkeys(
        (a.value for a in ACTIONS), False
    )
    await _joined(client, world)
    assert await _linked(world["m"], world["p"]) == dict.fromkeys(
        (a.value for a in ACTIONS), True
    )
    assert await _linked(world["m"], world["s"]) == dict.fromkeys(
        (a.value for a in ACTIONS), False
    )


async def test_the_joined_is_in_the_students_group_and_may_be_put_into_a_group(
    client: AsyncClient, world: dict
) -> None:
    await _joined(client, world)
    assert str(world["p"]["id"]) in await _group(client, world["m"], "students")
    assert str(world["s"]["id"]) not in await _group(client, world["m"], "students")
    resp = await client.post(
        f"{MASTERS}/me/groups", json={"name": "Close"}, headers=world["m"]["h"]
    )
    resp = await client.post(
        f"{MASTERS}/me/groups/{resp.json()['id']}/members",
        json={"student_user_id": str(world["p"]["id"])},
        headers=world["m"]["h"],
    )
    assert resp.status_code in (200, 201, 204), resp.text
    detail = await client.get(f"{STUDENTS}/{world['p']['id']}", headers=world["m"]["h"])
    assert detail.status_code == 200
    assert detail.json()["can_add_to_group"] is True
    assert detail.json()["practices_count"] == 0


async def test_the_joined_sees_and_books_a_practice_for_the_students(
    client: AsyncClient, world: dict
) -> None:
    practice = await _students_only_practice(client, world["m"])
    assert not await _in_catalog(client, world["p"], world["m"], practice)
    refused = await client.post(
        BOOKINGS, json={"practice_id": str(practice)}, headers=world["p"]["h"]
    )
    assert refused.status_code == 403
    await _joined(client, world)
    assert await _in_catalog(client, world["p"], world["m"], practice)
    assert not await _in_catalog(client, world["s"], world["m"], practice)
    booked = await client.post(
        BOOKINGS, json={"practice_id": str(practice)}, headers=world["p"]["h"]
    )
    assert booked.status_code == 201, booked.text


async def test_the_joined_is_on_moi_ucheniki_with_no_practice(
    client: AsyncClient, world: dict
) -> None:
    before = await _students(client, world["m"])
    assert before["total"] == 0
    await _joined(client, world)
    await _joined(client, world)
    body = await _students(client, world["m"])
    assert body["total"] == 1
    assert body["items"] == [
        {
            "id": str(world["p"]["id"]),
            "name": "Pavlo Kovalenko",
            "avatar_url": body["items"][0]["avatar_url"],
            "practices_count": 0,
            "needs_attention": False,
        }
    ]
    assert (await _students(client, world["m"], search="kovalen"))["total"] == 1
    assert (await _students(client, world["m"], search="nobody"))["total"] == 0


async def test_a_joined_who_attended_is_one_row_with_his_practices(
    client: AsyncClient, world: dict
) -> None:
    practice = await _students_only_practice(client, world["m"])
    await _joined(client, world)
    resp = await client.post(
        BOOKINGS, json={"practice_id": str(practice)}, headers=world["p"]["h"]
    )
    assert resp.status_code == 201, resp.text
    async with get_session_factory()() as s:
        await s.execute(
            update(Booking)
            .where(Booking.id == UUID(resp.json()["id"]))
            .values(status=BookingStatus.ATTENDED.value)
        )
        await s.commit()
    body = await _students(client, world["m"])
    assert body["total"] == 1
    assert [(r["id"], r["practices_count"]) for r in body["items"]] == [
        (str(world["p"]["id"]), 1)
    ]


# ---------------------------------------------------------------------------
# The block
# ---------------------------------------------------------------------------


async def test_a_block_takes_the_join_and_an_unblock_does_not_give_it_back(
    client: AsyncClient, world: dict
) -> None:
    await _joined(client, world)
    await _block(client, world["m"], world["p"])
    assert await _joins(world["m"], world["p"]) == 0
    assert str(world["p"]["id"]) in await _group(client, world["m"], "deleted")
    assert str(world["p"]["id"]) not in await _group(client, world["m"], "students")
    assert (await _students(client, world["m"]))["total"] == 0
    resp = await client.delete(
        f"{STUDENTS}/{world['p']['id']}/block", headers=world["m"]["h"]
    )
    assert resp.status_code == 204
    assert await _joins(world["m"], world["p"]) == 0
    assert (await _linked(world["m"], world["p"]))["grant_access"] is False
    assert (await _students(client, world["m"]))["total"] == 0
    await _joined(client, world)
    assert (await _students(client, world["m"]))["total"] == 1


async def test_a_block_by_a_master_with_no_link_leaves_him_one_unused_link(
    client: AsyncClient, world: dict, tids: _Tids
) -> None:
    """M has no link: the block leaves M exactly one link row, which nobody
    has joined by, and no join of his; another master's join of the same
    person stays.

    Until BE-368 the block made no row (`== []`): it locked M's link row
    only if there was one -- without one there was nothing to meet. BE-368
    made the row the meeting point of a block with a «Личная»'s request and
    acceptance, which make it when it is missing -- so the block makes it
    too (_lock_student_invite_of -> _take_student_invite_row). The row's
    token was never shown to anyone; «Пригласить по ссылке» gives this same
    row, a reset replaces it."""
    other = await _person(client, tids, "Bohdan", master=True)
    await _joined(client, {"m": other, "p": world["p"]})
    await _conversation(world["m"], world["p"])  # M's link to P: INTERNAL
    async with get_session_factory()() as s:
        await block_student(world["m"]["id"], world["p"]["id"], s)
        await s.commit()
    [token] = await _invites(world["m"])
    assert token
    async with get_session_factory()() as s:
        joined_m = (
            await s.execute(
                select(func.count())
                .select_from(MasterStudentJoin)
                .where(MasterStudentJoin.master_id == world["m"]["id"])
            )
        ).scalar_one()
    assert joined_m == 0
    assert await _joins(other, world["p"]) == 1


# ---------------------------------------------------------------------------
# The races -- the master's link row is the meeting point
# ---------------------------------------------------------------------------


async def _hold(session: AsyncSession) -> None:
    """The holder's pause point: everything before it is done and held."""


def _joining(person: dict, token: str):
    async def call(session: AsyncSession):
        result = await join_student_invite(person["id"], token, session)
        await THIS._hold(session)
        return result

    return call


def _blocking(master: dict, person: dict, *, hold: bool):
    async def call(session: AsyncSession):
        await block_student(master["id"], person["id"], session)
        if hold:
            await THIS._hold(session)

    return call


def _resetting(master: dict):
    async def call(session: AsyncSession):
        url = await reset_student_invite(master["id"], session)
        await THIS._hold(session)
        return url

    return call


async def test_two_joins_of_one_person_leave_one_row(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    token = _token(await _link(client, world["m"]))
    result = await race(
        monkeypatch,
        holder=_joining(world["p"], token),
        pause_in=(THIS, "_hold"),
        pause="before",
        rival=lambda s: join_student_invite(world["p"]["id"], token, s),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    assert result.holder.result == result.rival.result
    assert await _joins(world["m"], world["p"]) == 1


async def test_a_join_holding_the_link_finishes_before_a_reset(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    token = _token(await _link(client, world["m"]))
    result = await race(
        monkeypatch,
        holder=_joining(world["p"], token),
        pause_in=(THIS, "_hold"),
        pause="before",
        rival=lambda s: reset_student_invite(world["m"]["id"], s),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    assert await _joins(world["m"], world["p"]) == 1
    assert await _invites(world["m"]) == [_token(result.rival.result)]
    assert (await _join(client, world["s"], token)).status_code == 404


async def test_a_join_waiting_for_a_reset_finds_no_link(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    token = _token(await _link(client, world["m"]))
    result = await race(
        monkeypatch,
        holder=_resetting(world["m"]),
        pause_in=(THIS, "_hold"),
        pause="before",
        rival=lambda s: join_student_invite(world["p"]["id"], token, s),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed
    assert getattr(result.rival.error, "status_code", None) == 404
    assert await _joins(world["m"], world["p"]) == 0


async def test_a_block_waiting_for_a_join_deletes_it(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The join holds the link row (paused before it reads the block); the
    block waits for the row, the join reads no block yet and commits, the
    block deletes the committed join: blocked, no join."""
    token = _token(await _link(client, world["m"]))
    await _conversation(world["m"], world["p"])  # the block needs a link
    result = await race(
        monkeypatch,
        holder=lambda s: join_student_invite(world["p"]["id"], token, s),
        pause_in=(groups_module, "_lock_student_invite"),
        pause="after",
        rival=_blocking(world["m"], world["p"], hold=False),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    assert await _joins(world["m"], world["p"]) == 0
    async with get_session_factory()() as s:
        blocked = await s.scalar(
            select(MasterStudent.blocked_at).where(
                MasterStudent.master_id == world["m"]["id"],
                MasterStudent.student_user_id == world["p"]["id"],
            )
        )
    assert blocked is not None


async def test_a_join_waiting_for_a_block_is_refused(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    token = _token(await _link(client, world["m"]))
    await _join(client, world["p"], token)
    result = await race(
        monkeypatch,
        holder=_blocking(world["m"], world["p"], hold=True),
        pause_in=(THIS, "_hold"),
        pause="before",
        rival=lambda s: join_student_invite(world["p"]["id"], token, s),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed
    assert getattr(result.rival.error, "status_code", None) == 403
    assert await _joins(world["m"], world["p"]) == 0
