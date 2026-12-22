# =============================================================================
# BE-407 -- the attendance of a session that went on in Zoom, and the texts
# of the move
# =============================================================================
#
# What is pinned here:
#   - meet/attendance_service.py decide_one for a practice whose meeting of
#     meet was made and which was handed to Zoom (moved): attended when the
#     threshold is reached on ONE platform by its own count -- meet's feed,
#     or Zoom's stored report -- the two times never added (owner at the
#     gate, В9: "the platforms are independent"); it waits for meet's
#     `closed` plus the settle window AND for Zoom's report; at the deadline
#     it decides by the one that has its data, by the fallback with
#     neither; guests of meet are no booking and break none;
#   - zoom/report_poller.py: such a practice's report is stored, no booking
#     decided by it, and past the deadline the poller leaves it to meet's
#     decider;
#   - the three notification types are routed and contracted, and the words
#     of the move are nowhere in velo's backend (owner, 22.12: the brands');
#     the frontend's half is frontend/src/locales/moveToZoomWords.test.ts.
#
# Twins:
#   ПОВТОР  -- one person on both platforms, under the threshold on each;
#   ПУСТОТА -- a source with no data at the deadline; nobody in Zoom;
#   НЕХВАТКА -- Zoom's report never ingested; meet's `closed` never seen.
#
# telegram_id band: 82800-82839.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

import pytest
import yaml
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import app as app_package
from app.core.config import settings
from app.core.database import get_session_factory
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.masters.models import MasterProfile
from app.modules.meet import attendance_service as decider
from app.modules.meet.models import MeetEvent, MeetMeeting, MeetMeetingStatus
from app.modules.practices.models import Practice, PracticeStatus, PracticeType
from app.modules.users.models import User, UserRole
from app.modules.zoom import report_poller
from app.modules.zoom.models import (
    ZoomAttendanceSegment,
    ZoomMeeting,
    ZoomMeetingStatus,
    ZoomRegistrant,
    ZoomRegistrantRole,
    ZoomRegistrantStatus,
)
from tests.helpers import full_cleanup_range, login_user

_TID_MIN = 82800
_TID_MAX = 82839

_ROOT = Path(__file__).resolve().parents[2]
# The backend's package, wherever it is installed (the image holds it, not
# the repository).
_APP = Path(app_package.__file__).resolve().parent


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await _clean(db_session)
    yield
    await _clean(db_session)


async def _clean(db_session: AsyncSession) -> None:
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()


@pytest.fixture
def real_zoom(monkeypatch: pytest.MonkeyPatch) -> None:
    """The decider reads a Zoom that gives reports (the suite's stub
    meetings are untracked: _zoom_used, as _finalize_practice_core)."""
    monkeypatch.setattr(settings, "_zoom_stub", False)


# ---------------------------------------------------------------------------
# The world: a 60-minute session that ended, moved to Zoom at its 30th minute
# ---------------------------------------------------------------------------


class World:
    def __init__(self) -> None:
        self.practice: Practice | None = None
        self.row: MeetMeeting | None = None
        self.zoom: ZoomMeeting | None = None
        self.people: dict[str, User] = {}
        self.registrants: dict[str, ZoomRegistrant] = {}
        self.bookings: dict[str, Booking] = {}


async def _person(client: AsyncClient, db_session: AsyncSession, tid: int) -> User:
    auth = await login_user(client, telegram_id=tid, first_name=f"P{tid}")
    return await db_session.get(User, UUID(auth["user"]["id"]))


async def _world(
    client: AsyncClient,
    db_session: AsyncSession,
    *,
    ended_ago: timedelta = timedelta(minutes=30),
    closed: bool = True,
    ingested: bool = True,
    names: tuple[str, ...] = ("a", "b", "c", "d"),
) -> World:
    world = World()
    master = await _person(client, db_session, 82800)
    master.role = UserRole.MASTER.value
    db_session.add(
        MasterProfile(
            user_id=master.id,
            data={"account": {"status": "verified"}, "profile": {"display_name": "M"}},
        )
    )
    await db_session.flush()
    start = datetime.now(UTC) - ended_ago - timedelta(minutes=60)
    practice = Practice(
        master_id=master.id,
        title="Two platforms",
        description="x",
        practice_type=PracticeType.LIVE.value,
        status=PracticeStatus.COMPLETED.value,
        scheduled_at=start,
        duration_minutes=60,
        timezone="UTC",
        max_participants=10,
        current_participants=len(names),
        is_free=True,
        price_cents=0,
        data={},
    )
    db_session.add(practice)
    await db_session.flush()
    world.practice = practice
    world.row = MeetMeeting(
        practice_id=practice.id,
        generation=1,
        meet_meeting_id=f"meet-{practice.id}",
        status=MeetMeetingStatus.MOVED.value,
        retry_count=1,
        patch_seq=0,
        patched_seq=0,
        close_pending=False,
        close_attempts=0,
        closed_at=(start + timedelta(minutes=32)) if closed else None,
        closed_by="consumer" if closed else None,
    )
    world.zoom = ZoomMeeting(
        practice_id=practice.id,
        zoom_meeting_id="7790000001",
        status=ZoomMeetingStatus.ACTIVE.value,
        report_ingested_at=datetime.now(UTC) if ingested else None,
    )
    db_session.add_all([world.row, world.zoom])
    await db_session.flush()
    for n, name in enumerate(names):
        user = await _person(client, db_session, 82801 + n)
        world.people[name] = user
        booking = Booking(
            practice_id=practice.id,
            user_id=user.id,
            status=BookingStatus.CONFIRMED.value,
        )
        db_session.add(booking)
        await db_session.flush()
        world.bookings[name] = booking
        registrant = ZoomRegistrant(
            zoom_meeting_id=world.zoom.id,
            user_id=user.id,
            booking_id=booking.id,
            role=ZoomRegistrantRole.STUDENT.value,
            zoom_registrant_id=f"zr-{name}",
            registration_email=f"{name}@example.com",
            join_url=f"https://zoom.us/w/1?tk=tk-{name}",
            status=ZoomRegistrantStatus.REGISTERED.value,
        )
        db_session.add(registrant)
        await db_session.flush()
        world.registrants[name] = registrant
    await db_session.commit()
    return world


async def _on_meet(
    db_session: AsyncSession, world: World, name: str, minutes: int, *, at: int = 0
) -> None:
    """`name` in the meeting of meet from minute `at` for `minutes`."""
    who = name if name.startswith("guest:") else str(world.people[name].id)
    start = world.practice.scheduled_at + timedelta(minutes=at)
    for kind, moment in (
        ("entered", start),
        ("left", start + timedelta(minutes=minutes)),
    ):
        db_session.add(
            MeetEvent(
                event_id=f"{world.practice.id}-{who}-{kind}-{at}",
                kind=kind,
                meeting_id=world.row.meet_meeting_id,
                room_id="r1",
                participant_id=who,
                at=moment,
            )
        )
    await db_session.commit()


async def _on_zoom(
    db_session: AsyncSession, world: World, name: str, minutes: int
) -> None:
    db_session.add(
        ZoomAttendanceSegment(
            zoom_meeting_id=world.zoom.id,
            matched_registrant_row_id=world.registrants[name].id,
            match_method="registrant_id",
            zoom_registrant_id_raw=f"zr-{name}",
            duration_seconds=minutes * 60,
            raw_row={"duration": minutes * 60},
            source="report",
        )
    )
    await db_session.commit()


async def _outcomes(world: World) -> dict[str, tuple[str, str | None, int | None]]:
    async with get_session_factory()() as session:
        rows = {
            b.id: b
            for b in (
                await session.execute(
                    select(Booking).where(Booking.practice_id == world.practice.id)
                )
            ).scalars()
        }
    return {
        name: (
            rows[b.id].status,
            rows[b.id].attendance_decided_via,
            rows[b.id].minutes_present,
        )
        for name, b in world.bookings.items()
    }


# ===========================================================================
# 1. Independent platforms
# ===========================================================================


@pytest.mark.usefixtures("real_zoom")
async def test_a_person_is_attended_by_one_platform_never_by_the_sum(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    """a: 25 on meet and 25 on Zoom -- 50 together, but 30 on neither: a
    no-show (В9: the times of two platforms are not added). b: 35 on meet.
    c: 35 on Zoom. d: nowhere. A guest of meet is in no booking."""
    world = await _world(client, db_session)
    await _on_meet(db_session, world, "a", 25)
    await _on_zoom(db_session, world, "a", 25)
    await _on_meet(db_session, world, "b", 35)
    await _on_zoom(db_session, world, "c", 35)
    await _on_meet(db_session, world, f"guest:{world.practice.id}", 50)

    assert await decider.decide_one(world.practice.id) == "platforms"
    assert await _outcomes(world) == {
        "a": (BookingStatus.NO_SHOW.value, "meet_feed", 25),
        "b": (BookingStatus.ATTENDED.value, "meet_feed", 35),
        "c": (BookingStatus.ATTENDED.value, "zoom_report", 35),
        "d": (BookingStatus.NO_SHOW.value, "meet_feed", 0),
    }
    async with get_session_factory()() as session:
        row = await session.get(MeetMeeting, world.row.id)
        assert row.attendance_decided_at is not None


@pytest.mark.usefixtures("real_zoom")
@pytest.mark.parametrize(
    ("closed", "ingested"),
    [(True, False), (False, True), (False, False)],
    ids=["no_report", "no_closed", "neither"],
)
async def test_before_the_deadline_it_waits_for_both(
    client: AsyncClient, db_session: AsyncSession, closed: bool, ingested: bool
) -> None:
    world = await _world(client, db_session, closed=closed, ingested=ingested)
    await _on_meet(db_session, world, "b", 35)
    assert await decider.decide_one(world.practice.id) is None
    assert {s for s, _, _ in (await _outcomes(world)).values()} == {
        BookingStatus.CONFIRMED.value
    }


@pytest.mark.usefixtures("real_zoom")
@pytest.mark.parametrize(
    ("closed", "ingested", "how"),
    [(True, False, "feed"), (False, True, "zoom"), (False, False, "fallback")],
)
async def test_at_the_deadline_it_decides_by_what_has_its_data(
    client: AsyncClient,
    db_session: AsyncSession,
    closed: bool,
    ingested: bool,
    how: str,
) -> None:
    """НЕХВАТКА: one source never came -- the other decides alone; neither
    -- the fallback (the legacy proxy)."""
    late = timedelta(minutes=settings.zoom_attendance_decision_deadline_minutes + 5)
    world = await _world(
        client,
        db_session,
        ended_ago=late,
        closed=closed,
        ingested=ingested,
        names=("b", "c"),
    )
    await _on_meet(db_session, world, "b", 35)
    await _on_zoom(db_session, world, "c", 35)
    assert await decider.decide_one(world.practice.id) == how
    got = await _outcomes(world)
    if how == "feed":
        assert got["b"][:2] == (BookingStatus.ATTENDED.value, "meet_feed")
        assert got["c"][:2] == (BookingStatus.NO_SHOW.value, "meet_feed")
    elif how == "zoom":
        assert got["b"][:2] == (BookingStatus.NO_SHOW.value, "zoom_report")
        assert got["c"][:2] == (BookingStatus.ATTENDED.value, "zoom_report")
    else:
        assert {via for _, via, _ in got.values()} == {"legacy_proxy"}


async def test_in_the_suites_stub_zoom_is_not_waited_for(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    """A stub meeting of Zoom gives no report: the decider reads meet's
    feed alone, as for a practice that never left meet."""
    world = await _world(client, db_session, ingested=False)
    await _on_meet(db_session, world, "b", 35)
    assert await decider.decide_one(world.practice.id) == "feed"
    assert (await _outcomes(world))["b"][0] == BookingStatus.ATTENDED.value


# ===========================================================================
# 2. Zoom's report of a moved session is stored, not decided
# ===========================================================================


async def test_the_report_of_a_moved_session_decides_no_booking(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    world = await _world(client, db_session, ingested=False, names=("b",))
    assert await report_poller._process_one(world.practice.id) is True
    async with get_session_factory()() as session:
        zoom = await session.get(ZoomMeeting, world.zoom.id)
        assert zoom.report_ingested_at is not None
    assert (await _outcomes(world))["b"][0] == BookingStatus.CONFIRMED.value


async def test_past_the_deadline_the_report_poller_leaves_a_moved_session(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    late = timedelta(minutes=settings.zoom_attendance_decision_deadline_minutes + 5)
    world = await _world(
        client, db_session, ended_ago=late, ingested=False, names=("b",)
    )
    assert await report_poller._process_one(world.practice.id) is False
    assert (await _outcomes(world))["b"][0] == BookingStatus.CONFIRMED.value


async def test_a_session_on_zoom_alone_is_still_decided_by_its_report(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    """Pair: without a meeting of meet made, the report poller decides as
    before (the stub's empty report: a registrant with a link and no
    segment is a no-show by Zoom)."""
    world = await _world(client, db_session, ingested=False, names=("b",))
    async with get_session_factory()() as session:
        row = await session.get(MeetMeeting, world.row.id)
        await session.delete(row)
        await session.commit()
    assert await report_poller._process_one(world.practice.id) is True
    assert (await _outcomes(world))["b"][:2] == (
        BookingStatus.NO_SHOW.value,
        "zoom_report",
    )


# ===========================================================================
# 3. The texts of the move
# ===========================================================================

_TYPES = (
    "practice.moved_to_zoom",
    "practice.moved_to_zoom_admins",
    "practice.zoom_busy_admins",
)


def test_the_three_types_are_routed_contracted_and_go_at_any_hour() -> None:
    profile = yaml.safe_load((_ROOT / "comms-profile/types.yaml").read_text())["types"]
    contract = yaml.safe_load((_ROOT / "contracts/comms-texts.yaml").read_text())[
        "types"
    ]
    for name in _TYPES:
        assert profile[name]["channels"] == ["in_app", "telegram", "email"], name
        assert profile[name]["recipient_schedule"] == "bypass", name
        assert contract[name]["words"] == "core", name
        assert contract[name]["variables"] == ["master_name", "practice_title"], name
    assert profile["practice.moved_to_zoom"]["category"] == "bookings"
    assert "category" not in profile["practice.moved_to_zoom_admins"]
    assert "category" not in profile["practice.zoom_busy_admins"]


@pytest.mark.parametrize(
    "words",
    [
        "Zoom занят другой",
        "Zoom зайнятий",
        "продолжится в Zoom",
        "продовжиться в Zoom",
        "перенесли в Zoom",
    ],
)
def test_the_words_of_the_move_are_not_in_velos_backend(words: str) -> None:
    """Owner, 22.12: a new text goes to the brands only -- none of the
    move's words is in velo's backend. The ru and uk words: the English of
    the brands' sheets is also the language of velo's comments and of its
    API's error messages, read by developers, not by a person on a screen.

    Searched from the package `app` itself, not from the repository's root:
    the backend's image holds the package and not the repository (the root
    of this file's parents[2] there is `/`, with no frontend in it). The
    frontend's half of this check is a test of the frontend's own --
    frontend/src/locales/moveToZoomWords.test.ts, the same five words over
    frontend/src. Pair: the package is there and has its modules, so an
    empty search cannot pass for a clean one; the brands' contract names
    the types (test above)."""
    files = [
        path
        for path in _APP.rglob("*")
        if path.is_file() and path.suffix in {".py", ".ts", ".vue", ".json"}
    ]
    found = [
        str(path.relative_to(_APP))
        for path in files
        if words in path.read_text(errors="ignore")
    ]
    assert found == []
    assert _APP.is_dir()
    assert (_APP / "main.py").is_file()
    assert sum(path.suffix == ".py" for path in files) > 100
