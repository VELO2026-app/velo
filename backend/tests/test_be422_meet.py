# =============================================================================
# BE-308, BE-400, BE-401, BE-422 -- the connector of meet
# (app/modules/stream/connectors/meet), against a fake by contract MEET API v1
# (tests/meet_stub.py)
# =============================================================================
#
# What is pinned here:
#   1. the requests: the key, /v1, wait_for_host on a creation alone, the end
#      plus an hour, one key a generation;
#   2. meet's answers in the core's words: down, refused, final, gone, anew;
#   3. the entry: whole, on the connection's calls domain, or refused; meet's
#      refusals the person is told of; a guest stays one person;
#   4. the feed: each event once, the bookmark with it, the first `closed`;
#      a lost bookmark; the pauses; one reader a connection;
#   5. presence: the union of a person's intervals, the host left out.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import delete, select

from app.core.database import get_engine, get_session_factory
from app.core.exceptions import VeloError
from app.modules.practices.models import Practice
from app.modules.stream.connectors.meet import client as meet
from app.modules.stream.connectors.meet import feed
from app.modules.stream.connectors.meet.connector import (
    CONNECTOR,
    SETTLE,
    guest_participant_id,
)
from app.modules.stream.connectors.meet.models import MeetEvent, MeetFeedCursor
from app.modules.stream.connectors.meet.presence import (
    presence_intervals,
    union_seconds,
)
from app.modules.stream.contract import (
    Person,
    ServiceDownError,
    ServiceRefusedError,
    Terms,
)
from app.modules.stream.models import PracticeMeeting
from tests.meet_stub import CALLS, DROP, KEY, FakeMeet, service
from tests.stream_world import World

T = datetime(2026, 12, 22, 10, 0, tzinfo=UTC)
# The year of the practices here: the next one, whenever the suite runs -- the
# service refuses a practice that is over (BE-447).
YEAR = datetime.now(UTC).year + 1


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> FakeMeet:
    stub = FakeMeet()
    monkeypatch.setattr(meet, "_transport", stub.transport())
    return stub


@pytest.fixture
async def world() -> AsyncGenerator[World, None]:
    made = World()
    await made.begin()
    yield made
    await made.end()


@pytest.fixture
async def own_feed() -> AsyncGenerator[None, None]:
    async def clean() -> None:
        async with get_session_factory()() as session:
            await session.execute(delete(MeetEvent))
            await session.execute(delete(MeetFeedCursor))
            await session.commit()

    await clean()
    yield
    await clean()


def _terms(**more: object) -> Terms:
    given = {
        "practice_id": uuid4(),
        "generation": 1,
        "title": "Ранок",
        "starts_at": datetime(YEAR, 1, 2, 3, 4, 5, 678, tzinfo=UTC),
        "duration_minutes": 60,
        "timezone": "Europe/Kyiv",
        "places": 12,
    }
    return Terms(**{**given, **more})


def _person(**more: object) -> Person:
    given = {
        "user_id": uuid4(),
        "is_host": False,
        "first_name": "Олена",
        "last_name": "К",
        "display_name": "Олена К",
    }
    return Person(**{**given, **more})


# -- 1. The requests -------------------------------------------------------------


async def test_a_creation_by_the_contract(fake: FakeMeet) -> None:
    terms = _terms(generation=3)
    made = await CONNECTOR.create(service(), terms)
    [(method, path, body)] = fake.calls
    assert (method, path) == ("POST", "/v1/meetings")
    assert body == {
        "closes_at": f"{YEAR}-01-02T05:04:05Z",
        "max_participants": 12,
        "wait_for_host": True,
        "creation_key": f"{terms.practice_id}:3",
    }
    assert made.external_id in fake.meetings and made.data == {}
    # A repeat -- the answer was lost -- is the same meeting.
    assert (await CONNECTOR.create(service(), terms)).external_id == made.external_id
    assert len(fake.meetings) == 1


async def test_a_change_and_a_close(fake: FakeMeet) -> None:
    made = await CONNECTOR.create(service(), _terms())
    changed = await CONNECTOR.change(service(), made, _terms(places=9))
    assert changed.data is None and not changed.entry_urls
    [(_, path, body)] = fake.calls_to("PATCH", "/v1/")
    assert path == f"/v1/meetings/{made.external_id}"
    assert body == {"closes_at": f"{YEAR}-01-02T05:04:05Z", "max_participants": 9}
    await CONNECTOR.close(service(), made)
    await CONNECTOR.close(service(), made)
    assert fake.meetings[made.external_id]["closed_by"] == "consumer"


# -- 2. The answers --------------------------------------------------------------


async def _refused(call) -> ServiceRefusedError:
    with pytest.raises(ServiceRefusedError) as refused:
        await call
    return refused.value


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(503, json={"error": {"code": "unavailable"}}),
        httpx.Response(503, text="gateway"),
        httpx.Response(500, text="boom"),
        httpx.Response(502, json={"error": {"code": "bad_gateway"}}),
    ],
)
async def test_meet_down(fake: FakeMeet, answer: httpx.Response) -> None:
    fake.queued.append(answer)
    with pytest.raises(ServiceDownError):
        await CONNECTOR.create(service(), _terms())


async def test_no_answer_is_down(monkeypatch: pytest.MonkeyPatch) -> None:
    def broken(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout(f"no answer, {KEY}", request=request)

    monkeypatch.setattr(meet, "_transport", httpx.MockTransport(broken))
    with pytest.raises(ServiceDownError) as down:
        await CONNECTOR.create(service(), _terms())
    assert down.value.reason == "unavailable: unreachable"


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(200, text="not json"),
        httpx.Response(200, json={}),
        httpx.Response(201, json={"id": ""}),
        httpx.Response(201, json={"id": "x" * 129}),
        httpx.Response(409, json={"error": {}}),
    ],
)
async def test_an_answer_not_of_the_contract_is_not_down(
    fake: FakeMeet, answer: httpx.Response
) -> None:
    """meet answered, and may have made the meeting: the creation does not go
    on to the next service."""
    fake.queued.append(answer)
    error = await _refused(CONNECTOR.create(service(), _terms()))
    assert not (error.final or error.gone or error.anew)


async def test_a_wrong_key_is_no_reason_to_give_up(
    fake: FakeMeet, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake.key = "another"
    error = await _refused(CONNECTOR.create(service(), _terms()))
    assert error.reason == "401 unauthorized"
    assert not (error.final or error.gone)


async def test_a_key_used_with_other_terms_starts_anew(fake: FakeMeet) -> None:
    terms = _terms()
    await CONNECTOR.create(service(), terms)
    other = _terms(practice_id=terms.practice_id, places=13)
    assert (await _refused(CONNECTOR.create(service(), other))).anew is True


async def test_a_practice_over_is_not_asked_for(fake: FakeMeet) -> None:
    ended = datetime.now(UTC) - timedelta(minutes=121)
    error = await _refused(CONNECTOR.create(service(), _terms(starts_at=ended)))
    assert error.final is True and fake.calls == []
    # An hour after its end is still a meeting's life.
    running = datetime.now(UTC) - timedelta(minutes=119)
    assert await CONNECTOR.create(service(), _terms(starts_at=running))


async def test_what_a_change_and_a_close_cannot_do(fake: FakeMeet) -> None:
    made = await CONNECTOR.create(service(), _terms())
    past = _terms(starts_at=datetime.now(UTC) - timedelta(hours=9))
    error = await _refused(CONNECTOR.change(service(), made, past))
    assert (error.reason, error.final) == ("422 invalid field=closes_at", True)
    await CONNECTOR.close(service(), made)
    assert (await _refused(CONNECTOR.change(service(), made, _terms()))).final
    fake.gone.add(made.external_id)
    assert (await _refused(CONNECTOR.change(service(), made, _terms()))).gone
    assert (await _refused(CONNECTOR.close(service(), made))).gone


# -- 3. The entry ----------------------------------------------------------------


async def test_an_entry_comes_back_whole(fake: FakeMeet) -> None:
    made = await CONNECTOR.create(service(), _terms())
    host, person = _person(is_host=True, display_name="Майк"), _person()
    first = await CONNECTOR.enter(service(), made, host)
    again = await CONNECTOR.enter(service(), made, host)
    await CONNECTOR.enter(service(), made, person)
    assert first["a_field_velo_does_not_know"] == 1
    assert first["service_url"].startswith(f"https://{CALLS}/")
    assert first["token"] != again["token"]
    bodies = [b for _, p, b in fake.calls if p.endswith("/entries")]
    assert bodies[0] == {
        "participant_id": str(host.user_id),
        "role": "host",
        "display_name": "Майк",
    }
    assert (bodies[2]["role"], bodies[2]["display_name"]) == ("participant", "Олена К")


@pytest.mark.parametrize(
    "override",
    [
        {"service_url": "https://evil.test/http-bind"},
        {"service_url": f"https://{CALLS}.evil.test/"},
        {"service_url": f"https://{CALLS}@evil.test/"},
        {"service_url": f"https://u:p@{CALLS}/"},
        {"service_url": f"https://{CALLS}:8443/"},
        {"service_url": f"http://{CALLS}/"},
        {"service_url": "https://[broken"},
        {"service_url": ""},
        {"token": DROP},
        {"stun_urls": "stun:x"},
        {"stun_urls": [1]},
    ],
)
async def test_an_entry_elsewhere_or_not_of_the_form(
    override: dict, fake: FakeMeet
) -> None:
    made = await CONNECTOR.create(service(), _terms())
    fake.entry_override = override
    error = await _refused(CONNECTOR.enter(service(), made, _person()))
    assert error.gone is False and "evil" not in error.reason


@pytest.mark.parametrize("state", ["closed", "too_early", "full"])
async def test_the_refusals_a_person_is_told_of(state: str, fake: FakeMeet) -> None:
    made = await CONNECTOR.create(service(), _terms(places=1))
    if state == "closed":
        await CONNECTOR.close(service(), made)
        facts = {"closed_at": "2026-12-22T11:00:00Z", "closed_by": "consumer"}
    elif state == "too_early":
        fake.opens[made.external_id] = f"{YEAR}-01-01T00:00:00Z"
        facts = {"opens_at": f"{YEAR}-01-01T00:00:00Z"}
    else:
        await CONNECTOR.enter(service(), made, _person())
        facts = {"max_participants": 1}
    with pytest.raises(VeloError) as refused:
        await CONNECTOR.enter(service(), made, _person())
    assert (refused.value.code, refused.value.status_code) == (f"meeting_{state}", 409)
    assert refused.value.extra == facts


async def test_the_refusals_he_is_not(fake: FakeMeet) -> None:
    made = await CONNECTOR.create(service(), _terms())
    person = _person()
    await CONNECTOR.enter(service(), made, person)
    host = _person(user_id=person.user_id, is_host=True)
    error = await _refused(CONNECTOR.enter(service(), made, host))
    assert error.reason.startswith("409 role_mismatch") and not error.gone
    fake.gone.add(made.external_id)
    assert (await _refused(CONNECTOR.enter(service(), made, person))).gone


async def test_a_guest_is_one_person_and_never_the_host(fake: FakeMeet) -> None:
    made = await CONNECTOR.create(service(), _terms())
    first = await CONNECTOR.enter_guest(service(), made, "Іван", None)
    again = await CONNECTOR.enter_guest(service(), made, "Іван", first.guest_id)
    assert first.guest_id == again.guest_id and first.guest_id.startswith("guest:")
    assert first.url is None and first.data["token"]
    assert len(fake.present[made.external_id]) == 1
    assert {role for role in fake.roles.values()} == {"participant"}


@pytest.mark.parametrize(
    "given",
    [
        None,
        "",
        "guest:",
        str(uuid4()),
        f"guest:{uuid4()}x",
        f"GUEST:{uuid4()}",
        f"guest:{uuid4().hex}",
        "guest:00000000-0000-1000-8000-000000000000",
    ],
)
def test_a_guests_id_is_not_his_to_choose(given: str | None) -> None:
    made = guest_participant_id(given)
    assert made != given and guest_participant_id(made) == made


# -- 4. The feed -----------------------------------------------------------------


def _event(
    eid: str,
    kind: str,
    meeting: str,
    person: str | None = None,
    minutes: float = 0,
    by: str | None = None,
) -> dict:
    return {
        "event_id": eid,
        "kind": kind,
        "meeting_id": meeting,
        "participant_id": person,
        "at": meet.rfc3339(T + timedelta(minutes=minutes)),
        "closed_by": by,
    }


async def _store(events: list, cursor: str = "c", name: str = "main") -> int:
    async with get_session_factory()() as session:
        new = await feed.store_events(session, name, events, cursor)
        await session.commit()
    return new


async def _stored(name: str = "main") -> list[str]:
    async with get_session_factory()() as session:
        return list(
            await session.scalars(
                select(MeetEvent.event_id)
                .where(MeetEvent.connection == name)
                .order_by(MeetEvent.event_id)
            )
        )


async def test_an_event_is_stored_once_and_the_first_close_stays(
    world: World, own_feed: None
) -> None:
    mine = await world.meeting(
        connection="main", connector="meet", status="active", external_id="m-1"
    )
    twin = await world.meeting(
        connection="other", connector="meet", status="active", external_id="m-1"
    )
    page = [
        _event("e1", "entered", "m-1", "u1"),
        _event("e1", "entered", "m-1", "u1"),
        _event("e2", "closed", "m-1", minutes=50, by="host"),
        _event("e3", "a_kind_velo_does_not_know", "m-1"),
        {"kind": "left", "meeting_id": "m-1"},
        "not an object",
    ]
    assert await _store(page, "c6") == 3
    assert await _store(page[:3], "c9") == 0
    assert await _stored() == ["e1", "e2", "e3"]
    assert await feed.stored_cursor("main") == "c9"
    await _store([_event("e4", "closed", "m-1", minutes=120, by="term")], "c10")
    row = await world.row(mine)
    assert (row.closed_at, row.closed_by) == (T + timedelta(minutes=50), "host")
    # Another meet's meeting of the same number is another meeting, and its
    # events of the same numbers are its own.
    assert (await world.row(twin)).closed_at is None
    assert await _store(page, "c1", "other") == 3
    assert await feed.stored_cursor("main") == "c10"


async def test_the_reader_reads_on_from_its_bookmark(
    fake: FakeMeet, own_feed: None
) -> None:
    fake.event("entered", "m", participant="u1", at=meet.rfc3339(T))
    pauses = feed.Pauses()
    assert await feed.read_once(service(), pauses) == 0
    fake.event("left", "m", participant="u1", at=meet.rfc3339(T))
    await feed.read_once(service(), pauses)
    await feed.read_once(service(), pauses)
    reads = [params for _, _, params in fake.calls_to("GET", "/v1/events")]
    assert [r.get("after") for r in reads] == [None, "c1", "c2"]
    assert reads[0]["wait"] == str(feed.WAIT_SECONDS)
    assert len(await _stored()) == 2


async def test_a_lost_bookmark_rereads_from_the_start(
    fake: FakeMeet, own_feed: None
) -> None:
    fake.event("entered", "m", participant="u", at=meet.rfc3339(T), event_id="a")
    await feed.read_once(service(), feed.Pauses())
    fake.event("left", "m", participant="u", at=meet.rfc3339(T), event_id="b")
    fake.lost_cursors.add("c1")
    assert await feed.read_once(service(), feed.Pauses()) == 0
    reads = [params for _, _, params in fake.calls_to("GET", "/v1/events")]
    assert reads[-2]["after"] == "c1" and "after" not in reads[-1]
    assert await _stored() == ["a", "b"]


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(422, json={"error": {"code": "invalid", "field": "after"}}),
        httpx.Response(401, json={"error": {"code": "unauthorized"}}),
    ],
)
async def test_a_refusal_that_is_ours_waits_long_and_does_not_reread(
    answer: httpx.Response, fake: FakeMeet, own_feed: None
) -> None:
    await _store([], "c7")
    fake.queued.append(answer)
    pause = await feed.read_once(service(), feed.Pauses())
    assert pause == feed.MAX_PAUSE_SECONDS
    assert len(fake.calls_to("GET", "/v1/events")) == 1
    assert await feed.stored_cursor("main") == "c7"


async def test_the_pauses_double_and_a_good_read_resets_them(
    fake: FakeMeet, own_feed: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(feed, "MAX_PAUSE_SECONDS", 30.0)
    pauses = feed.Pauses()
    got = []
    for _ in range(5):
        fake.queued.append(httpx.Response(200, json={"events": [], "cursor": ""}))
        got.append(await feed.read_once(service(), pauses))
    assert got == [5, 10, 20, 30, 30]
    assert await feed.read_once(service(), pauses) == 0
    fake.queued.append(httpx.Response(503, text="x"))
    assert await feed.read_once(service(), pauses) == 5


async def test_one_reader_a_connection() -> None:
    engine = get_engine()
    async with engine.connect() as one, engine.connect() as two:
        assert await feed.try_lock(one, service())
        assert not await feed.try_lock(two, service())
        assert await feed.try_lock(two, service("another"))
        await feed._release(one, service())
        assert await feed.try_lock(two, service())
        await feed._release(two, service())
        await feed._release(two, service("another"))


def test_the_readers_lock_is_named_where_the_locks_are_listed() -> None:
    backend = Path(__file__).parents[1]
    for place in (
        "app/core/comms_listener.py",
        "app/core/events/relay.py",
        "app/modules/users/service.py",
        "app/modules/velpay/reader.py",
        "app/modules/finance/locks.py",
        "app/modules/stream/places.py",
    ):
        source = (backend / place).read_text(encoding="utf-8")
        assert "_FEED_LOCK_CLASS" in source and "_PLACES_LOCK_KEY" in source, place
    assert feed._FEED_LOCK_CLASS == 4_701_401


# -- 5. Presence -----------------------------------------------------------------


def _rows(*events: tuple[str, int]) -> list[MeetEvent]:
    return [MeetEvent(kind=k, at=T + timedelta(minutes=m)) for k, m in events]


@pytest.mark.parametrize(
    ("events", "closed", "minutes", "dropped"),
    [
        # Two devices at once are one person.
        ([("entered", 0), ("entered", 10), ("left", 30), ("left", 40)], None, 40, 0),
        # In the order of the feed's commits, not of their time.
        ([("left", 30), ("entered", 0)], None, 30, 0),
        ([("left", 5), ("entered", 10), ("left", 20)], None, 10, 0),
        ([("entered", 0), ("left", 10), ("entered", 20), ("left", 30)], None, 20, 0),
        ([("entered", 15)], 45, 30, 0),
        ([("entered", 15)], None, 0, 1),
        ([("entered", 50)], 45, 0, 0),
        ([], 45, 0, 0),
    ],
)
def test_how_long_a_person_was_there(
    events: list, closed: int | None, minutes: int, dropped: int
) -> None:
    intervals, lost = presence_intervals(
        _rows(*events), None if closed is None else T + timedelta(minutes=closed)
    )
    assert (union_seconds(intervals), lost) == (minutes * 60, bool(dropped))


def test_overlapping_intervals_count_once() -> None:
    def at(a: int, b: int) -> tuple[datetime, datetime]:
        return T + timedelta(minutes=a), T + timedelta(minutes=b)

    assert union_seconds([at(10, 40), at(0, 30)]) == 40 * 60
    assert union_seconds([at(0, 10), at(10, 20), at(30, 35)]) == 25 * 60
    assert union_seconds([at(0, 50), at(5, 10)]) == 50 * 60


async def test_the_meetings_of_one_service_are_one_account(
    world: World, own_feed: None
) -> None:
    """A meeting lost and made again: overlapping times count once; the host,
    guests and another connection's people are not in it."""
    mine = await world.meeting(
        connection="main",
        connector="meet",
        status="replaced",
        external_id="m-1",
        closed_at=T + timedelta(minutes=30),
    )
    practice = (await world.row(mine)).practice_id
    await world.generation(
        practice,
        2,
        connection="main",
        connector="meet",
        status="active",
        external_id="m-2",
        closed_at=T + timedelta(minutes=70),
    )
    person, stranger = uuid4(), uuid4()
    await _store(
        [
            _event("a", "entered", "m-1", str(person)),
            _event("b", "entered", "m-2", str(person), 20),
            _event("c", "left", "m-2", str(person), 50),
            _event("d", "entered", "m-2", str(world.master)),
            _event("e", "entered", "m-2", f"guest:{uuid4()}"),
            _event("f", "entered", "m-2", "not an id of anybody"),
        ]
    )
    await _store([_event("a", "entered", "m-2", str(stranger))], name="other")
    async with get_session_factory()() as session:
        there = await CONNECTOR.seconds(
            await world.rows_of(mine), await session.get(Practice, practice), session
        )
    assert there == {person: 50 * 60}


def test_the_report_is_whole_a_little_after_the_close() -> None:
    now = datetime.now(UTC)
    for closed_at, ready in (
        (None, False),
        (now - SETTLE + timedelta(seconds=5), False),
        (now - SETTLE - timedelta(seconds=5), True),
    ):
        row = PracticeMeeting(closed_at=closed_at)
        assert CONNECTOR.report_ready(row, now) is ready
    assert CONNECTOR.report_after is None and CONNECTOR.guest_page is None


def test_the_reader_runs_for_each_connection() -> None:
    (run,) = CONNECTOR.background(service("one"))
    assert run.func is feed.run_feed_reader and run.args[0].name == "one"
