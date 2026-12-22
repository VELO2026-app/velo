# =============================================================================
# BE-407, BE-410 -- the psychologist moves his session to Zoom; a guest
# enters a meeting of meet
# =============================================================================
#
# What is pinned here (meet faked by contract MEET API v1 1.4,
# tests/meet_stub.py; Zoom by its stub):
#   - POST /practices/{id}/meeting/move-to-zoom (practices/meeting_handover.py
#     move_to_zoom): before and during the session; the answer is the
#     caller's entry on Zoom with meeting_fallback; the row of meet moved,
#     its meeting closed only after meet_move_close_delay_seconds; the row
#     of Zoom active with its registrants pending; the people and the
#     admins told once; the refusals -- 403, practice_over,
#     practice_cancelled, zoom_unavailable, move_in_progress, zoom_busy (by
#     Zoom's live list and by this instance's own running sessions, the
#     admins told), zoom_unreachable (the licence unchecked, Zoom's
#     creation refused) -- each leaving nothing moved and the mark free; a
#     session on Zoom already answers 200 and moves nothing;
#   - POST /guest/practices/{code}/meet/entry (meet/entry.py
#     enter_meet_as_guest): Zoom's circle of guests, as `participant`, the
#     typed name, one guest:<uuid4> per guest across reconnects, a foreign
#     id replaced; the refusals; /z/ of a practice on meet holding a
#     sleeping row of Zoom sends no guest there;
#   - races: a cancel against the move's record, both orders; two presses.
#
# Twins:
#   ПОВТОР  -- a second press after the move; two presses at once; a guest's
#              reconnect with his guest_id;
#   ПУСТОТА -- a session nobody booked (no student registrant, the admins
#              still told); an empty, blank or zero-width guest name;
#   НЕХВАТКА -- Zoom silent at the licence check or at the creation; a
#              guest_id of another form; a code naming nothing.
#
# telegram_id band: 82760-82799.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.masters.models import MasterProfile
from app.modules.meet import client as meet_client
from app.modules.meet import lifecycle_poller as lifecycle
from app.modules.meet import service as meet_service
from app.modules.meet.entry import GUEST_ID_PREFIX, guest_participant_id
from app.modules.meet.models import MeetMeeting, MeetMeetingStatus
from app.modules.meet.service import creation_key
from app.modules.practices import meeting_handover as handover
from app.modules.practices.models import (
    AudienceKind,
    Practice,
    PracticeStatus,
    PracticeType,
)
from app.modules.users.models import User, UserRole
from app.modules.zoom import zoom_client
from app.modules.zoom.models import (
    ZoomMeeting,
    ZoomMeetingStatus,
    ZoomRegistrant,
    ZoomRegistrantRole,
    ZoomRegistrantStatus,
)
from app.modules.zoom.service import delete_meeting_for_practice, encode_practice_code
from app.modules.zoom.zoom_client import ZoomAPIError
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.meet_stub import FakeMeet
from tests.school_race_harness import assert_no_deadlock, race

_TID_MIN = 82760
_TID_MAX = 82799

PRACTICES = "/api/v1/practices"
GUEST = "/api/v1/guest/practices"


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    yield
    zoom_client._stub_live_meetings = []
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
def zoom(monkeypatch: pytest.MonkeyPatch) -> dict:
    """The handover's two calls to Zoom, counted; `down` makes either fail."""
    state = {"created": 0, "listed": 0, "create_down": False, "list_down": False}
    real_create = handover.create_meeting
    real_list = handover.list_live_meetings

    async def create(**kwargs):
        state["created"] += 1
        if state["create_down"]:
            raise ZoomAPIError("down", status_code=503, body={})
        return await real_create(**kwargs)

    async def listed():
        state["listed"] += 1
        if state["list_down"]:
            raise ZoomAPIError("down")
        return await real_list()

    monkeypatch.setattr(handover, "create_meeting", create)
    monkeypatch.setattr(handover, "list_live_meetings", listed)
    return state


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
                    "profile": {"display_name": f"Мастер {tid}"},
                },
            )
        )
    await db_session.commit()
    return user, auth["session_token"]


async def _practice(
    db_session: AsyncSession,
    master: User,
    *,
    starts_in: timedelta = timedelta(hours=2),
    status: str = PracticeStatus.SCHEDULED.value,
    free: bool = True,
    audience: str = AudienceKind.PUBLIC.value,
) -> Practice:
    practice = Practice(
        master_id=master.id,
        title="Moved practice",
        description="x",
        practice_type=PracticeType.LIVE.value,
        status=status,
        scheduled_at=datetime.now(UTC) + starts_in,
        duration_minutes=60,
        timezone="UTC",
        max_participants=2,
        current_participants=0,
        is_free=free,
        price_cents=0 if free else 1000,
        audience_kind=audience,
        data={},
    )
    db_session.add(practice)
    await db_session.commit()
    return practice


async def _meet_row(
    db_session: AsyncSession,
    practice: Practice,
    fake: FakeMeet,
    *,
    status: str = MeetMeetingStatus.ACTIVE.value,
) -> MeetMeeting:
    meet_id = None
    if status == MeetMeetingStatus.ACTIVE.value:
        meet_id = fake._create(
            {
                "closes_at": meet_client.rfc3339(
                    practice.scheduled_at + timedelta(minutes=120)
                ),
                "max_participants": practice.max_participants,
                "creation_key": creation_key(practice.id, 1),
            }
        ).json()["id"]
    row = MeetMeeting(
        practice_id=practice.id,
        generation=1,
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


async def _book(db_session: AsyncSession, practice: Practice, user: User) -> None:
    db_session.add(
        Booking(
            practice_id=practice.id,
            user_id=user.id,
            status=BookingStatus.CONFIRMED.value,
        )
    )
    await db_session.commit()


async def _move(client: AsyncClient, practice_id: UUID, token: str):
    return await client.post(
        f"{PRACTICES}/{practice_id}/meeting/move-to-zoom", headers=auth_headers(token)
    )


async def _row(practice_id: UUID) -> MeetMeeting:
    async with get_session_factory()() as session:
        return (
            await session.execute(
                select(MeetMeeting).where(MeetMeeting.practice_id == practice_id)
            )
        ).scalar_one()


async def _zoom_of(practice_id: UUID) -> ZoomMeeting | None:
    async with get_session_factory()() as session:
        return (
            await session.execute(
                select(ZoomMeeting).where(ZoomMeeting.practice_id == practice_id)
            )
        ).scalar_one_or_none()


async def _notices(type_: str, practice_id: UUID) -> list[OutboxEvent]:
    async with get_session_factory()() as session:
        rows = (
            await session.execute(
                select(OutboxEvent).where(OutboxEvent.payload["type"].astext == type_)
            )
        ).scalars()
        return [
            r
            for r in rows
            if r.payload.get("action_data", {}).get("params", {}).get("practice_id")
            == str(practice_id)
        ]


# ===========================================================================
# 1. The move
# ===========================================================================


@pytest.mark.parametrize(
    "starts_in", [timedelta(hours=2), timedelta(minutes=-20)], ids=["before", "during"]
)
async def test_the_psychologist_moves_his_session_to_zoom(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    zoom: dict,
    starts_in: timedelta,
) -> None:
    master, token = await _person(client, db_session, 82760, master=True)
    student, student_token = await _person(client, db_session, 82761)
    practice = await _practice(db_session, master, starts_in=starts_in)
    await _book(db_session, practice, student)
    row = await _meet_row(db_session, practice, fake)

    before = datetime.now(UTC)
    resp = await _move(client, practice.id, token)
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"kind": "host", "platform": "zoom", "meeting_fallback": True}

    stored = await _row(practice.id)
    assert (stored.status, stored.close_pending, stored.zoom_handover_until) == (
        MeetMeetingStatus.MOVED.value,
        True,
        None,
    )
    delay = timedelta(seconds=settings.meet_move_close_delay_seconds)
    assert before + delay <= stored.close_after <= datetime.now(UTC) + delay
    meeting = await _zoom_of(practice.id)
    assert meeting.status == ZoomMeetingStatus.ACTIVE.value
    async with get_session_factory()() as session:
        regs = (
            await session.execute(
                select(ZoomRegistrant).where(
                    ZoomRegistrant.zoom_meeting_id == meeting.id
                )
            )
        ).scalars()
        assert sorted((r.role, r.status) for r in regs) == [
            (ZoomRegistrantRole.HOST.value, ZoomRegistrantStatus.PENDING.value),
            (ZoomRegistrantRole.STUDENT.value, ZoomRegistrantStatus.PENDING.value),
        ]
    [told] = await _notices("practice.moved_to_zoom", practice.id)
    assert told.payload["target_value"] == str(student.id)
    assert told.payload["action_data"]["practice_title"] == practice.title
    [admins] = await _notices("practice.moved_to_zoom_admins", practice.id)
    assert admins.payload["target_value"] == "admins"
    assert admins.payload["action_data"]["master_name"]

    # The client in the closing meeting asks the ladder: "it went on in Zoom".
    seen = await client.get(
        f"{PRACTICES}/{practice.id}/entry", headers=auth_headers(student_token)
    )
    assert (seen.json()["platform"], seen.json()["meeting_fallback"]) == ("zoom", True)

    # The close waits for close_after: a cycle now leaves the meeting open.
    await lifecycle.poll_cycle()
    assert fake.meetings[row.meet_meeting_id]["closed_at"] is None
    async with get_session_factory()() as session:
        due = await session.get(MeetMeeting, row.id)
        due.close_after = datetime.now(UTC) - timedelta(seconds=1)
        await session.commit()
    await lifecycle.poll_cycle()
    assert fake.meetings[row.meet_meeting_id]["closed_at"] is not None

    # ПОВТОР: a second press -- the same answer, no second meeting, no
    # second word to anybody.
    again = await _move(client, practice.id, token)
    assert again.status_code == 200 and again.json() == resp.json()
    assert zoom["created"] == 1
    assert len(await _notices("practice.moved_to_zoom", practice.id)) == 1


async def test_a_session_nobody_booked_and_not_yet_made_on_meet_moves_too(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    zoom: dict,
) -> None:
    """ПУСТОТА: no booking, the row still waiting for its creation -- moved,
    the host alone registered, nothing of meet to close; the admins told."""
    master, token = await _person(client, db_session, 82762, master=True)
    practice = await _practice(db_session, master)
    await _meet_row(
        db_session, practice, fake, status=MeetMeetingStatus.PENDING_CREATION.value
    )
    resp = await _move(client, practice.id, token)
    assert resp.status_code == 200, resp.text
    stored = await _row(practice.id)
    assert (stored.status, stored.close_pending, stored.meet_meeting_id) == (
        MeetMeetingStatus.MOVED.value,
        False,
        None,
    )
    assert await _notices("practice.moved_to_zoom", practice.id) == []
    assert len(await _notices("practice.moved_to_zoom_admins", practice.id)) == 1


async def test_a_session_on_zoom_already_moves_nothing(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    zoom: dict,
) -> None:
    master, token = await _person(client, db_session, 82763, master=True)
    practice = await _practice(db_session, master)
    db_session.add(
        ZoomMeeting(
            practice_id=practice.id,
            zoom_meeting_id="7710000001",
            status=ZoomMeetingStatus.ACTIVE.value,
        )
    )
    await db_session.commit()
    resp = await _move(client, practice.id, token)
    assert resp.status_code == 200
    assert (
        resp.json()["platform"] == "zoom" and resp.json()["meeting_fallback"] is False
    )
    assert zoom == {**zoom, "created": 0, "listed": 0}
    assert await _notices("practice.moved_to_zoom_admins", practice.id) == []


async def test_who_and_when_may_move(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    fake: FakeMeet,
    zoom: dict,
) -> None:
    master, token = await _person(client, db_session, 82764, master=True)
    _other, other_token = await _person(client, db_session, 82765, master=True)
    student, student_token = await _person(client, db_session, 82766)
    practice = await _practice(db_session, master)
    await _book(db_session, practice, student)
    await _meet_row(db_session, practice, fake)
    over = await _practice(db_session, master, starts_in=timedelta(minutes=-90))
    await _meet_row(db_session, over, fake)
    cancelled = await _practice(
        db_session, master, status=PracticeStatus.CANCELLED.value
    )
    await _meet_row(db_session, cancelled, fake)

    for who in (other_token, student_token):
        assert (await _move(client, practice.id, who)).status_code == 403
    ended = await _move(client, over.id, token)
    assert (ended.status_code, ended.json()["error"]) == (409, "practice_over")
    gone = await _move(client, cancelled.id, token)
    assert (gone.status_code, gone.json()["error"]) == (409, "practice_cancelled")
    nothing = await _move(client, uuid4(), token)
    assert nothing.status_code == 404
    monkeypatch.setattr(settings, "option_zoom", False)
    off = await _move(client, practice.id, token)
    assert (off.status_code, off.json()["error"]) == (409, "zoom_unavailable")
    assert zoom["created"] == 0
    assert (await _row(practice.id)).status == MeetMeetingStatus.ACTIVE.value


@pytest.mark.parametrize("how", ["zoom_list", "own_session"])
async def test_a_busy_zoom_refuses_the_move_and_tells_the_admins(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    zoom: dict,
    how: str,
) -> None:
    master, token = await _person(client, db_session, 82767, master=True)
    practice = await _practice(db_session, master)
    await _meet_row(db_session, practice, fake)
    if how == "zoom_list":
        zoom_client._stub_live_meetings = [{"id": 1, "topic": "GooDo session"}]
    else:
        running = await _practice(db_session, master, starts_in=timedelta(minutes=-10))
        db_session.add(
            ZoomMeeting(
                practice_id=running.id,
                zoom_meeting_id="7720000001",
                status=ZoomMeetingStatus.ACTIVE.value,
            )
        )
        await db_session.commit()

    resp = await _move(client, practice.id, token)
    assert (resp.status_code, resp.json()["error"]) == (409, "zoom_busy")
    stored = await _row(practice.id)
    assert (stored.status, stored.zoom_handover_until) == (
        MeetMeetingStatus.ACTIVE.value,
        None,
    )
    assert zoom["created"] == 0 and await _zoom_of(practice.id) is None
    [told] = await _notices("practice.zoom_busy_admins", practice.id)
    assert told.payload["target_value"] == "admins"
    # The same minute: the second refusal is the same fact -- the same
    # idempotency key, which comms takes once.
    await _move(client, practice.id, token)
    keys = {
        n.payload["idempotency_key"]
        for n in await _notices("practice.zoom_busy_admins", practice.id)
    }
    assert len(keys) == 1


@pytest.mark.parametrize("where", ["licence", "creation"])
async def test_zoom_silent_moves_nothing(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    zoom: dict,
    where: str,
) -> None:
    """НЕХВАТКА: 503 zoom_unreachable, the row as it was, the mark free --
    the next press may try again."""
    master, token = await _person(client, db_session, 82768, master=True)
    practice = await _practice(db_session, master)
    await _meet_row(db_session, practice, fake)
    zoom["list_down" if where == "licence" else "create_down"] = True
    resp = await _move(client, practice.id, token)
    assert (resp.status_code, resp.json()["error"]) == (503, "zoom_unreachable")
    stored = await _row(practice.id)
    assert (stored.status, stored.zoom_handover_until) == (
        MeetMeetingStatus.ACTIVE.value,
        None,
    )
    assert await _zoom_of(practice.id) is None
    zoom["list_down"] = zoom["create_down"] = False
    assert (await _move(client, practice.id, token)).status_code == 200


async def test_a_move_under_way_refuses_the_second_press(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    zoom: dict,
) -> None:
    master, token = await _person(client, db_session, 82769, master=True)
    practice = await _practice(db_session, master)
    row = await _meet_row(db_session, practice, fake)
    async with get_session_factory()() as session:
        held = await session.get(MeetMeeting, row.id)
        held.zoom_handover_until = datetime.now(UTC) + timedelta(minutes=1)
        await session.commit()
    resp = await _move(client, practice.id, token)
    assert (resp.status_code, resp.json()["error"]) == (409, "move_in_progress")
    assert zoom["listed"] == 0


# ===========================================================================
# 2. Races of the move
# ===========================================================================


async def _plan(practice_id: UUID) -> handover.HandoverPlan:
    async with get_session_factory()() as session:
        plan = await handover.claim_handover(
            session, practice_id, (MeetMeetingStatus.ACTIVE.value,)
        )
        await session.commit()
    return plan


async def _cancel(practice_id: UUID, session: AsyncSession) -> None:
    locked = await session.get(Practice, practice_id, with_for_update=True)
    locked.status = PracticeStatus.CANCELLED.value
    await meet_service.mark_meeting_cancelled(locked, session)
    await delete_meeting_for_practice(locked, session)


async def test_race_a_cancel_waits_for_the_moves_record_and_ends_both_meetings(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    fake: FakeMeet,
    zoom: dict,
) -> None:
    master, _ = await _person(client, db_session, 82770, master=True)
    practice = await _practice(db_session, master)
    await _meet_row(db_session, practice, fake)
    plan = await _plan(practice.id)
    outcome = await handover.send_zoom_creation(plan)

    result = await race(
        monkeypatch,
        holder=lambda s: handover.record_handover(
            s,
            plan,
            outcome,
            from_statuses=(MeetMeetingStatus.ACTIVE.value,),
            to_status=MeetMeetingStatus.MOVED.value,
            close_delay=timedelta(minutes=2),
        ),
        pause_in=(handover, "current_meeting"),
        pause="after",
        rival=lambda s: _cancel(practice.id, s),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.result == "done" and result.rival.committed
    stored = await _row(practice.id)
    # The cancel closes the moved meeting of meet at once, not after the delay.
    assert (stored.status, stored.close_pending, stored.close_after) == (
        MeetMeetingStatus.MOVED.value,
        True,
        None,
    )
    meeting = await _zoom_of(practice.id)
    assert (meeting.status, meeting.zoom_delete_pending) == (
        ZoomMeetingStatus.DELETED.value,
        True,
    )


async def test_race_a_move_recorded_after_a_cancel_queues_its_zoom_meeting_for_delete(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    fake: FakeMeet,
    zoom: dict,
) -> None:
    master, _ = await _person(client, db_session, 82771, master=True)
    practice = await _practice(db_session, master)
    await _meet_row(db_session, practice, fake)
    plan = await _plan(practice.id)
    outcome = await handover.send_zoom_creation(plan)

    result = await race(
        monkeypatch,
        holder=lambda s: _cancel(practice.id, s),
        pause_in=(meet_service, "mark_meeting_cancelled"),
        pause="after",
        rival=lambda s: handover.record_handover(
            s,
            plan,
            outcome,
            from_statuses=(MeetMeetingStatus.ACTIVE.value,),
            to_status=MeetMeetingStatus.MOVED.value,
        ),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.rival.result == "practice_cancelled"
    stored = await _row(practice.id)
    assert (stored.status, stored.close_pending, stored.zoom_handover_until) == (
        MeetMeetingStatus.ACTIVE.value,
        True,
        None,
    )
    meeting = await _zoom_of(practice.id)
    assert meeting.zoom_meeting_id == str(outcome["id"])
    assert (meeting.status, meeting.zoom_delete_pending) == (
        ZoomMeetingStatus.DELETED.value,
        True,
    )


async def test_race_two_presses_make_one_move(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    fake: FakeMeet,
    zoom: dict,
) -> None:
    master, _ = await _person(client, db_session, 82772, master=True)
    practice = await _practice(db_session, master)
    await _meet_row(db_session, practice, fake)
    statuses = (MeetMeetingStatus.ACTIVE.value,)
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


# ===========================================================================
# 3. A guest of meet (BE-410)
# ===========================================================================


async def _guest(client: AsyncClient, practice: Practice, **body):
    return await client.post(
        f"{GUEST}/{encode_practice_code(practice.id)}/meet/entry",
        json={"name": "Марина", **body},
    )


async def test_a_guest_enters_as_a_participant_and_stays_one_person(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
) -> None:
    master, _ = await _person(client, db_session, 82780, master=True)
    practice = await _practice(db_session, master)
    row = await _meet_row(db_session, practice, fake)

    first = await _guest(client, practice, name="  Марина \t Ким ")
    assert first.status_code == 200, first.text
    assert first.headers["cache-control"] == "no-store"
    guest_id = first.json()["guest_id"]
    assert guest_id.startswith(GUEST_ID_PREFIX)
    assert UUID(guest_id[len(GUEST_ID_PREFIX) :]).version == 4
    [(_, _, body)] = fake.calls_to(
        "POST", f"/v1/meetings/{row.meet_meeting_id}/entries"
    )
    assert body == {
        "participant_id": guest_id,
        "role": "participant",
        "display_name": "Марина Ким",
    }
    # ПОВТОР: the reconnect with its guest_id is the same person -- one place.
    again = await _guest(client, practice, guest_id=guest_id)
    assert again.json()["guest_id"] == guest_id
    assert fake.present[row.meet_meeting_id] == {guest_id}


@pytest.mark.parametrize(
    "foreign",
    [
        "",
        "guest:not-a-uuid",
        f"guest:{uuid4()}x",
        str(uuid4()),
        "guest:" + str(uuid4()).upper(),
    ],
)
async def test_a_guest_id_of_another_form_is_replaced(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    foreign: str,
) -> None:
    """НЕХВАТКА: a person's id, or anything not guest:<uuid4> as issued, is
    not the guest's to choose."""
    master, _ = await _person(client, db_session, 82781, master=True)
    practice = await _practice(db_session, master)
    await _meet_row(db_session, practice, fake)
    resp = await _guest(client, practice, guest_id=foreign)
    assert resp.status_code == 200, resp.text
    assert resp.json()["guest_id"] != foreign
    assert guest_participant_id(foreign) != foreign
    v1 = "guest:" + str(UUID(int=1, version=1))
    assert guest_participant_id(v1) != v1


@pytest.mark.parametrize("name", ["", "   ", "\u200b", "\t\n"])
async def test_a_guest_without_a_name_is_refused(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    name: str,
) -> None:
    master, _ = await _person(client, db_session, 82782, master=True)
    practice = await _practice(db_session, master)
    await _meet_row(db_session, practice, fake)
    resp = await _guest(client, practice, name=name)
    assert (resp.status_code, resp.json()["error"]) == (422, "guest_name_required")
    assert fake.calls_to("POST", "/v1/meetings/") == []


@pytest.mark.parametrize(
    "case",
    ["paid", "members", "pending", "cancelled", "completed", "on_zoom", "moved"],
)
async def test_a_practice_that_takes_no_guest_on_meet_refuses(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
    case: str,
) -> None:
    master, _ = await _person(client, db_session, 82783, master=True)
    practice = await _practice(
        db_session,
        master,
        free=case != "paid",
        audience=(
            AudienceKind.STUDENTS.value
            if case == "members"
            else AudienceKind.PUBLIC.value
        ),
        status={
            "cancelled": PracticeStatus.CANCELLED.value,
            "completed": PracticeStatus.COMPLETED.value,
        }.get(case, PracticeStatus.SCHEDULED.value),
    )
    if case == "on_zoom":
        db_session.add(
            ZoomMeeting(
                practice_id=practice.id,
                zoom_meeting_id="7730000001",
                status=ZoomMeetingStatus.ACTIVE.value,
            )
        )
        await db_session.commit()
    else:
        status = {
            "pending": MeetMeetingStatus.PENDING_CREATION.value,
            "moved": MeetMeetingStatus.MOVED.value,
        }.get(case, MeetMeetingStatus.ACTIVE.value)
        await _meet_row(db_session, practice, fake, status=status)
    resp = await _guest(client, practice)
    assert (resp.status_code, resp.json()["error"]) == (409, "guest_entry_unavailable")
    assert fake.calls_to("POST", "/v1/meetings/") == []


async def test_a_full_meeting_and_a_code_naming_nothing(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    fake: FakeMeet,
) -> None:
    master, _ = await _person(client, db_session, 82784, master=True)
    practice = await _practice(db_session, master)
    await _meet_row(db_session, practice, fake)
    assert (await _guest(client, practice)).status_code == 200
    assert (await _guest(client, practice)).status_code == 200
    full = await _guest(client, practice)
    assert (full.status_code, full.json()["error"]) == (409, "meet_full")
    nothing = await client.post(f"{GUEST}/zzzz/meet/entry", json={"name": "A"})
    assert nothing.status_code == 404
    monkeypatch.setattr(settings, "guest_enter_rate_limit", 1)
    source = {"X-Real-IP": "93.184.216.77"}
    code = encode_practice_code(practice.id)
    url = f"{GUEST}/{code}/meet/entry"
    from app.core.redis import get_redis

    await get_redis().delete("guest_enter_src:93.184.216.77")
    try:
        for _ in range(2):
            await client.post(url, json={"name": "A"}, headers=source)
        limited = await client.post(url, json={"name": "A"}, headers=source)
        assert limited.status_code == 429
    finally:
        await get_redis().delete("guest_enter_src:93.184.216.77")


async def test_the_public_page_sends_no_guest_into_a_sleeping_zoom_meeting(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeMeet,
) -> None:
    """A practice born on Zoom and moved to meet keeps its row of Zoom: its
    /z/ page offers the app alone and its guest page is unavailable -- by
    the platform, not by the row; one handed to Zoom gets Zoom's guests."""
    master, _ = await _person(client, db_session, 82785, master=True)
    practice = await _practice(db_session, master)
    db_session.add(
        ZoomMeeting(
            practice_id=practice.id,
            zoom_meeting_id="7740000001",
            status=ZoomMeetingStatus.ACTIVE.value,
        )
    )
    await db_session.commit()
    await _meet_row(db_session, practice, fake)
    code = encode_practice_code(practice.id)
    page = await client.get(f"/z/{code}")
    assert "Войдите через приложение." in page.text
    assert f"/z/{code}/guest" not in page.text
    guest = await client.get(f"/z/{code}/guest")
    assert "Гостевой вход сейчас недоступен." in guest.text

    async with get_session_factory()() as session:
        row = (
            await session.execute(
                select(MeetMeeting).where(MeetMeeting.practice_id == practice.id)
            )
        ).scalar_one()
        row.status = MeetMeetingStatus.TRANSFERRED.value
        await session.commit()
    page = await client.get(f"/z/{code}")
    assert f"/z/{code}/guest" in page.text
