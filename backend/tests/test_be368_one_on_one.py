# =============================================================================
# VELO -- BE-368: the format «Личная» (one_on_one) -- one practice for one
# person, a secret one, reached by its addressee or by a one-time link
# =============================================================================
# telegram_id band: 80820-80859 (the plan's band for BE-368).
#
# Owner's rulings 49, 54, 56, 57 (15.12) and the BE-368 gate. What is held:
#   - the format: the audience 'addressee', one seat, no series; path 1 --
#     the addressee from «Мои ученики», told at the publication; the
#     refusals of an addressee; an edit of the addressee and of the format;
#   - the secret: for everyone but the master, the addressee, the holder of
#     its link before the decision, the curator of its school (and an admin
#     in his console) the practice does not exist -- the same 404, place by
#     place (the report's table names them);
#   - paths 2/3: the one-time link -- issued, spent by the first signed-in
#     opener, never by the anonymous page; the request, the hold of its
#     money, the master's decision only; every end of a request (accept,
#     decline, expiry, cancellation, a block) and its money -- the journal
#     equal to the cache, the hold back whole;
#   - the races: two openings, accept vs decline, accept vs cancel, a
#     request vs a block, the expiry vs an accept, an accept vs a block --
#     no deadlock (tests/school_race_harness.py).
# Every assertion reads the rows in a fresh session or the route's answer.
# =============================================================================

import hashlib
from collections.abc import AsyncGenerator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.bookings.service as bookings_module
import app.modules.practices.one_on_one_service as one_on_one_module
from app.core.app_links import PERSONAL_INVITE, parse_invite
from app.core.comms import IDEMPOTENCY_HEADER
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.service import auto_start_practice
from app.modules.masters.groups_models import MasterStudentJoin
from app.modules.masters.groups_service import block_student
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import CompanyLedger, CompanyLedgerType, UserLedger
from app.modules.payments.service import record_user_ledger
from app.modules.practices.cancel_service import cancel_practice
from app.modules.practices.listing_service import list_public_practices
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.practices.one_on_one_models import (
    OneOnOneLink,
    OneOnOneRequest,
    OneOnOneRequestStatus,
)
from app.modules.schools import service as school_service
from app.modules.schools.models import School, SchoolMember, SchoolMemberKind
from app.modules.stream.links import encode_practice_code
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, fresh_execute, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 80820, 80859

PRACTICES = "/api/v1/practices"
OPEN_URL = "/api/v1/one-on-one/open"
_BOT_URL = "https://t.me/be368_bot"
PRICE = 1500
# Next year's, whenever the suite runs: a practice still to come (BE-447).
_SLOT = datetime(datetime.now(UTC).year + 1, 6, 7, 10, 0, tzinfo=UTC)

ASSIGNED = "practice.one_on_one_assigned"
REQUESTED = "practice.one_on_one_requested"
DECLINED = "practice.one_on_one_declined"
EXPIRED = "practice.one_on_one_expired"

# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


@pytest.fixture(autouse=True)
def _bot(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "telegram_bot_url", _BOT_URL)


async def _person(
    client: AsyncClient,
    n: int,
    name: str,
    *,
    role: UserRole = UserRole.USER,
    master: bool = False,
    cents: int = 0,
) -> dict:
    """A signed-in person; a verified master (method yoga) when `master`;
    `cents` in the wallet, written through the journal."""
    auth = await login_user(client, telegram_id=BAND_MIN + n, first_name=name)
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        (await s.get(User, uid)).role = UserRole.MASTER.value if master else role.value
        if master:
            s.add(
                MasterProfile(
                    user_id=uid,
                    data={
                        "account": {"status": "verified"},
                        "profile": {
                            "display_name": f"{name} Profile",
                            "bio": "m", "methods": ["yoga"],
                        },
                    },
                )
            )
        if cents:
            await record_user_ledger(
                user_id=uid,
                amount_cents=cents,
                reason="topup:be368",
                session=s,
            )
        await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"]), "name": name}


@dataclass
class _W:
    master: dict
    student: dict
    holder: dict
    outsider: dict
    curator: dict
    school_master: dict
    school_student: dict
    admin: dict
    poor: dict
    other_student: dict
    school: UUID


@pytest.fixture
async def w(client: AsyncClient) -> _W:
    """The master and his student (on «Мои ученики» by his link, BE-370),
    the holder of a link with money, an outsider, a school -- its curator,
    another master and a student of it, the master a member -- an admin, a
    person without money, a second student of the master."""
    world = {
        "master": await _person(client, 0, "Maria", master=True),
        "student": await _person(client, 1, "Sasha"),
        "holder": await _person(client, 2, "Hanna", cents=10 * PRICE),
        "outsider": await _person(client, 3, "Oleg", cents=10 * PRICE),
        "curator": await _person(client, 4, "Kira", master=True),
        "school_master": await _person(client, 5, "Mark", master=True),
        "school_student": await _person(client, 6, "Sofia", cents=10 * PRICE),
        "admin": await _person(client, 7, "Alla", role=UserRole.ADMIN),
        "poor": await _person(client, 8, "Pavlo"),
        "other_student": await _person(client, 9, "Taras", cents=10 * PRICE),
    }
    async with get_session_factory()() as s:
        school = School(curator_user_id=world["curator"]["id"], name="School 368")
        s.add(school)
        await s.flush()
        for who, kind in (
            ("master", SchoolMemberKind.MASTER),
            ("school_master", SchoolMemberKind.MASTER),
            ("school_student", SchoolMemberKind.STUDENT),
        ):
            s.add(
                SchoolMember(
                    school_id=school.id,
                    user_id=world[who]["id"],
                    kind=kind.value,
                )
            )
        for who in ("student", "other_student", "school_student"):
            s.add(
                MasterStudentJoin(
                    master_id=world["master"]["id"],
                    student_user_id=world[who]["id"],
                )
            )
        await s.commit()
        return _W(**world, school=school.id)


def _body(**over) -> dict:
    base: dict = {
        "practice_type": "one_on_one",
        "direction": "yoga",
        "difficulty": "beginner",
        "title": "Just us",
        "description": "x",
        "scheduled_at": _SLOT.isoformat(),
        "duration_minutes": 60,
        "timezone": "UTC",
        "is_free": False,
        "price_cents": PRICE,
    }
    base.update(over)
    return {
        k: (str(v) if isinstance(v, UUID) else v)
        for k, v in base.items()
        if v is not ...
    }


async def _create(client: AsyncClient, who: dict, **over):
    return await client.post(PRACTICES, json=_body(**over), headers=who["h"])


async def _publish(client: AsyncClient, who: dict, pid: str) -> dict:
    resp = await client.patch(
        f"{PRACTICES}/{pid}",
        json={"status": "scheduled"},
        headers=who["h"],
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _published(client: AsyncClient, w: _W, **over) -> str:
    resp = await _create(client, w.master, **over)
    assert resp.status_code == 201, resp.text
    pid = resp.json()["id"]
    await _publish(client, w.master, pid)
    return pid


async def _link(client: AsyncClient, who: dict, pid: str) -> str:
    resp = await client.post(f"{PRACTICES}/{pid}/one-on-one/link", headers=who["h"])
    assert resp.status_code == 201, resp.text
    kind, token = parse_invite(resp.json()["url"].rsplit("/", 1)[1])
    assert kind == PERSONAL_INVITE
    return token


async def _open(client: AsyncClient, who: dict, token: str):
    return await client.post(OPEN_URL, json={"token": token}, headers=who["h"])


async def _ask(client: AsyncClient, who: dict, pid: str):
    return await client.post(
        f"{PRACTICES}/{pid}/one-on-one/request",
        headers=who["h"],
    )


async def _requested(client: AsyncClient, w: _W, pid: str, who: dict | None = None):
    """The link issued, opened and the request sent by `who` (the holder)."""
    who = who or w.holder
    token = await _link(client, w.master, pid)
    assert (await _open(client, who, token)).status_code == 200
    resp = await _ask(client, who, pid)
    assert resp.status_code == 201, resp.text
    return resp.json()


async def _decide(client: AsyncClient, who: dict, request_id: str, verb: str):
    return await client.post(
        f"/api/v1/one-on-one/requests/{request_id}/{verb}",
        headers=who["h"],
    )


def _refused(resp, status: int, code: str) -> None:
    assert resp.status_code == status, resp.text
    assert resp.json()["error"] == code, resp.text


async def _row(pid: str) -> Practice:
    return (
        await fresh_execute(select(Practice).where(Practice.id == UUID(pid)))
    ).scalar_one()


async def _request_row(request_id: str) -> OneOnOneRequest:
    return (
        await fresh_execute(
            select(OneOnOneRequest).where(OneOnOneRequest.id == UUID(request_id))
        )
    ).scalar_one()


async def _links(pid: str) -> list[OneOnOneLink]:
    return list(
        (
            await fresh_execute(
                select(OneOnOneLink)
                .where(OneOnOneLink.practice_id == UUID(pid))
                .order_by(OneOnOneLink.created_at)
            )
        ).scalars()
    )


async def _balance(person: dict) -> int:
    """The wallet's cache -- asserted equal to its journal every time."""
    cache = (
        await fresh_execute(select(User.balance_cents).where(User.id == person["id"]))
    ).scalar_one()
    journal = (
        await fresh_execute(
            select(func.coalesce(func.sum(UserLedger.amount_cents), 0)).where(
                UserLedger.user_id == person["id"]
            )
        )
    ).scalar_one()
    assert cache == journal
    return cache


async def _held(request_id: str) -> int:
    """What company_ledger holds for the request (REQUEST_HOLD rows)."""
    return (
        await fresh_execute(
            select(func.coalesce(func.sum(CompanyLedger.amount_cents), 0)).where(
                CompanyLedger.reference_id == UUID(request_id),
                CompanyLedger.type == CompanyLedgerType.REQUEST_HOLD.value,
            )
        )
    ).scalar_one()


async def _notices(person: dict, type_: str) -> list[OutboxEvent]:
    return list(
        (
            await fresh_execute(
                select(OutboxEvent)
                .where(
                    OutboxEvent.event_type != "reminder_cancel",
                    OutboxEvent.payload["type"].astext == type_,
                    OutboxEvent.payload["target_value"].astext == str(person["id"]),
                )
                .order_by(OutboxEvent.id)
            )
        ).scalars()
    )


async def _cancels() -> list[OutboxEvent]:
    return list(
        (
            await fresh_execute(
                select(OutboxEvent)
                .where(OutboxEvent.event_type == "reminder_cancel")
                .order_by(OutboxEvent.id)
            )
        ).scalars()
    )


async def _live_bookings(pid: str) -> list[Booking]:
    return list(
        (
            await fresh_execute(
                select(Booking).where(
                    Booking.practice_id == UUID(pid),
                    Booking.status.in_(
                        [BookingStatus.PENDING.value, BookingStatus.CONFIRMED.value]
                    ),
                )
            )
        ).scalars()
    )


async def _linked(w: _W, person: dict) -> None:
    """A tie of the person to the master (his link, BE-370): a block is
    only of a person linked to the master (BE-46) -- a request alone is
    not such a tie (the report's observations)."""
    async with get_session_factory()() as s:
        s.add(MasterStudentJoin(master_id=w.master["id"], student_user_id=person["id"]))
        await s.commit()


async def _start(pid: str) -> None:
    """The practice's start has passed (the lifecycle worker not yet run)."""
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice)
            .where(Practice.id == UUID(pid))
            .values(scheduled_at=datetime.now(UTC) - timedelta(minutes=1))
        )
        await s.commit()


# ---------------------------------------------------------------------------
# The format and path 1: the addressee
# ---------------------------------------------------------------------------


async def test_path_one_names_a_student_who_is_told_at_the_publication(
    client: AsyncClient,
    w: _W,
) -> None:
    resp = await _create(client, w.master, addressee_user_id=w.student["id"])
    assert resp.status_code == 201, resp.text
    data = resp.json()
    assert (data["audience_kind"], data["max_participants"]) == ("addressee", 1)
    assert data["addressee_user_id"] == str(w.student["id"])
    # A draft tells nobody.
    assert await _notices(w.student, ASSIGNED) == []

    await _publish(client, w.master, data["id"])
    [notice] = await _notices(w.student, ASSIGNED)
    action = notice.payload["action_data"]
    assert action["action"] == "open_practice"
    assert action["params"] == {"practice_id": data["id"]}
    assert (action["master_name"], action["practice_title"]) == (
        "Maria Profile", "Just us",
    )
    assert action["scheduled_at"]
    # The master sees whom it is for; the addressee reads it as his.
    master_view = (
        await client.get(f"{PRACTICES}/{data['id']}", headers=w.master["h"])
    ).json()
    assert master_view["addressee_name"] == "Sasha"
    # No public link of a «Личная», the owner's answer included.
    assert master_view["public_link"] is None
    own = (await client.get(f"{PRACTICES}/{data['id']}", headers=w.student["h"])).json()
    assert own["addressee_name"] is None
    booked = await client.post(
        "/api/v1/bookings",
        json={"practice_id": data["id"]},
        headers=w.student["h"],
    )
    # He pays as for any practice: Sasha has no money -- the purchase's own
    # answer, not one of the format.
    _refused(booked, 400, "insufficient_balance")


@pytest.mark.parametrize("who", ["outsider", "nobody", "master"])
async def test_the_addressee_must_be_one_of_my_students(
    client: AsyncClient,
    w: _W,
    who: str,
) -> None:
    target = {
        "outsider": w.outsider["id"],
        "nobody": uuid4(),
        "master": w.master["id"],
    }[who]
    resp = await _create(client, w.master, addressee_user_id=target)
    code = "addressee_is_master" if who == "master" else "addressee_not_student"
    _refused(resp, 400, code)
    assert (
        await fresh_execute(
            select(func.count(Practice.id)).where(Practice.master_id == w.master["id"])
        )
    ).scalar_one() == 0


async def test_a_student_blocked_by_the_master_is_unavailable(
    client: AsyncClient,
    w: _W,
) -> None:
    """On the list by an attended practice, then blocked: still a student
    of «Мои ученики», kept out of the master's practices -- refused."""
    past = await _published(
        client,
        w,
        practice_type="live",
        max_participants=5,
        title="Past",
    )
    async with get_session_factory()() as s:
        s.add(
            Booking(
                practice_id=UUID(past),
                user_id=w.outsider["id"],
                status=BookingStatus.ATTENDED.value,
            )
        )
        await s.commit()
    async with get_session_factory()() as s:
        await block_student(w.master["id"], w.outsider["id"], s)
        await s.commit()
    resp = await _create(client, w.master, addressee_user_id=w.outsider["id"])
    _refused(resp, 400, "addressee_unavailable")


@pytest.mark.parametrize(
    "over",
    [{"audience_kind": "public"}, {"max_participants": 2}, {"series": True}],
    ids=["audience", "capacity", "series"],
)
async def test_the_format_refuses_an_audience_a_capacity_a_series(
    client: AsyncClient, w: _W, over: dict
) -> None:
    """A series: a session added to a series root of the master (a
    recurrence is refused for any type but 'series' already)."""
    if over.pop("series", False):
        root = await _published(
            client, w, practice_type="series", max_participants=5, title="Course"
        )
        over = {
            "parent_practice_id": root,
            "title": "Course",
            "scheduled_at": (_SLOT + timedelta(days=7)).isoformat(),
        }
    assert (await _create(client, w.master, **over)).status_code == 422


async def test_another_format_refuses_an_addressee_and_its_audience(
    client: AsyncClient,
    w: _W,
) -> None:
    for over in (
        {"practice_type": "live", "addressee_user_id": w.student["id"]},
        {"practice_type": "live", "audience_kind": "addressee"},
    ):
        assert (await _create(client, w.master, **over)).status_code == 422


# ---------------------------------------------------------------------------
# The secret: nobody else finds it
# ---------------------------------------------------------------------------


async def _probes(client: AsyncClient, who: dict, pid: str) -> dict[str, int]:
    """Every door a person may try with the practice's id, and its status."""
    h = who["h"]
    out = {
        "detail": (await client.get(f"{PRACTICES}/{pid}", headers=h)).status_code,
        "booking": (
            await client.post("/api/v1/bookings", json={"practice_id": pid}, headers=h)
        ).status_code,
        "waitlist": (
            await client.post(f"{PRACTICES}/{pid}/waitlist", headers=h)
        ).status_code,
        "resolve": (
            await client.get(f"{PRACTICES}/{pid}/entry", headers=h)
        ).status_code,
        "report": (
            await client.post(
                "/api/v1/reports",
                json={"target_type": "practice", "target_id": pid, "reason": "x"},
                headers=h,
            )
        ).status_code,
        "diary": (
            await client.post(
                "/api/v1/diary",
                json={"content": "x", "practice_id": pid},
                headers=h,
            )
        ).status_code,
        "request": (await _ask(client, who, pid)).status_code,
        "requests": (
            await client.get(f"{PRACTICES}/{pid}/one-on-one/requests", headers=h)
        ).status_code,
        "link": (
            await client.post(f"{PRACTICES}/{pid}/one-on-one/link", headers=h)
        ).status_code,
    }
    feed = (await client.get(PRACTICES, headers=h)).json()["items"]
    out["feed"] = 200 if any(p["id"] == pid for p in feed) else 404
    return out


async def test_for_an_outsider_it_does_not_exist_anywhere(
    client: AsyncClient,
    w: _W,
) -> None:
    pid = await _published(client, w, addressee_user_id=w.student["id"])
    ghost = str(uuid4())
    probes = await _probes(client, w.outsider, pid)
    assert set(probes.values()) == {404}, probes
    # The same answers as for an id naming nothing -- no oracle (the feed
    # aside: a ghost has no row to miss).
    ghost_probes = await _probes(client, w.outsider, ghost)
    ghost_probes.pop("feed")
    assert ghost_probes == {k: v for k, v in probes.items() if k != "feed"}


async def test_another_master_of_the_school_does_not_find_it(
    client: AsyncClient,
    w: _W,
) -> None:
    pid = await _published(
        client,
        w,
        school_id=w.school,
        addressee_user_id=w.school_student["id"],
    )
    probes = await _probes(client, w.school_master, pid)
    assert set(probes.values()) == {404}, probes
    # The school student who is not its addressee, the same.
    other = await _published(
        client,
        w,
        school_id=w.school,
        addressee_user_id=w.student["id"],
        title="Another",
    )
    probes = await _probes(client, w.school_student, other)
    assert set(probes.values()) == {404}, probes


async def test_the_curator_manages_it_and_hears_of_it_alone(
    client: AsyncClient,
    w: _W,
) -> None:
    pid = await _published(
        client,
        w,
        school_id=w.school,
        addressee_user_id=w.school_student["id"],
    )
    view = await client.get(f"{PRACTICES}/{pid}", headers=w.curator["h"])
    assert view.status_code == 200
    assert view.json()["addressee_name"] == "Sofia"
    # The school's announcement: to the curator, not to its members.
    assert len(await _notices(w.curator, "school.practice_published")) == 1
    for member in (w.school_master, w.school_student):
        assert await _notices(member, "school.practice_published") == []
    # The curator issues a link only when there is no addressee.
    _refused(
        await client.post(f"{PRACTICES}/{pid}/one-on-one/link", headers=w.curator["h"]),
        409,
        "addressee_set",
    )


async def test_the_anonymous_page_is_not_a_link(client: AsyncClient, w: _W) -> None:
    pid = await _published(client, w, addressee_user_id=w.student["id"])
    code = encode_practice_code(UUID(pid))
    for path in (f"/z/{code}", f"/z/{code}/guest"):
        page = await client.get(path)
        assert page.status_code == 404
        assert "Just us" not in page.text
    ghost = await client.get(f"/z/{encode_practice_code(uuid4())}")
    assert ghost.status_code == 404


async def test_the_addressee_finds_it_and_has_no_queue(
    client: AsyncClient,
    w: _W,
) -> None:
    pid = await _published(client, w, addressee_user_id=w.other_student["id"])
    assert (
        await client.get(f"{PRACTICES}/{pid}", headers=w.other_student["h"])
    ).status_code == 200
    feed = (await client.get(PRACTICES, headers=w.other_student["h"])).json()["items"]
    assert [p["id"] for p in feed if p["id"] == pid] == [pid]
    _refused(
        await client.post(f"{PRACTICES}/{pid}/waitlist", headers=w.other_student["h"]),
        409,
        "no_waitlist",
    )
    booked = await client.post(
        "/api/v1/bookings",
        json={"practice_id": pid},
        headers=w.other_student["h"],
    )
    assert booked.status_code == 201, booked.text
    assert await _balance(w.other_student) == 9 * PRICE


async def test_an_agent_never_sees_it(client: AsyncClient, w: _W) -> None:
    """MCP: the search leaves it out (include_one_on_one=False), even for
    its addressee; the REST feed shows it to him."""
    pid = await _published(client, w, addressee_user_id=w.other_student["id"])
    async with get_session_factory()() as s:
        person = await s.get(User, w.other_student["id"])
        agent = await list_public_practices(s, user=person, include_one_on_one=False)
        app_feed = await list_public_practices(s, user=person)
    assert pid not in {str(p.id) for p in agent.items}
    assert pid in {str(p.id) for p in app_feed.items}


async def test_the_public_counts_leave_it_out(client: AsyncClient, w: _W) -> None:
    await _published(client, w, addressee_user_id=w.student["id"])
    await _published(client, w, practice_type="live", max_participants=5, title="Open")
    profile = await client.get(
        f"/api/v1/masters/{w.master['id']}",
        headers=w.outsider["h"],
    )
    assert profile.json()["practices_count"] == 1


async def _completed_school_practice(client: AsyncClient, w: _W) -> str:
    pid = await _published(
        client,
        w,
        school_id=w.school,
        addressee_user_id=w.school_student["id"],
    )
    async with get_session_factory()() as s:
        s.add(
            Booking(
                practice_id=UUID(pid),
                user_id=w.school_student["id"],
                status=BookingStatus.ATTENDED.value,
            )
        )
        await s.execute(
            update(Practice)
            .where(Practice.id == UUID(pid))
            .values(status=PracticeStatus.COMPLETED.value)
        )
        await s.commit()
    return pid


async def test_the_schools_other_masters_read_no_analytics_of_it(
    client: AsyncClient,
    w: _W,
) -> None:
    pid = await _completed_school_practice(client, w)
    url = f"{PRACTICES}/{pid}/analytics"
    assert (await client.get(url, headers=w.school_master["h"])).status_code == 404
    assert (await client.get(url, headers=w.curator["h"])).status_code == 200
    assert (await client.get(url, headers=w.master["h"])).status_code == 200


async def test_the_school_student_profile_counts_it_for_the_curator_only(
    client: AsyncClient,
    w: _W,
) -> None:
    await _completed_school_practice(client, w)
    url = f"/api/v1/masters/me/schools/{w.school}/students/{w.school_student['id']}"
    as_curator = await client.get(url, headers=w.curator["h"])
    as_master = await client.get(url, headers=w.school_master["h"])
    assert as_curator.status_code == as_master.status_code == 200
    assert as_curator.json()["practices_count"] == 1
    assert as_master.json()["practices_count"] == 0


# ---------------------------------------------------------------------------
# Paths 2/3: the one-time link
# ---------------------------------------------------------------------------


async def test_who_issues_a_link_and_when(client: AsyncClient, w: _W) -> None:
    draft = (await _create(client, w.master)).json()["id"]
    _refused(
        await client.post(
            f"{PRACTICES}/{draft}/one-on-one/link", headers=w.master["h"]
        ),
        409,
        "practice_not_open",
    )
    live = await _published(
        client, w, practice_type="live", max_participants=3, title="L"
    )
    _refused(
        await client.post(f"{PRACTICES}/{live}/one-on-one/link", headers=w.master["h"]),
        409,
        "not_one_on_one",
    )
    pid = await _published(client, w, school_id=w.school, title="S")
    for who in (w.master, w.curator, w.admin):
        await _link(client, who, pid)
    for who in (w.outsider, w.school_master):
        assert (
            await client.post(f"{PRACTICES}/{pid}/one-on-one/link", headers=who["h"])
        ).status_code == 404
    # Each new link stops the one before: one live link at a time.
    links = await _links(pid)
    assert len(links) == 3
    assert [link.revoked_at is None for link in links] == [False, False, True]


async def test_the_first_signed_in_opener_spends_it(client: AsyncClient, w: _W) -> None:
    pid = await _published(client, w)
    token = await _link(client, w.master, pid)
    # The master's own link spends nothing.
    _refused(await _open(client, w.master, token), 409, "own_link")
    # The anonymous /i/ page reads nothing: a preview spends nothing.
    page = await client.get(f"/i/{PERSONAL_INVITE}{token}")
    assert page.status_code == 200
    [link] = await _links(pid)
    assert link.spent_at is None
    # Stored as its sha256 only.
    assert link.token_sha256 == hashlib.sha256(token.encode()).hexdigest()

    first = await _open(client, w.holder, token)
    assert first.status_code == 200 and first.json() == {"practice_id": pid}
    assert (await _open(client, w.holder, token)).status_code == 200
    _refused(await _open(client, w.outsider, token), 409, "link_used")
    _refused(await _open(client, w.outsider, "x" * 43), 404, "link_not_found")
    [link] = await _links(pid)
    assert link.spent_by_user_id == w.holder["id"]
    # The holder sees it now, and asks -- he never books it directly.
    assert (
        await client.get(f"{PRACTICES}/{pid}", headers=w.holder["h"])
    ).status_code == 200
    _refused(
        await client.post(
            "/api/v1/bookings",
            json={"practice_id": pid},
            headers=w.holder["h"],
        ),
        409,
        "not_addressee",
    )
    # A new link stops his: he loses the practice (no request was sent).
    await _link(client, w.master, pid)
    assert (
        await client.get(f"{PRACTICES}/{pid}", headers=w.holder["h"])
    ).status_code == 404


async def test_a_blocked_person_spends_nothing(client: AsyncClient, w: _W) -> None:
    pid = await _published(client, w)
    async with get_session_factory()() as s:
        await block_student(w.master["id"], w.student["id"], s)
        await s.commit()
    token = await _link(client, w.master, pid)
    _refused(await _open(client, w.student, token), 403, "blocked")
    [link] = await _links(pid)
    assert link.spent_at is None


# ---------------------------------------------------------------------------
# The request and its money
# ---------------------------------------------------------------------------


async def test_a_request_holds_the_price_and_tells_the_master(
    client: AsyncClient,
    w: _W,
) -> None:
    pid = await _published(client, w)
    request = await _requested(client, w, pid)
    assert (request["status"], request["held_cents"]) == ("open", PRICE)
    assert await _balance(w.holder) == 9 * PRICE
    assert await _held(request["id"]) == PRICE
    [notice] = await _notices(w.master, REQUESTED)
    assert notice.payload["action_data"]["requester_name"] == "Hanna"
    assert notice.payload["correlation"] == f"one_on_one_request:{request['id']}"
    # The same request again: the same request, nothing held twice.
    again = await _ask(client, w.holder, pid)
    assert again.status_code == 201 and again.json()["id"] == request["id"]
    assert await _balance(w.holder) == 9 * PRICE
    # Its price is held: not changed while the request is open.
    _refused(
        await client.patch(
            f"{PRACTICES}/{pid}",
            json={"price_cents": PRICE + 100},
            headers=w.master["h"],
        ),
        400,
        "request_open",
    )
    mine = await client.get(
        f"{PRACTICES}/{pid}/one-on-one/request", headers=w.holder["h"]
    )
    assert mine.json()["id"] == request["id"]
    listed = await client.get(
        f"{PRACTICES}/{pid}/one-on-one/requests", headers=w.curator["h"]
    )
    assert listed.status_code == 404  # not a school practice: not his
    listed = await client.get(
        f"{PRACTICES}/{pid}/one-on-one/requests", headers=w.master["h"]
    )
    assert [r["id"] for r in listed.json()] == [request["id"]]


async def test_without_the_money_there_is_no_request(
    client: AsyncClient, w: _W
) -> None:
    pid = await _published(client, w)
    token = await _link(client, w.master, pid)
    assert (await _open(client, w.poor, token)).status_code == 200
    _refused(await _ask(client, w.poor, pid), 400, "insufficient_balance")
    assert (
        await fresh_execute(select(func.count(OneOnOneRequest.id)))
    ).scalar_one() == 0
    assert await _balance(w.poor) == 0


async def test_the_master_accepts_and_the_wallet_pays_once(
    client: AsyncClient,
    w: _W,
) -> None:
    pid = await _published(client, w)
    request = await _requested(client, w, pid)
    for who in (w.curator, w.admin, w.holder, w.outsider):
        assert (await _decide(client, who, request["id"], "accept")).status_code == 404
    resp = await _decide(client, w.master, request["id"], "accept")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["awaiting_payment"] is False and body["booking_id"]
    assert body["request"]["status"] == "accepted"
    practice = await _row(pid)
    assert practice.addressee_user_id == w.holder["id"]
    [booking] = await _live_bookings(pid)
    assert booking.user_id == w.holder["id"]
    # Once: the hold back, the purchase paid.
    assert await _balance(w.holder) == 9 * PRICE
    assert await _held(request["id"]) == 0
    # On «Мои ученики» from now (ruling 54).
    assert (
        await fresh_execute(
            select(func.count(MasterStudentJoin.id)).where(
                MasterStudentJoin.master_id == w.master["id"],
                MasterStudentJoin.student_user_id == w.holder["id"],
            )
        )
    ).scalar_one() == 1
    _refused(
        await _decide(client, w.master, request["id"], "decline"),
        409,
        "request_decided",
    )


async def test_the_master_declines_and_the_money_comes_back(
    client: AsyncClient,
    w: _W,
) -> None:
    pid = await _published(client, w)
    request = await _requested(client, w, pid)
    _refused(
        await _decide(client, w.curator, request["id"], "decline"), 404, "not_found"
    )
    resp = await _decide(client, w.master, request["id"], "decline")
    assert resp.status_code == 200 and resp.json()["status"] == "declined"
    assert await _balance(w.holder) == 10 * PRICE
    assert await _held(request["id"]) == 0
    [notice] = await _notices(w.holder, DECLINED)
    action = notice.payload["action_data"]
    assert (action["action"], action["master_name"], action["practice_title"]) == (
        "open_wallet",
        "Maria Profile",
        "Just us",
    )
    # He has lost the practice; the master issues a new link.
    assert (
        await client.get(f"{PRACTICES}/{pid}", headers=w.holder["h"])
    ).status_code == 404
    assert (await _ask(client, w.holder, pid)).status_code == 404
    await _link(client, w.master, pid)
    # The master's "a request came" is revoked.
    assert any(
        e.payload.get("correlation") == f"one_on_one_request:{request['id']}"
        for e in await _cancels()
    )


async def test_held_nothing_and_nothing_to_pay_with_awaits_the_payment(
    client: AsyncClient,
    w: _W,
) -> None:
    """Ruling 57: a package paid at the request (nothing held), gone by the
    acceptance, an empty wallet -- the person becomes the addressee without
    a booking, is told, and books himself."""
    pid = await _published(client, w)
    other = await _published(
        client,
        w,
        practice_type="live",
        max_participants=5,
        title="Other",
    )
    # The poor one gets exactly one session's money and buys a package of it.
    async with get_session_factory()() as s:
        await record_user_ledger(
            user_id=w.poor["id"],
            amount_cents=PRICE,
            reason="topup:be368",
            session=s,
        )
        await s.commit()
    bought = await client.post(
        "/api/v1/packages",
        json={"practice_id": other, "sessions": 1},
        headers={**w.poor["h"], IDEMPOTENCY_HEADER: str(uuid4())},
    )
    assert bought.status_code == 201, bought.text
    request = await _requested(client, w, pid, who=w.poor)
    assert request["held_cents"] == 0
    # The package's one session goes to the other practice.
    assert (
        await client.post(
            "/api/v1/bookings", json={"practice_id": other}, headers=w.poor["h"]
        )
    ).status_code == 201
    resp = await _decide(client, w.master, request["id"], "accept")
    assert resp.status_code == 200, resp.text
    assert resp.json()["awaiting_payment"] is True
    assert resp.json()["booking_id"] is None
    assert (await _row(pid)).addressee_user_id == w.poor["id"]
    assert await _live_bookings(pid) == []
    assert len(await _notices(w.poor, ASSIGNED)) == 1
    assert await _balance(w.poor) == 0


async def test_the_start_expires_an_undecided_request(
    client: AsyncClient, w: _W
) -> None:
    pid = await _published(client, w)
    request = await _requested(client, w, pid)
    await _start(pid)
    # Before the worker: the lazy answer.
    _refused(
        await _decide(client, w.master, request["id"], "accept"), 409, "request_expired"
    )
    async with get_session_factory()() as s:
        await auto_start_practice(UUID(pid), s)
        await s.commit()
    assert (
        await _request_row(request["id"])
    ).status == OneOnOneRequestStatus.EXPIRED.value
    assert await _balance(w.holder) == 10 * PRICE
    assert await _held(request["id"]) == 0
    [notice] = await _notices(w.holder, EXPIRED)
    action = notice.payload["action_data"]
    assert (action["action"], action["params"]) == ("open_wallet", {})
    assert (action["master_name"], action["practice_title"]) == (
        "Maria Profile", "Just us",
    )


async def test_the_end_of_a_request_leads_to_the_wallet_with_nothing_held(
    client: AsyncClient, w: _W
) -> None:
    """The link of the declined and expired words is the wallet screen --
    the templates' button «Открыть кошелёк» -- also when nothing was held
    (a free practice): the practice is a 404 for him by then."""
    declined = await _published(client, w, is_free=True, price_cents=0)
    request = await _requested(client, w, declined)
    assert request["held_cents"] == 0
    assert (
        await _decide(client, w.master, request["id"], "decline")
    ).status_code == 200
    expired = await _published(client, w, is_free=True, price_cents=0, title="Late")
    await _requested(client, w, expired, who=w.other_student)
    await _start(expired)
    async with get_session_factory()() as s:
        await auto_start_practice(UUID(expired), s)
        await s.commit()
    for person, type_ in ((w.holder, DECLINED), (w.other_student, EXPIRED)):
        [notice] = await _notices(person, type_)
        action = notice.payload["action_data"]
        assert (action["action"], action["params"]) == ("open_wallet", {})


async def test_a_cancellation_ends_the_request_and_returns_the_money(
    client: AsyncClient,
    w: _W,
) -> None:
    pid = await _published(client, w)
    request = await _requested(client, w, pid)
    resp = await client.post(f"{PRACTICES}/{pid}/cancel", headers=w.master["h"])
    assert resp.status_code == 200, resp.text
    assert (
        await _request_row(request["id"])
    ).status == OneOnOneRequestStatus.CANCELLED.value
    assert await _balance(w.holder) == 10 * PRICE
    [notice] = await _notices(w.holder, "practice.cancelled")
    assert notice.payload["action_data"]["action"] == "open_wallet"


async def test_a_block_declines_the_request(client: AsyncClient, w: _W) -> None:
    pid = await _published(client, w)
    request = await _requested(client, w, pid)
    await _linked(w, w.holder)
    async with get_session_factory()() as s:
        await block_student(w.master["id"], w.holder["id"], s)
        await s.commit()
    assert (
        await _request_row(request["id"])
    ).status == OneOnOneRequestStatus.DECLINED.value
    assert await _balance(w.holder) == 10 * PRICE
    assert len(await _notices(w.holder, DECLINED)) == 1


async def test_a_school_block_declines_the_request(client: AsyncClient, w: _W) -> None:
    pid = await _published(client, w, school_id=w.school)
    request = await _requested(client, w, pid, who=w.school_student)
    async with get_session_factory()() as s:
        await school_service.block_school_member(
            w.curator["id"],
            w.school,
            w.school_student["id"],
            s,
            actor=await s.get(User, w.curator["id"]),
        )
        await s.commit()
    assert (
        await _request_row(request["id"])
    ).status == OneOnOneRequestStatus.DECLINED.value
    assert await _held(request["id"]) == 0


# ---------------------------------------------------------------------------
# Edits
# ---------------------------------------------------------------------------


async def test_the_addressee_is_changed_and_removed(client: AsyncClient, w: _W) -> None:
    pid = await _published(client, w, addressee_user_id=w.student["id"])
    resp = await client.patch(
        f"{PRACTICES}/{pid}",
        json={"addressee_user_id": str(w.other_student["id"])},
        headers=w.master["h"],
    )
    assert resp.status_code == 200, resp.text
    assert len(await _notices(w.other_student, ASSIGNED)) == 1
    assert (
        await client.get(f"{PRACTICES}/{pid}", headers=w.student["h"])
    ).status_code == 404
    resp = await client.patch(
        f"{PRACTICES}/{pid}",
        json={"addressee_user_id": None},
        headers=w.master["h"],
    )
    assert resp.status_code == 200 and resp.json()["addressee_user_id"] is None
    # Back to waiting for its link.
    await _link(client, w.master, pid)


async def test_the_addressee_is_locked_by_a_booking_or_a_request(
    client: AsyncClient,
    w: _W,
) -> None:
    pid = await _published(client, w, addressee_user_id=w.other_student["id"])
    assert (
        await client.post(
            "/api/v1/bookings",
            json={"practice_id": pid},
            headers=w.other_student["h"],
        )
    ).status_code == 201
    _refused(
        await client.patch(
            f"{PRACTICES}/{pid}",
            json={"addressee_user_id": str(w.student["id"])},
            headers=w.master["h"],
        ),
        409,
        "addressee_locked",
    )
    open_one = await _published(client, w, title="Asked")
    await _requested(client, w, open_one)
    _refused(
        await client.patch(
            f"{PRACTICES}/{open_one}",
            json={"addressee_user_id": str(w.student["id"])},
            headers=w.master["h"],
        ),
        409,
        "addressee_locked",
    )


async def test_the_format_changes_only_in_a_draft(client: AsyncClient, w: _W) -> None:
    live = await _published(
        client, w, practice_type="live", max_participants=5, title="L"
    )
    _refused(
        await client.patch(
            f"{PRACTICES}/{live}",
            json={"practice_type": "one_on_one"},
            headers=w.master["h"],
        ),
        409,
        "one_on_one_type_locked",
    )
    draft = (
        await _create(
            client, w.master, practice_type="live", max_participants=5, title="D"
        )
    ).json()["id"]
    became = await client.patch(
        f"{PRACTICES}/{draft}",
        json={"practice_type": "one_on_one"},
        headers=w.master["h"],
    )
    assert became.status_code == 200, became.text
    assert (became.json()["audience_kind"], became.json()["max_participants"]) == (
        "addressee",
        1,
    )
    # null keeps the one seat; two are refused.
    kept = await client.patch(
        f"{PRACTICES}/{draft}",
        json={"max_participants": None},
        headers=w.master["h"],
    )
    assert kept.json()["max_participants"] == 1
    assert (
        await client.patch(
            f"{PRACTICES}/{draft}",
            json={"max_participants": 2},
            headers=w.master["h"],
        )
    ).status_code == 400
    # Back: an audience must be chosen.
    assert (
        await client.patch(
            f"{PRACTICES}/{draft}",
            json={"practice_type": "live"},
            headers=w.master["h"],
        )
    ).status_code == 400
    back = await client.patch(
        f"{PRACTICES}/{draft}",
        json={"practice_type": "live", "audience_kind": "public"},
        headers=w.master["h"],
    )
    assert back.status_code == 200, back.text
    assert back.json()["addressee_user_id"] is None


# ---------------------------------------------------------------------------
# Races
# ---------------------------------------------------------------------------


def _as(person: dict, call):
    async def run(session: AsyncSession):
        return await call(await session.get(User, person["id"]), session)

    return run


@pytest.mark.parametrize("first", ["holder", "outsider"])
async def test_two_openings_at_once_spend_it_once(
    client: AsyncClient,
    w: _W,
    monkeypatch: pytest.MonkeyPatch,
    first: str,
) -> None:
    pid = await _published(client, w)
    token = await _link(client, w.master, pid)
    one, two = (w.holder, w.outsider) if first == "holder" else (w.outsider, w.holder)
    result = await race(
        monkeypatch,
        holder=_as(one, lambda u, s: one_on_one_module.open_link(token, u, s)),
        pause_in=(one_on_one_module, "clause_true_for"),
        rival=_as(two, lambda u, s: one_on_one_module.open_link(token, u, s)),
    )
    assert_no_deadlock(result)
    assert result.rival_waited is True
    assert result.holder.committed, result.holder.error
    assert getattr(result.rival.error, "code", None) == "link_used"
    [link] = await _links(pid)
    assert link.spent_by_user_id == one["id"]


async def test_accept_against_decline(
    client: AsyncClient,
    w: _W,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pid = await _published(client, w)
    request = UUID((await _requested(client, w, pid))["id"])
    result = await race(
        monkeypatch,
        holder=_as(
            w.master, lambda u, s: one_on_one_module.accept_request(request, u, s)
        ),
        pause_in=(bookings_module, "create_booking"),
        rival=_as(
            w.master, lambda u, s: one_on_one_module.decline_request(request, u, s)
        ),
    )
    assert_no_deadlock(result)
    assert result.rival_waited is True
    assert result.holder.committed, result.holder.error
    assert getattr(result.rival.error, "code", None) == "request_decided"
    assert await _balance(w.holder) == 9 * PRICE
    assert len(await _live_bookings(pid)) == 1


async def test_accept_against_cancel(
    client: AsyncClient,
    w: _W,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pid = await _published(client, w)
    request = UUID((await _requested(client, w, pid))["id"])
    result = await race(
        monkeypatch,
        holder=_as(
            w.master, lambda u, s: one_on_one_module.accept_request(request, u, s)
        ),
        pause_in=(bookings_module, "create_booking"),
        rival=_as(w.master, lambda u, s: cancel_practice(UUID(pid), u, s)),
    )
    assert_no_deadlock(result)
    assert result.rival_waited is True
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error
    # Accepted, then cancelled with the practice: the booking refunded.
    assert await _live_bookings(pid) == []
    assert await _balance(w.holder) == 10 * PRICE


async def test_a_request_against_a_block(
    client: AsyncClient,
    w: _W,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pid = await _published(client, w)
    token = await _link(client, w.master, pid)
    assert (await _open(client, w.holder, token)).status_code == 200
    await _linked(w, w.holder)
    result = await race(
        monkeypatch,
        holder=_as(
            w.holder, lambda u, s: one_on_one_module.create_request(UUID(pid), u, s)
        ),
        pause_in=(one_on_one_module, "_hold"),
        pause="after",
        rival=lambda s: block_student(w.master["id"], w.holder["id"], s),
    )
    assert_no_deadlock(result)
    # The block waited on the master's link row the request holds.
    assert result.rival_waited is True
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error
    # The block, after the request, declined it: the money back.
    [row] = (
        (
            await fresh_execute(
                select(OneOnOneRequest).where(OneOnOneRequest.practice_id == UUID(pid))
            )
        )
        .scalars()
        .all()
    )
    assert row.status == OneOnOneRequestStatus.DECLINED.value
    assert await _balance(w.holder) == 10 * PRICE


async def test_the_expiry_against_an_accept(
    client: AsyncClient,
    w: _W,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pid = await _published(client, w)
    request = UUID((await _requested(client, w, pid))["id"])
    await _start(pid)
    result = await race(
        monkeypatch,
        holder=lambda s: auto_start_practice(UUID(pid), s),
        pause_in=(one_on_one_module, "end_open_requests"),
        rival=_as(
            w.master, lambda u, s: one_on_one_module.accept_request(request, u, s)
        ),
    )
    assert_no_deadlock(result)
    assert result.rival_waited is True
    assert result.holder.committed, result.holder.error
    assert getattr(result.rival.error, "code", None) in (
        "request_decided",
        "request_expired",
    )
    assert await _balance(w.holder) == 10 * PRICE


async def test_an_accept_against_a_block(
    client: AsyncClient,
    w: _W,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The acceptance holds the master's link row FOR SHARE, where a block
    and a join meet (masters/groups_service.py header): the block waits
    for it, then cancels the booking it made and refunds it."""
    pid = await _published(client, w)
    request = UUID((await _requested(client, w, pid))["id"])
    await _linked(w, w.holder)
    result = await race(
        monkeypatch,
        holder=_as(
            w.master, lambda u, s: one_on_one_module.accept_request(request, u, s)
        ),
        pause_in=(bookings_module, "create_booking"),
        rival=lambda s: block_student(w.master["id"], w.holder["id"], s),
    )
    assert_no_deadlock(result)
    assert result.rival_waited is True
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error
    assert await _live_bookings(pid) == []
    assert await _balance(w.holder) == 10 * PRICE


async def test_a_cancellation_holds_the_requester_before_the_school(
    client: AsyncClient,
    w: _W,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BE-116: the hold of an open request goes back after the refunds, so
    its person's users row is taken with the rows of the money -- before the
    curator's cancellation comes to the school. A «Личная» of one request
    has no booking to take him with."""
    pid = await _published(client, w, school_id=str(w.school))
    await _requested(client, w, pid, w.school_student)

    async def probe(_session: AsyncSession) -> bool:
        async with get_session_factory()() as s:
            try:
                await s.execute(
                    text("SELECT 1 FROM users WHERE id = :id FOR UPDATE NOWAIT"),
                    {"id": w.school_student["id"]},
                )
            except DBAPIError as exc:
                assert "could not obtain lock" in str(exc.orig), exc
                return False
            finally:
                await s.rollback()
        return True

    result = await race(
        monkeypatch,
        holder=_as(w.curator, lambda u, s: cancel_practice(UUID(pid), u, s)),
        pause_in=(school_service, "_lock_school_as_owner"),
        rival=probe,
    )
    assert result.holder.committed, result.holder.error
    assert result.rival.result is False
    assert await _balance(w.school_student) == 10 * PRICE


@pytest.mark.parametrize("act", ["request", "accept"])
@pytest.mark.parametrize("first", ["booking", "act"])
async def test_the_persons_own_booking_at_the_same_time(
    client: AsyncClient,
    w: _W,
    monkeypatch: pytest.MonkeyPatch,
    act: str,
    first: str,
) -> None:
    """BE-419: the request (its hold) and the acceptance (the hold back and
    the purchase) move the wallet of a person who books another practice at
    the same moment: both pass, each is paid once."""
    pid = await _published(client, w)
    other = await _published(client, w, practice_type="live", title="Other")
    if act == "accept":
        request = UUID((await _requested(client, w, pid))["id"])
        deed = _as(
            w.master, lambda u, s: one_on_one_module.accept_request(request, u, s)
        )
    else:
        token = await _link(client, w.master, pid)
        assert (await _open(client, w.holder, token)).status_code == 200
        deed = _as(
            w.holder, lambda u, s: one_on_one_module.create_request(UUID(pid), u, s)
        )
    booking = _as(
        w.holder, lambda u, s: bookings_module.create_booking(u, UUID(other), s)
    )
    # Each stops with its row referencing the person inserted, his own row
    # not yet taken by the booking -- or taken by the hold.
    paused = (
        (one_on_one_module, "_hold")
        if (first, act) == ("act", "request")
        else (bookings_module, "create_purchase_for_booking")
    )
    result = await race(
        monkeypatch,
        holder=booking if first == "booking" else deed,
        pause_in=paused,
        rival=deed if first == "booking" else booking,
    )
    assert_no_deadlock(result)
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error
    assert await _balance(w.holder) == 8 * PRICE
    assert len(await _live_bookings(other)) == 1
    assert len(await _live_bookings(pid)) == (1 if act == "accept" else 0)


# ---------------------------------------------------------------------------
# The seeds package: a «Личная» of a set names its addressee
# ---------------------------------------------------------------------------


def _seed_set(**one_on_one) -> dict:
    return {
        "title_prefix": "[t368]",
        "masters": [{"key": "m", "telegram_id": 1, "display_name": "M"}],
        "students": [
            {"key": "s", "telegram_id": 600001, "first_name": "S"},
            {"key": "t", "telegram_id": 600002, "first_name": "T"},
        ],
        "practices": [
            {
                "master": "m",
                "title": "Past",
                "day_offset": -3,
                "duration_minutes": 60,
                "direction": "yoga",
                "state": "completed",
                "attendees": [{"student": "s", "booking_status": "attended"}],
            },
            {
                "master": "m",
                "title": "Personal",
                "day_offset": 3,
                "duration_minutes": 60,
                "direction": "yoga",
                "practice_type": "one_on_one",
                **one_on_one,
            },
        ],
    }


@pytest.mark.parametrize(
    ("one_on_one", "problem"),
    [
        ({"addressee": "s"}, None),
        ({}, "needs `addressee`"),
        ({"addressee": "nobody"}, "needs `addressee`"),
        ({"addressee": "t"}, "not on the master's «Мои ученики»"),
    ],
    ids=["clean", "missing", "unknown", "not-attended"],
)
def test_the_seeds_check_wants_an_addressee_of_my_students(
    one_on_one: dict, problem: str | None
) -> None:
    """The package check the machine runs (`seed.py --validate`), and the
    seed itself (check_one_on_one_specs): one rule, one copy."""
    from scripts import seed, seed_package

    data = _seed_set(**one_on_one)
    problems = seed_package.check_set("t368", data)
    if problem is None:
        assert problems == []
        seed.check_one_on_one_specs(data)
        return
    [found] = problems
    assert problem in found and "'Personal'" in found
    with pytest.raises(SystemExit, match="Personal"):
        seed.check_one_on_one_specs(data)
