# =============================================================================
# BE-400 -- a practice's meeting of meet: its birth, its life, the entry
# =============================================================================
#
# What is pinned here (meet faked by contract MEET API v1 1.4,
# tests/meet_stub.py):
#   - ONE birth point picks the platform by the options: meet with `meet`
#     on, else Zoom with `zoom` on, else none -- for a publication and for a
#     series child; the platform is read back from the rows, in the
#     practice's answers too (meeting_platform);
#   - the lifecycle worker (meet/lifecycle_poller.py): create after the
#     commit -- closes_at = end + 60 min, max_participants = the practice's
#     cap or the instance's ceiling, wait_for_host true, creation key
#     practice:generation; a failure stays for a retry up to the cap;
#     409 creation_key_reused -> the next generation; a cancelled practice
#     gets no meeting, one cancelled during the call gets its id and a
#     close; PATCH by patch_seq, the mark taken off by comparison (409
#     closed, 404, 422 off; 401 kept); close, 404 on close is done;
#   - the ladder for both platforms (meet/entry.py resolve_entry) in all
#     four combinations of the options;
#   - POST /practices/{id}/meet/entry: host / participant, others refused,
#     no-store, a per-person limit, meet's refusals by their code, 404 ->
#     made again once and entered, a second 404 -> unavailable, the host of
#     service_url against the calls domain, an entry not of the form;
#   - /z/{code} on meet: the app and no guest button; the guest page
#     refuses; the recording answers "unavailable";
#   - races (tests/school_race_harness.py): a change of the practice during
#     the worker's PATCH; two re-creations at once; a cancel against the
#     worker's create; the feed's `closed` against a re-creation.
#
# Twins:
#   ПОВТОР  -- two presses (two entries, both handed out); two re-creations;
#              a creation key repeated after a change;
#   ПУСТОТА -- a practice without a cap; a practice without a meeting row;
#              an entry without a field;
#   НЕХВАТКА -- a meeting gone from meet (404); a service_url on another
#              host / subdomain / port / with userinfo / http.
#
# telegram_id band: 82520-82559.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.service import get_booking_recording
from app.modules.masters.models import MasterProfile
from app.modules.meet import client as meet_client
from app.modules.meet import entry as entry_module
from app.modules.meet import feed_reader
from app.modules.meet import lifecycle_poller as lifecycle
from app.modules.meet.models import (
    MeetEvent,
    MeetFeedCursor,
    MeetMeeting,
    MeetMeetingStatus,
)
from app.modules.meet.service import (
    creation_key,
    mark_meeting_cancelled,
    mark_meeting_changed,
)
from app.modules.practices.meeting_platform import (
    create_meeting_for_practice,
    meeting_platforms,
)
from app.modules.practices.models import Practice, PracticeStatus, PracticeType
from app.modules.users.models import User, UserRole
from app.modules.zoom.models import ZoomMeeting, ZoomMeetingStatus
from app.modules.zoom.service import encode_practice_code
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.meet_stub import DROP, FakeMeet
from tests.school_race_harness import assert_no_deadlock, race

_TID_MIN = 82520
_TID_MAX = 82559

PRACTICES = "/api/v1/practices"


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
    client: AsyncClient,
    db_session: AsyncSession,
    tid: int,
    *,
    master: bool = False,
) -> tuple[User, str]:
    auth = await login_user(client, telegram_id=tid, first_name=f"P{tid}")
    user = await db_session.get(User, UUID(auth["user"]["id"]))
    if master:
        user.role = UserRole.MASTER.value
        db_session.add(
            MasterProfile(
                user_id=user.id,
                data={
                    "account": {"status": "verified"},
                    "profile": {"display_name": "Мастер M"},
                },
            )
        )
    await db_session.commit()
    return user, auth["session_token"]


async def _practice(
    db_session: AsyncSession,
    master: User,
    *,
    cap: int | None = 10,
    hours: float = 3,
    status: str = PracticeStatus.SCHEDULED.value,
) -> Practice:
    practice = Practice(
        master_id=master.id,
        title="Meet practice",
        description="x",
        practice_type=PracticeType.LIVE.value,
        status=status,
        scheduled_at=datetime.now(UTC) + timedelta(hours=hours),
        duration_minutes=60,
        timezone="UTC",
        max_participants=cap,
        current_participants=0,
        is_free=True,
        price_cents=0,
        data={},
    )
    db_session.add(practice)
    await db_session.flush()
    return practice


async def _row(
    db_session: AsyncSession,
    practice: Practice,
    *,
    fake: FakeMeet | None = None,
    status: str = MeetMeetingStatus.ACTIVE.value,
    generation: int = 1,
) -> MeetMeeting:
    """A meeting row; ACTIVE ones are created in the fake meet first."""
    meet_id = None
    if status == MeetMeetingStatus.ACTIVE.value:
        assert fake is not None
        made = fake._create(
            {
                "closes_at": meet_client.rfc3339(
                    practice.scheduled_at + timedelta(minutes=120)
                ),
                "max_participants": practice.max_participants or 1,
                "creation_key": creation_key(practice.id, generation),
            }
        )
        meet_id = made.json()["id"]
    row = MeetMeeting(
        practice_id=practice.id,
        generation=generation,
        meet_meeting_id=meet_id,
        status=status,
        retry_count=0,
        patch_seq=0,
        patched_seq=0,
        close_pending=False,
        close_attempts=0,
    )
    db_session.add(row)
    await db_session.commit()
    return row


async def _book(
    db_session: AsyncSession,
    practice: Practice,
    user: User,
    status: str = BookingStatus.CONFIRMED.value,
) -> Booking:
    booking = Booking(practice_id=practice.id, user_id=user.id, status=status)
    db_session.add(booking)
    await db_session.commit()
    return booking


async def _rows(practice_id: UUID) -> list[MeetMeeting]:
    async with get_session_factory()() as session:
        return list(
            (
                await session.execute(
                    select(MeetMeeting)
                    .where(MeetMeeting.practice_id == practice_id)
                    .order_by(MeetMeeting.generation)
                )
            ).scalars()
        )


async def _enter(client: AsyncClient, practice_id: UUID, token: str) -> httpx.Response:
    return await client.post(
        f"{PRACTICES}/{practice_id}/meet/entry", headers=auth_headers(token)
    )


# ===========================================================================
# 1. One birth point, the platform by the options
# ===========================================================================


@pytest.mark.parametrize(
    ("meet_on", "zoom_on", "expected"),
    [
        (True, True, "meet"),
        (True, False, "meet"),
        (False, True, "zoom"),
        (False, False, None),
    ],
)
@pytest.mark.parametrize("series_child", [False, True])
async def test_the_platform_is_picked_once_by_the_options(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    fake: FakeMeet,
    meet_on: bool,
    zoom_on: bool,
    expected: str | None,
    series_child: bool,
) -> None:
    monkeypatch.setattr(settings, "option_meet", meet_on)
    monkeypatch.setattr(settings, "option_zoom", zoom_on)
    master, _ = await _person(client, db_session, 82520, master=True)
    practice = await _practice(db_session, master)
    await create_meeting_for_practice(practice, db_session, series_child=series_child)
    await db_session.commit()

    platforms = await meeting_platforms([practice.id], db_session)
    assert platforms.get(practice.id) == expected
    meets = await _rows(practice.id)
    zooms = (
        (
            await db_session.execute(
                select(ZoomMeeting).where(ZoomMeeting.practice_id == practice.id)
            )
        )
        .scalars()
        .all()
    )
    assert len(meets) + len(zooms) == (0 if expected is None else 1)
    if expected == "meet":
        [row] = meets
        assert (row.generation, row.status) == (
            1,
            MeetMeetingStatus.PENDING_CREATION.value,
        )
        # No HTTP inside the birth's transaction: meet is asked later.
        assert fake.created() == []


async def test_a_published_series_gives_every_child_a_meeting_of_meet(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
) -> None:
    _master, token = await _person(client, db_session, 82521, master=True)
    body = {
        "practice_type": "series",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": "Meet series",
        "scheduled_at": (datetime.now(UTC) + timedelta(days=8)).isoformat(),
        "duration_minutes": 60,
        "timezone": "UTC",
        "is_free": True,
        "price_cents": 0,
        "recurrence": {"period": "daily", "end": "after_count", "count": 3},
    }
    created = await client.post(PRACTICES, json=body, headers=auth_headers(token))
    assert created.status_code == 201, created.text
    root = created.json()["id"]
    published = await client.patch(
        f"{PRACTICES}/{root}", json={"status": "scheduled"}, headers=auth_headers(token)
    )
    assert published.status_code == 200, published.text
    assert published.json()["meeting_platform"] == "meet"

    children = (
        (
            await db_session.execute(
                select(Practice.id).where(Practice.parent_practice_id == UUID(root))
            )
        )
        .scalars()
        .all()
    )
    assert len(children) == 2
    platforms = await meeting_platforms([UUID(root), *children], db_session)
    assert set(platforms.values()) == {"meet"} and len(platforms) == 3
    assert fake.created() == []

    # The worker creates them all, each with its own creation key.
    assert await lifecycle.poll_cycle() is True
    keys = sorted(c[2]["creation_key"] for c in fake.created())
    assert keys == sorted(f"{p}:1" for p in [root, *map(str, children)])
    for practice_id in [UUID(root), *children]:
        [row] = await _rows(practice_id)
        assert row.status == MeetMeetingStatus.ACTIVE.value


async def test_the_answers_of_a_practice_name_its_platform(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
) -> None:
    master, token = await _person(client, db_session, 82522, master=True)
    on_meet = await _practice(db_session, master)
    await _row(db_session, on_meet, fake=fake)
    on_zoom = await _practice(db_session, master, hours=4)
    db_session.add(
        ZoomMeeting(
            practice_id=on_zoom.id,
            zoom_meeting_id="1",
            status=ZoomMeetingStatus.ACTIVE.value,
        )
    )
    without = await _practice(db_session, master, hours=5)
    await db_session.commit()

    for practice, platform in ((on_meet, "meet"), (on_zoom, "zoom"), (without, None)):
        one = await client.get(
            f"{PRACTICES}/{practice.id}", headers=auth_headers(token)
        )
        assert one.json()["meeting_platform"] == platform, platform
    listed = await client.get(
        "/api/v1/masters/me/practices", headers=auth_headers(token)
    )
    assert listed.status_code == 200, listed.text
    by_id = {p["id"]: p["meeting_platform"] for p in listed.json()["items"]}
    assert by_id == {
        str(on_meet.id): "meet",
        str(on_zoom.id): "zoom",
        str(without.id): None,
    }


# ===========================================================================
# 2. The worker: create
# ===========================================================================


async def test_create_sends_end_plus_an_hour_the_cap_and_the_key(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
) -> None:
    master, _ = await _person(client, db_session, 82523, master=True)
    practice = await _practice(db_session, master, cap=7)
    row = await _row(
        db_session, practice, status=MeetMeetingStatus.PENDING_CREATION.value
    )

    assert await lifecycle.create_one(row.id) == 1

    [(_m, _p, body)] = fake.created()
    assert body == {
        "closes_at": meet_client.rfc3339(
            practice.scheduled_at + timedelta(minutes=120)
        ),
        "max_participants": 7,
        "wait_for_host": True,
        "creation_key": f"{practice.id}:1",
    }
    [stored] = await _rows(practice.id)
    assert stored.status == MeetMeetingStatus.ACTIVE.value
    assert stored.meet_meeting_id in fake.meetings
    assert (stored.retry_count, stored.last_sync_error) == (1, None)


async def test_a_practice_without_a_cap_gets_the_instances_ceiling(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    instance_values,
) -> None:
    """ПУСТОТА: max_participants None -> the instance's ceiling, as it
    stands at the call (owner, gate В1); a later change of the ceiling does
    not reach the meeting already made."""
    await instance_values(practice_max_participants_limit=321)
    master, _ = await _person(client, db_session, 82524, master=True)
    practice = await _practice(db_session, master, cap=None)
    row = await _row(
        db_session, practice, status=MeetMeetingStatus.PENDING_CREATION.value
    )
    await lifecycle.create_one(row.id)
    assert fake.created()[0][2]["max_participants"] == 321

    await instance_values(practice_max_participants_limit=500)
    await lifecycle.poll_cycle()
    assert fake.calls_to("PATCH", "/v1/meetings/") == []
    [stored] = await _rows(practice.id)
    assert fake.meetings[stored.meet_meeting_id]["max_participants"] == 321


@pytest.mark.parametrize(
    ("answer", "error"),
    [
        (
            httpx.Response(503, json={"error": {"code": "unavailable"}}),
            "unavailable: unavailable",
        ),
        (
            httpx.Response(
                422, json={"error": {"code": "invalid", "field": "closes_at"}}
            ),
            "422 invalid field=closes_at",
        ),
        (
            httpx.Response(401, json={"error": {"code": "unauthorized"}}),
            "401 unauthorized",
        ),
    ],
)
async def test_a_failed_create_waits_for_its_retry_up_to_the_cap(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    monkeypatch: pytest.MonkeyPatch,
    answer: httpx.Response,
    error: str,
) -> None:
    """Every refusal of a creation leaves the row create_failed, retried up
    to the cap. Until BE-372 the meeting had no next platform and this held
    with Zoom on too; since BE-372 a 503 (meet down) hands the practice to
    Zoom when Zoom is in the list (test_be372_meeting_platform_list.py), so
    the cap is held with the option `zoom` off -- the list is meet alone."""
    monkeypatch.setattr(settings, "option_zoom", False)
    master, _ = await _person(client, db_session, 82525, master=True)
    practice = await _practice(db_session, master)
    row = await _row(
        db_session, practice, status=MeetMeetingStatus.PENDING_CREATION.value
    )

    for attempt in range(1, settings.meet_meeting_create_max_retries + 1):
        fake.queued.append(
            httpx.Response(
                answer.status_code, content=answer.content, headers=answer.headers
            )
        )
        await lifecycle.create_one(row.id)
        [stored] = await _rows(practice.id)
        assert (stored.status, stored.retry_count, stored.last_sync_error) == (
            MeetMeetingStatus.CREATE_FAILED.value,
            attempt,
            error,
        )
    calls = len(fake.created())
    assert await lifecycle.poll_cycle() is False  # past the cap: not claimed
    assert len(fake.created()) == calls


async def test_a_reused_key_makes_the_next_generation(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
) -> None:
    """ПОВТОР: an earlier attempt reached meet, the practice changed since
    (gate Р-в) -- the old key with the new body is refused; the row is
    replaced by generation 2 with its own key, which the next cycle uses."""
    master, _ = await _person(client, db_session, 82526, master=True)
    practice = await _practice(db_session, master)
    fake._create(
        {
            "closes_at": meet_client.rfc3339(datetime.now(UTC) + timedelta(hours=9)),
            "max_participants": 10,
            "creation_key": f"{practice.id}:1",
        }
    )
    row = await _row(
        db_session, practice, status=MeetMeetingStatus.PENDING_CREATION.value
    )

    await lifecycle.create_one(row.id)
    first, second = await _rows(practice.id)
    assert (first.status, first.last_sync_error) == (
        MeetMeetingStatus.REPLACED.value,
        "creation_key_reused",
    )
    assert (second.generation, second.status) == (
        2,
        MeetMeetingStatus.PENDING_CREATION.value,
    )

    await lifecycle.poll_cycle()
    _first, second = await _rows(practice.id)
    assert second.status == MeetMeetingStatus.ACTIVE.value
    assert fake.created()[-1][2]["creation_key"] == f"{practice.id}:2"


async def test_a_cancelled_practice_gets_no_meeting(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
) -> None:
    """Owner's correction at the gate: the worker never creates a meeting
    for a cancelled practice -- the cancel marks the row, and the row a
    cancel did not reach is refused by the practice's status."""
    master, _ = await _person(client, db_session, 82527, master=True)
    practice = await _practice(db_session, master)
    row = await _row(
        db_session, practice, status=MeetMeetingStatus.PENDING_CREATION.value
    )
    async with get_session_factory()() as session:
        locked = await session.get(Practice, practice.id, with_for_update=True)
        locked.status = PracticeStatus.CANCELLED.value
        await mark_meeting_cancelled(locked, session)
        await session.commit()

    await lifecycle.poll_cycle()
    assert fake.created() == []
    [stored] = await _rows(practice.id)
    assert stored.status == MeetMeetingStatus.CANCELLED.value
    assert row.id == stored.id


async def test_a_cancel_during_the_create_call_closes_the_meeting_made(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The create left before the cancel committed: meet made the meeting,
    so its id is written and close_pending set; the next cycle closes it."""
    master, _ = await _person(client, db_session, 82528, master=True)
    practice = await _practice(db_session, master)
    row = await _row(
        db_session, practice, status=MeetMeetingStatus.PENDING_CREATION.value
    )
    real = meet_client.create_meeting

    async def cancel_during(**kwargs):
        async with get_session_factory()() as session:
            locked = await session.get(Practice, practice.id, with_for_update=True)
            locked.status = PracticeStatus.CANCELLED.value
            await mark_meeting_cancelled(locked, session)
            await session.commit()
        return await real(**kwargs)

    monkeypatch.setattr(meet_client, "create_meeting", cancel_during)
    await lifecycle.create_one(row.id)
    [stored] = await _rows(practice.id)
    assert (stored.status, stored.close_pending) == (
        MeetMeetingStatus.ACTIVE.value,
        True,
    )

    monkeypatch.setattr(meet_client, "create_meeting", real)
    await lifecycle.poll_cycle()
    [stored] = await _rows(practice.id)
    assert stored.close_pending is False
    assert fake.meetings[stored.meet_meeting_id]["closed_by"] == "consumer"


async def test_a_meeting_closing_in_the_past_is_not_asked_for(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
) -> None:
    """Contract §3.1: closes_at later than now. A practice that ended more
    than an hour ago gets no attempt: visibly failed, past the cap."""
    master, _ = await _person(client, db_session, 82529, master=True)
    practice = await _practice(db_session, master, hours=-3)
    row = await _row(
        db_session, practice, status=MeetMeetingStatus.PENDING_CREATION.value
    )
    await lifecycle.create_one(row.id)
    assert fake.created() == []
    [stored] = await _rows(practice.id)
    assert stored.status == MeetMeetingStatus.CREATE_FAILED.value
    assert stored.retry_count == settings.meet_meeting_create_max_retries


# ===========================================================================
# 3. The worker: PATCH and close
# ===========================================================================


async def _reschedule(
    practice_id: UUID,
    *,
    hours: float | None = None,
    cap: int | None = None,
    session: AsyncSession | None = None,
) -> None:
    async def act(s: AsyncSession) -> None:
        locked = await s.get(
            Practice, practice_id, with_for_update=True, populate_existing=True
        )
        if hours is not None:
            locked.scheduled_at = datetime.now(UTC) + timedelta(hours=hours)
        if cap is not None:
            locked.max_participants = cap
        await mark_meeting_changed(locked, s)

    if session is not None:
        await act(session)
        return
    async with get_session_factory()() as s:
        await act(s)
        await s.commit()


async def test_a_change_of_the_practice_is_patched_after_the_commit(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
) -> None:
    master, token = await _person(client, db_session, 82530, master=True)
    practice = await _practice(db_session, master)
    row = await _row(db_session, practice, fake=fake)

    moved = (datetime.now(UTC) + timedelta(hours=6)).replace(microsecond=0)
    changed = await client.patch(
        f"{PRACTICES}/{practice.id}",
        json={"scheduled_at": moved.isoformat(), "max_participants": 12},
        headers=auth_headers(token),
    )
    assert changed.status_code == 200, changed.text
    assert fake.calls_to("PATCH", "/v1/meetings/") == []  # nothing under the edit
    [stored] = await _rows(practice.id)
    assert (stored.patch_seq, stored.patched_seq) == (1, 0)

    await lifecycle.poll_cycle()
    [(_m, path, body)] = fake.calls_to("PATCH", "/v1/meetings/")
    assert path == f"/v1/meetings/{row.meet_meeting_id}"
    assert body == {
        "closes_at": meet_client.rfc3339(moved + timedelta(minutes=120)),
        "max_participants": 12,
    }
    [stored] = await _rows(practice.id)
    assert stored.patched_seq == stored.patch_seq == 1

    # An edit that touches none of the three marks nothing.
    await client.patch(
        f"{PRACTICES}/{practice.id}",
        json={"title": "Other"},
        headers=auth_headers(token),
    )
    [stored] = await _rows(practice.id)
    assert stored.patch_seq == 1


@pytest.mark.parametrize(
    ("answer", "mark_off"),
    [
        (
            httpx.Response(
                409,
                json={
                    "error": {"code": "closed", "closed_at": "x", "closed_by": "host"}
                },
            ),
            True,
        ),
        (httpx.Response(404, json={"error": {"code": "not_found"}}), True),
        (
            httpx.Response(
                422, json={"error": {"code": "invalid", "field": "closes_at"}}
            ),
            True,
        ),
        (httpx.Response(401, json={"error": {"code": "unauthorized"}}), False),
        (httpx.Response(503, json={"error": {"code": "unavailable"}}), False),
    ],
)
async def test_a_refused_patch(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    answer: httpx.Response,
    mark_off: bool,
) -> None:
    """Gate В2: 409 closed leaves the meeting closed and takes the mark off
    (no new generation); 404 and 422 off too; 401 and 503 kept for the
    next cycle."""
    master, _ = await _person(client, db_session, 82531, master=True)
    practice = await _practice(db_session, master)
    await _row(db_session, practice, fake=fake)
    await _reschedule(practice.id, hours=5)
    fake.queued.append(answer)

    await lifecycle.poll_cycle()
    rows = await _rows(practice.id)
    assert len(rows) == 1
    assert (rows[0].patched_seq == rows[0].patch_seq) is mark_off


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(
            503, json={"error": {"code": "unavailable"}}
        ),  # kept for the next cycle
        httpx.Response(
            404, json={"error": {"code": "not_found"}}
        ),  # nothing to close: done
    ],
)
async def test_a_cancel_closes_the_meeting_after_the_commit(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    answer: httpx.Response,
) -> None:
    master, token = await _person(client, db_session, 82532, master=True)
    practice = await _practice(db_session, master)
    row = await _row(db_session, practice, fake=fake)

    cancelled = await client.post(
        f"{PRACTICES}/{practice.id}/cancel",
        json={"reason": "x"},
        headers=auth_headers(token),
    )
    assert cancelled.status_code == 200, cancelled.text
    [stored] = await _rows(practice.id)
    assert stored.close_pending is True
    assert fake.calls_to("POST", f"/v1/meetings/{row.meet_meeting_id}/close") == []

    fake.queued.append(answer)
    await lifecycle.poll_cycle()
    [stored] = await _rows(practice.id)
    done = answer.status_code == 404
    assert stored.close_pending is (not done)
    assert stored.close_attempts == (0 if done else 1)
    if not done:
        await lifecycle.poll_cycle()
        [stored] = await _rows(practice.id)
        assert stored.close_pending is False
        assert fake.meetings[row.meet_meeting_id]["closed_by"] == "consumer"


# ===========================================================================
# 4. The ladder, both platforms, all four combinations of the options
# ===========================================================================


@pytest.mark.parametrize(
    ("meet_on", "zoom_on"), [(True, True), (True, False), (False, True), (False, False)]
)
async def test_the_ladder_in_every_combination_of_the_options(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    monkeypatch: pytest.MonkeyPatch,
    meet_on: bool,
    zoom_on: bool,
) -> None:
    master, _ = await _person(client, db_session, 82533, master=True)
    student, _ = await _person(client, db_session, 82534)
    stranger, _ = await _person(client, db_session, 82535)
    on_meet = await _practice(db_session, master)
    await _row(db_session, on_meet, fake=fake)
    await _book(db_session, on_meet, student)
    on_zoom = await _practice(db_session, master, hours=4)
    db_session.add(
        ZoomMeeting(
            practice_id=on_zoom.id,
            zoom_meeting_id="9",
            status=ZoomMeetingStatus.ACTIVE.value,
        )
    )
    without = await _practice(db_session, master, hours=5)
    await db_session.commit()
    monkeypatch.setattr(settings, "option_meet", meet_on)
    monkeypatch.setattr(settings, "option_zoom", zoom_on)

    async def kind(practice: Practice, user: User | None) -> tuple[str, str | None]:
        async with get_session_factory()() as session:
            fresh = await session.get(Practice, practice.id)
            got = await entry_module.resolve_entry(fresh, user, session)
            return got.kind.value, got.platform

    if meet_on:
        assert await kind(on_meet, master) == ("host", "meet")
        assert await kind(on_meet, student) == ("personal", "meet")
        assert await kind(on_meet, stranger) == ("guest", "meet")
        assert await kind(on_meet, None) == ("guest", "meet")
    else:
        # Gate В12: a session of meet with the option off is unavailable.
        for user in (master, student, stranger):
            assert await kind(on_meet, user) == ("unavailable", "meet")
    # Zoom's practice and the one without a meeting: Zoom's own ladder.
    assert (await kind(on_zoom, master))[1] == "zoom"
    assert await kind(without, student) == ("pending", None)


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        (MeetMeetingStatus.PENDING_CREATION.value, "pending"),
        (MeetMeetingStatus.CREATE_FAILED.value, "failed"),
    ],
)
async def test_a_meeting_not_created_yet(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    status: str,
    expected: str,
) -> None:
    master, token = await _person(client, db_session, 82536, master=True)
    practice = await _practice(db_session, master)
    await _row(db_session, practice, status=status)
    got = await client.get(
        f"{PRACTICES}/{practice.id}/entry", headers=auth_headers(token)
    )
    assert got.json() == {"kind": expected, "platform": "meet", "meeting_fallback": False}
    refused = await _enter(client, practice.id, token)
    assert (refused.status_code, refused.json()["error"]) == (409, "entry_not_joinable")
    assert fake.calls_to("POST", "/v1/meetings/") == []


async def test_a_cancelled_practice_on_meet_is_cancelled(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
) -> None:
    master, token = await _person(client, db_session, 82537, master=True)
    practice = await _practice(
        db_session, master, status=PracticeStatus.CANCELLED.value
    )
    await _row(db_session, practice, fake=fake)
    got = await client.get(
        f"{PRACTICES}/{practice.id}/entry", headers=auth_headers(token)
    )
    assert got.json() == {"kind": "cancelled", "platform": "meet", "meeting_fallback": False}


# ===========================================================================
# 5. POST /practices/{id}/meet/entry
# ===========================================================================


async def test_the_host_and_a_participant_each_get_a_new_entry_every_time(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
) -> None:
    """Owner decision 8: a new entry every press, nothing stored; meet's
    answer whole -- the field velo does not know included."""
    master, master_token = await _person(client, db_session, 82538, master=True)
    student, student_token = await _person(client, db_session, 82539)
    practice = await _practice(db_session, master)
    row = await _row(db_session, practice, fake=fake)
    await _book(db_session, practice, student)

    first = await _enter(client, practice.id, student_token)
    second = await _enter(client, practice.id, student_token)  # ПОВТОР
    host = await _enter(client, practice.id, master_token)

    for answer in (first, second, host):
        assert answer.status_code == 200, answer.text
        assert answer.headers["cache-control"] == "no-store"
    assert first.json()["token"] != second.json()["token"]
    assert first.json()["a_field_velo_does_not_know"] == 1
    sent = [
        c[2]
        for c in fake.calls_to("POST", f"/v1/meetings/{row.meet_meeting_id}/entries")
    ]
    assert sent == [
        {
            "participant_id": str(student.id),
            "role": "participant",
            "display_name": f"P{82539}",
        },
        {
            "participant_id": str(student.id),
            "role": "participant",
            "display_name": f"P{82539}",
        },
        {"participant_id": str(master.id), "role": "host", "display_name": "Мастер M"},
    ]


async def test_nobody_else_enters_and_off_there_is_no_route(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    master, _ = await _person(client, db_session, 82540, master=True)
    _stranger, token = await _person(client, db_session, 82541)
    practice = await _practice(db_session, master)
    await _row(db_session, practice, fake=fake)
    refused = await _enter(client, practice.id, token)
    assert (refused.status_code, refused.json()["error"]) == (409, "entry_not_joinable")

    monkeypatch.setattr(settings, "option_meet", False)
    off = await _enter(client, practice.id, token)
    assert (off.status_code, off.json()["error"]) == (404, "not_found")
    assert fake.calls_to("POST", "/v1/meetings/") == []


async def test_the_entry_has_a_limit_per_person(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "meet_entry_rate_limit_max_requests", 2)
    master, token = await _person(client, db_session, 82542, master=True)
    practice = await _practice(db_session, master)
    await _row(db_session, practice, fake=fake)
    answers = [(await _enter(client, practice.id, token)).status_code for _ in range(3)]
    assert answers == [200, 200, 429]


@pytest.mark.parametrize(
    ("answer", "status", "body"),
    [
        (
            httpx.Response(
                409,
                json={
                    "error": {
                        "code": "closed",
                        "closed_at": "2026-12-22T11:00:00Z",
                        "closed_by": "host",
                    }
                },
            ),
            409,
            {
                "error": "meet_closed",
                "closed_at": "2026-12-22T11:00:00Z",
                "closed_by": "host",
            },
        ),
        (
            httpx.Response(
                409,
                json={
                    "error": {"code": "too_early", "opens_at": "2026-12-22T12:00:00Z"}
                },
            ),
            409,
            {"error": "meet_too_early", "opens_at": "2026-12-22T12:00:00Z"},
        ),
        (
            httpx.Response(
                409, json={"error": {"code": "full", "max_participants": 3}}
            ),
            409,
            {"error": "meet_full", "max_participants": 3},
        ),
        (
            httpx.Response(
                409, json={"error": {"code": "role_mismatch", "role": "host"}}
            ),
            503,
            {"error": "meeting_unavailable"},
        ),
        (
            httpx.Response(401, json={"error": {"code": "unauthorized"}}),
            503,
            {"error": "meeting_unavailable"},
        ),
        (
            httpx.Response(
                422, json={"error": {"code": "invalid", "field": "display_name"}}
            ),
            503,
            {"error": "meeting_unavailable"},
        ),
        (
            httpx.Response(503, json={"error": {"code": "unavailable"}}),
            503,
            {"error": "meeting_unavailable"},
        ),
        (
            httpx.Response(409, json={"error": {"code": "a_code_velo_does_not_know"}}),
            503,
            {"error": "meeting_unavailable"},
        ),
    ],
)
async def test_meets_refusals_reach_the_frontend_by_their_code(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    answer: httpx.Response,
    status: int,
    body: dict,
) -> None:
    master, token = await _person(client, db_session, 82543, master=True)
    practice = await _practice(db_session, master)
    await _row(db_session, practice, fake=fake)
    fake.queued.append(answer)
    got = await _enter(client, practice.id, token)
    assert got.status_code == status
    assert {k: v for k, v in got.json().items() if k != "message"} == body
    # GET /v1/meetings/{id} is never asked (owner decision 10).
    assert fake.calls_to("GET", "/v1/meetings") == []


async def test_a_meeting_gone_from_meet_is_made_again_once_and_entered(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
) -> None:
    """НЕХВАТКА: meet lost the meeting (Р13) -> generation 2 with its own
    key, the practice's values, and the entry from it."""
    master, token = await _person(client, db_session, 82544, master=True)
    practice = await _practice(db_session, master)
    gone = await _row(db_session, practice, fake=fake)
    fake.gone.add(gone.meet_meeting_id)

    got = await _enter(client, practice.id, token)
    assert got.status_code == 200, got.text
    old, new = await _rows(practice.id)
    assert (old.status, new.generation, new.status) == (
        MeetMeetingStatus.REPLACED.value,
        2,
        MeetMeetingStatus.ACTIVE.value,
    )
    assert fake.created()[-1][2]["creation_key"] == f"{practice.id}:2"
    assert fake.calls_to("POST", f"/v1/meetings/{new.meet_meeting_id}/entries")


async def test_a_second_404_in_a_row_is_unavailable(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    master, token = await _person(client, db_session, 82545, master=True)
    practice = await _practice(db_session, master)
    gone = await _row(db_session, practice, fake=fake)
    fake.gone.add(gone.meet_meeting_id)
    real = fake._create

    def made_and_lost(body):
        answer = real(body)
        fake.gone.add(answer.json()["id"])
        return answer

    monkeypatch.setattr(fake, "_create", made_and_lost)
    got = await _enter(client, practice.id, token)
    assert (got.status_code, got.json()["error"]) == (503, "meeting_unavailable")
    assert len(await _rows(practice.id)) == 2  # one re-creation, not two


async def test_a_cancel_between_the_ladder_and_the_recreation_creates_nothing(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
) -> None:
    """The ladder saw a live practice; before the re-creation the practice
    was cancelled: the next generation is born cancelled, meet is not
    asked (plan_creation reads the practice under the row's lock)."""
    master, _ = await _person(client, db_session, 82546, master=True)
    practice = await _practice(db_session, master)
    gone = await _row(db_session, practice, fake=fake)
    async with get_session_factory()() as session:
        locked = await session.get(Practice, practice.id, with_for_update=True)
        locked.status = PracticeStatus.CANCELLED.value
        await session.commit()
    calls = len(fake.created())

    assert await entry_module._recreate(practice.id, gone) is None
    assert len(fake.created()) == calls
    _old, new = await _rows(practice.id)
    assert new.status == MeetMeetingStatus.CANCELLED.value


@pytest.mark.parametrize(
    "override",
    [
        {"service_url": "https://evil.example/http-bind?room=r"},
        {"service_url": "https://x.{domain}/http-bind?room=r"},  # a subdomain
        {"service_url": "https://{domain}:8443/http-bind?room=r"},
        {"service_url": "https://u@{domain}/http-bind?room=r"},
        {"service_url": "https://{domain}@evil.example/http-bind?room=r"},
        {"service_url": "http://{domain}/http-bind?room=r"},
        {"service_url": "https://{upper}/http-bind?room=r"},
        {"service_url": DROP},  # НЕХВАТКА
        {"token": ""},  # ПУСТОТА
        {"stun_urls": "stun:x"},
        {"xmpp_domain": DROP},
    ],
)
async def test_an_entry_off_the_calls_domain_or_not_of_the_form_is_refused(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    override: dict,
) -> None:
    """Owner decision 9: the host of service_url is the calls domain, or
    the frontend gets 503 and the log has both values."""
    domain = settings.meet_calls_domain
    fake.entry_override = {
        k: (v.format(domain=domain, upper=domain.upper()) if isinstance(v, str) else v)
        for k, v in override.items()
    }
    master, token = await _person(client, db_session, 82547, master=True)
    practice = await _practice(db_session, master)
    await _row(db_session, practice, fake=fake)
    from structlog.testing import capture_logs

    with capture_logs() as logs:
        got = await _enter(client, practice.id, token)
    assert (got.status_code, got.json()["error"]) == (503, "meeting_unavailable")
    events = {e["event"] for e in logs}
    assert events & {"meet_entry_host_mismatch", "meet_entry_not_of_form"}
    mismatch = [e for e in logs if e["event"] == "meet_entry_host_mismatch"]
    for e in mismatch:
        assert e["calls_domain"] == domain and e["service_url_host"]
    assert not any("token" in str(e.get("service_url_host", "")) for e in logs)


async def test_the_entry_on_the_calls_domain_passes(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
) -> None:
    """The pair of the refusals above."""
    master, token = await _person(client, db_session, 82548, master=True)
    practice = await _practice(db_session, master)
    await _row(db_session, practice, fake=fake)
    got = await _enter(client, practice.id, token)
    assert got.status_code == 200
    assert got.json()["service_url"].startswith(
        f"https://{settings.meet_calls_domain}/"
    )


# ===========================================================================
# 6. /z/{code}, the guest page, the recording
# ===========================================================================


async def test_the_public_page_of_a_meet_practice_offers_the_app_alone(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
) -> None:
    master, _ = await _person(client, db_session, 82549, master=True)
    practice = await _practice(db_session, master)
    await _row(db_session, practice, fake=fake)
    code = encode_practice_code(practice.id)

    page = await client.get(f"/z/{code}")
    assert page.status_code == 200
    assert "Войдите через приложение." in page.text
    assert f"/z/{code}/guest" not in page.text
    guest = await client.get(f"/z/{code}/guest")
    assert guest.status_code == 200
    assert "Гостевой вход сейчас недоступен." in guest.text
    assert fake.calls == [] or all(c[1] == "/v1/meetings" for c in fake.calls)


async def test_a_meet_session_has_no_recording(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
) -> None:
    master, _ = await _person(client, db_session, 82550, master=True)
    student, _ = await _person(client, db_session, 82551)
    practice = await _practice(
        db_session, master, hours=-3, status=PracticeStatus.COMPLETED.value
    )
    db_session.add(
        MeetMeeting(
            practice_id=practice.id,
            generation=1,
            meet_meeting_id="m-rec",
            status=MeetMeetingStatus.ACTIVE.value,
            retry_count=1,
            patch_seq=0,
            patched_seq=0,
            close_pending=False,
            close_attempts=0,
        )
    )
    booking = await _book(db_session, practice, student, BookingStatus.ATTENDED.value)
    async with get_session_factory()() as session:
        user = await session.get(User, student.id)
        assert await get_booking_recording(booking.id, user, session) == (
            "unavailable",
            None,
        )


# ===========================================================================
# 7. Races of the meeting row's writers
# ===========================================================================


async def test_race_a_change_during_the_workers_patch_is_not_lost(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The worker read patch_seq 1 and is in its call; the practice moves
    again (patch_seq 2). The worker's mark-off is by comparison: 1 is
    written, 2 stays ahead, and the next cycle sends the new time."""
    master, _ = await _person(client, db_session, 82552, master=True)
    practice = await _practice(db_session, master)
    row = await _row(db_session, practice, fake=fake)
    await _reschedule(practice.id, hours=5)
    later = 9

    result = await race(
        monkeypatch,
        holder=lambda _s: lifecycle.patch_one(row.id),
        pause_in=(meet_client, "patch_meeting"),
        rival=lambda s: _reschedule(practice.id, hours=later, session=s),
    )
    assert_no_deadlock(result)
    assert result.holder.committed and result.rival.committed
    [stored] = await _rows(practice.id)
    assert (stored.patch_seq, stored.patched_seq) == (2, 1)

    await lifecycle.poll_cycle()
    [stored] = await _rows(practice.id)
    assert stored.patched_seq == 2
    async with get_session_factory()() as session:
        moved = await session.get(Practice, practice.id)
        expected = meet_client.rfc3339(moved.scheduled_at + timedelta(minutes=120))
    assert fake.meetings[row.meet_meeting_id]["closes_at"] == expected


async def test_race_two_recreations_make_one_meeting(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Two entries meet the same 404. The first holds the gone row and has
    inserted generation 2; the second waits for the row. It must find
    generation 2 -- not the replaced row it waited on -- and create the
    same meeting by the same key: one generation 2, no generation 3."""
    master, _ = await _person(client, db_session, 82553, master=True)
    practice = await _practice(db_session, master)
    gone = await _row(db_session, practice, fake=fake)
    fake.gone.add(gone.meet_meeting_id)

    result = await race(
        monkeypatch,
        holder=lambda s: entry_module.begin_recreation(s, practice.id, gone),
        pause_in=(entry_module, "plan_creation"),
        rival=lambda s: entry_module.begin_recreation(s, practice.id, gone),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    plans = [result.holder.result, result.rival.result]
    assert {p.generation for p in plans} == {2}
    made = [await entry_module.finish_recreation(p) for p in plans]
    rows = await _rows(practice.id)
    assert [(r.generation, r.status) for r in rows] == [
        (1, MeetMeetingStatus.REPLACED.value),
        (2, MeetMeetingStatus.ACTIVE.value),
    ]
    assert made[0].meet_meeting_id == made[1].meet_meeting_id == rows[1].meet_meeting_id
    keys = [c[2]["creation_key"] for c in fake.created()]
    # Both asked meet by the same key, and meet made one meeting of it.
    assert keys == [f"{practice.id}:2"] * 2
    assert len(fake.meetings) == 2  # the gone one and generation 2


async def test_race_a_cancel_holding_the_row_stops_the_workers_create(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    master, _ = await _person(client, db_session, 82554, master=True)
    practice = await _practice(db_session, master)
    row = await _row(
        db_session, practice, status=MeetMeetingStatus.PENDING_CREATION.value
    )

    async def cancel(session: AsyncSession) -> None:
        locked = await session.get(Practice, practice.id, with_for_update=True)
        locked.status = PracticeStatus.CANCELLED.value
        from app.modules.meet import service as meet_service

        await meet_service.mark_meeting_cancelled(locked, session)

    from app.modules.meet import service as meet_service

    result = await race(
        monkeypatch,
        holder=cancel,
        pause_in=(meet_service, "mark_meeting_cancelled"),
        pause="after",
        rival=lambda s: lifecycle.claim_creation(s, row.id),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.rival.result is None  # nothing to create: the row is cancelled
    assert fake.created() == []
    [stored] = await _rows(practice.id)
    assert stored.status == MeetMeetingStatus.CANCELLED.value


async def test_race_the_feeds_closed_and_a_recreation(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The re-creation holds the gone row (marking it replaced); the feed
    brings that meeting's `closed` and waits for the row. Both commit; the
    replaced row keeps its `closed` -- it is the feed's to write, into the
    row of its own meeting_id."""
    master, _ = await _person(client, db_session, 82555, master=True)
    practice = await _practice(db_session, master)
    gone = await _row(db_session, practice, fake=fake)
    fake.gone.add(gone.meet_meeting_id)
    closed = {
        "event_id": "g1-closed",
        "kind": "closed",
        "meeting_id": gone.meet_meeting_id,
        "room_id": None,
        "participant_id": None,
        "at": "2026-12-22T11:00:00Z",
        "closed_by": "term",
    }

    result = await race(
        monkeypatch,
        holder=lambda s: entry_module.begin_recreation(s, practice.id, gone),
        pause_in=(entry_module, "plan_creation"),
        rival=lambda s: feed_reader.store_events(s, [closed], "c1"),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    await entry_module.finish_recreation(result.holder.result)
    old, new = await _rows(practice.id)
    assert (old.status, old.closed_by) == (MeetMeetingStatus.REPLACED.value, "term")
    assert (new.status, new.closed_at) == (MeetMeetingStatus.ACTIVE.value, None)
