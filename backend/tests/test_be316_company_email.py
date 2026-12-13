# =============================================================================
# VELO Backend -- Tests: BE-316 -- a company admits by its link only a
# person with a confirmed address, and keeps that address
# =============================================================================
#
# telegram_id band: 80420-80459 (the plan's band for BE-316). The cleanup
# runs before and after every test, so the ids below are reused.
#
# A company is a closed school (BE-247). schools/service.py:
#   - join_school_by_token, the fifth step: a NEW person joining a CLOSED
#     school needs an address on the account -> 409 email_required, no row,
#     no journal event, no notification; the address is read under FOR SHARE
#     on the users row;
#   - preview_school_invite: the same answer as a reason, in the same order.
# auth/account.py remove_email: a student of a closed school (any activity)
# keeps the address -> 409 company_requires_email, after no_email and
# last_sign_in_method; changing it for another address is allowed.
#
# Coverage: the states of the gate -- the join and the preview (B1-B16), the
# address of a member (P1-P12), the other ways to a company's student with
# no address (closing a school, an unblock, a demoted master); the preview
# against the join on the same inputs; the race of a removal and a join,
# both start orders.
# =============================================================================

import asyncio
from collections.abc import AsyncGenerator
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import Text, cast, delete, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.core.exceptions import ConflictError, NotFoundError
from app.core.redis import get_redis
from app.modules.auth.account import remove_email
from app.modules.schools.models import (
    School,
    SchoolEvent,
    SchoolInvite,
    SchoolMember,
    SchoolMemberKind,
)
from app.modules.schools.service import join_school_by_token
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, band_email, full_cleanup_range, login_user
from tests.test_be271_email_login import FakeComms, install_fake_comms
from tests.test_school_invites import (
    _block,
    _create_school,
    _invite,
    _join,
    _make_verified_master,
    _member_row,
    _preview,
    _seed_member,
)

_TID_MIN = 80420
_TID_MAX = 80459

_CURATOR = 80420
_ADMIN = 80421
_A = 80430
_B = 80431
_C = 80432

ME = "/api/v1/users/me"
EMAIL_URL = f"{ME}/email"
BLOCK_URL = "/api/v1/masters/me/schools/{school_id}/members/{user_id}/block"
UNBLOCK_URL = "/api/v1/masters/me/schools/{school_id}/blocks/{user_id}"
DEMOTE_URL = "/api/v1/masters/me/schools/{school_id}/members/{user_id}/demote"
LEAVE_URL = "/api/v1/schools/{school_id}/membership"
ADMIN_SCHOOL_URL = "/api/v1/admin/schools/{school_id}"


# ---------------------------------------------------------------------------
# Fixtures and helpers
# ---------------------------------------------------------------------------


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def clean() -> None:
        await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
        await db_session.commit()
        redis = get_redis()
        for pattern in ("email_start*", "email_flow*"):
            keys = [k async for k in redis.scan_iter(match=pattern)]
            if keys:
                await redis.delete(*keys)

    await clean()
    yield
    await clean()


async def _sql(statement: str, **params) -> None:
    async with get_session_factory()() as s:
        await s.execute(text(statement), params)
        await s.commit()


async def _person(
    client: AsyncClient, tid: int, *, email: bool, password: bool = False
) -> dict:
    """A signed-in person (Telegram), with a confirmed address or none."""
    auth = await login_user(client, telegram_id=tid, first_name=f"P{tid}")
    await _sql(
        "UPDATE users SET email = CAST(:e AS varchar), email_verified_at ="
        " CASE WHEN CAST(:e AS varchar) IS NULL THEN NULL ELSE now() END,"
        " password_hash = CAST(:p AS varchar) WHERE id = :id",
        e=band_email(tid) if email else None,
        p="not-a-real-hash" if password else None,
        id=UUID(auth["user"]["id"]),
    )
    return auth


async def _give_email(person: dict, tid: int) -> None:
    await _sql(
        "UPDATE users SET email = :e, email_verified_at = now() WHERE id = :id",
        e=band_email(tid),
        id=UUID(person["user"]["id"]),
    )


async def _set_closed(school_id: str, closed: bool) -> None:
    async with get_session_factory()() as s:
        await s.execute(
            update(School).where(School.id == UUID(school_id)).values(is_closed=closed)
        )
        await s.commit()


async def _world(
    client: AsyncClient, db_session: AsyncSession, *, closed: bool = True
) -> dict:
    """A verified curator (Telegram, no address) and his school with its
    link; closed (a company) unless told otherwise."""
    curator = await _make_verified_master(client, db_session, _CURATOR, "Curator")
    school = await _create_school(client, curator, name=f"Компания {uuid4().hex[:6]}")
    token = await _invite(client, curator, school["id"])
    if closed:
        await _set_closed(school["id"], True)
    return {"curator": curator, "school": school["id"], "token": token}


async def _user_row(person: dict) -> tuple:
    async with get_session_factory()() as s:
        row = (
            await s.execute(
                select(User.email, User.email_verified_at, User.password_hash).where(
                    User.id == UUID(person["user"]["id"])
                )
            )
        ).one()
        return tuple(row)


async def _journal_and_notes(school_id: str, person: dict) -> tuple[int, int]:
    """The school's journal events by this person, and the member_joined
    notifications of this school in the outbox."""
    async with get_session_factory()() as s:
        events = await s.scalar(
            select(func.count())
            .select_from(SchoolEvent)
            .where(
                SchoolEvent.school_id == UUID(school_id),
                SchoolEvent.actor_id == UUID(person["user"]["id"]),
            )
        )
        notes = await s.scalar(
            select(func.count())
            .select_from(OutboxEvent)
            .where(
                cast(OutboxEvent.payload, Text).contains("school.member_joined"),
                cast(OutboxEvent.payload, Text).contains(school_id),
            )
        )
        return events, notes


async def _snapshots(person: dict) -> int:
    async with get_session_factory()() as s:
        return await s.scalar(
            select(func.count())
            .select_from(OutboxEvent)
            .where(
                OutboxEvent.event_type == "user_upserted",
                OutboxEvent.payload["recipient_id"].astext == person["user"]["id"],
            )
        )


async def _remove_email(client: AsyncClient, person: dict):
    return await client.delete(EMAIL_URL, headers=auth_headers(person["session_token"]))


# ---------------------------------------------------------------------------
# The join and the preview
# ---------------------------------------------------------------------------


async def test_b8_a_new_person_without_an_address_is_refused_and_nothing_is_written(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    world = await _world(client, db_session)
    person = await _person(client, _A, email=False)

    preview = (await _preview(client, person, world["token"])).json()
    assert (preview["can_join"], preview["reason"], preview["relation"]) == (
        False,
        "email_required",
        None,
    )
    resp = await _join(client, person, world["token"])
    assert resp.status_code == 409
    assert resp.json()["error"] == "email_required"
    assert await _member_row(db_session, world["school"], person["user"]["id"]) is None
    assert await _journal_and_notes(world["school"], person) == (0, 0)


async def test_b7_a_new_person_with_an_address_joins_the_company(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    world = await _world(client, db_session)
    person = await _person(client, _A, email=True)
    preview = (await _preview(client, person, world["token"])).json()
    assert (preview["can_join"], preview["reason"]) == (True, None)
    resp = await _join(client, person, world["token"])
    assert resp.status_code == 200, resp.text
    assert resp.json()["already_member"] is False
    row = await _member_row(db_session, world["school"], person["user"]["id"])
    assert row is not None and row.kind == SchoolMemberKind.STUDENT.value
    assert await _journal_and_notes(world["school"], person) == (1, 1)


async def test_b6_an_open_school_admits_a_person_without_an_address_as_before(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    world = await _world(client, db_session, closed=False)
    person = await _person(client, _A, email=False)
    preview = (await _preview(client, person, world["token"])).json()
    assert (preview["can_join"], preview["reason"]) == (True, None)
    resp = await _join(client, person, world["token"])
    assert resp.status_code == 200 and resp.json()["already_member"] is False


@pytest.mark.parametrize("case", ["garbage", "revoked", "inactive", "deleted"])
async def test_b1_a_dead_link_is_404_before_the_address_is_asked(
    client: AsyncClient, db_session: AsyncSession, case: str
) -> None:
    world = await _world(client, db_session)
    person = await _person(client, _A, email=False)
    token = world["token"]
    if case == "garbage":
        token = "no-such-token"
    elif case == "revoked":
        await db_session.execute(
            delete(SchoolInvite).where(SchoolInvite.school_id == UUID(world["school"]))
        )
        await db_session.commit()
    elif case == "inactive":
        await _sql(
            "UPDATE master_profiles SET data = jsonb_set(data, '{account,status}',"
            " '\"suspended\"') WHERE user_id = :id",
            id=UUID(world["curator"]["user"]["id"]),
        )
    else:
        await db_session.execute(
            delete(School).where(School.id == UUID(world["school"]))
        )
        await db_session.commit()
    preview = await _preview(client, person, token)
    joined = await _join(client, person, token)
    assert preview.status_code == joined.status_code == 404
    assert joined.json()["error"] == "invite_not_found"


async def test_b5_a_member_without_an_address_stays_already_member(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    """A student who joined while the school was open, and a master of it:
    neither has an address, the school is now closed -- the rule admits new
    people, it does not expel old ones."""
    world = await _world(client, db_session, closed=False)
    student = await _person(client, _A, email=False)
    assert (await _join(client, student, world["token"])).status_code == 200
    master = await _person(client, _B, email=False)
    await _seed_member(
        db_session, world["school"], master["user"]["id"], SchoolMemberKind.MASTER
    )
    await _set_closed(world["school"], True)

    for person, kind in ((student, "student"), (master, "master")):
        preview = (await _preview(client, person, world["token"])).json()
        assert (preview["reason"], preview["relation"]) == ("already_member", kind)
        resp = await _join(client, person, world["token"])
        assert resp.status_code == 200, resp.text
        assert (resp.json()["already_member"], resp.json()["relation"]) == (True, kind)


async def test_b9_the_option_login_email_off_changes_nothing_in_the_rule(
    client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """No branch on the option: with it off nobody can add an address, and
    a company admits nobody new -- the instance's setting, not the code's."""
    monkeypatch.setattr(settings, "option_login_email", False)
    world = await _world(client, db_session)
    person = await _person(client, _A, email=False)
    assert (await _preview(client, person, world["token"])).json()["reason"] == (
        "email_required"
    )
    assert (await _join(client, person, world["token"])).json()["error"] == (
        "email_required"
    )


async def test_b10_two_first_joins_at_once_make_one_row(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    world = await _world(client, db_session)
    person = await _person(client, _A, email=True)
    first, second = await asyncio.gather(
        _join(client, person, world["token"]), _join(client, person, world["token"])
    )
    assert first.status_code == second.status_code == 200
    async with get_session_factory()() as s:
        rows = await s.scalar(
            select(func.count())
            .select_from(SchoolMember)
            .where(
                SchoolMember.school_id == UUID(world["school"]),
                SchoolMember.user_id == UUID(person["user"]["id"]),
            )
        )
    assert rows == 1


async def test_b11_two_joins_without_an_address_at_once_are_both_refused(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    world = await _world(client, db_session)
    person = await _person(client, _A, email=False)
    first, second = await asyncio.gather(
        _join(client, person, world["token"]), _join(client, person, world["token"])
    )
    assert first.status_code == second.status_code == 409
    assert await _member_row(db_session, world["school"], person["user"]["id"]) is None


async def test_b14_the_preview_is_a_hint_the_join_decides_on_the_moment(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    world = await _world(client, db_session)
    person = await _person(client, _A, email=True)
    assert (await _preview(client, person, world["token"])).json()["can_join"] is True
    # The address goes between the card and the button.
    await _sql(
        "UPDATE users SET email = NULL, email_verified_at = NULL WHERE id = :id",
        id=UUID(person["user"]["id"]),
    )
    assert (await _join(client, person, world["token"])).status_code == 409

    # The other way: refused on the card, the school opened, the button lets in.
    assert (await _preview(client, person, world["token"])).json()["reason"] == (
        "email_required"
    )
    await _set_closed(world["school"], False)
    assert (await _join(client, person, world["token"])).status_code == 200


async def test_b16_an_admin_without_an_address_is_refused_like_anyone(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    world = await _world(client, db_session)
    admin = await _person(client, _ADMIN, email=False)
    await _sql(
        "UPDATE users SET role = :r WHERE id = :id",
        r=UserRole.ADMIN.value,
        id=UUID(admin["user"]["id"]),
    )
    assert (await _preview(client, admin, world["token"])).json()["reason"] == (
        "email_required"
    )
    assert (await _join(client, admin, world["token"])).json()["error"] == (
        "email_required"
    )


# ---------------------------------------------------------------------------
# The preview against the join, on the same inputs
# ---------------------------------------------------------------------------

_STATES = [
    # name, school closed, the person's address, how the person stands
    ("own_school", True, False, "curator"),
    ("blocked_by_curator", True, False, "blocked_by_curator"),
    ("blocked_in_school", True, False, "blocked_in_school"),
    ("blocked_in_school_with_address", True, True, "blocked_in_school"),
    ("student_member_no_address", True, False, "student"),
    ("master_member_no_address", True, False, "master"),
    ("new_no_address", True, False, "new"),
    ("new_with_address", True, True, "new"),
    ("open_new_no_address", False, False, "new"),
]


@pytest.mark.parametrize(
    ("name", "closed", "email", "stand"), _STATES, ids=[s[0] for s in _STATES]
)
async def test_the_preview_names_what_the_join_answers(
    client: AsyncClient,
    db_session: AsyncSession,
    name: str,
    closed: bool,
    email: bool,
    stand: str,
) -> None:
    world = await _world(client, db_session, closed=False)
    curator = world["curator"]
    if stand == "curator":
        person = curator
    else:
        person = await _person(client, _A, email=email)
    uid = person["user"]["id"]
    if stand == "blocked_by_curator":
        await _block(db_session, curator["user"]["id"], uid)
    elif stand == "blocked_in_school":
        await _seed_member(db_session, world["school"], uid, SchoolMemberKind.STUDENT)
        resp = await client.post(
            BLOCK_URL.format(school_id=world["school"], user_id=uid),
            headers=auth_headers(curator["session_token"]),
        )
        assert resp.status_code == 204, resp.text
    elif stand in ("student", "master"):
        await _seed_member(db_session, world["school"], uid, SchoolMemberKind(stand))
    await _set_closed(world["school"], closed)

    preview = (await _preview(client, person, world["token"])).json()
    joined = await _join(client, person, world["token"])
    if preview["can_join"]:
        assert joined.status_code == 200 and joined.json()["already_member"] is False
    elif preview["reason"] == "already_member":
        assert joined.status_code == 200 and joined.json()["already_member"] is True
    else:
        assert joined.status_code in (403, 409), joined.text
        assert joined.json()["error"] == preview["reason"]
    expected = {
        "own_school": "own_school",
        "blocked_by_curator": "blocked_by_curator",
        "blocked_in_school": "blocked_in_school",
        "blocked_in_school_with_address": "blocked_in_school",
        "student_member_no_address": "already_member",
        "master_member_no_address": "already_member",
        "new_no_address": "email_required",
        "new_with_address": None,
        "open_new_no_address": None,
    }[name]
    assert preview["reason"] == expected


# ---------------------------------------------------------------------------
# The address of a company's student
# ---------------------------------------------------------------------------


async def test_p1_a_company_student_keeps_the_address(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    world = await _world(client, db_session)
    person = await _person(client, _A, email=True, password=True)
    assert (await _join(client, person, world["token"])).status_code == 200
    before, snapshots = await _user_row(person), await _snapshots(person)

    resp = await _remove_email(client, person)
    assert resp.status_code == 409
    assert resp.json()["error"] == "company_requires_email"
    assert await _user_row(person) == before  # address and password stay
    assert await _snapshots(person) == snapshots


@pytest.mark.parametrize("case", ["inactive_school", "two_companies"])
async def test_p2_p3_any_closed_school_keeps_it(
    client: AsyncClient, db_session: AsyncSession, case: str
) -> None:
    world = await _world(client, db_session)
    person = await _person(client, _A, email=True)
    assert (await _join(client, person, world["token"])).status_code == 200
    if case == "inactive_school":
        await _sql(
            "UPDATE master_profiles SET data = jsonb_set(data, '{account,status}',"
            " '\"suspended\"') WHERE user_id = :id",
            id=UUID(world["curator"]["user"]["id"]),
        )
    else:
        second = await _create_school(client, world["curator"], name="Вторая")
        await _seed_member(
            db_session, second["id"], person["user"]["id"], SchoolMemberKind.STUDENT
        )
        await _set_closed(second["id"], True)
    resp = await _remove_email(client, person)
    assert resp.status_code == 409
    assert resp.json()["error"] == "company_requires_email"


@pytest.mark.parametrize("case", ["open_school_student", "nowhere", "company_master"])
async def test_p4_p5_outside_a_company_or_as_its_master_the_address_goes(
    client: AsyncClient, db_session: AsyncSession, case: str
) -> None:
    world = await _world(client, db_session, closed=case != "open_school_student")
    person = await _person(client, _A, email=True)
    if case == "open_school_student":
        await _seed_member(
            db_session, world["school"], person["user"]["id"], SchoolMemberKind.STUDENT
        )
    elif case == "company_master":
        await _seed_member(
            db_session, world["school"], person["user"]["id"], SchoolMemberKind.MASTER
        )
    resp = await _remove_email(client, person)
    assert resp.status_code == 200, resp.text
    assert resp.json()["email"] is None


async def test_p6_p7_the_older_refusals_come_first(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    """No address -> 404 no_email; no other way in -> last_sign_in_method,
    before the company: such a person could not remove it outside one
    either."""
    world = await _world(client, db_session)
    no_address = await _person(client, _A, email=False)
    await _seed_member(
        db_session, world["school"], no_address["user"]["id"], SchoolMemberKind.STUDENT
    )
    resp = await _remove_email(client, no_address)
    assert (resp.status_code, resp.json()["error"]) == (404, "no_email")

    no_telegram = await _person(client, _B, email=True, password=True)
    await _seed_member(
        db_session, world["school"], no_telegram["user"]["id"], SchoolMemberKind.STUDENT
    )
    await _sql(
        "UPDATE users SET telegram_id = NULL WHERE id = :id",
        id=UUID(no_telegram["user"]["id"]),
    )
    resp = await _remove_email(client, no_telegram)
    assert (resp.status_code, resp.json()["error"]) == (409, "last_sign_in_method")


async def test_p8_p11_leaving_the_company_or_opening_it_frees_the_address(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    world = await _world(client, db_session)
    leaver = await _person(client, _A, email=True)
    stayer = await _person(client, _B, email=True)
    for person in (leaver, stayer):
        assert (await _join(client, person, world["token"])).status_code == 200
        assert (await _remove_email(client, person)).status_code == 409

    left = await client.delete(
        LEAVE_URL.format(school_id=world["school"]),
        headers=auth_headers(leaver["session_token"]),
    )
    assert left.status_code == 204
    assert (await _remove_email(client, leaver)).status_code == 200

    # Opened: no company any more. Closed again: the student stays a
    # student with no address -- the rule is about the link, not a sweep.
    await _set_closed(world["school"], False)
    assert (await _remove_email(client, stayer)).status_code == 200
    await _set_closed(world["school"], True)
    row = await _member_row(db_session, world["school"], stayer["user"]["id"])
    assert row is not None and (await _user_row(stayer))[0] is None


async def test_p9_a_company_student_changes_the_address_for_another(
    client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake: FakeComms = install_fake_comms(monkeypatch)
    world = await _world(client, db_session)
    person = await _person(client, _A, email=True)
    assert (await _join(client, person, world["token"])).status_code == 200
    headers = auth_headers(person["session_token"])
    new = band_email(_A + 1)
    started = await client.post(
        f"{ME}/email/start", json={"address": new}, headers=headers
    )
    assert started.status_code == 202, started.text
    done = await client.post(
        f"{ME}/email/complete",
        json={"attempt": started.json()["attempt"], "code": fake.code_of(new)},
        headers=headers,
    )
    assert done.status_code == 200, done.text
    assert done.json()["email"] == new


async def test_p12_an_admin_who_is_a_company_student_keeps_it_too(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    world = await _world(client, db_session)
    admin = await _person(client, _ADMIN, email=True)
    await _seed_member(
        db_session, world["school"], admin["user"]["id"], SchoolMemberKind.STUDENT
    )
    await _sql(
        "UPDATE users SET role = :r WHERE id = :id",
        r=UserRole.ADMIN.value,
        id=UUID(admin["user"]["id"]),
    )
    resp = await _remove_email(client, admin)
    assert (resp.status_code, resp.json()["error"]) == (409, "company_requires_email")


# ---------------------------------------------------------------------------
# The other ways to a company's student with no address
# ---------------------------------------------------------------------------


async def test_closing_a_school_does_not_touch_its_students_without_an_address(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    world = await _world(client, db_session, closed=False)
    admin = await _person(client, _ADMIN, email=False)
    await _sql(
        "UPDATE users SET role = :r WHERE id = :id",
        r=UserRole.ADMIN.value,
        id=UUID(admin["user"]["id"]),
    )
    student = await _person(client, _A, email=False)
    assert (await _join(client, student, world["token"])).status_code == 200
    resp = await client.patch(
        ADMIN_SCHOOL_URL.format(school_id=world["school"]),
        json={"is_closed": True},
        headers=auth_headers(admin["session_token"]),
    )
    assert resp.status_code == 200, resp.text
    row = await _member_row(db_session, world["school"], student["user"]["id"])
    assert row is not None and row.kind == SchoolMemberKind.STUDENT.value


async def test_an_unblock_brings_back_a_student_who_dropped_the_address_while_blocked(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    world = await _world(client, db_session)
    curator = world["curator"]
    person = await _person(client, _A, email=True)
    uid = person["user"]["id"]
    assert (await _join(client, person, world["token"])).status_code == 200
    blocked = await client.post(
        BLOCK_URL.format(school_id=world["school"], user_id=uid),
        headers=auth_headers(curator["session_token"]),
    )
    assert blocked.status_code == 204
    # Blocked is not a member: the address may go.
    assert (await _remove_email(client, person)).status_code == 200
    unblocked = await client.delete(
        UNBLOCK_URL.format(school_id=world["school"], user_id=uid),
        headers=auth_headers(curator["session_token"]),
    )
    assert unblocked.status_code == 204, unblocked.text
    row = await _member_row(db_session, world["school"], uid)
    assert row is not None and row.kind == SchoolMemberKind.STUDENT.value
    assert (await _user_row(person))[0] is None


async def test_a_master_without_an_address_is_demoted_and_the_rule_follows_the_address(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    """The curator's decision about somebody already in the school passes
    without an address; the address rule applies to him once he has one."""
    world = await _world(client, db_session)
    master = await _make_verified_master(client, db_session, _C, "Master")
    uid = master["user"]["id"]
    await _seed_member(db_session, world["school"], uid, SchoolMemberKind.MASTER)
    resp = await client.post(
        DEMOTE_URL.format(school_id=world["school"], user_id=uid),
        headers=auth_headers(world["curator"]["session_token"]),
    )
    assert resp.status_code in (200, 204), resp.text
    row = await _member_row(db_session, world["school"], uid)
    assert row.kind == SchoolMemberKind.STUDENT.value

    assert (await _remove_email(client, master)).json()["error"] == "no_email"
    await _give_email(master, _C)
    resp = await _remove_email(client, master)
    assert (resp.status_code, resp.json()["error"]) == (409, "company_requires_email")


# ---------------------------------------------------------------------------
# The race of a removal and a join (LOCK ORDER, schools/service.py)
# ---------------------------------------------------------------------------


async def _waits(task: asyncio.Task) -> bool:
    """Whether the task is still waiting a moment after it started."""
    await asyncio.sleep(0.5)
    return not task.done()


async def test_b12_p10_a_join_first_then_the_removal_finds_the_member(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    world = await _world(client, db_session)
    person = await _person(client, _A, email=True)
    uid = UUID(person["user"]["id"])
    factory = get_session_factory()

    async with factory() as first, factory() as second:
        actor = await first.get(User, uid)
        await join_school_by_token(world["token"], uid, first, actor=actor)
        removal = asyncio.create_task(remove_email(second, await second.get(User, uid)))
        assert await _waits(removal), "the removal did not wait for the join"
        await first.commit()
        with pytest.raises(ConflictError) as refused:
            await removal
        assert refused.value.code == "company_requires_email"
        await second.rollback()

    assert (await _user_row(person))[0] is not None
    assert await _member_row(db_session, world["school"], str(uid)) is not None


async def test_b12_p10_a_removal_first_then_the_join_finds_no_address(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    world = await _world(client, db_session)
    person = await _person(client, _A, email=True)
    uid = UUID(person["user"]["id"])
    factory = get_session_factory()

    async with factory() as first, factory() as second:
        await remove_email(first, await first.get(User, uid))
        actor = await second.get(User, uid)
        join = asyncio.create_task(
            join_school_by_token(world["token"], uid, second, actor=actor)
        )
        assert await _waits(join), "the join did not wait for the removal"
        await first.commit()
        with pytest.raises(ConflictError) as refused:
            await join
        assert refused.value.code == "email_required"
        await second.rollback()

    assert (await _user_row(person))[0] is None
    assert await _member_row(db_session, world["school"], str(uid)) is None


async def test_b15_a_join_that_waits_on_a_deleted_school_is_404(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    """The lost race on a school deleted under the join (BE-95), through
    the new step: the address is there, the member row's FK finds no
    school."""
    world = await _world(client, db_session)
    person = await _person(client, _A, email=True)
    uid = UUID(person["user"]["id"])
    factory = get_session_factory()

    async with factory() as first, factory() as second:
        await first.execute(delete(School).where(School.id == UUID(world["school"])))
        actor = await second.get(User, uid)
        join = asyncio.create_task(
            join_school_by_token(world["token"], uid, second, actor=actor)
        )
        assert await _waits(join)
        await first.commit()
        with pytest.raises(NotFoundError) as refused:
            await join
        assert refused.value.code == "invite_not_found"
        await second.rollback()
