# =============================================================================
# BE-401 -- meet's feed of events and the attendance by it
# =============================================================================
#
# What is pinned here (meet faked by contract MEET API v1 1.4 and meet's
# letter №12, tests/meet_stub.py):
#   - the reader (meet/feed_reader.py): events stored by event_id, a repeat
#     dropped (in one page and across pages); `closed` writes closed_at /
#     closed_by into its meeting's row, the first one only; a kind velo does
#     not know kept and skipped; an event without its id skipped; the
#     bookmark written with its page; 410 cursor_lost -> the feed again from
#     the start, repeats dropped; 422 invalid (after) -> NOT from the start,
#     the long pause; 401 the long pause; 503 / no answer -> a pause doubling
#     up to the ceiling, none after a good read; one reader by the advisory
#     key, the key named in all five lists;
#   - presence: the union of [entered, left) per person over every
#     generation's meeting -- two devices do not count twice; a `left`
#     without an `entered` skipped; an open tail closed at the meeting's
#     closed_at, dropped without one; the host not counted;
#   - finalize leaves a session of meet undecided once its meeting was
#     created; one whose meeting never was is decided at once;
#   - the decider: by the feed after `closed` and the settle window, Zoom's
#     threshold (half the length; one second short is a no-show),
#     minutes_present and attendance_decided_via='meet_feed', the outcome
#     and the diary; by the fallback (legacy_proxy) at the deadline without
#     `closed`; the option off -- the decider still decides, by the
#     fallback;
#   - GET /admin/practices/{id}/attendance for meet, Zoom and none;
#   - the race of the decider (holding the practice and its meeting row) and
#     the feed's `closed` of that meeting.
#
# Twins:
#   ПОВТОР  -- one event twice (in a page, across pages, after a reread);
#              two devices of one person;
#   ПУСТОТА -- an empty page; a meeting with no events -- no-show by the
#              feed, but only after `closed`; a practice with no booking;
#   НЕХВАТКА -- a `left` lost (an open tail); an event without event_id or
#              kind; a feed that never says `closed`.
#
# telegram_id band: 82560-82599.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_engine, get_session_factory
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import SessionOutcomeRow
from app.modules.bookings.service import _finalize_practice_core
from app.modules.masters.models import MasterProfile
from app.modules.meet import attendance_service as decider
from app.modules.meet import client as meet_client
from app.modules.meet import feed_reader
from app.modules.meet.models import (
    MeetEvent,
    MeetFeedCursor,
    MeetMeeting,
    MeetMeetingStatus,
)
from app.modules.practices.models import Practice, PracticeStatus, PracticeType
from app.modules.users.models import User, UserRole
from app.modules.zoom import attendance_service as zoom_attendance
from app.modules.zoom.models import ZoomMeeting, ZoomMeetingStatus
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.meet_stub import FakeMeet
from tests.school_race_harness import assert_no_deadlock, race

_TID_MIN = 82560
_TID_MAX = 82599

BACKEND = Path(__file__).resolve().parents[1]


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await _clean(db_session)
    yield
    await _clean(db_session)


async def _clean(db_session: AsyncSession) -> None:
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.execute(delete(MeetEvent))
    await db_session.execute(delete(MeetFeedCursor))
    await db_session.commit()


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> FakeMeet:
    stub = FakeMeet()
    monkeypatch.setattr(settings, "option_meet", True)
    monkeypatch.setattr(meet_client, "_transport", stub.transport())
    return stub


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


async def _person(
    client: AsyncClient, db_session: AsyncSession, tid: int, *, master: bool = False
) -> User:
    auth = await login_user(client, telegram_id=tid, first_name=f"P{tid}")
    user = await db_session.get(User, UUID(auth["user"]["id"]))
    if master:
        user.role = UserRole.MASTER.value
        db_session.add(
            MasterProfile(user_id=user.id, data={"account": {"status": "verified"}})
        )
    await db_session.commit()
    return user


async def _admin_token(client: AsyncClient, db_session: AsyncSession, tid: int) -> str:
    await login_user(client, telegram_id=tid, first_name="Admin")
    await db_session.execute(
        text(f"UPDATE users SET role = 'admin' WHERE telegram_id = {tid}")
    )
    await db_session.commit()
    return (await login_user(client, telegram_id=tid, first_name="Admin"))[
        "session_token"
    ]


async def _practice(
    db_session: AsyncSession,
    master: User,
    *,
    ended_minutes_ago: int = 30,
    status: str = PracticeStatus.COMPLETED.value,
) -> Practice:
    """A 60-minute practice that ended `ended_minutes_ago` minutes ago."""
    practice = Practice(
        master_id=master.id,
        title="Feed practice",
        description="x",
        practice_type=PracticeType.LIVE.value,
        status=status,
        scheduled_at=datetime.now(UTC) - timedelta(minutes=60 + ended_minutes_ago),
        duration_minutes=60,
        timezone="UTC",
        max_participants=10,
        current_participants=0,
        is_free=True,
        price_cents=0,
        data={},
    )
    db_session.add(practice)
    await db_session.flush()
    return practice


async def _meeting(
    db_session: AsyncSession,
    practice: Practice,
    meet_id: str,
    *,
    generation: int = 1,
    status: str = MeetMeetingStatus.ACTIVE.value,
    closed_at: datetime | None = None,
) -> MeetMeeting:
    row = MeetMeeting(
        practice_id=practice.id,
        generation=generation,
        meet_meeting_id=meet_id
        if status != MeetMeetingStatus.PENDING_CREATION.value
        else None,
        status=status,
        retry_count=1,
        patch_seq=0,
        patched_seq=0,
        close_pending=False,
        close_attempts=0,
        closed_at=closed_at,
        closed_by="term" if closed_at else None,
    )
    db_session.add(row)
    await db_session.commit()
    return row


async def _book(db_session: AsyncSession, practice: Practice, user: User) -> Booking:
    booking = Booking(
        practice_id=practice.id, user_id=user.id, status=BookingStatus.CONFIRMED.value
    )
    db_session.add(booking)
    await db_session.commit()
    return booking


def _ev(
    eid: str,
    kind: str,
    meeting: str,
    person: str | None,
    at: datetime,
    closed_by: str | None = None,
) -> dict:
    return {
        "event_id": eid,
        "kind": kind,
        "meeting_id": meeting,
        "room_id": None if kind == "closed" else "room",
        "participant_id": person,
        "at": meet_client.rfc3339(at),
        "closed_by": closed_by,
    }


async def _fresh(model, pk):
    async with get_session_factory()() as session:
        return await session.get(model, pk)


async def _events() -> list[MeetEvent]:
    async with get_session_factory()() as session:
        return list(
            (
                await session.execute(select(MeetEvent).order_by(MeetEvent.event_id))
            ).scalars()
        )


async def _cursor() -> str | None:
    return await feed_reader.stored_cursor()


# ===========================================================================
# 1. The reader
# ===========================================================================


async def test_events_are_stored_once_and_closed_reaches_its_meeting(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    master = await _person(client, db_session, 82560, master=True)
    practice = await _practice(db_session, master)
    row = await _meeting(db_session, practice, "m-1")
    t = datetime(2026, 12, 22, 10, 0, tzinfo=UTC)
    page = [
        _ev("e1", "entered", "m-1", "u1", t),
        _ev("e1", "entered", "m-1", "u1", t),  # ПОВТОР in one page
        _ev("e2", "closed", "m-1", None, t + timedelta(minutes=50), "host"),
        _ev("e3", "a_kind_velo_does_not_know", "m-1", None, t),
        {"kind": "left", "meeting_id": "m-1"},  # НЕХВАТКА: no event_id
        "not an object",
    ]
    assert await feed_reader.store_page(page, "c6") == 3
    assert await feed_reader.store_page(page[:3], "c9") == 0  # ПОВТОР across pages

    assert [e.event_id for e in await _events()] == ["e1", "e2", "e3"]
    stored = await _fresh(MeetMeeting, row.id)
    assert (stored.closed_at, stored.closed_by) == (t + timedelta(minutes=50), "host")
    assert await _cursor() == "c9"

    # A later `closed` of the same meeting does not move the first.
    await feed_reader.store_page(
        [_ev("e4", "closed", "m-1", None, t + timedelta(hours=2), "term")], "c10"
    )
    stored = await _fresh(MeetMeeting, row.id)
    assert stored.closed_by == "host"


async def test_the_reader_reads_on_from_the_bookmark(fake: FakeMeet) -> None:
    t = datetime(2026, 12, 22, 10, 0, tzinfo=UTC)
    fake.event("entered", "m-x", participant="u1", at=meet_client.rfc3339(t))
    pauses = feed_reader.Pauses()
    assert await feed_reader.read_once(pauses) == 0.0
    assert await _cursor() == "c1"
    fake.event(
        "left",
        "m-x",
        participant="u1",
        at=meet_client.rfc3339(t + timedelta(minutes=5)),
    )
    await feed_reader.read_once(pauses)
    reads = fake.calls_to("GET", "/v1/events")
    assert "after" not in reads[0][2] and reads[1][2]["after"] == "c1"
    assert reads[1][2]["wait"] == str(settings.meet_feed_wait_seconds)
    assert len(await _events()) == 2
    await feed_reader.read_once(pauses)  # ПУСТОТА: an empty page
    assert await _cursor() == "c2"


async def test_a_lost_bookmark_rereads_the_feed_from_the_start(fake: FakeMeet) -> None:
    """Letter №12: 410 cursor_lost -> from the start, repeats on the key."""
    t = datetime(2026, 12, 22, 10, 0, tzinfo=UTC)
    fake.event(
        "entered", "m-y", participant="u1", at=meet_client.rfc3339(t), event_id="a"
    )
    await feed_reader.read_once(feed_reader.Pauses())
    fake.event("left", "m-y", participant="u1", at=meet_client.rfc3339(t), event_id="b")
    fake.lost_cursors.add("c1")

    assert await feed_reader.read_once(feed_reader.Pauses()) == 0.0
    reads = fake.calls_to("GET", "/v1/events")
    assert reads[-2][2]["after"] == "c1" and "after" not in reads[-1][2]
    assert [e.event_id for e in await _events()] == ["a", "b"]
    assert await _cursor() == "c2"


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(422, json={"error": {"code": "invalid", "field": "after"}}),
        httpx.Response(401, json={"error": {"code": "unauthorized"}}),
    ],
)
async def test_a_refusal_that_is_ours_waits_long_and_does_not_reread(
    fake: FakeMeet,
    answer: httpx.Response,
) -> None:
    """Letter №12: 422 on `after` is our defect -- not from the start."""
    await feed_reader.store_page([], "c7")
    fake.queued.append(answer)
    pause = await feed_reader.read_once(feed_reader.Pauses())
    assert pause == settings.meet_feed_max_pause_seconds
    assert len(fake.calls_to("GET", "/v1/events")) == 1
    assert await _cursor() == "c7"


async def test_failures_pause_doubling_up_to_the_ceiling_and_a_good_read_resets(
    fake: FakeMeet,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "meet_feed_first_pause_seconds", 5)
    monkeypatch.setattr(settings, "meet_feed_max_pause_seconds", 30)
    pauses = feed_reader.Pauses()
    got = []
    for _ in range(5):
        fake.queued.append(httpx.Response(503, json={"error": {"code": "unavailable"}}))
        got.append(await feed_reader.read_once(pauses))
    assert got == [5, 10, 20, 30, 30]
    assert await feed_reader.read_once(pauses) == 0.0
    fake.queued.append(httpx.Response(503, text="x"))
    assert await feed_reader.read_once(pauses) == 5


async def test_one_reader_holds_the_lock() -> None:
    engine = get_engine()
    async with engine.connect() as one, engine.connect() as two:
        assert await feed_reader.try_lock(one)
        assert not await feed_reader.try_lock(two)
        await feed_reader._release(one)
        assert await feed_reader.try_lock(two)
        await feed_reader._release(two)


def test_the_readers_key_is_named_in_every_place_that_lists_the_keys() -> None:
    for place in (
        "app/core/comms_listener.py",
        "app/core/events/relay.py",
        "app/modules/users/service.py",
        "app/modules/velpay/reader.py",
        "app/modules/finance/locks.py",
    ):
        source = (BACKEND / place).read_text(encoding="utf-8")
        assert (
            "4_701_401_000_401" in source or "_MEET_FEED_ADVISORY_LOCK_KEY" in source
        ), place
    own = (BACKEND / "app/modules/meet/feed_reader.py").read_text(encoding="utf-8")
    for key in (
        "4_701_047_000_047",
        "4_701_134_000_134",
        "4_701_202_000_202",
        "4_701_311_000_311",
        "4_701_248",
    ):
        assert key in own, key
    assert feed_reader._MEET_FEED_ADVISORY_LOCK_KEY == 4_701_401_000_401


# ===========================================================================
# 2. Presence
# ===========================================================================


def _rows_of(*events: tuple[str, int]) -> list[MeetEvent]:
    t = datetime(2026, 12, 22, 10, 0, tzinfo=UTC)
    return [
        MeetEvent(event_id=f"x{i}", kind=k, at=t + timedelta(minutes=m))
        for i, (k, m) in enumerate(events)
    ]


def test_presence_is_the_union_of_the_intervals() -> None:
    t = datetime(2026, 12, 22, 10, 0, tzinfo=UTC)
    # Two devices: 0-30 and 10-40 overlap -> 40 minutes, not 60 (ПОВТОР).
    intervals, dropped = decider.presence_intervals(
        _rows_of(("entered", 0), ("entered", 10), ("left", 30), ("left", 40)),
        None,
    )
    assert intervals == [(t, t + timedelta(minutes=40))] and not dropped
    assert decider.union_seconds(intervals) == 40 * 60
    # Out of order as the feed commits them: sorted by `at`.
    intervals, _ = decider.presence_intervals(
        _rows_of(("left", 30), ("entered", 0)),
        None,
    )
    assert decider.union_seconds(intervals) == 30 * 60
    # A `left` without an `entered` is skipped.
    intervals, _ = decider.presence_intervals(
        _rows_of(("left", 5), ("entered", 10), ("left", 20)), None
    )
    assert decider.union_seconds(intervals) == 10 * 60


def test_overlapping_intervals_count_once() -> None:
    """The union across meetings: a person in generation 1 and, overlapping,
    in generation 2 (a reconnect into the meeting made again) -- 0-30 and
    10-40 are 40 minutes, and touching ones join."""
    t = datetime(2026, 12, 22, 10, 0, tzinfo=UTC)

    def at(m: int) -> datetime:
        return t + timedelta(minutes=m)

    assert decider.union_seconds([(at(10), at(40)), (at(0), at(30))]) == 40 * 60
    assert (
        decider.union_seconds([(at(0), at(10)), (at(10), at(20)), (at(30), at(35))])
        == 25 * 60
    )
    assert decider.union_seconds([(at(0), at(50)), (at(5), at(10))]) == 50 * 60


def test_an_open_tail_ends_at_the_close_or_is_dropped() -> None:
    t = datetime(2026, 12, 22, 10, 0, tzinfo=UTC)
    closed = t + timedelta(minutes=45)
    intervals, dropped = decider.presence_intervals(_rows_of(("entered", 15)), closed)
    assert decider.union_seconds(intervals) == 30 * 60 and not dropped
    intervals, dropped = decider.presence_intervals(_rows_of(("entered", 15)), None)
    assert intervals == [] and dropped
    assert decider.union_seconds([]) == 0


async def test_presence_spans_the_generations_and_skips_the_host(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    master = await _person(client, db_session, 82561, master=True)
    student = await _person(client, db_session, 82562)
    practice = await _practice(db_session, master)
    t = practice.scheduled_at
    await _meeting(
        db_session,
        practice,
        "m-g1",
        status=MeetMeetingStatus.REPLACED.value,
        closed_at=t + timedelta(minutes=30),
    )
    await _meeting(
        db_session, practice, "m-g2", generation=2, closed_at=t + timedelta(minutes=70)
    )
    me, host = str(student.id), str(master.id)
    await feed_reader.store_page(
        [
            _ev("a", "entered", "m-g1", me, t),  # open in g1 -> its close at 30
            _ev(
                "b", "entered", "m-g2", me, t + timedelta(minutes=20)
            ),  # overlaps 20-30
            _ev("c", "left", "m-g2", me, t + timedelta(minutes=40)),
            _ev("h", "entered", "m-g2", host, t),
            _ev("i", "left", "m-g2", host, t + timedelta(minutes=60)),
        ],
        "c5",
    )
    async with get_session_factory()() as session:
        fresh = await session.get(Practice, practice.id)
        seconds, dropped = await decider.presence_seconds(fresh, session)
    assert seconds == {me: 40 * 60}
    assert dropped == 0


# ===========================================================================
# 3. Finalize and the decider
# ===========================================================================


async def _finalize(practice_id: UUID) -> None:
    async with get_session_factory()() as session:
        practice = await session.get(Practice, practice_id, with_for_update=True)
        await _finalize_practice_core(practice, session, actor="system")
        await session.commit()


@pytest.mark.parametrize(
    ("created", "decided_at_once"),
    [(True, False), (False, True)],
)
async def test_finalize_waits_for_the_feed_only_for_a_created_meeting(
    client: AsyncClient,
    db_session: AsyncSession,
    created: bool,
    decided_at_once: bool,
) -> None:
    master = await _person(client, db_session, 82563, master=True)
    student = await _person(client, db_session, 82564)
    practice = await _practice(db_session, master, status=PracticeStatus.LIVE.value)
    await _meeting(
        db_session,
        practice,
        "m-f",
        status=(
            MeetMeetingStatus.ACTIVE.value
            if created
            else MeetMeetingStatus.PENDING_CREATION.value
        ),
    )
    booking = await _book(db_session, practice, student)
    await _finalize(practice.id)
    stored = await _fresh(Booking, booking.id)
    assert (stored.status != BookingStatus.CONFIRMED.value) is decided_at_once
    if decided_at_once:
        assert stored.attendance_decided_via == "legacy_proxy"


async def _decided_case(
    client,
    db_session,
    tid,
    *,
    closed_minutes_ago: int | None,
    ended_minutes_ago: int = 30,
):
    master = await _person(client, db_session, tid, master=True)
    student = await _person(client, db_session, tid + 1)
    other = await _person(client, db_session, tid + 2)
    practice = await _practice(db_session, master, ended_minutes_ago=ended_minutes_ago)
    closed = (
        datetime.now(UTC) - timedelta(minutes=closed_minutes_ago)
        if closed_minutes_ago is not None
        else None
    )
    row = await _meeting(db_session, practice, f"m-{tid}", closed_at=closed)
    present = await _book(db_session, practice, student)
    short = await _book(db_session, practice, other)
    t = practice.scheduled_at
    threshold = zoom_attendance.attendance_threshold_seconds(practice.duration_minutes)
    await feed_reader.store_page(
        [
            _ev(f"{tid}a", "entered", row.meet_meeting_id, str(student.id), t),
            _ev(
                f"{tid}b",
                "left",
                row.meet_meeting_id,
                str(student.id),
                t + timedelta(seconds=threshold),
            ),
            _ev(f"{tid}c", "entered", row.meet_meeting_id, str(other.id), t),
            _ev(
                f"{tid}d",
                "left",
                row.meet_meeting_id,
                str(other.id),
                t + timedelta(seconds=threshold - 1),
            ),
        ],
        "c4",
    )
    return practice, row, present, short


async def test_the_feed_decides_after_closed_and_the_settle_window(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    practice, row, present, short = await _decided_case(
        client, db_session, 82565, closed_minutes_ago=1
    )
    assert await decider.decide_one(practice.id) is None  # inside the window
    async with get_session_factory()() as session:
        await session.execute(
            text(
                "UPDATE meet_meetings SET closed_at = now() - interval '6 minutes' "
                "WHERE id = :id"
            ),
            {"id": row.id},
        )
        await session.commit()

    assert await decider.decide_one(practice.id) == "feed"
    got_present, got_short = (
        await _fresh(Booking, present.id),
        await _fresh(Booking, short.id),
    )
    assert (
        got_present.status,
        got_present.minutes_present,
        got_present.attendance_decided_via,
    ) == (
        BookingStatus.ATTENDED.value,
        30,
        "meet_feed",
    )
    assert (
        got_short.status,
        got_short.minutes_present,
        got_short.attendance_decided_via,
    ) == (
        BookingStatus.NO_SHOW.value,
        29,
        "meet_feed",
    )
    async with get_session_factory()() as session:
        outcomes = (
            (
                await session.execute(
                    select(SessionOutcomeRow.booking_id).where(
                        SessionOutcomeRow.booking_id.in_([present.id, short.id])
                    )
                )
            )
            .scalars()
            .all()
        )
    assert set(outcomes) == {present.id, short.id}
    assert (await _fresh(MeetMeeting, row.id)).attendance_decided_at is not None
    assert await decider.poll_cycle() is False  # nothing left to decide


async def test_no_closed_waits_and_the_deadline_falls_back(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """НЕХВАТКА: the feed never says `closed` -- an empty feed is no
    evidence: the fallback decides at the deadline, by the proxy."""
    practice, _row, present, _short = await _decided_case(
        client,
        db_session,
        82568,
        closed_minutes_ago=None,
    )
    assert await decider.decide_one(practice.id) is None
    async with get_session_factory()() as session:
        await session.execute(
            text(
                "UPDATE practices SET scheduled_at = now() - interval '4 hours' "
                "WHERE id = :id"
            ),
            {"id": practice.id},
        )
        await session.commit()
    assert await decider.decide_one(practice.id) == "fallback"
    got = await _fresh(Booking, present.id)
    assert (got.status, got.attendance_decided_via, got.minutes_present) == (
        BookingStatus.NO_SHOW.value,
        "legacy_proxy",
        None,
    )


async def test_the_option_off_still_decides(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Gate В12: no reader, no worker -- the decider runs without the option
    and decides at the deadline by the fallback."""
    monkeypatch.setattr(settings, "option_meet", False)
    assert decider.worker_wanted() is settings.meet_attendance_enabled
    assert feed_reader.reader_wanted() is False
    _practice_row, _row, present, _short = await _decided_case(
        client,
        db_session,
        82571,
        closed_minutes_ago=None,
        ended_minutes_ago=200,
    )
    assert await decider.poll_cycle() is True
    assert (await _fresh(Booking, present.id)).attendance_decided_via == "legacy_proxy"


async def test_a_meeting_nobody_entered_is_a_no_show_after_closed(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """ПУСТОТА: no events at all -- after `closed` the feed says nobody
    was there."""
    master = await _person(client, db_session, 82574, master=True)
    student = await _person(client, db_session, 82575)
    practice = await _practice(db_session, master)
    await _meeting(
        db_session,
        practice,
        "m-empty",
        closed_at=datetime.now(UTC) - timedelta(minutes=10),
    )
    booking = await _book(db_session, practice, student)
    assert await decider.decide_one(practice.id) == "feed"
    got = await _fresh(Booking, booking.id)
    assert (got.status, got.minutes_present) == (BookingStatus.NO_SHOW.value, 0)


# ===========================================================================
# 4. The console
# ===========================================================================


async def test_the_console_reads_the_attendance_of_either_platform(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    token = await _admin_token(client, db_session, 82590)
    master = await _person(client, db_session, 82576, master=True)
    student = await _person(client, db_session, 82577)
    on_meet = await _practice(db_session, master)
    await _meeting(
        db_session,
        on_meet,
        "m-console",
        closed_at=datetime.now(UTC) - timedelta(minutes=10),
    )
    await _book(db_session, on_meet, student)
    await decider.decide_one(on_meet.id)
    on_zoom = await _practice(db_session, master)
    db_session.add(
        ZoomMeeting(
            practice_id=on_zoom.id,
            zoom_meeting_id="5",
            status=ZoomMeetingStatus.ACTIVE.value,
        )
    )
    without = await _practice(db_session, master)
    await db_session.commit()

    def read(practice_id):
        return client.get(
            f"/api/v1/admin/practices/{practice_id}/attendance",
            headers=auth_headers(token),
        )

    meet_body = (await read(on_meet.id)).json()
    assert {
        k: meet_body[k]
        for k in (
            "meeting_platform",
            "zoom_meeting_status",
            "report_ingested",
            "unmatched_count",
        )
    } == {
        "meeting_platform": "meet",
        "zoom_meeting_status": None,
        "report_ingested": True,
        "unmatched_count": 0,
    }
    [row] = meet_body["bookings"]
    assert (row["minutes_present"], row["attendance_decided_via"]) == (0, "meet_feed")
    zoom_body = (await read(on_zoom.id)).json()
    assert (zoom_body["meeting_platform"], zoom_body["zoom_meeting_status"]) == (
        "zoom",
        "active",
    )
    none_body = (await read(without.id)).json()
    assert (none_body["meeting_platform"], none_body["bookings"]) == (None, [])
    gone = await client.get(
        f"/api/v1/admin/practices/{on_meet.id}/zoom-attendance",
        headers=auth_headers(token),
    )
    assert gone.status_code == 404


# ===========================================================================
# 5. The race of the decider and the feed
# ===========================================================================


async def test_race_the_decider_and_the_feeds_closed(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The decider is at the deadline (no `closed` yet) and holds the
    practice and its meeting row; the feed brings that meeting's `closed`
    and waits for the row. No deadlock; the fallback's decision and the
    `closed` both stand."""
    practice, row, present, _short = await _decided_case(
        client,
        db_session,
        82580,
        closed_minutes_ago=None,
        ended_minutes_ago=200,
    )
    closed = _ev(
        "82580z",
        "closed",
        row.meet_meeting_id,
        None,
        datetime.now(UTC) - timedelta(minutes=1),
        "term",
    )

    result = await race(
        monkeypatch,
        holder=lambda _s: decider.decide_one(practice.id),
        pause_in=(zoom_attendance, "apply_legacy_proxy_fallback"),
        rival=lambda s: feed_reader.store_events(s, [closed], "c9"),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    assert result.holder.result == "fallback"
    stored = await _fresh(MeetMeeting, row.id)
    assert stored.closed_by == "term" and stored.attendance_decided_at is not None
    assert (await _fresh(Booking, present.id)).attendance_decided_via == "legacy_proxy"
