# =============================================================================
# BE-372 -- the list of the meetings' platforms: its start, the creation's
# round, an admin's move of the start, the worker's wake-up
# =============================================================================
#
# What is pinned here (meet faked by contract MEET API v1 1.4,
# tests/meet_stub.py; Zoom by its stub, zoom_client.py):
#   - the birth (practices/meeting_platform.py): the first platform of the
#     list from instance_settings.meeting_platform_start whose option is on;
#   - the round (meet/lifecycle_poller.py create_one): meet down (no answer,
#     503, another 5xx) and Zoom next -> the practice handed to Zoom
#     (fell_back: the row of Zoom active, its registrants pending, the
#     platform zoom, meeting_fallback true); Zoom down too -> create_failed,
#     the mark released, the next round from the start; 401 and 422 -> no
#     fallback (gate В-г); a start moved to Zoom before the creation ->
#     transferred, meet not called;
#   - GET / PUT /admin/settings/meeting-platform: the counts, the refusals
#     (platform_unavailable, scope_required, 403), the same start changes
#     and audits nothing, "new" moves nothing, "new and scheduled" queues
#     exactly the scheduled, not started, not moved practices of the other
#     platform; the worker's transfers both ways, and what drops one;
#   - the wake-up (core/wakeup.py): a commit rings, a rollback does not;
#   - races (tests/school_race_harness.py): an admin's move against a
#     publication (the settings row FOR UPDATE / FOR SHARE); two worker
#     copies handing one row to Zoom (the mark).
#
# Twins:
#   ПОВТОР  -- the same start twice; two moves before the worker (the second
#              target stands); two copies of the worker on one row;
#   ПУСТОТА -- nothing scheduled on the other platform (scope may be left
#              out); a list that is empty (no meeting);
#   НЕХВАТКА -- a start whose option is off; scope left out with practices
#              to move; Zoom down after meet; a transfer that fails to the
#              cap.
#
# telegram_id band: 82720-82759.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import wakeup
from app.core.audit import AuditLog
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.instance_settings import read_instance_settings
from app.modules.admin.settings import meeting_platform as admin_platform
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.masters.models import MasterProfile
from app.modules.meet import client as meet_client
from app.modules.meet import lifecycle_poller as lifecycle
from app.modules.meet.models import MeetingTransfer, MeetMeeting, MeetMeetingStatus
from app.modules.meet.service import creation_key
from app.modules.practices import meeting_handover as handover
from app.modules.practices.meeting_platform import (
    create_meeting_for_practice,
    meeting_fallbacks,
    meeting_platforms,
    platform_list,
)
from app.modules.practices.models import Practice, PracticeStatus, PracticeType
from app.modules.practices.schemas import UpdatePracticeRequest
from app.modules.practices.service import update_practice
from app.modules.users.models import User, UserRole
from app.modules.zoom.models import (
    ZoomMeeting,
    ZoomMeetingStatus,
    ZoomRegistrant,
    ZoomRegistrantRole,
    ZoomRegistrantStatus,
)
from app.modules.zoom.zoom_client import ZoomAPIError
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.meet_stub import FakeMeet
from tests.school_race_harness import assert_no_deadlock, race

_TID_MIN = 82720
_TID_MAX = 82759

PLATFORM = "/api/v1/admin/settings/meeting-platform"
PRACTICES = "/api/v1/practices"


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await _clean(db_session)
    yield
    await _clean(db_session)


async def _clean(db_session: AsyncSession) -> None:
    await db_session.execute(delete(MeetingTransfer))
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> FakeMeet:
    stub = FakeMeet()
    monkeypatch.setattr(settings, "option_meet", True)
    monkeypatch.setattr(settings, "option_zoom", True)
    monkeypatch.setattr(meet_client, "_transport", stub.transport())
    return stub


@pytest.fixture
def zoom_calls(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Every creation of a meeting of Zoom by a handover, by its topic; the
    stub's answer otherwise. A test makes Zoom down by setting
    zoom_down["on"]."""
    calls: list[str] = []
    real = handover.create_meeting

    async def counting(**kwargs):
        calls.append(kwargs["topic"])
        if zoom_down["on"]:
            raise ZoomAPIError("Zoom down", status_code=503, body={})
        return await real(**kwargs)

    monkeypatch.setattr(handover, "create_meeting", counting)
    zoom_down["on"] = False
    return calls


zoom_down = {"on": False}


@pytest.fixture
async def start(instance_values) -> AsyncGenerator:
    """Put the list's start; restored at teardown by instance_values."""

    async def put(value: str) -> None:
        await instance_values(meeting_platform_start=value)

    await put("meet")
    yield put


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


async def _person(
    client: AsyncClient,
    db_session: AsyncSession,
    tid: int,
    *,
    role: UserRole | None = None,
) -> tuple[User, str]:
    auth = await login_user(client, telegram_id=tid, first_name=f"P{tid}")
    user = await db_session.get(User, UUID(auth["user"]["id"]))
    if role is not None:
        user.role = role.value
    if role is UserRole.MASTER:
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
    hours: float = 3,
    status: str = PracticeStatus.SCHEDULED.value,
    title: str = "List practice",
) -> Practice:
    practice = Practice(
        master_id=master.id,
        title=title,
        description="x",
        practice_type=PracticeType.LIVE.value,
        status=status,
        scheduled_at=datetime.now(UTC) + timedelta(hours=hours),
        duration_minutes=60,
        timezone="UTC",
        max_participants=10,
        current_participants=0,
        is_free=True,
        price_cents=0,
        data={},
    )
    db_session.add(practice)
    await db_session.commit()
    return practice


async def _meet_row(
    db_session: AsyncSession,
    practice: Practice,
    fake: FakeMeet | None = None,
    *,
    status: str = MeetMeetingStatus.PENDING_CREATION.value,
    generation: int = 1,
) -> MeetMeeting:
    meet_id = None
    if status == MeetMeetingStatus.ACTIVE.value:
        made = fake._create(
            {
                "closes_at": meet_client.rfc3339(
                    practice.scheduled_at + timedelta(minutes=120)
                ),
                "max_participants": 10,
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


async def _zoom_row(db_session: AsyncSession, practice: Practice) -> ZoomMeeting:
    row = ZoomMeeting(
        practice_id=practice.id,
        zoom_meeting_id="7700000001",
        status=ZoomMeetingStatus.ACTIVE.value,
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


async def _meet_rows(practice_id: UUID) -> list[MeetMeeting]:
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


async def _zoom_of(practice_id: UUID) -> ZoomMeeting | None:
    async with get_session_factory()() as session:
        return (
            await session.execute(
                select(ZoomMeeting).where(ZoomMeeting.practice_id == practice_id)
            )
        ).scalar_one_or_none()


async def _registrants(zoom_id: UUID) -> list[tuple[str, str]]:
    async with get_session_factory()() as session:
        rows = (
            await session.execute(
                select(ZoomRegistrant).where(ZoomRegistrant.zoom_meeting_id == zoom_id)
            )
        ).scalars()
        return sorted((r.role, r.status) for r in rows)


async def _platform(practice_id: UUID) -> tuple[str | None, bool]:
    async with get_session_factory()() as session:
        platform = (await meeting_platforms([practice_id], session)).get(practice_id)
        fallback = practice_id in await meeting_fallbacks([practice_id], session)
        return platform, fallback


async def _transfers() -> dict[UUID, str]:
    async with get_session_factory()() as session:
        rows = (await session.execute(select(MeetingTransfer))).scalars()
        return {r.practice_id: r.target for r in rows}


# ===========================================================================
# 1. The birth: the first platform of the list from its start
# ===========================================================================


@pytest.mark.parametrize(
    ("start_at", "meet_on", "zoom_on", "expected"),
    [
        ("meet", True, True, "meet"),
        ("meet", False, True, "zoom"),
        ("zoom", True, True, "zoom"),
        ("zoom", True, False, None),
        ("meet", False, False, None),
    ],
)
async def test_a_meeting_is_born_on_the_first_platform_of_the_list(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    fake: FakeMeet,
    start,
    start_at: str,
    meet_on: bool,
    zoom_on: bool,
    expected: str | None,
) -> None:
    """ПУСТОТА: a start of 'zoom' with Zoom off leaves the list empty -- no
    meeting (meet is not after Zoom in the list)."""
    monkeypatch.setattr(settings, "option_meet", meet_on)
    monkeypatch.setattr(settings, "option_zoom", zoom_on)
    await start(start_at)
    master, _ = await _person(client, db_session, 82720, role=UserRole.MASTER)
    practice = await _practice(db_session, master)
    await create_meeting_for_practice(practice, db_session)
    await db_session.commit()
    assert await _platform(practice.id) == (expected, False)
    assert platform_list(start_at) == [
        p
        for p in ("meet", "zoom")[("meet", "zoom").index(start_at) :]
        if (meet_on if p == "meet" else zoom_on)
    ]
    assert fake.created() == []


async def test_a_birth_on_meet_wakes_the_worker_at_its_commit_not_at_a_rollback(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    start,
) -> None:
    """The publication's commit rings the worker of this process; the same
    birth rolled back rings nobody (the row is not there)."""
    master, _ = await _person(client, db_session, 82721, role=UserRole.MASTER)
    practice = await _practice(db_session, master)
    with wakeup.Alarm(wakeup.MEET) as alarm:
        async with get_session_factory()() as session:
            fresh = await session.get(Practice, practice.id)
            await create_meeting_for_practice(fresh, session)
            await session.rollback()
        assert await alarm.sleep(0.01) is False
        async with get_session_factory()() as session:
            fresh = await session.get(Practice, practice.id)
            await create_meeting_for_practice(fresh, session)
            await session.commit()
        assert await alarm.sleep(5) is True
        # One ring, one wake: the next sleep sleeps.
        assert await alarm.sleep(0.01) is False


async def test_a_sleeping_worker_is_cut_short_by_a_ring() -> None:
    """The worker's sleep is the Alarm's: a ring ends it before its time;
    a worker of another name is not rung."""
    import asyncio

    with (
        wakeup.Alarm(wakeup.ZOOM) as zoom_alarm,
        wakeup.Alarm(wakeup.MEET) as meet_alarm,
    ):
        sleeper = asyncio.create_task(zoom_alarm.sleep(30))
        await asyncio.sleep(0)
        wakeup.ring(wakeup.ZOOM)
        assert await asyncio.wait_for(sleeper, timeout=2) is True
        assert await meet_alarm.sleep(0.01) is False


# ===========================================================================
# 2. The creation's round
# ===========================================================================


@pytest.mark.parametrize(
    ("reason", "status", "down"),
    [
        ("unreachable", None, True),
        ("unavailable", 503, True),
        ("error_not_of_form", 502, True),
        ("error_not_of_form", 404, False),
        ("not_json", 201, False),
        ("not_of_form", None, False),
    ],
)
def test_meet_is_down_only_without_an_answer_or_with_a_5xx(
    reason: str, status: int | None, down: bool
) -> None:
    error = meet_client.MeetUnavailableError("/v1/meetings", reason, status)
    assert error.meet_is_down is down
    assert lifecycle.meet_is_down(error) is down
    assert lifecycle.meet_is_down(
        meet_client.MeetRefusalError("/v1/meetings", 500, "internal", {})
    )
    assert not lifecycle.meet_is_down(
        meet_client.MeetRefusalError("/v1/meetings", 422, "invalid", {})
    )


async def test_meet_down_at_the_creation_hands_the_practice_to_zoom(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    zoom_calls: list[str],
    start,
) -> None:
    master, _ = await _person(client, db_session, 82722, role=UserRole.MASTER)
    student, token = await _person(client, db_session, 82723)
    practice = await _practice(db_session, master)
    await _book(db_session, practice, student)
    row = await _meet_row(db_session, practice)
    fake.call_down = True

    with wakeup.Alarm(wakeup.ZOOM) as zoom_alarm:
        assert await lifecycle.create_one(row.id) == 1
        assert await zoom_alarm.sleep(5) is True

    [stored] = await _meet_rows(practice.id)
    assert (stored.status, stored.meet_meeting_id, stored.zoom_handover_until) == (
        MeetMeetingStatus.FELL_BACK.value,
        None,
        None,
    )
    assert stored.retry_count == 1  # the round counted once
    assert len(fake.created()) == 1 and zoom_calls == [practice.title]
    zoom = await _zoom_of(practice.id)
    assert zoom.status == ZoomMeetingStatus.ACTIVE.value and zoom.zoom_meeting_id
    assert await _registrants(zoom.id) == [
        (ZoomRegistrantRole.HOST.value, ZoomRegistrantStatus.PENDING.value),
        (ZoomRegistrantRole.STUDENT.value, ZoomRegistrantStatus.PENDING.value),
    ]
    assert await _platform(practice.id) == ("zoom", True)
    resp = await client.get(
        f"{PRACTICES}/{practice.id}/entry", headers=auth_headers(token)
    )
    assert resp.json()["platform"] == "zoom"
    assert resp.json()["meeting_fallback"] is True
    # Handed over: the worker never creates it on meet again.
    fake.call_down = False
    await lifecycle.poll_cycle()
    assert len(fake.created()) == 1


async def test_zoom_down_too_ends_the_round_and_the_next_starts_from_meet(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    zoom_calls: list[str],
    start,
) -> None:
    """НЕХВАТКА: both down -- create_failed, no row of Zoom, the mark taken
    off; the next round asks meet first, and meet up again takes it."""
    master, _ = await _person(client, db_session, 82724, role=UserRole.MASTER)
    practice = await _practice(db_session, master)
    row = await _meet_row(db_session, practice)
    fake.call_down = True
    zoom_down["on"] = True

    await lifecycle.create_one(row.id)
    [stored] = await _meet_rows(practice.id)
    assert (stored.status, stored.retry_count, stored.zoom_handover_until) == (
        MeetMeetingStatus.CREATE_FAILED.value,
        1,
        None,
    )
    assert await _zoom_of(practice.id) is None
    assert len(zoom_calls) == 1

    fake.call_down = False
    zoom_down["on"] = False
    await lifecycle.create_one(row.id)
    [stored] = await _meet_rows(practice.id)
    assert stored.status == MeetMeetingStatus.ACTIVE.value
    assert len(fake.created()) == 2 and len(zoom_calls) == 1
    assert await _platform(practice.id) == ("meet", False)


async def test_meet_down_at_an_entry_is_no_fallback(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    zoom_calls: list[str],
    start,
) -> None:
    """Plan decision 73: the fallback is at the creation only. meet down when
    the host enters a made meeting -> 503, the practice stays on meet (the
    psychologist moves it himself, BE-407)."""
    master, token = await _person(client, db_session, 82729, role=UserRole.MASTER)
    practice = await _practice(db_session, master)
    await _meet_row(db_session, practice, fake, status=MeetMeetingStatus.ACTIVE.value)
    fake.queued.append(httpx.Response(503, json={"error": {"code": "unavailable"}}))
    resp = await client.post(
        f"{PRACTICES}/{practice.id}/meet/entry", headers=auth_headers(token)
    )
    assert (resp.status_code, resp.json()["error"]) == (503, "meeting_unavailable")
    assert zoom_calls == [] and await _zoom_of(practice.id) is None
    assert await _platform(practice.id) == ("meet", False)


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(422, json={"error": {"code": "invalid", "field": "closes_at"}}),
        httpx.Response(401, json={"error": {"code": "unauthorized"}}),
    ],
)
async def test_meets_refusals_below_500_are_no_fallback(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    zoom_calls: list[str],
    start,
    answer: httpx.Response,
) -> None:
    """Gate В-г: 401 and 422 are velo's mistakes, not meet down: logged,
    create_failed, retried -- Zoom is not asked."""
    master, _ = await _person(client, db_session, 82725, role=UserRole.MASTER)
    practice = await _practice(db_session, master)
    row = await _meet_row(db_session, practice)
    fake.queued.append(
        httpx.Response(
            answer.status_code, content=answer.content, headers=answer.headers
        )
    )
    await lifecycle.create_one(row.id)
    [stored] = await _meet_rows(practice.id)
    assert stored.status == MeetMeetingStatus.CREATE_FAILED.value
    assert zoom_calls == [] and await _zoom_of(practice.id) is None


async def test_with_zoom_off_meet_down_only_waits_for_the_retry(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    fake: FakeMeet,
    zoom_calls: list[str],
    start,
) -> None:
    monkeypatch.setattr(settings, "option_zoom", False)
    master, _ = await _person(client, db_session, 82726, role=UserRole.MASTER)
    practice = await _practice(db_session, master)
    row = await _meet_row(db_session, practice)
    fake.call_down = True
    await lifecycle.create_one(row.id)
    [stored] = await _meet_rows(practice.id)
    assert stored.status == MeetMeetingStatus.CREATE_FAILED.value
    assert zoom_calls == []


async def test_a_start_moved_to_zoom_before_the_creation_transfers_without_meet(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    zoom_calls: list[str],
    start,
) -> None:
    """The row was born on meet; the start went to Zoom ("new only") before
    the worker came: the round starts at Zoom -- meet is not asked, and it
    is an admin's act, not a fallback."""
    master, _ = await _person(client, db_session, 82727, role=UserRole.MASTER)
    practice = await _practice(db_session, master)
    row = await _meet_row(db_session, practice)
    await start("zoom")
    await lifecycle.create_one(row.id)
    [stored] = await _meet_rows(practice.id)
    assert stored.status == MeetMeetingStatus.TRANSFERRED.value
    assert fake.created() == [] and len(zoom_calls) == 1
    assert await _platform(practice.id) == ("zoom", False)


async def test_a_row_under_a_live_handover_is_not_claimed(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    start,
) -> None:
    """ПОВТОР: a mark not past its time keeps the row from the creation's
    claim and from a second handover; a mark past its time is nobody's."""
    master, _ = await _person(client, db_session, 82728, role=UserRole.MASTER)
    practice = await _practice(db_session, master)
    row = await _meet_row(db_session, practice)
    async with get_session_factory()() as session:
        held = await session.get(MeetMeeting, row.id)
        held.zoom_handover_until = datetime.now(UTC) + timedelta(minutes=1)
        await session.commit()
    assert row.id not in await lifecycle._claim(lifecycle._creatable())
    async with get_session_factory()() as session:
        got = await handover.claim_handover(
            session, practice.id, (MeetMeetingStatus.PENDING_CREATION.value,)
        )
        await session.rollback()
    assert got == "in_progress"
    async with get_session_factory()() as session:
        held = await session.get(MeetMeeting, row.id)
        held.zoom_handover_until = datetime.now(UTC) - timedelta(seconds=1)
        await session.commit()
    assert row.id in await lifecycle._claim(lifecycle._creatable())


# ===========================================================================
# 3. The admin's move of the start
# ===========================================================================


async def _admin(client: AsyncClient, db_session: AsyncSession) -> dict:
    user, token = await _person(client, db_session, 82730, role=UserRole.ADMIN)
    return {"user": user, "h": auth_headers(token)}


async def _audits() -> list[dict]:
    async with get_session_factory()() as session:
        rows = (
            await session.execute(
                select(AuditLog)
                .where(AuditLog.event == "meeting_platform_start_set")
                .order_by(AuditLog.created_at)
            )
        ).scalars()
        return [r.data for r in rows]


async def test_get_answers_the_start_and_the_scheduled_of_each_platform(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    start,
) -> None:
    admin = await _admin(client, db_session)
    before = (await client.get(PLATFORM, headers=admin["h"])).json()
    master, _ = await _person(client, db_session, 82731, role=UserRole.MASTER)
    on_meet = await _practice(db_session, master, title="on meet")
    await _meet_row(db_session, on_meet)
    on_zoom = await _practice(db_session, master, title="on zoom")
    await _zoom_row(db_session, on_zoom)
    started = await _practice(db_session, master, hours=-0.2, title="started")
    await _meet_row(db_session, started)
    moved = await _practice(db_session, master, title="moved")
    await _meet_row(db_session, moved, status=MeetMeetingStatus.MOVED.value)
    no_row = await _practice(db_session, master, title="no meeting")
    assert no_row

    got = (await client.get(PLATFORM, headers=admin["h"])).json()
    assert got["start"] == "meet"
    assert got["scheduled"]["meet"] - before["scheduled"]["meet"] == 1
    assert got["scheduled"]["zoom"] - before["scheduled"]["zoom"] == 1
    assert got["transferring"] == 0
    # The value shows in the settings, read only.
    values = (await client.get("/api/v1/admin/settings", headers=admin["h"])).json()
    assert values["meeting_platform_start"] == "meet"
    patched = await client.patch(
        "/api/v1/admin/settings",
        headers=admin["h"],
        json={"meeting_platform_start": "zoom"},
    )
    assert patched.status_code == 422


async def test_the_refusals_of_a_move(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    fake: FakeMeet,
    start,
) -> None:
    admin = await _admin(client, db_session)
    master, master_token = await _person(
        client, db_session, 82732, role=UserRole.MASTER
    )
    practice = await _practice(db_session, master)
    await _meet_row(db_session, practice)

    nobody = await client.put(
        PLATFORM, headers=auth_headers(master_token), json={"start": "zoom"}
    )
    assert nobody.status_code == 403
    monkeypatch.setattr(settings, "option_zoom", False)
    off = await client.put(PLATFORM, headers=admin["h"], json={"start": "zoom"})
    assert (off.status_code, off.json()["error"]) == (422, "platform_unavailable")
    monkeypatch.setattr(settings, "option_zoom", True)
    unsaid = await client.put(PLATFORM, headers=admin["h"], json={"start": "zoom"})
    assert (unsaid.status_code, unsaid.json()["error"]) == (422, "scope_required")
    for body in ({"start": "skype", "scope": "new"}, {"start": "zoom", "scope": "all"}):
        bad = await client.put(PLATFORM, headers=admin["h"], json=body)
        assert bad.status_code == 422
    async with get_session_factory()() as session:
        assert (await read_instance_settings(session)).meeting_platform_start == "meet"
    assert await _audits() == [] and await _transfers() == {}


async def test_the_same_start_changes_nothing_and_new_only_moves_nothing(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    start,
) -> None:
    """ПОВТОР: the same start -- no audit, no transfer. "new" -- the start
    moves, the scheduled stay."""
    admin = await _admin(client, db_session)
    master, _ = await _person(client, db_session, 82733, role=UserRole.MASTER)
    practice = await _practice(db_session, master)
    await _meet_row(db_session, practice)

    same = await client.put(
        PLATFORM,
        headers=admin["h"],
        json={"start": "meet", "scope": "new_and_scheduled"},
    )
    assert same.status_code == 200 and await _audits() == []
    new = await client.put(
        PLATFORM, headers=admin["h"], json={"start": "zoom", "scope": "new"}
    )
    assert new.status_code == 200, new.text
    assert new.json()["start"] == "zoom"
    assert await _transfers() == {}
    [audit] = await _audits()
    assert (audit["from"], audit["to"], audit["scope"], audit["practices_queued"]) == (
        "meet",
        "zoom",
        "new",
        0,
    )


async def test_scope_may_be_left_out_when_nothing_is_scheduled_elsewhere(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    start,
) -> None:
    """ПУСТОТА: nothing of this band on meet, and nothing of the suite's
    either -- the band's is the only test data at this point."""
    admin = await _admin(client, db_session)
    got = (await client.get(PLATFORM, headers=admin["h"])).json()
    if got["scheduled"]["meet"]:
        pytest.skip("another test left scheduled practices on meet")
    moved = await client.put(PLATFORM, headers=admin["h"], json={"start": "zoom"})
    assert moved.status_code == 200, moved.text
    assert (await _audits())[-1]["scope"] == "new"


async def test_new_and_scheduled_queues_exactly_the_scheduled_of_the_other_platform(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    start,
) -> None:
    admin = await _admin(client, db_session)
    master, _ = await _person(client, db_session, 82734, role=UserRole.MASTER)
    on_meet = await _practice(db_session, master, title="on meet")
    await _meet_row(db_session, on_meet, fake, status=MeetMeetingStatus.ACTIVE.value)
    pending = await _practice(db_session, master, title="pending")
    await _meet_row(db_session, pending)
    started = await _practice(db_session, master, hours=-0.2, title="started")
    await _meet_row(db_session, started)
    moved = await _practice(db_session, master, title="moved")
    await _meet_row(db_session, moved, status=MeetMeetingStatus.MOVED.value)
    on_zoom = await _practice(db_session, master, title="on zoom")
    await _zoom_row(db_session, on_zoom)

    with wakeup.Alarm(wakeup.MEET) as alarm:
        resp = await client.put(
            PLATFORM,
            headers=admin["h"],
            json={"start": "zoom", "scope": "new_and_scheduled"},
        )
        assert resp.status_code == 200, resp.text
        assert await alarm.sleep(5) is True
    queued = await _transfers()
    assert {on_meet.id, pending.id} <= set(queued)
    assert not {started.id, moved.id, on_zoom.id} & set(queued)
    assert set(queued.values()) == {"zoom"}
    assert resp.json()["transferring"] == len(queued)
    assert (await _audits())[-1]["practices_queued"] == len(queued)


async def test_the_worker_moves_a_practice_to_zoom_and_closes_its_meeting(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    zoom_calls: list[str],
    start,
) -> None:
    master, _ = await _person(client, db_session, 82735, role=UserRole.MASTER)
    practice = await _practice(db_session, master)
    row = await _meet_row(
        db_session, practice, fake, status=MeetMeetingStatus.ACTIVE.value
    )
    db_session.add(MeetingTransfer(practice_id=practice.id, target="zoom"))
    await db_session.commit()

    assert await lifecycle.transfer_one(practice.id) == 1
    [stored] = await _meet_rows(practice.id)
    assert (stored.status, stored.close_pending, stored.close_after) == (
        MeetMeetingStatus.TRANSFERRED.value,
        True,
        None,
    )
    assert await _transfers() == {}
    assert await _platform(practice.id) == ("zoom", False)
    await lifecycle.poll_cycle()  # the close, at once for a transfer
    assert fake.meetings[row.meet_meeting_id]["closed_at"] is not None


async def test_the_worker_moves_a_practice_back_to_meet_under_a_new_generation(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    zoom_calls: list[str],
    start,
) -> None:
    """A practice born on Zoom goes to meet: a row of meet waiting for its
    creation, its row of Zoom kept as it was (one per practice); and back
    to Zoom it finds that meeting -- no second one is made."""
    master, _ = await _person(client, db_session, 82736, role=UserRole.MASTER)
    practice = await _practice(db_session, master)
    zoom = await _zoom_row(db_session, practice)
    db_session.add(MeetingTransfer(practice_id=practice.id, target="meet"))
    await db_session.commit()

    await lifecycle.transfer_one(practice.id)
    [row] = await _meet_rows(practice.id)
    assert (row.generation, row.status) == (1, MeetMeetingStatus.PENDING_CREATION.value)
    assert (await _zoom_of(practice.id)).status == ZoomMeetingStatus.ACTIVE.value
    assert await _platform(practice.id) == ("meet", False)
    await lifecycle.create_one(row.id)

    async with get_session_factory()() as session:
        session.add(MeetingTransfer(practice_id=practice.id, target="zoom"))
        await session.commit()
    await lifecycle.transfer_one(practice.id)
    assert zoom_calls == []
    assert (await _zoom_of(practice.id)).id == zoom.id
    assert await _platform(practice.id) == ("zoom", False)

    async with get_session_factory()() as session:
        session.add(MeetingTransfer(practice_id=practice.id, target="meet"))
        await session.commit()
    await lifecycle.transfer_one(practice.id)
    rows = await _meet_rows(practice.id)
    assert [(r.generation, r.status) for r in rows] == [
        (1, MeetMeetingStatus.TRANSFERRED.value),
        (2, MeetMeetingStatus.PENDING_CREATION.value),
    ]
    assert await _platform(practice.id) == ("meet", False)


@pytest.mark.parametrize("why", ["started", "cancelled", "moved", "already_there"])
async def test_a_transfer_that_no_longer_applies_is_dropped(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    zoom_calls: list[str],
    start,
    why: str,
) -> None:
    master, _ = await _person(client, db_session, 82737, role=UserRole.MASTER)
    practice = await _practice(
        db_session,
        master,
        hours=-0.1 if why == "started" else 3,
        status=PracticeStatus.CANCELLED.value if why == "cancelled" else "scheduled",
    )
    status = (
        MeetMeetingStatus.MOVED.value
        if why == "moved"
        else MeetMeetingStatus.TRANSFERRED.value
        if why == "already_there"
        else MeetMeetingStatus.PENDING_CREATION.value
    )
    await _meet_row(db_session, practice, status=status)
    db_session.add(MeetingTransfer(practice_id=practice.id, target="zoom"))
    await db_session.commit()
    await lifecycle.transfer_one(practice.id)
    assert await _transfers() == {}
    assert zoom_calls == []
    [row] = await _meet_rows(practice.id)
    assert row.status == status


async def test_a_transfer_zoom_refuses_is_tried_to_the_cap_then_dropped(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    zoom_calls: list[str],
    start,
) -> None:
    """НЕХВАТКА: the practice stays on meet, the row counts its attempts
    and goes at the cap."""
    master, _ = await _person(client, db_session, 82738, role=UserRole.MASTER)
    practice = await _practice(db_session, master)
    await _meet_row(db_session, practice)
    db_session.add(MeetingTransfer(practice_id=practice.id, target="zoom"))
    await db_session.commit()
    zoom_down["on"] = True
    for attempt in range(1, settings.zoom_meeting_create_max_retries + 1):
        await lifecycle.transfer_one(practice.id)
        left = await _transfers()
        if attempt < settings.zoom_meeting_create_max_retries:
            assert practice.id in left
    assert await _transfers() == {}
    assert len(zoom_calls) == settings.zoom_meeting_create_max_retries
    assert await _platform(practice.id) == ("meet", False)


async def test_a_second_move_before_the_worker_writes_over_the_first(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    start,
) -> None:
    """ПОВТОР: meet -> zoom (queued), then zoom -> meet with the practice
    still on meet: nothing of the second to move, the first's row stays --
    and a third move to zoom writes the same target over it."""
    admin = await _admin(client, db_session)
    master, _ = await _person(client, db_session, 82739, role=UserRole.MASTER)
    practice = await _practice(db_session, master)
    await _meet_row(db_session, practice)
    body = {"start": "zoom", "scope": "new_and_scheduled"}
    assert (
        await client.put(PLATFORM, headers=admin["h"], json=body)
    ).status_code == 200
    first = (await _transfers())[practice.id]
    back = {"start": "meet", "scope": "new_and_scheduled"}
    assert (
        await client.put(PLATFORM, headers=admin["h"], json=back)
    ).status_code == 200
    assert (await _transfers())[practice.id] == first == "zoom"
    async with get_session_factory()() as session:
        n = (
            await session.execute(
                select(func.count())
                .select_from(MeetingTransfer)
                .where(MeetingTransfer.practice_id == practice.id)
            )
        ).scalar_one()
    assert n == 1


# ===========================================================================
# 4. Races
# ===========================================================================


async def test_race_a_publication_during_the_move_is_born_where_the_new_start_says(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    fake: FakeMeet,
    start,
) -> None:
    """The admin's move holds the settings row FOR UPDATE; a publication
    waits for it on its FOR SHARE, before its practice -- and is born on
    Zoom, the new start. Without the wait it would be born on meet and
    missed by the move."""
    admin = await _admin(client, db_session)
    master, _ = await _person(client, db_session, 82740, role=UserRole.MASTER)
    draft = await _practice(db_session, master, status=PracticeStatus.DRAFT.value)

    async def move(session: AsyncSession):
        user = await session.get(User, admin["user"].id)
        return await admin_platform.change_meeting_platform(
            "zoom", "new_and_scheduled", user, session
        )

    async def publish(session: AsyncSession):
        user = await session.get(User, master.id)
        return await update_practice(
            draft.id, user, UpdatePracticeRequest(status="scheduled"), session
        )

    result = await race(
        monkeypatch,
        holder=move,
        pause_in=(admin_platform, "read_instance_settings"),
        pause="after",
        rival=publish,
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed, result.rival.error
    assert await _meet_rows(draft.id) == []
    assert (await _zoom_of(draft.id)) is not None
    assert await _platform(draft.id) == ("zoom", False)


async def test_race_two_worker_copies_hand_one_row_to_zoom_once(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    fake: FakeMeet,
    zoom_calls: list[str],
    start,
) -> None:
    """Two processes' workers at one failed row: the first holds the row
    while it sets the mark; the second waits for the row, then finds the
    mark and leaves it -- one meeting of Zoom."""
    master, _ = await _person(client, db_session, 82741, role=UserRole.MASTER)
    practice = await _practice(db_session, master)
    await _meet_row(db_session, practice, status=MeetMeetingStatus.CREATE_FAILED.value)
    statuses = (MeetMeetingStatus.CREATE_FAILED.value,)

    result = await race(
        monkeypatch,
        holder=lambda s: handover.claim_handover(s, practice.id, statuses),
        pause_in=(handover, "_zoom_row"),
        rival=lambda s: handover.claim_handover(s, practice.id, statuses),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert isinstance(result.holder.result, handover.HandoverPlan)
    assert result.rival.result == "in_progress"
    plan = result.holder.result
    outcome = await handover.send_zoom_creation(plan)
    async with get_session_factory()() as session:
        done = await handover.record_handover(
            session,
            plan,
            outcome,
            from_statuses=statuses,
            to_status=MeetMeetingStatus.FELL_BACK.value,
        )
        await session.commit()
    assert done == "done" and len(zoom_calls) == 1
    # The second copy's own round now: the row is handed over, nothing to do.
    assert (
        await lifecycle._hand_to_zoom(
            (await _meet_rows(practice.id))[0].id, MeetMeetingStatus.FELL_BACK.value
        )
        == 1
    )
    assert len(zoom_calls) == 1
