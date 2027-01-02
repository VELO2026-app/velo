# =============================================================================
# BE-348 -- the reminder three days before a session: to the participant,
# with the moment until which he may cancel for nothing, and to the master
# whose session somebody is booked on
# =============================================================================
#
# telegram_id band: 84680-84799.
#
# WHAT IS ASKED is what stands in the end, so the outbox is read the way
# comms reads it (_live): in id order, a reminder_cancel closing the jobs of
# its types, correlation and target, and a key used twice being an error --
# comms holds a key forever, and the second job would never come to be.
# =============================================================================

from collections.abc import AsyncGenerator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
import yaml
from httpx import AsyncClient
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.core.events.reminders import (
    BOOKED_ACT,
    BOOKING_REMINDER_TYPES,
    MASTER_REMINDER_3D_TYPE,
    MASTER_REMINDER_TYPE,
    MASTER_REMINDER_TYPES,
    REMINDER_3D_PAST_DEADLINE_TYPE,
    REMINDER_3D_TYPE,
    format_event_time,
    schedule_booking_reminders,
)
from app.modules.bookings import service as booking_service
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.masters.groups_models import MasterStudentJoin
from app.modules.practices.models import Practice
from app.modules.schools import service as school_service
from app.modules.stream.models import MeetingGuestName
from app.modules.stream.move import _tell_moved
from app.modules.users.models import User, UserRole
from scripts.check_comms_texts import find
from tests.be254_world import admin, person, school
from tests.helpers import InstanceValues, full_cleanup_range
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 84680, 84799

PRACTICES = "/api/v1/practices"
BOOKINGS = "/api/v1/bookings"

MASTER_ZONE, CLIENT_ZONE = "Europe/Kyiv", "Asia/Tokyo"
THREE_DAYS = timedelta(days=3)
_TYPES = {*BOOKING_REMINDER_TYPES, *MASTER_REMINDER_TYPES}
_OF_24H = {"booking.reminder_24h", "booking.reminder_1h", "booking.reminder_10m"}


@pytest.fixture(autouse=True)
async def _world_of_the_band(
    db_session: AsyncSession,
    instance_values: InstanceValues,
) -> AsyncGenerator[None, None]:
    await instance_values(cancellation_deadline_hours=24)
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()


@dataclass
class _W:
    master: dict
    ira: dict
    oleg: dict


@pytest.fixture
async def w(client: AsyncClient) -> _W:
    """A master in Kyiv; Ira, who reads Tokyo's clock; Oleg."""
    world = _W(
        master=await person(
            client,
            BAND_MIN,
            "Maria",
            role=UserRole.MASTER,
            profile={"display_name": "Studio Maria", "methods": ["yoga"]},
        ),
        ira=await person(client, BAND_MIN + 1, "Ira"),
        oleg=await person(client, BAND_MIN + 2, "Oleg"),
    )
    async with get_session_factory()() as s:
        await s.execute(
            update(User).where(User.id == world.ira["id"]).values(timezone=CLIENT_ZONE)
        )
        await s.commit()
    return world


def _in(**delta: float) -> datetime:
    return (datetime.now(UTC) + timedelta(**delta)).replace(microsecond=0)


async def _ok(call, status: int = 200) -> dict:
    resp = await call
    assert resp.status_code == status, resp.text
    return resp.json() if resp.content else {}


async def _published(
    client: AsyncClient, who: dict, at: datetime, **over: object
) -> str:
    body = {
        "practice_type": "live",
        "direction": "yoga",
        "difficulty": "beginner",
        "title": f"Hour {uuid4().hex[:8]}",
        "description": "x",
        "scheduled_at": at.isoformat(),
        "duration_minutes": 60,
        "timezone": MASTER_ZONE,
        "is_free": True,
        "price_cents": 0,
        **over,
    }
    made = await _ok(client.post(PRACTICES, headers=who["h"], json=body), 201)
    await _ok(
        client.patch(
            f"{PRACTICES}/{made['id']}",
            headers=who["h"],
            json={"status": "scheduled"},
        )
    )
    return made["id"]


async def _book(client: AsyncClient, who: dict, pid: str) -> str:
    return (
        await _ok(
            client.post(BOOKINGS, headers=who["h"], json={"practice_id": pid}),
            201,
        )
    )["id"]


async def _leave(client: AsyncClient, who: dict, booking: str) -> None:
    resp = await client.delete(f"{BOOKINGS}/{booking}", headers=who["h"])
    assert resp.status_code in (200, 204), resp.text


async def _move(client: AsyncClient, w: _W, pid: str, at: datetime) -> None:
    await _ok(
        client.patch(
            f"{PRACTICES}/{pid}",
            headers=w.master["h"],
            json={"scheduled_at": at.isoformat()},
        )
    )


async def _live(pid: str, who: dict | None = None) -> dict[str, dict]:
    """The reminders of the practice still to be sent, type -> request; of
    one person when `who` (without him no type may stand for two people)."""
    async with get_session_factory()() as s:
        rows = list(await s.scalars(select(OutboxEvent).order_by(OutboxEvent.id)))
    keys: set[str] = set()
    jobs: list[dict] = []
    for row in rows:
        p = row.payload
        if row.event_type == "reminder_cancel":
            jobs = [
                j
                for j in jobs
                if not (
                    j["type"] in p["types"]
                    and j["correlation"] == p["correlation"]
                    and p.get("target_value") in (None, j["target_value"])
                )
            ]
        elif (
            p.get("type") in _TYPES and p["action_data"]["params"]["practice_id"] == pid
        ):
            assert p["idempotency_key"] not in keys, p["idempotency_key"]
            keys.add(p["idempotency_key"])
            jobs.append(p)
    if who is not None:
        jobs = [j for j in jobs if j["target_value"] == str(who["id"])]
    live = {j["type"]: j for j in jobs}
    assert len(live) == len(jobs), [j["type"] for j in jobs]
    return live


def _when(request: dict, field: str) -> datetime:
    return datetime.fromisoformat(request[field])


async def _booked_rows(pid: str) -> int:
    async with get_session_factory()() as s:
        return len(
            list(
                await s.scalars(
                    select(Booking.id).where(
                        Booking.practice_id == UUID(pid),
                        Booking.status == BookingStatus.CONFIRMED.value,
                    )
                )
            )
        )


# ---------------------------------------------------------------------------
# 1. A booking
# ---------------------------------------------------------------------------


async def test_booked_a_week_ahead_both_are_reminded_three_days_before(
    client: AsyncClient,
    w: _W,
) -> None:
    """The participant in his zone, with the moment of the free cancellation,
    until which the reminder lives; the master in the practice's, until the
    start. Before the booking the master had the hour's one alone."""
    at = _in(days=7)
    pid = await _published(client, w.master, at)
    assert set(await _live(pid)) == {MASTER_REMINDER_TYPE}
    booking = await _book(client, w.ira, pid)

    mine = await _live(pid, w.ira)
    assert set(mine) == {REMINDER_3D_TYPE, *_OF_24H}
    ours = mine[REMINDER_3D_TYPE]
    assert _when(ours, "scheduled_at") == at - THREE_DAYS
    assert _when(ours, "expiry_at") == at - timedelta(hours=24)
    assert ours["correlation"] == f"booking:{booking}"
    data = dict(ours["action_data"])
    title = data.pop("practice_title")
    assert data == {
        "action": "open_practice",
        "params": {"practice_id": pid},
        "master_name": "Studio Maria",
        "scheduled_at": format_event_time(at, CLIENT_ZONE),
        "free_cancel_until": format_event_time(at - timedelta(hours=24), CLIENT_ZONE),
    }

    masters = await _live(pid, w.master)
    assert set(masters) == set(MASTER_REMINDER_TYPES)
    his = masters[MASTER_REMINDER_3D_TYPE]
    assert _when(his, "scheduled_at") == at - THREE_DAYS
    assert _when(his, "expiry_at") == at
    assert his["correlation"] == f"practice:{pid}"
    assert his["action_data"] == {
        "action": "open_practice",
        "params": {"practice_id": pid},
        "practice_title": title,
        "scheduled_at": format_event_time(at, MASTER_ZONE),
    }


@pytest.mark.parametrize(
    ("ahead", "reminded"),
    [
        (THREE_DAYS + timedelta(seconds=360), True),
        (THREE_DAYS + timedelta(seconds=270), False),
        (THREE_DAYS, False),
        (timedelta(days=2), False),
        (timedelta(minutes=30), False),
    ],
    ids=["past the lead", "inside the lead", "three days", "two days", "half an hour"],
)
async def test_who_booked_late_is_not_reminded_of_it(
    client: AsyncClient,
    w: _W,
    ahead: timedelta,
    reminded: bool,
) -> None:
    """More than three days and the 300 seconds of the least lead, or
    neither is; the rest of the series is as it was."""
    pid = await _published(client, w.master, _in(days=7))
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice)
            .where(Practice.id == UUID(pid))
            .values(scheduled_at=datetime.now(UTC) + ahead)
        )
        await s.commit()
    await _book(client, w.ira, pid)
    live = await _live(pid)
    assert (REMINDER_3D_TYPE in live) is reminded
    assert (MASTER_REMINDER_3D_TYPE in live) is reminded
    assert REMINDER_3D_PAST_DEADLINE_TYPE not in live
    assert "booking.reminder_10m" in live


# ---------------------------------------------------------------------------
# 2. The deadline
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("hours", [0, 1, 24, 71, 72, 73, 720])
async def test_the_deadline_chooses_the_type(
    client: AsyncClient,
    w: _W,
    instance_values: InstanceValues,
    hours: int,
) -> None:
    """While it is still to come three days before, its moment is in the
    text and ends the reminder's life -- 0 hours is the start itself. At 72
    hours it is over to the second: the other type, which says nothing of it
    and lives until the start."""
    await instance_values(cancellation_deadline_hours=hours)
    at = _in(days=40)
    pid = await _published(client, w.master, at)
    await _book(client, w.ira, pid)
    live = await _live(pid, w.ira)
    if hours < 72:
        assert set(live) == {REMINDER_3D_TYPE, *_OF_24H}
        until = at - timedelta(hours=hours)
        sent = live[REMINDER_3D_TYPE]
        assert sent["action_data"]["free_cancel_until"] == (
            format_event_time(until, CLIENT_ZONE)
        )
        assert _when(sent, "expiry_at") == until
    else:
        assert set(live) == {REMINDER_3D_PAST_DEADLINE_TYPE, *_OF_24H}
        sent = live[REMINDER_3D_PAST_DEADLINE_TYPE]
        assert "free_cancel_until" not in sent["action_data"]
        assert _when(sent, "expiry_at") == at
    # The rest lives until the start, whatever the deadline.
    assert {_when(live[t], "expiry_at") for t in _OF_24H} == {at}
    assert _when(sent, "scheduled_at") == at - THREE_DAYS
    # comms refuses a request that would end before it is due.
    assert _when(sent, "expiry_at") > _when(sent, "scheduled_at")


async def test_a_deadline_changed_later_is_the_next_reminders(
    client: AsyncClient,
    w: _W,
    instance_values: InstanceValues,
) -> None:
    """Owner, 30.12: what is scheduled goes with the old one (KNOWN CEILING
    in reminders.py); a booking and a move after the change take the new."""
    at = _in(days=10)
    pid = await _published(client, w.master, at)
    await _book(client, w.ira, pid)
    await instance_values(cancellation_deadline_hours=48)
    await _book(client, w.oleg, pid)

    async def _until(who: dict) -> datetime:
        return _when((await _live(pid, who))[REMINDER_3D_TYPE], "expiry_at")

    assert await _until(w.ira) == at - timedelta(hours=24)
    assert await _until(w.oleg) == at - timedelta(hours=48)
    later = at + timedelta(days=1)
    await _move(client, w, pid, later)
    assert await _until(w.ira) == later - timedelta(hours=48)


async def test_quiet_hours_hold_all_three(db_session: AsyncSession) -> None:
    """They wait for the person's hours, as _24h does: comms' default, never
    written out -- `bypass` is the hour's reminders' alone. The category is
    the one of the family, so its switch silences them too."""
    types = yaml.safe_load(find("comms-profile/types.yaml").read_text())["types"]
    for ours, like in (
        (REMINDER_3D_TYPE, "booking.reminder_24h"),
        (REMINDER_3D_PAST_DEADLINE_TYPE, "booking.reminder_24h"),
    ):
        assert types[ours] == types[like]
    hour = dict(types[MASTER_REMINDER_TYPE])
    assert hour.pop("recipient_schedule") == "bypass"
    assert types[MASTER_REMINDER_3D_TYPE] == hour


# ---------------------------------------------------------------------------
# 3. A move
# ---------------------------------------------------------------------------


async def test_a_move_takes_both_along(client: AsyncClient, w: _W) -> None:
    """Later, and back to the very first time: one of each stands, for the
    last time, under a key of its own (_live)."""
    at = _in(days=10)
    pid = await _published(client, w.master, at)
    await _book(client, w.ira, pid)
    for new in (at + timedelta(days=5), at):
        await _move(client, w, pid, new)
        mine, his = await _live(pid, w.ira), await _live(pid, w.master)
        assert set(mine) == {REMINDER_3D_TYPE, *_OF_24H}
        assert set(his) == set(MASTER_REMINDER_TYPES)
        for sent in (mine[REMINDER_3D_TYPE], his[MASTER_REMINDER_3D_TYPE]):
            assert _when(sent, "scheduled_at") == new - THREE_DAYS
        assert mine[REMINDER_3D_TYPE]["action_data"]["free_cancel_until"] == (
            format_event_time(new - timedelta(hours=24), CLIENT_ZONE)
        )


async def test_a_move_closer_than_three_days_leaves_none(
    client: AsyncClient,
    w: _W,
) -> None:
    """The pair: moved away again, both have one."""
    pid = await _published(client, w.master, _in(days=10))
    await _book(client, w.ira, pid)
    await _move(client, w, pid, _in(days=2))
    assert set(await _live(pid)) == {*_OF_24H, MASTER_REMINDER_TYPE}
    await _move(client, w, pid, _in(days=9))
    assert {REMINDER_3D_TYPE, MASTER_REMINDER_3D_TYPE} <= set(await _live(pid))


async def test_a_move_of_an_empty_session_reminds_of_the_hour_alone(
    client: AsyncClient,
    w: _W,
) -> None:
    pid = await _published(client, w.master, _in(days=10))
    await _move(client, w, pid, _in(days=12))
    assert set(await _live(pid)) == {MASTER_REMINDER_TYPE}


async def test_a_move_to_another_service_changes_nothing(
    client: AsyncClient,
    w: _W,
) -> None:
    pid = await _published(client, w.master, _in(days=10))
    await _book(client, w.ira, pid)
    before = await _live(pid)
    async with get_session_factory()() as s:
        await _tell_moved(await s.get(Practice, UUID(pid)), 1, s)
        await s.commit()
    assert await _live(pid) == before


# ---------------------------------------------------------------------------
# 4. Who leaves, and who comes again
# ---------------------------------------------------------------------------


async def test_the_masters_stands_until_the_last_booking_leaves(
    client: AsyncClient,
    w: _W,
) -> None:
    """Two booked: the first to come leaves, his own go, the master's stays;
    the last leaves, and the master keeps the hour's one alone. Somebody
    books again: the master's is back, under another key (_live) -- and once,
    however many book after him."""
    pid = await _published(client, w.master, _in(days=10))
    first, second = await _book(client, w.ira, pid), await _book(client, w.oleg, pid)
    whole = set(MASTER_REMINDER_TYPES)
    assert set(await _live(pid, w.master)) == whole

    await _leave(client, w.ira, first)
    assert await _live(pid, w.ira) == {}
    assert set(await _live(pid, w.oleg)) == {REMINDER_3D_TYPE, *_OF_24H}
    assert set(await _live(pid, w.master)) == whole

    await _leave(client, w.oleg, second)
    assert set(await _live(pid)) == {MASTER_REMINDER_TYPE}

    await _book(client, w.ira, pid)
    assert set(await _live(pid, w.ira)) == {REMINDER_3D_TYPE, *_OF_24H}
    assert set(await _live(pid, w.master)) == whole
    await _book(client, w.oleg, pid)
    assert set(await _live(pid, w.master)) == whole


async def _tie(w: _W, *people: dict) -> None:
    async with get_session_factory()() as s:
        for who in people:
            s.add(
                MasterStudentJoin(master_id=w.master["id"], student_user_id=who["id"])
            )
        await s.commit()


@pytest.mark.parametrize("others", [0, 1], ids=["the last", "one stays"])
@pytest.mark.parametrize("by", ["master", "school"])
async def test_a_block_leaves_the_masters_only_with_somebody_booked(
    client: AsyncClient,
    w: _W,
    by: str,
    others: int,
) -> None:
    """Two sessions, so each is counted by itself: Oleg, if anybody, is
    booked on the first."""
    curator = await person(
        client,
        BAND_MIN + 3,
        "Kira",
        role=UserRole.MASTER,
        profile={},
    )
    sid = await school(curator, "School 348", masters=[w.master], students=[w.ira])
    await _tie(w, w.ira)
    pids = [
        await _published(client, w.master, _in(days=d), school_id=str(sid))
        for d in (10, 11)
    ]
    for pid in pids:
        await _book(client, w.ira, pid)
    if others:
        await _book(client, w.oleg, pids[0])

    if by == "master":
        resp = await client.post(
            f"/api/v1/masters/me/students/{w.ira['id']}/block",
            headers=w.master["h"],
        )
        assert resp.status_code in (200, 201, 204), resp.text
    else:
        async with get_session_factory()() as s:
            await school_service.block_school_member(
                curator["id"],
                sid,
                w.ira["id"],
                s,
                actor=await s.get(User, curator["id"]),
            )
            await s.commit()

    for pid, left in zip(pids, (others, 0), strict=True):
        assert await _booked_rows(pid) == left
        assert await _live(pid, w.ira) == {}
        assert set(await _live(pid, w.master)) == (
            set(MASTER_REMINDER_TYPES) if left else {MASTER_REMINDER_TYPE}
        )


@pytest.mark.parametrize("by", ["master", "curator", "admin"])
async def test_a_cancelled_session_reminds_nobody(
    client: AsyncClient,
    w: _W,
    by: str,
) -> None:
    curator = await person(
        client,
        BAND_MIN + 3,
        "Kira",
        role=UserRole.MASTER,
        profile={},
    )
    sid = await school(curator, "School 348", masters=[w.master])
    pid = await _published(client, w.master, _in(days=10), school_id=str(sid))
    await _book(client, w.ira, pid)
    await _book(client, w.oleg, pid)
    if by == "admin":
        boss = await admin(client, BAND_MIN + 4)
        call = client.post(
            f"/api/v1/admin/practices/{pid}/cancel",
            headers=boss["h"],
            json={},
        )
    else:
        who = w.master if by == "master" else curator
        call = client.post(f"{PRACTICES}/{pid}/cancel", headers=who["h"], json={})
    resp = await call
    assert resp.status_code in (200, 204), resp.text
    assert await _live(pid) == {}


# ---------------------------------------------------------------------------
# 5. The kinds of a session and of a booking
# ---------------------------------------------------------------------------


async def test_each_session_of_a_series_by_its_own_first_booking(
    client: AsyncClient,
    w: _W,
) -> None:
    root = await _published(
        client,
        w.master,
        _in(days=7),
        practice_type="series",
        recurrence={"period": "daily", "end": "after_count", "count": 3},
    )
    async with get_session_factory()() as s:
        children = [
            str(pid)
            for pid in await s.scalars(
                select(Practice.id)
                .where(Practice.parent_practice_id == UUID(root))
                .order_by(Practice.scheduled_at)
            )
        ]
    assert len(children) >= 2
    await _book(client, w.ira, children[0])
    assert set(await _live(children[0], w.master)) == set(MASTER_REMINDER_TYPES)
    assert set(await _live(children[0], w.ira)) == {REMINDER_3D_TYPE, *_OF_24H}
    for pid in (root, *children[1:]):
        assert set(await _live(pid)) == {MASTER_REMINDER_TYPE}


async def test_a_one_on_one(client: AsyncClient, w: _W) -> None:
    """Nobody until its addressee books it: he is not booked by being named."""
    await _tie(w, w.ira)
    pid = await _published(
        client,
        w.master,
        _in(days=7),
        practice_type="one_on_one",
        addressee_user_id=str(w.ira["id"]),
    )
    assert set(await _live(pid)) == {MASTER_REMINDER_TYPE}
    await _book(client, w.ira, pid)
    assert set(await _live(pid)) == {
        REMINDER_3D_TYPE,
        *_OF_24H,
        *MASTER_REMINDER_TYPES,
    }


async def test_a_session_of_a_company(client: AsyncClient, w: _W) -> None:
    sid = await school(w.master, "Company 348", students=[w.ira])
    async with get_session_factory()() as s:
        (await s.get(school_service.School, sid)).is_closed = True
        await s.commit()
    pid = await _published(client, w.master, _in(days=7), school_id=str(sid))
    await _book(client, w.ira, pid)
    assert set(await _live(pid)) == {
        REMINDER_3D_TYPE,
        *_OF_24H,
        *MASTER_REMINDER_TYPES,
    }


async def test_a_seat_off_the_waitlist(client: AsyncClient, w: _W) -> None:
    """The other way to a booking. The only seat is freed -- the master's
    goes with it -- and taken by the one who waited: it is back."""
    pid = await _published(client, w.master, _in(days=7), max_participants=1)
    booking = await _book(client, w.oleg, pid)
    place = await _ok(
        client.post(f"{PRACTICES}/{pid}/waitlist", headers=w.ira["h"]), 201
    )
    await _leave(client, w.oleg, booking)
    assert set(await _live(pid)) == {MASTER_REMINDER_TYPE}
    await _ok(
        client.post(f"/api/v1/waitlist/{place['id']}/confirm", headers=w.ira["h"]),
        201,
    )
    assert set(await _live(pid)) == {
        REMINDER_3D_TYPE,
        *_OF_24H,
        *MASTER_REMINDER_TYPES,
    }


async def test_a_guest_is_no_booking(client: AsyncClient, w: _W) -> None:
    """A guest of the meeting's address has no booking: he is not reminded,
    and does not make the session booked, nor does a move."""
    pid = await _published(client, w.master, _in(days=7))
    async with get_session_factory()() as s:
        s.add(MeetingGuestName(practice_id=UUID(pid), display_name="Guest 348"))
        await s.commit()
    await _move(client, w, pid, _in(days=8))
    assert set(await _live(pid)) == {MASTER_REMINDER_TYPE}


async def test_a_booking_of_before_has_none_until_a_move(
    client: AsyncClient,
    w: _W,
) -> None:
    """Owner, 30.12: nothing is made up for the bookings that were there.
    Whoever books beside them has his own, the master none -- it is not the
    first booking; a move gives everybody theirs."""
    pid = await _published(client, w.master, _in(days=10))
    async with get_session_factory()() as s:
        s.add(
            Booking(
                practice_id=UUID(pid),
                user_id=w.ira["id"],
                status=BookingStatus.CONFIRMED.value,
            )
        )
        await s.commit()
    await _book(client, w.oleg, pid)
    assert await _live(pid, w.ira) == {}
    assert REMINDER_3D_TYPE in await _live(pid, w.oleg)
    assert set(await _live(pid, w.master)) == {MASTER_REMINDER_TYPE}
    await _move(client, w, pid, _in(days=12))
    assert REMINDER_3D_TYPE in await _live(pid, w.ira)
    assert set(await _live(pid, w.master)) == set(MASTER_REMINDER_TYPES)


# ---------------------------------------------------------------------------
# 6. Two at once
# ---------------------------------------------------------------------------


def _booking_by(who: dict, pid: str):
    async def call(session: AsyncSession):
        return await booking_service.create_booking(
            await session.get(User, who["id"]),
            UUID(pid),
            session,
        )

    return call


async def test_two_first_bookings_at_once_remind_the_master_once(
    client: AsyncClient,
    w: _W,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The second waits for the practice and counts the first one's booking."""
    pid = await _published(client, w.master, _in(days=7))
    result = await race(
        monkeypatch,
        holder=_booking_by(w.ira, pid),
        pause_in=(booking_service, "announce_booking_confirmed"),
        rival=_booking_by(w.oleg, pid),
    )
    assert_no_deadlock(result)
    assert await _booked_rows(pid) == 2
    # _live: a second one of the type would fail it.
    assert set(await _live(pid, w.master)) == set(MASTER_REMINDER_TYPES)


async def test_the_last_leaves_as_another_comes(
    client: AsyncClient,
    w: _W,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The one who comes waits: the cancellation is counted to nobody, his
    booking is the first, and the master's stands after both."""
    pid = await _published(client, w.master, _in(days=7))
    booking = await _book(client, w.ira, pid)

    async def _leaves(session: AsyncSession):
        return await booking_service.cancel_booking(
            UUID(booking),
            await session.get(User, w.ira["id"]),
            session,
        )

    result = await race(
        monkeypatch,
        holder=_leaves,
        pause_in=(booking_service, "drop_master_reminder_if_empty"),
        rival=_booking_by(w.oleg, pid),
    )
    assert_no_deadlock(result)
    assert await _booked_rows(pid) == 1
    assert set(await _live(pid, w.master)) == set(MASTER_REMINDER_TYPES)


async def test_the_same_act_repeated_is_the_same_job(db_session: AsyncSession) -> None:
    """One fact twice, one key each: comms keeps one job of the two."""
    ids = {k: str(uuid4()) for k in ("booking_id", "user_id", "practice_id")}
    for _ in range(2):
        assert (
            await schedule_booking_reminders(
                db_session,
                **ids,
                practice_title="T",
                master_name="M",
                scheduled_at=datetime(2126, 5, 1, 12, tzinfo=UTC),
                act=BOOKED_ACT,
                timezone="UTC",
                cancellation_deadline_hours=24,
            )
            == 4
        )
    keys = [
        row.payload["idempotency_key"]
        for row in await db_session.scalars(
            select(OutboxEvent).where(
                OutboxEvent.payload["target_value"].astext == ids["user_id"]
            )
        )
    ]
    assert len(keys) == 8 and len(set(keys)) == 4
    await db_session.rollback()
