# =============================================================================
# BE-422 -- the meetings of practices through the API and the public page
# =============================================================================
#
# What is pinned here:
#   1. publishing: a meeting wanted for a practice and for every child of a
#      series; the acts on the practice reach it; a booking and its end reach
#      the people of it;
#   2. what the API says of a meeting: the practice, the list, the booking,
#      the entry route -- one word everywhere; `no_place` to the owner alone;
#   3. "try again"; "move it"; entering, with its limit and no-store;
#   4. the page /z/{code}: what it says in every state, whom it lets in, no
#      service's address in any body, the CSP of its form (its limits --
#      tests/test_guest_path_limits.py);
#   5. a guest inside the app;
#   6. the admin: the connected services, the attendance.
# =============================================================================

from collections.abc import AsyncGenerator, Callable
from datetime import UTC, datetime, timedelta
from functools import partial
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.modules.bookings.models import Booking
from app.modules.masters.models import MasterProfile
from app.modules.practices.models import Practice
from app.modules.stream import connected
from app.modules.stream.connections import Reading
from app.modules.stream.contract import ServiceDownError
from app.modules.stream.lifecycle import poll_cycle
from app.modules.stream.links import encode_practice_code
from app.modules.stream.models import (
    MeetingGuestName,
    MeetingParticipant,
    MeetingPresence,
    PracticeMeeting,
)
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.stream_world import FakeConnector, connect, install, service

_TID_MIN = 83240
_TID_MAX = 83279

PRACTICES = "/api/v1/practices"


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()


@pytest.fixture
def services(monkeypatch: pytest.MonkeyPatch) -> Callable[..., None]:
    return partial(connect, monkeypatch)


@pytest.fixture
def asked(monkeypatch: pytest.MonkeyPatch) -> FakeConnector:
    connector = FakeConnector()
    connect(monkeypatch, main=None, reserve=1)
    install(monkeypatch, connector)
    return connector


class Person:
    def __init__(self, client: AsyncClient, user: UUID, token: str) -> None:
        self.client, self.id, self.headers = client, user, auth_headers(token)

    async def get(self, path: str) -> dict:
        answer = await self.client.get(path, headers=self.headers)
        assert answer.status_code == 200, answer.text
        return answer.json()

    async def post(self, path: str, body: dict | None = None) -> Response:
        return await self.client.post(path, json=body, headers=self.headers)

    async def patch(self, path: str, body: dict) -> dict:
        answer = await self.client.patch(path, json=body, headers=self.headers)
        assert answer.status_code == 200, answer.text
        return answer.json()


@pytest.fixture
async def people(client: AsyncClient) -> Callable:
    made = iter(range(_TID_MIN, _TID_MAX + 1))

    async def person(role: str | None = None) -> Person:
        number = next(made)
        auth = await login_user(client, telegram_id=number, first_name=f"P{number}")
        user = UUID(auth["user"]["id"])
        if role is not None:
            async with get_session_factory()() as session:
                await session.execute(
                    update(User).where(User.id == user).values(role=role)
                )
                if role == UserRole.MASTER.value:
                    session.add(
                        MasterProfile(
                            user_id=user, data={
                                "account": {"status": "verified"},
                                "profile": {"display_name": "Test Master"},
                            }
                        )
                    )
                await session.commit()
        return Person(client, user, auth["session_token"])

    return person


async def _published(master: Person, **more: object) -> str:
    """A free public practice of this master, published through the API."""
    body = {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": f"be422 {uuid4()}",
        "scheduled_at": (datetime.now(UTC) + timedelta(days=8)).isoformat(),
        "duration_minutes": 60,
        "timezone": "Europe/Kyiv",
        "is_free": True,
        "price_cents": 0,
        **more,
    }
    created = await master.post(PRACTICES, body)
    assert created.status_code == 201, created.text
    assert created.json()["entry_state"] == "none"
    practice = created.json()["id"]
    done = await master.patch(f"{PRACTICES}/{practice}", {"status": "scheduled"})
    assert done["entry_state"] == "pending"
    return practice


async def _rows(practice: str) -> list[PracticeMeeting]:
    async with get_session_factory()() as session:
        return list(
            await session.scalars(
                select(PracticeMeeting)
                .where(PracticeMeeting.practice_id == UUID(practice))
                .order_by(PracticeMeeting.generation)
            )
        )


async def _write(table, where, **values: object) -> None:
    async with get_session_factory()() as session:
        await session.execute(update(table).where(where).values(**values))
        await session.commit()


async def _meeting_is(practice: str, **values: object) -> None:
    await _write(
        PracticeMeeting, PracticeMeeting.practice_id == UUID(practice), **values
    )


async def _practice_is(practice: str, **values: object) -> None:
    await _write(Practice, Practice.id == UUID(practice), **values)


# -- 1. The acts on a practice ---------------------------------------------------


async def test_publishing_wants_a_meeting_and_calls_nobody(
    people: Callable, asked: FakeConnector
) -> None:
    master = await people("master")
    practice = await _published(master)
    assert asked.calls == []
    (row,) = await _rows(practice)
    assert (row.status, row.connection) == ("pending_creation", None)
    await poll_cycle()
    seen = await master.get(f"{PRACTICES}/{practice}")
    assert (seen["entry_state"], seen["meeting_generation"]) == ("ready", 1)
    assert (seen["meeting_can_move"], seen["meeting_fallback"]) == (True, False)
    assert seen["public_link"].endswith(f"/z/{encode_practice_code(UUID(practice))}")


async def test_a_series_wants_one_for_every_child(
    people: Callable, asked: FakeConnector
) -> None:
    master = await people("master")
    root = await _published(
        master,
        practice_type="series",
        recurrence={"period": "daily", "end": "after_count", "count": 3},
    )
    async with get_session_factory()() as session:
        children = list(
            await session.scalars(
                select(Practice.id).where(Practice.parent_practice_id == UUID(root))
            )
        )
    assert len(children) == 2
    await poll_cycle()
    for practice in (root, *map(str, children)):
        assert [r.status for r in await _rows(practice)] == ["active"]
    made = {terms.practice_id for _, terms in asked.asked("create")}
    assert made == {UUID(root), *children}


async def test_with_the_option_off_a_practice_has_none(
    people: Callable, asked: FakeConnector, monkeypatch: pytest.MonkeyPatch
) -> None:
    master = await people("master")
    monkeypatch.setattr(settings, "option_stream", False)
    practice = await _published_without(master)
    assert await _rows(practice) == []
    assert (await master.get(f"{PRACTICES}/{practice}/entry"))["kind"] == "none"
    refused = await master.post(f"{PRACTICES}/{practice}/meeting/retry")
    assert refused.json()["error"] == "meeting_not_failed"
    # The option on again, the master asks for it himself.
    monkeypatch.setattr(settings, "option_stream", True)
    asked_for = await master.post(f"{PRACTICES}/{practice}/meeting/retry")
    assert asked_for.json()["entry_state"] == "pending"


async def _published_without(master: Person) -> str:
    created = await master.post(
        PRACTICES,
        {
            "practice_type": "live",
            "direction": "meditation",
            "difficulty": "beginner",
            "title": f"be422 {uuid4()}",
            "scheduled_at": (datetime.now(UTC) + timedelta(days=8)).isoformat(),
            "duration_minutes": 60,
            "timezone": "Europe/Kyiv",
            "is_free": True,
            "price_cents": 0,
        },
    )
    practice = created.json()["id"]
    done = await master.patch(f"{PRACTICES}/{practice}", {"status": "scheduled"})
    assert done["entry_state"] == "none"
    return practice


async def test_an_edit_and_a_cancel_reach_the_meeting(
    people: Callable, asked: FakeConnector
) -> None:
    master = await people("master")
    practice = await _published(master)
    await poll_cycle()
    await master.patch(f"{PRACTICES}/{practice}", {"title": "Інша"})
    await poll_cycle()
    assert asked.asked("change") == []
    await master.patch(f"{PRACTICES}/{practice}", {"max_participants": 7})
    await poll_cycle()
    ((_, (meeting, _, terms)),) = asked.asked("change")
    assert terms.places == 7
    await master.post(f"{PRACTICES}/{practice}/cancel")
    assert asked.asked("close") == []
    await poll_cycle()
    assert asked.asked("close") == [("main", meeting)]
    assert (await master.get(f"{PRACTICES}/{practice}/entry"))["kind"] == "cancelled"


async def test_a_booking_and_its_end_reach_the_people_of_the_meeting(
    people: Callable, asked: FakeConnector
) -> None:
    asked.registers_people = True
    master, person = await people("master"), await people()
    practice = await _published(master)
    await poll_cycle()
    booked = await person.post(f"{PRACTICES}/{practice}/purchase", {})
    assert booked.status_code == 201, booked.text
    assert [p.is_host for _, p in asked.asked("register")] == [True]
    (listed,) = (await person.get("/api/v1/bookings/me"))["items"]
    assert listed["entry_state"] == "pending"
    await poll_cycle()
    assert [p.is_host for _, p in asked.asked("register")] == [True, False]
    (listed,) = (await person.get("/api/v1/bookings/me"))["items"]
    (upcoming,) = await person.get("/api/v1/bookings/me/upcoming")
    assert listed["entry_state"] == upcoming["entry_state"] == "ready"
    gone = await person.client.request(
        "DELETE", f"/api/v1/bookings/{listed['id']}", headers=person.headers
    )
    assert gone.status_code == 200, gone.text
    assert asked.asked("unregister") == []
    await poll_cycle()
    assert len(asked.asked("unregister")) == 1


async def _booked(
    master: Person, *people: Person, status: str = "confirmed", **more: object
) -> str:
    """A practice of this master with a booking of each person."""
    practice = await _published(master, **more)
    for person in people:
        done = await person.post(f"{PRACTICES}/{practice}/purchase", {})
        assert done.status_code == 201, done.text
    await _write(Booking, Booking.practice_id == UUID(practice), status=status)
    return practice


async def _registered(practice: str) -> dict[UUID, str]:
    """The people of this practice's meeting and the state of each."""
    (row,) = await _rows(practice)
    async with get_session_factory()() as session:
        found = await session.scalars(
            select(MeetingParticipant).where(MeetingParticipant.meeting_id == row.id)
        )
        return {p.user_id: p.status for p in found}


async def test_a_blocked_student_leaves_every_meeting_of_this_master(
    people: Callable, asked: FakeConnector
) -> None:
    """The block ends his bookings, and his registrations with them: the
    worker tells the service. Pairs: another student stays, and so does he
    himself at another master."""
    asked.registers_people = True
    master, other = await people("master"), await people("master")
    out, stays = await people(), await people()
    first = await _booked(master, out, stays)
    second = await _booked(
        master,
        out,
        scheduled_at=(datetime.now(UTC) + timedelta(days=9)).isoformat(),
    )
    foreign = await _booked(other, out)
    await poll_cycle()
    assert len(asked.asked("register")) == 7  # four students, three hosts

    done = await master.post(f"/api/v1/masters/me/students/{out.id}/block")
    assert done.status_code == 200, done.text
    assert asked.asked("unregister") == []
    await poll_cycle()
    assert len(asked.asked("unregister")) == 2
    assert (await _registered(first))[out.id] == "cancelled"
    assert (await _registered(second))[out.id] == "cancelled"
    assert (await _registered(first))[stays.id] == "registered"
    assert (await _registered(foreign))[out.id] == "registered"
    # A second press finds no booking and tells the service nothing.
    await master.post(f"/api/v1/masters/me/students/{out.id}/block")
    await poll_cycle()
    assert len(asked.asked("unregister")) == 2


async def test_a_practice_cancelled_closes_its_meeting(
    people: Callable, asked: FakeConnector
) -> None:
    """One call ends the meeting, after the cancel is committed; nothing more
    is asked afterwards."""
    asked.registers_people = True
    master, person = await people("master"), await people()
    practice = await _booked(master, person)
    await poll_cycle()
    done = await master.post(f"{PRACTICES}/{practice}/cancel", {})
    assert done.status_code == 200, done.text
    assert asked.asked("close") == []
    await poll_cycle()
    await poll_cycle()
    assert len(asked.asked("close")) == 1
    assert (await person.get(f"{PRACTICES}/{practice}/entry"))["kind"] == "cancelled"


@pytest.mark.parametrize("status", ["confirmed", "attended", "no_show"])
async def test_a_booking_of_a_finished_practice_opens_its_recording(
    people: Callable,
    asked: FakeConnector,
    monkeypatch: pytest.MonkeyPatch,
    status: str,
) -> None:
    """REC-1, the owner's ruling: the booking entitles, never the attendance.
    Refused as if there were no booking: somebody else, its master, a booking
    pending or cancelled, a practice not finished."""

    async def recording(_service, _meeting):
        return "https://calls.test/rec"

    monkeypatch.setattr(asked, "recording", recording)
    master, person, other = await people("master"), await people(), await people()
    practice = await _booked(master, person, status=status)
    await poll_cycle()
    async with get_session_factory()() as session:
        booking = await session.scalar(
            select(Booking.id).where(Booking.practice_id == UUID(practice))
        )
    url = f"/api/v1/bookings/{booking}/recording"
    assert (await person.client.get(url, headers=person.headers)).status_code == 404
    await _practice_is(practice, status="completed")
    assert await person.get(url) == {
        "status": "available",
        "url": "https://calls.test/rec",
    }
    for stranger in (other, master):
        answer = await stranger.client.get(url, headers=stranger.headers)
        assert answer.status_code == 404
    for ended in ("pending", "cancelled"):
        await _write(Booking, Booking.id == booking, status=ended)
        assert (await person.client.get(url, headers=person.headers)).status_code == 404


# -- 2. One word everywhere ------------------------------------------------------


@pytest.mark.parametrize(
    ("values", "owner", "others"),
    [
        ({"status": "no_place"}, "no_place", "failed"),
        ({"status": "create_failed"}, "failed", "failed"),
        (
            {
                "status": "active",
                "connection": "gone",
                "connector": "c",
                "external_id": "x",
            },
            "unavailable",
            "unavailable",
        ),
    ],
)
async def test_what_is_said_of_a_meeting(
    values: dict,
    owner: str,
    others: str,
    people: Callable,
    asked: FakeConnector,
) -> None:
    master, person = await people("master"), await people()
    practice = await _published(master)
    await _meeting_is(practice, **values)
    async with get_session_factory()() as session:
        session.add(
            Booking(practice_id=UUID(practice), user_id=person.id, status="confirmed")
        )
        await session.commit()
    mine = await master.get(f"{PRACTICES}/{practice}")
    (listed,) = [
        p
        for p in (await master.get("/api/v1/masters/me/practices"))["items"]
        if p["id"] == practice
    ]
    entry = await master.get(f"{PRACTICES}/{practice}/entry")
    assert {mine["entry_state"], listed["entry_state"], entry["kind"]} == {owner}
    seen = await person.get(f"{PRACTICES}/{practice}")
    (booked,) = (await person.get("/api/v1/bookings/me"))["items"]
    entry = await person.get(f"{PRACTICES}/{practice}/entry")
    assert {seen["entry_state"], booked["entry_state"], entry["kind"]} == {others}
    assert seen["public_link"] is None


async def test_a_moved_practice_says_so_in_the_lists(
    people: Callable, asked: FakeConnector
) -> None:
    master, person = await people("master"), await people()
    practice = await _published(master)
    await _meeting_is(practice, fallback=True)
    async with get_session_factory()() as session:
        session.add(
            Booking(practice_id=UUID(practice), user_id=person.id, status="confirmed")
        )
        await session.commit()
    (booked,) = (await person.get("/api/v1/bookings/me"))["items"]
    assert booked["practice"]["meeting_fallback"] is True


# -- 3. Try again, move, enter ---------------------------------------------------


async def test_try_again(people: Callable, asked: FakeConnector) -> None:
    master, other = await people("master"), await people("master")
    practice = await _published(master)
    path = f"{PRACTICES}/{practice}/meeting/retry"
    assert (await master.post(path)).json()["error"] == "meeting_not_failed"
    await _meeting_is(practice, status="no_place", retry_count=5)
    assert (await other.post(path)).status_code == 404
    again = await master.post(path)
    assert (again.status_code, again.json()["entry_state"]) == (200, "pending")
    await poll_cycle()
    assert (await master.get(f"{PRACTICES}/{practice}"))["entry_state"] == "ready"
    await _meeting_is(practice, status="create_failed")
    await _practice_is(practice, status="completed")
    assert (await master.post(path)).json()["error"] == "meeting_not_failed"


async def test_move(people: Callable, asked: FakeConnector) -> None:
    master, person = await people("master"), await people()
    practice = await _published(master)
    await poll_cycle()
    path = f"{PRACTICES}/{practice}/meeting/move"
    assert (await person.post(path, {"meeting_generation": 1})).status_code == 403
    for wrong in ({}, {"meeting_generation": 0}):
        assert (await master.post(path, wrong)).status_code == 422
    asked.answers["create", "reserve"] = ServiceDownError("no answer")
    down = await master.post(path, {"meeting_generation": 1})
    assert (down.status_code, down.json()["error"]) == (503, "service_unreachable")
    asked.answers.clear()
    moved = await master.post(path, {"meeting_generation": 1})
    assert moved.json() == {
        "kind": "host",
        "connector": "c-reserve",
        "meeting_fallback": True,
        "meeting_generation": 2,
        "meeting_can_move": False,
    }
    # The same button pressed again moves nothing; the new one has nowhere to.
    again = await master.post(path, {"meeting_generation": 1})
    assert again.json() == moved.json() and len(await _rows(practice)) == 2
    last = await master.post(path, {"meeting_generation": 2})
    assert (last.status_code, last.json()["error"]) == (409, "no_next_service")


async def test_entering(people: Callable, asked: FakeConnector) -> None:
    master, stranger = await people("master"), await people()
    practice = await _published(master)
    path = f"{PRACTICES}/{practice}/meeting/entry"
    waits = await master.post(path)
    assert (waits.status_code, waits.json()["error"]) == (409, "entry_not_joinable")
    await poll_cycle()
    entered = await master.post(path)
    assert entered.json() == {"connector": "c-main", "data": {"into": "main-1"}}
    assert entered.headers["cache-control"] == "no-store"
    assert (await stranger.post(path)).json()["error"] == "entry_not_joinable"
    missing = await master.post(f"{PRACTICES}/{uuid4()}/meeting/entry")
    assert missing.status_code == 404
    assert (await master.client.post(path)).status_code == 401


async def test_entering_has_a_limit_a_person(
    people: Callable, asked: FakeConnector
) -> None:
    master, other = await people("master"), await people()
    practice = await _published(master)
    await poll_cycle()
    path = f"{PRACTICES}/{practice}/meeting/entry"
    allowed = settings.stream_entry_rate_limit_max_requests
    codes = [(await master.post(path)).status_code for _ in range(allowed + 1)]
    assert codes == [200] * allowed + [429]
    assert len(asked.asked("enter")) == allowed
    assert (await other.post(path)).status_code == 409


@pytest.mark.parametrize("status", ["draft", "deleted"])
async def test_what_is_not_there_is_not_entered(
    status: str, people: Callable, asked: FakeConnector
) -> None:
    master = await people("master")
    practice = await _published(master)
    await _practice_is(practice, status=status)
    entry = await master.client.get(
        f"{PRACTICES}/{practice}/entry", headers=master.headers
    )
    assert entry.status_code == 404
    for path, body in (("entry", None), ("move", {"meeting_generation": 1})):
        answer = await master.post(f"{PRACTICES}/{practice}/meeting/{path}", body)
        assert answer.status_code == 404


# -- 4. The page -----------------------------------------------------------------


async def _page(client: AsyncClient, practice: str, guest: str = "") -> Response:
    code = encode_practice_code(UUID(practice))
    return await client.get(f"/z/{code}{guest}", follow_redirects=False)


async def _press(client: AsyncClient, practice: str, **form: str) -> Response:
    code = encode_practice_code(UUID(practice))
    return await client.post(f"/z/{code}/guest", data=form, follow_redirects=False)


async def _names() -> int:
    async with get_session_factory()() as session:
        return await session.scalar(select(func.count(MeetingGuestName.id)))


async def test_the_page_lets_a_guest_in(
    people: Callable,
    client: AsyncClient,
    asked: FakeConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(asked, "guest_page", ("https://calls.test",))
    monkeypatch.setattr(asked, "guest_second_word", "Гость")
    master = await people("master")
    practice = await _published(master)
    code = encode_practice_code(UUID(practice))
    landing = await _page(client, practice)
    assert "Войти гостем" not in landing.text and "og:title" in landing.text
    await poll_cycle()
    landing = await _page(client, practice)
    assert "Войти гостем" in landing.text and f"/z/{code}/guest" in landing.text
    assert "form-action 'none'" in landing.headers["content-security-policy"]
    assert f"startapp=meeting__{code}" in landing.text

    before = await _names()
    page = await _page(client, practice, "/guest")
    assert await _names() == before + 1
    policy = page.headers["content-security-policy"]
    assert "form-action 'self' https://calls.test;" in policy
    assert "добавится «Гость»" in page.text
    assert page.headers["cache-control"] == "no-store"
    assert "calls.test" not in page.text
    shown = page.text.split("name='guest_name_id' value='")[1].split("'")[0]
    into = await _press(client, practice, guest_name_id=shown)
    assert into.status_code == 303
    assert into.headers["location"].startswith("https://calls.test/")
    assert into.headers["referrer-policy"] == "no-referrer" and into.text == ""
    await _press(client, practice, name="  Иван  Петров ", guest_name_id="junk")
    assert asked.asked("guest")[-1] == ("main", ("Иван Петров", None))
    assert await _names() == before + 1


async def test_a_service_with_a_screen_of_its_own_takes_no_guest_from_the_page(
    people: Callable, client: AsyncClient, asked: FakeConnector
) -> None:
    practice = await _published(await people("master"))
    await poll_cycle()
    landing = await _page(client, practice)
    assert "Войдите через приложение." in landing.text
    assert "Войти гостем" not in landing.text
    before = await _names()
    for answer in (
        await _page(client, practice, "/guest"),
        await _press(client, practice, name="Иван"),
    ):
        assert (answer.status_code, asked.asked("guest")) == (200, [])
        assert "Гостевой вход сейчас недоступен." in answer.text
    assert await _names() == before


async def test_what_the_page_says_of_the_rest(
    people: Callable,
    client: AsyncClient,
    asked: FakeConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(asked, "guest_page", ("https://calls.test",))
    master = await people("master")
    practice = await _published(master, price_cents=500, is_free=False)
    await poll_cycle()
    paid = await _page(client, practice)
    assert "Гостевой вход сейчас недоступен" in paid.text
    assert "Войти гостем" not in paid.text
    await _practice_is(practice, audience_kind="students")
    own = await _page(client, practice)
    title = (await master.get(f"{PRACTICES}/{practice}"))["title"]
    assert title in paid.text and title not in own.text
    assert title not in (await _page(client, practice, "/guest")).text
    await _practice_is(practice, audience_kind="public", status="cancelled")
    assert "Встреча отменена." in (await _page(client, practice)).text
    for gone in ("draft", "deleted"):
        await _practice_is(practice, status=gone)
        answer = await _page(client, practice)
        assert answer.status_code == 404 and title not in answer.text
    assert (await client.get("/z/not-a-code")).status_code == 404
    assert asked.asked("guest") == []


async def test_a_finished_practice_keeps_the_shared_way(
    people: Callable,
    client: AsyncClient,
    asked: FakeConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(asked, "guest_page", ("https://calls.test",))
    practice = await _published(await people("master"))
    await poll_cycle()
    await _meeting_is(practice, connector_data={"shared": "https://calls.test/all"})
    await _practice_is(practice, status="completed")
    before = await _names()
    page = await _page(client, practice, "/guest")
    assert (page.status_code, page.headers["location"]) == (
        307,
        "https://calls.test/all",
    )
    pressed = await _press(client, practice, name="Иван")
    assert (pressed.status_code, asked.asked("guest")) == (303, [])
    assert await _names() == before


# -- 5. A guest inside the app ---------------------------------------------------


async def test_a_guest_inside_the_app(
    people: Callable, client: AsyncClient, asked: FakeConnector
) -> None:
    practice = await _published(await people("master"))
    code = encode_practice_code(UUID(practice))
    path = f"/api/v1/guest/practices/{code}/meeting/entry"
    waits = await client.post(path, json={"name": "Іван"})
    assert (waits.status_code, waits.json()["error"]) == (
        409,
        "guest_entry_unavailable",
    )
    await poll_cycle()
    entered = await client.post(path, json={"name": " Іван "})
    assert entered.json() == {
        "connector": "c-main",
        "data": {"into": "main-1"},
        "guest_id": "g-new",
    }
    assert entered.headers["cache-control"] == "no-store"
    await client.post(path, json={"name": "Іван", "guest_id": "g-7"})
    assert [a for _, a in asked.asked("guest")] == [("Іван", None), ("Іван", "g-7")]
    nameless = await client.post(path, json={"name": "  "})
    assert nameless.json()["error"] == "guest_name_required"
    nothing = f"/api/v1/guest/practices/{encode_practice_code(uuid4())}/meeting/entry"
    assert (await client.post(nothing, json={"name": "Іван"})).status_code == 404


# -- 6. The admin ----------------------------------------------------------------


async def test_the_admin_sees_the_connected_services(
    people: Callable, asked: FakeConnector, monkeypatch: pytest.MonkeyPatch
) -> None:
    master, admin = await people("master"), await people("admin")
    practice = await _published(master)
    await poll_cycle()
    await _practice_is(practice, status="live")
    listed = (service("main", 1, None), service("reserve", 2, 1))
    problem = "stream connection third: order is not a whole number from 1"
    monkeypatch.setattr(
        connected, "_reading", Reading(connections=listed, problems=(problem,))
    )
    seen = await admin.get("/api/v1/admin/stream-services")
    mine = [s["now"] for s in seen["services"]]
    assert mine[0] >= 1
    assert seen["problems"] == [problem]
    assert [{**s, "now": 0} for s in seen["services"]] == [
        {"name": "main", "order": 1, "connector": "c-main", "limit": None, "now": 0},
        {"name": "reserve", "order": 2, "connector": "c-reserve", "limit": 1, "now": 0},
    ]
    refused = await master.client.get(
        "/api/v1/admin/stream-services", headers=master.headers
    )
    assert refused.status_code == 403


async def test_the_admin_reads_the_attendance_of_every_meeting(
    people: Callable, asked: FakeConnector
) -> None:
    master, admin, person = (
        await people("master"),
        await people("admin"),
        await people(),
    )
    practice = await _published(master)
    path = f"/api/v1/admin/practices/{practice}/attendance"
    await poll_cycle()
    await master.post(f"{PRACTICES}/{practice}/meeting/move", {"meeting_generation": 1})
    old, new = await _rows(practice)
    async with get_session_factory()() as session:
        booking = Booking(
            practice_id=UUID(practice),
            user_id=person.id,
            status="attended",
            minutes_present=41,
            attendance_decided_via="service_report",
        )
        known = MeetingParticipant(
            meeting_id=new.id, user_id=person.id, contact_email="a@b.c"
        )
        session.add_all([booking, known])
        await session.flush()
        session.add_all(
            [
                MeetingPresence(meeting_id=old.id, contact_email="stranger@b.c"),
                MeetingPresence(meeting_id=new.id, participant_id=known.id),
            ]
        )
        await session.commit()
    seen = await admin.get(path)
    assert [
        (m["generation"], m["connection"], m["status"]) for m in seen["meetings"]
    ] == [
        (1, "main", "moved"),
        (2, "reserve", "active"),
    ]
    assert seen["report_ingested"] is False
    assert [
        (b["minutes_present"], b["attendance_decided_via"]) for b in seen["bookings"]
    ] == [(41, "service_report")]
    assert [u["contact_email"] for u in seen["unmatched"]] == ["stranger@b.c"]
    roster = await master.get(f"{PRACTICES}/{practice}/attendance")
    assert roster["unmatched_count"] == seen["unmatched_count"] == 1
