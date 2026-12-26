# =============================================================================
# VELO Backend -- Tests: a closed school isolates its students (BE-247)
# =============================================================================
#
# practices/audience_service.py closed_school_clause, one more condition of
# the one visibility mechanism: a student of a closed, active school sees and
# books his closed school's practices only -- through every door (the feed,
# a school's practices, the card by link, booking, the waitlist, the price
# preview, the master's public count). Not isolated: a master-member, an
# admin, the student of a frozen closed school, everyone with the schools
# option off, everyone while all schools are open (VELO, as it always was).
# A booking already held stays readable (policy B). The admin closes or
# opens a school by PATCH /admin/schools/{id}, told how many confirmed
# future bookings the students hold outside.
# =============================================================================
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditLog
from app.core.config import settings
from app.core.database import get_session_factory
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.masters.models import MasterProfile
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.schools.models import School, SchoolMember, SchoolMemberKind
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, login_user

BAND_MIN, BAND_MAX = 88960, 88999

PRACTICES = "/api/v1/practices"
BOOKINGS = "/api/v1/bookings"
ADMIN_SCHOOLS = "/api/v1/admin/schools"


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()


async def _person(client: AsyncClient, n: int, role: UserRole | None = None) -> dict:
    auth = await login_user(client, telegram_id=BAND_MIN + n, first_name="P")
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        user = await s.get(User, uid)
        if role is not None:
            user.role = role.value
        if role == UserRole.MASTER:
            s.add(
                MasterProfile(
                    user_id=uid,
                    data={
                        "account": {"status": "verified", "can_create_schools": True},
                        "profile": {"display_name": "Test Master", "bio": "m"},
                    },
                )
            )
        await s.commit()
    return {"auth": auth, "id": uid, "h": auth_headers(auth["session_token"])}


async def _school(curator: dict, *, closed: bool) -> UUID:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=curator["id"], name=f"S{uuid4().hex[:6]}", is_closed=closed
        )
        s.add(school)
        await s.commit()
        return school.id


async def _member(school_id: UUID, person: dict, kind: SchoolMemberKind) -> None:
    async with get_session_factory()() as s:
        s.add(SchoolMember(school_id=school_id, user_id=person["id"], kind=kind.value))
        await s.commit()


async def _practice(master: dict, school_id: UUID | None = None) -> UUID:
    async with get_session_factory()() as s:
        practice = Practice(
            master_id=master["id"],
            practice_type="live",
            status=PracticeStatus.SCHEDULED.value,
            title="T",
            scheduled_at=datetime.now(UTC) + timedelta(days=3),
            duration_minutes=60,
            timezone="UTC",
            is_free=True,
            price_cents=0,
            audience_kind="public",
            school_id=school_id,
            data={},
        )
        s.add(practice)
        await s.commit()
        return practice.id


async def _feed(client: AsyncClient, viewer: dict) -> set[UUID]:
    resp = await client.get(PRACTICES, params={"limit": 100}, headers=viewer["h"])
    assert resp.status_code == 200, resp.text
    return {UUID(p["id"]) for p in resp.json()["items"]}


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    """A curator-master of a closed school C and of an open school O, a
    master outside any school, and a practice in each place."""
    master = await _person(client, 1, UserRole.MASTER)
    outsider = await _person(client, 2, UserRole.MASTER)
    closed = await _school(master, closed=True)
    open_ = await _school(master, closed=False)
    await _member(closed, master, SchoolMemberKind.MASTER)
    await _member(open_, master, SchoolMemberKind.MASTER)
    return {
        "master": master,
        "outsider": outsider,
        "closed": closed,
        "open": open_,
        "p_closed": await _practice(master, closed),
        "p_open": await _practice(master, open_),
        "p_outside": await _practice(outsider),
    }


# ---------------------------------------------------------------------------
# The feed and the doors
# ---------------------------------------------------------------------------


async def test_a_closed_schools_student_sees_his_school_only(
    client: AsyncClient,
    world: dict,
) -> None:
    student = await _person(client, 10)
    await _member(world["closed"], student, SchoolMemberKind.STUDENT)
    await _member(world["open"], student, SchoolMemberKind.STUDENT)
    feed = await _feed(client, student)
    assert world["p_closed"] in feed
    # The open school he is also in, and everything outside: hidden.
    assert world["p_open"] not in feed and world["p_outside"] not in feed


async def test_every_door_refuses_a_practice_outside(
    client: AsyncClient,
    world: dict,
) -> None:
    student = await _person(client, 11)
    await _member(world["closed"], student, SchoolMemberKind.STUDENT)
    outside = world["p_outside"]
    # The card by its link -- 404, as any practice he cannot see.
    assert (
        await client.get(f"{PRACTICES}/{outside}", headers=student["h"])
    ).status_code == 404
    # Booking -- refused with its own code.
    resp = await client.post(
        BOOKINGS, json={"practice_id": str(outside)}, headers=student["h"]
    )
    assert resp.status_code == 403 and resp.json()["error"] == "school_closed", (
        resp.text
    )
    # The waitlist -- the same gate.
    resp = await client.post(f"{PRACTICES}/{outside}/waitlist", headers=student["h"])
    assert resp.status_code == 403 and resp.json()["error"] == "school_closed", (
        resp.text
    )
    # The price preview -- 404 like the card (it read any practice before).
    resp = await client.post(
        f"{PRACTICES}/{outside}/preview-purchase", headers=student["h"]
    )
    assert resp.status_code == 404, resp.text
    # Another school's practices list.
    resp = await client.get(
        f"/api/v1/schools/{world['open']}/practices", headers=student["h"]
    )
    assert resp.status_code in (200, 404)
    if resp.status_code == 200:
        assert all(UUID(p["id"]) != world["p_open"] for p in resp.json()["items"])
    # His own school's practice: the card, the price and the booking pass.
    own = world["p_closed"]
    assert (
        await client.get(f"{PRACTICES}/{own}", headers=student["h"])
    ).status_code == 200
    assert (
        await client.post(f"{PRACTICES}/{own}/preview-purchase", headers=student["h"])
    ).status_code == 200
    resp = await client.post(
        BOOKINGS, json={"practice_id": str(own)}, headers=student["h"]
    )
    assert resp.status_code == 201, resp.text


async def test_the_masters_public_count_counts_what_he_may_see(
    client: AsyncClient,
    world: dict,
) -> None:
    student = await _person(client, 12)
    await _member(world["closed"], student, SchoolMemberKind.STUDENT)
    stranger = await _person(client, 13)
    url = f"/api/v1/masters/{world['outsider']['id']}"
    assert (await client.get(url, headers=student["h"])).json()["practices_count"] == 0
    assert (await client.get(url, headers=stranger["h"])).json()["practices_count"] == 1


# ---------------------------------------------------------------------------
# Who is not isolated
# ---------------------------------------------------------------------------


async def test_nobody_is_isolated_while_every_school_is_open(
    client: AsyncClient,
    world: dict,
) -> None:
    async with get_session_factory()() as s:
        school = await s.get(School, world["closed"])
        school.is_closed = False
        await s.commit()
    student = await _person(client, 14)
    await _member(world["closed"], student, SchoolMemberKind.STUDENT)
    assert {world["p_closed"], world["p_open"], world["p_outside"]} <= await _feed(
        client, student
    )


async def test_a_master_member_an_admin_and_a_stranger_see_everything(
    client: AsyncClient,
    world: dict,
) -> None:
    admin = await _person(client, 15, UserRole.ADMIN)
    await _member(world["closed"], admin, SchoolMemberKind.STUDENT)
    stranger = await _person(client, 16)
    everything = {world["p_closed"], world["p_open"], world["p_outside"]}
    # The master-member of the closed school (his own and the others').
    assert {world["p_outside"]} <= await _feed(client, world["master"])
    assert everything <= await _feed(client, admin)
    assert everything - {world["p_closed"]} <= await _feed(client, stranger)


async def test_a_frozen_closed_school_does_not_hold_its_students(
    client: AsyncClient,
    world: dict,
) -> None:
    student = await _person(client, 17)
    await _member(world["closed"], student, SchoolMemberKind.STUDENT)
    async with get_session_factory()() as s:
        profile = await s.get(MasterProfile, world["master"]["id"])
        profile.data = {**profile.data, "account": {"status": "suspended"}}
        await s.commit()
    assert world["p_outside"] in await _feed(client, student)


async def test_the_schools_option_off_isolates_nobody(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    student = await _person(client, 18)
    await _member(world["closed"], student, SchoolMemberKind.STUDENT)
    monkeypatch.setattr(settings, "option_schools", False)
    assert world["p_outside"] in await _feed(client, student)


async def test_leaving_the_closed_school_lifts_the_isolation(
    client: AsyncClient,
    world: dict,
) -> None:
    student = await _person(client, 19)
    await _member(world["closed"], student, SchoolMemberKind.STUDENT)
    assert world["p_outside"] not in await _feed(client, student)
    async with get_session_factory()() as s:
        await s.execute(
            delete(SchoolMember).where(SchoolMember.user_id == student["id"])
        )
        await s.commit()
    assert world["p_outside"] in await _feed(client, student)


async def test_a_student_of_two_closed_schools_sees_both(
    client: AsyncClient,
    world: dict,
) -> None:
    second = await _school(world["master"], closed=True)
    await _member(second, world["master"], SchoolMemberKind.MASTER)
    p_second = await _practice(world["master"], second)
    student = await _person(client, 20)
    await _member(world["closed"], student, SchoolMemberKind.STUDENT)
    await _member(second, student, SchoolMemberKind.STUDENT)
    feed = await _feed(client, student)
    assert {world["p_closed"], p_second} <= feed
    assert world["p_outside"] not in feed


async def test_a_booking_already_held_outside_stays_readable(
    client: AsyncClient,
    world: dict,
) -> None:
    """Policy B: closing strips nobody of a practice already booked."""
    student = await _person(client, 21)
    resp = await client.post(
        BOOKINGS, json={"practice_id": str(world["p_outside"])}, headers=student["h"]
    )
    assert resp.status_code == 201, resp.text
    await _member(world["closed"], student, SchoolMemberKind.STUDENT)
    assert (
        await client.get(f"{PRACTICES}/{world['p_outside']}", headers=student["h"])
    ).status_code == 200


# ---------------------------------------------------------------------------
# The admin's switch
# ---------------------------------------------------------------------------


async def test_the_admin_closes_a_school_and_is_told_what_stays_outside(
    client: AsyncClient,
    world: dict,
) -> None:
    admin = await _person(client, 22, UserRole.ADMIN)
    student = await _person(client, 23)
    await _member(world["open"], student, SchoolMemberKind.STUDENT)
    resp = await client.post(
        BOOKINGS, json={"practice_id": str(world["p_outside"])}, headers=student["h"]
    )
    assert resp.status_code == 201, resp.text

    resp = await client.patch(
        f"{ADMIN_SCHOOLS}/{world['open']}", json={"is_closed": True}, headers=admin["h"]
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["school"]["is_closed"] is True and body["bookings_outside"] == 1
    # The booking stays; a new one outside is refused.
    async with get_session_factory()() as s:
        status = (
            await s.execute(
                select(Booking.status).where(Booking.user_id == student["id"])
            )
        ).scalar_one()
        assert status == BookingStatus.CONFIRMED.value
        audit = (
            await s.execute(
                select(AuditLog).where(
                    AuditLog.event == "school_closed_set",
                    AuditLog.target_id == world["open"],
                )
            )
        ).scalar_one()
        assert audit.data["bookings_outside"] == 1
    late = await _practice(world["outsider"])
    resp = await client.post(
        BOOKINGS, json={"practice_id": str(late)}, headers=student["h"]
    )
    assert resp.status_code == 403 and resp.json()["error"] == "school_closed"

    # Opening: nothing outside to count, the isolation is gone.
    resp = await client.patch(
        f"{ADMIN_SCHOOLS}/{world['open']}",
        json={"is_closed": False},
        headers=admin["h"],
    )
    assert (
        resp.json()["bookings_outside"] == 0
        and resp.json()["school"]["is_closed"] is False
    )
    assert late in await _feed(client, student)


async def test_only_an_admin_closes_and_an_unknown_school_is_404(
    client: AsyncClient,
    world: dict,
) -> None:
    admin = await _person(client, 24, UserRole.ADMIN)
    url = f"{ADMIN_SCHOOLS}/{world['open']}"
    resp = await client.patch(
        url, json={"is_closed": True}, headers=world["master"]["h"]
    )
    assert resp.status_code == 403
    resp = await client.patch(
        f"{ADMIN_SCHOOLS}/{uuid4()}", json={"is_closed": True}, headers=admin["h"]
    )
    assert resp.status_code == 404
    listing = await client.get(ADMIN_SCHOOLS, params={"limit": 100}, headers=admin["h"])
    flags = {UUID(i["id"]): i["is_closed"] for i in listing.json()["items"]}
    assert flags[world["closed"]] is True and flags[world["open"]] is False
