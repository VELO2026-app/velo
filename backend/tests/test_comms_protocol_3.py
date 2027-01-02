# =============================================================================
# VELO Backend -- comms protocol 3.0.0: profile, emitter, cancel fan-out
# =============================================================================
#
# telegram_id band: 88000-88099 (master 88001, participants 88010-88012).
# Declared module-level below as _TID_MIN/_TID_MAX, once. Checked free
# before it was claimed: free_windows(space=(55000, 99999)) listed
# (88000, 88999), and no literal 88xxx occurs in tests/.
#
# What 3.0.0 changed, and what each section pins:
#   1. The emitter's envelope: the idempotency key is the caller's and
#      required, channels/priority are gone, correlation is optional and
#      travels only when given; both opaque strings are refused HERE
#      outside comms' 1..200 bound.
#   2. Reminder identities: keys name the scheduling ACT (a cancelled job
#      holds its key forever in comms), correlations name one axis each.
#   3. The practice cancel as a fan-out: one per-booking cancel for every
#      booking the cancellation cancels -- collected BEFORE the refund --
#      plus the master's.
#   4. The profile: schema v2, closed records, channels routed by type.
#
# Section 3 drives the real endpoints; sections 1-2 emit against
# synthetic ids that no band user owns, cleaned up by those ids.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

import pytest
import yaml
from httpx import AsyncClient
from sqlalchemy import delete, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.events.models import OutboxEvent
from app.core.events.notify import (
    ENVELOPE_STRING_MAX,
    emit_notification,
    emit_reminder_cancel,
)
from app.core.events.reminders import (
    BOOKED_ACT,
    BOOKING_REMINDER_TYPES,
    MASTER_REMINDER_TYPE,
    MASTER_REMINDER_TYPES,
    BookingRef,
    booking_correlation,
    cancel_practice_reminders,
    format_event_time,
    new_reschedule_act,
    practice_correlation,
    schedule_booking_reminders,
    schedule_master_practice_reminder,
)
from app.core.events.service import EVENT_REMINDER_CANCEL
from app.modules.ai import transcription
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.masters import bio_translation
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import Purchase, PurchaseStatus
from app.modules.practices.models import Practice
from app.modules.users.models import User, UserRole
from scripts.check_comms_texts import load_contract
from tests.helpers import (
    auth_headers,
    full_cleanup_range,
    instance_value,
    login_user,
    sent_data,
)

_TID_MIN = 88000
_TID_MAX = 88099

_TID_MASTER = 88001
_TID_P1 = 88010
_TID_P2 = 88011
_TID_P3 = 88012

PRACTICES_URL = "/api/v1/practices"

# Synthetic ids for the rows sections 1-2 emit directly.
# BE-324: uuids in form (8-4-4-4-12), as comms' events.schema.json wants a
# target_value; the second group had eight digits.
SYNTH_USER = "bbbbbbbb-8800-4000-8000-000000000001"
SYNTH_BOOKING = "bbbbbbbb-8800-4000-8000-000000000002"
SYNTH_BOOKING_2 = "bbbbbbbb-8800-4000-8000-000000000003"
SYNTH_BOOKING_3 = "bbbbbbbb-8800-4000-8000-000000000004"
SYNTH_PRACTICE = "bbbbbbbb-8800-4000-8000-000000000005"
_SYNTH_TARGETS = {SYNTH_USER}
_SYNTH_CORRELATIONS = {
    booking_correlation(SYNTH_BOOKING),
    booking_correlation(SYNTH_BOOKING_2),
    booking_correlation(SYNTH_BOOKING_3),
    practice_correlation(SYNTH_PRACTICE),
}

_PROFILE_CANDIDATES = (
    Path(__file__).resolve().parents[2] / "comms-profile",
    Path("/comms-profile"),
)


def _profile_dir() -> Path:
    for candidate in _PROFILE_CANDIDATES:
        if (candidate / "types.yaml").is_file():
            return candidate
    raise AssertionError(
        "comms-profile/types.yaml found in none of: "
        + ", ".join(str(c) for c in _PROFILE_CANDIDATES)
    )


# ===========================================================================
# Cleanup: band users and everything addressed to them, the master cancels
# of their practices (those carry no target), and the synthetic rows.
# ===========================================================================


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        ids = [
            str(uid) for uid in (
                await db_session.execute(
                    select(User.id).where(
                        User.telegram_id.between(_TID_MIN, _TID_MAX),
                    )
                )
            ).scalars().all()
        ]
        practice_ids = [
            str(pid) for pid in (
                await db_session.execute(
                    select(Practice.id).where(
                        Practice.master_id.in_([UUID(i) for i in ids]),
                    )
                )
            ).scalars().all()
        ] if ids else []
        target = OutboxEvent.payload["target_value"].astext
        corr = OutboxEvent.payload["correlation"].astext
        await db_session.execute(
            delete(OutboxEvent).where(
                or_(
                    target.in_(_SYNTH_TARGETS | set(ids)),
                    corr.in_(
                        _SYNTH_CORRELATIONS
                        | {practice_correlation(p) for p in practice_ids}
                    ),
                )
            )
        )
        # Committed HERE: full_cleanup_range opens with a defensive
        # rollback, which would silently discard this delete.
        await db_session.commit()
        await full_cleanup_range(
            db_session, _TID_MIN, _TID_MAX, delete_users=True,
        )
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


async def _synth_events(session: AsyncSession) -> list[OutboxEvent]:
    target = OutboxEvent.payload["target_value"].astext
    corr = OutboxEvent.payload["correlation"].astext
    result = await session.execute(
        select(OutboxEvent)
        .where(
            or_(target.in_(_SYNTH_TARGETS), corr.in_(_SYNTH_CORRELATIONS)),
        )
        .order_by(OutboxEvent.id)
    )
    return list(result.scalars().all())


async def _emit(session: AsyncSession, **overrides: object) -> OutboxEvent:
    kwargs: dict = {
        "idempotency_key": "p3-valid",
        "type": "booking.confirmed",
        "target_type": "user",
        "target_value": SYNTH_USER,
        "title": "T",
        "body": "B",
    }
    kwargs.update(overrides)
    return await emit_notification(session, **kwargs)


# ===========================================================================
# 1. The emitter's envelope
# ===========================================================================


@pytest.mark.asyncio
class TestEnvelopeStrings:
    @pytest.mark.notification_by_hand
    async def test_an_empty_key_is_refused_and_a_valid_one_is_queued(
        self, db_session: AsyncSession,
    ) -> None:
        """PUSTOTA, with its pair: the refusal is not "nothing works"."""
        with pytest.raises(ValueError, match="idempotency_key"):
            await _emit(db_session, idempotency_key="")
        await _emit(db_session)
        await db_session.commit()

        (event,) = await _synth_events(db_session)
        assert event.payload["idempotency_key"] == "p3-valid"

    @pytest.mark.notification_by_hand
    async def test_the_bound_is_comms_own_and_inclusive(
        self, db_session: AsyncSession,
    ) -> None:
        """200 characters pass, 201 are refused -- at the emit site."""
        at_bound = "k" * ENVELOPE_STRING_MAX
        await _emit(db_session, idempotency_key=at_bound)
        with pytest.raises(ValueError, match="idempotency_key"):
            await _emit(
                db_session, idempotency_key="k" * (ENVELOPE_STRING_MAX + 1),
            )
        await db_session.commit()

        (event,) = await _synth_events(db_session)
        assert event.payload["idempotency_key"] == at_bound
        assert ENVELOPE_STRING_MAX == 200

    async def test_a_missing_key_is_a_call_error(
        self, db_session: AsyncSession,
    ) -> None:
        """NEHVATKA: required and keyword-only, so there is no default."""
        with pytest.raises(TypeError, match="idempotency_key"):
            await emit_notification(  # type: ignore[call-arg]
                db_session,
                type="booking.confirmed",
                target_type="user",
                target_value=SYNTH_USER,
                title="T",
                body="B",
            )

    @pytest.mark.parametrize(
        ("name", "value"),
        [("priority", 2), ("channels", ["in_app", "telegram"])],
    )
    async def test_routing_fields_can_no_longer_be_sent(
        self, db_session: AsyncSession, name: str, value: object,
    ) -> None:
        """3.0.0 refuses them at intake; the seam refuses them first."""
        with pytest.raises(TypeError, match=name):
            await _emit(db_session, **{name: value})

    @pytest.mark.notification_by_hand
    async def test_correlation_travels_only_when_given(
        self, db_session: AsyncSession,
    ) -> None:
        """None -> absent (not null); given -> verbatim; empty -> refused."""
        with pytest.raises(ValueError, match="correlation"):
            await _emit(db_session, correlation="")
        await _emit(db_session, idempotency_key="p3-without")
        await _emit(
            db_session,
            idempotency_key="p3-with",
            correlation=booking_correlation(SYNTH_BOOKING),
        )
        await db_session.commit()

        without, with_ = await _synth_events(db_session)
        assert "correlation" not in without.payload
        assert with_.payload["correlation"] == (
            f"booking:{SYNTH_BOOKING}"
        )

    async def test_a_cancel_needs_a_type_and_a_correlation(
        self, db_session: AsyncSession,
    ) -> None:
        with pytest.raises(ValueError, match="at least one type"):
            await emit_reminder_cancel(
                db_session,
                types=[],
                correlation=booking_correlation(SYNTH_BOOKING),
            )
        with pytest.raises(ValueError, match="correlation"):
            await emit_reminder_cancel(
                db_session, types=BOOKING_REMINDER_TYPES, correlation="",
            )
        await emit_reminder_cancel(
            db_session,
            types=BOOKING_REMINDER_TYPES,
            correlation=booking_correlation(SYNTH_BOOKING),
        )
        await db_session.commit()

        (event,) = await _synth_events(db_session)
        assert event.event_type == EVENT_REMINDER_CANCEL
        assert set(sent_data(event)) == {"v", "types", "correlation"}


# ===========================================================================
# 2. Reminder identities
# ===========================================================================


async def _series_keys(
    session: AsyncSession, *, act: str, anchor: datetime,
) -> list[str]:
    await schedule_booking_reminders(
        session,
        booking_id=SYNTH_BOOKING,
        user_id=SYNTH_USER,
        practice_id=SYNTH_PRACTICE,
        practice_title="Yoga",
        master_name="Anna",
        scheduled_at=anchor,
        act=act,
        timezone="UTC",
        cancellation_deadline_hours=24,
    )
    await session.commit()
    events = await _synth_events(session)
    await session.execute(
        delete(OutboxEvent).where(
            OutboxEvent.id.in_([e.id for e in events]),
        )
    )
    await session.commit()
    return [e.payload["idempotency_key"] for e in events]


@pytest.mark.asyncio
class TestReminderIdentities:
    async def test_the_same_act_repeated_gives_the_same_keys(
        self, db_session: AsyncSession,
    ) -> None:
        """POVTOR: one fact twice is one set of keys (comms keeps one job)."""
        anchor = datetime.now(UTC) + timedelta(days=3)
        first = await _series_keys(db_session, act=BOOKED_ACT, anchor=anchor)
        again = await _series_keys(db_session, act=BOOKED_ACT, anchor=anchor)
        assert len(first) == 3
        assert first == again

    async def test_a_move_back_to_the_same_hour_is_a_new_set_of_keys(
        self, db_session: AsyncSession,
    ) -> None:
        """A -> B -> A: the reachable case that loses reminders silently.

        comms holds a key forever, whatever became of its job. With the
        anchor in the key and no act, the second A would repeat the bytes
        of the cancelled first A and be answered with that cancelled job.

        Nine keys until BE-348, three a generation; with A more than three
        days ahead a generation is four.
        """
        a = datetime.now(UTC) + timedelta(days=4)
        b = a + timedelta(days=2)
        booked = await _series_keys(db_session, act=BOOKED_ACT, anchor=a)
        moved = await _series_keys(
            db_session, act=new_reschedule_act(), anchor=b,
        )
        back = await _series_keys(
            db_session, act=new_reschedule_act(), anchor=a,
        )
        assert len(set(booked) | set(moved) | set(back)) == 12

    async def test_the_master_reminder_names_its_act(
        self, db_session: AsyncSession,
    ) -> None:
        act = new_reschedule_act()
        emitted = await schedule_master_practice_reminder(
            db_session,
            practice_id=SYNTH_PRACTICE,
            master_user_id=SYNTH_USER,
            practice_title="Yoga",
            scheduled_at=datetime.now(UTC) + timedelta(days=3),
            act=act,
            timezone="UTC",
        )
        await db_session.commit()

        assert emitted is True
        (event,) = await _synth_events(db_session)
        assert event.payload["idempotency_key"] == (
            f"master-reminder:{SYNTH_PRACTICE}:{act}"
        )
        assert event.payload["correlation"] == (
            practice_correlation(SYNTH_PRACTICE)
        )


def test_the_two_axes_never_share_a_correlation() -> None:
    """The prefixes exist for this: one uuid on both axes stays two."""
    assert booking_correlation(SYNTH_PRACTICE) != (
        practice_correlation(SYNTH_PRACTICE)
    )


@pytest.mark.asyncio
class TestPracticeFanOut:
    async def test_no_bookings_still_cancels_the_masters_reminder(
        self, db_session: AsyncSession,
    ) -> None:
        """PUSTOTA, with its pair: zero booking cancels AND the master's."""
        queued = await cancel_practice_reminders(
            db_session, practice_id=SYNTH_PRACTICE, bookings=[],
        )
        await db_session.commit()

        assert queued == 1
        (master,) = await _synth_events(db_session)
        assert master.payload["types"] == MASTER_REMINDER_TYPES
        assert master.payload["correlation"] == (
            practice_correlation(SYNTH_PRACTICE)
        )

    async def test_one_cancel_per_booking_on_its_own_axis(
        self, db_session: AsyncSession,
    ) -> None:
        refs = [
            BookingRef(booking_id=b, user_id=SYNTH_USER)
            for b in (SYNTH_BOOKING, SYNTH_BOOKING_2, SYNTH_BOOKING_3)
        ]
        queued = await cancel_practice_reminders(
            db_session, practice_id=SYNTH_PRACTICE, bookings=refs,
        )
        await db_session.commit()

        assert queued == 4
        *per_booking, master = await _synth_events(db_session)
        assert [e.payload["correlation"] for e in per_booking] == [
            booking_correlation(r.booking_id) for r in refs
        ]
        for event in per_booking:
            assert event.payload["types"] == BOOKING_REMINDER_TYPES
            assert event.payload["target_value"] == SYNTH_USER
        assert master.payload["types"] == MASTER_REMINDER_TYPES
        assert "target_type" not in master.payload


# ===========================================================================
# 3. The domain paths, through the real endpoints
# ===========================================================================


async def _make_verified_master(
    client: AsyncClient, db_session: AsyncSession,
) -> dict:
    auth = await login_user(client, telegram_id=_TID_MASTER, first_name="M")
    user_id = UUID(auth["user"]["id"])
    user = await db_session.get(User, user_id)
    user.role = UserRole.MASTER
    await db_session.flush()
    db_session.add(
        MasterProfile(
            user_id=user_id,
            data={"account": {"status": "verified"}, "profile": {
                "display_name": "Test Master",
                "bio": "m",
            }},
        )
    )
    await db_session.commit()
    return await login_user(client, telegram_id=_TID_MASTER, first_name="M")


async def _publish(
    client: AsyncClient, master: dict, scheduled_at: datetime,
) -> str:
    created = await client.post(
        PRACTICES_URL,
        json={
            "practice_type": "live",
            "direction": "meditation",
            "difficulty": "beginner",
            "title": "Протокол",
            "description": "Guided session",
            "scheduled_at": scheduled_at.isoformat(),
            "duration_minutes": 60,
            "timezone": "UTC",
            "max_participants": 20,
            "is_free": True,
            "price_cents": 0,
        },
        headers=auth_headers(master["session_token"]),
    )
    assert created.status_code == 201, created.text
    practice_id = created.json()["id"]
    published = await client.patch(
        f"{PRACTICES_URL}/{practice_id}",
        json={"status": "scheduled"},
        headers=auth_headers(master["session_token"]),
    )
    assert published.status_code == 200, published.text
    return practice_id


async def _seed_booking(
    db_session: AsyncSession, practice_id: str, user_id: str, status: str,
) -> str:
    """A booking with the purchase row the refund flow reads for it."""
    booking = Booking(
        practice_id=UUID(practice_id), user_id=UUID(user_id), status=status,
    )
    db_session.add(booking)
    await db_session.flush()
    db_session.add(
        Purchase(
            user_id=UUID(user_id),
            practice_id=UUID(practice_id),
            booking_id=booking.id,
            amount_cents=0,
            paid_cents=0,
            currency=settings.currency,
            platform_share_percent=await instance_value("platform_share_percent"),
            school_share_percent=0,
            status=PurchaseStatus.PENDING.value,
        )
    )
    await db_session.commit()
    return str(booking.id)


async def _cancels_of(session: AsyncSession, correlations: set[str]) -> list:
    """The REMINDER-series cancels under `correlations` -- the events whose
    types are reminder types only.

    Until BE-171 every reminder_cancel was a reminder's, and this took them
    all. BE-171 sends a second kind under the same correlations: the
    revocation of a stale STATE (booking.confirmed, practice.rescheduled,
    ...; core/events/reminders.py BOOKING_STATE_TYPES and the transition
    lists), held by tests/test_notification_states_be171.py. These tests
    are about the reminder fan-out, so they read that one, by its types --
    not by a count that the second kind would change."""
    reminder_types = set(BOOKING_REMINDER_TYPES) | set(MASTER_REMINDER_TYPES)
    result = await session.execute(
        select(OutboxEvent)
        .where(
            OutboxEvent.event_type == EVENT_REMINDER_CANCEL,
            OutboxEvent.payload["correlation"].astext.in_(correlations),
        )
        .order_by(OutboxEvent.id)
    )
    return [
        row.payload
        for row in result.scalars().all()
        if set(row.payload["types"]) <= reminder_types
    ]


async def _requests(
    session: AsyncSession, *, type_: str, practice_id: str,
) -> list[dict]:
    result = await session.execute(
        select(OutboxEvent)
        .where(
            OutboxEvent.payload["type"].astext == type_,
            OutboxEvent.payload["action_data"]["params"]["practice_id"].astext
            == practice_id,
        )
        .order_by(OutboxEvent.id)
    )
    return [row.payload for row in result.scalars().all()]


@pytest.mark.asyncio
class TestDomainFanOut:
    async def test_cancelling_a_practice_cancels_every_refunded_booking(
        self, client: AsyncClient, db_session: AsyncSession,
    ) -> None:
        """The refund runs first -- the list must not be read after it.

        Two live bookings and one cancelled earlier. The live two get a
        cancel each on their own "booking:<id>" axis; the earlier one got
        its cancel when it was cancelled and gets none now. A list read
        after the refund would hold no live booking at all, and every
        participant's reminders would outlive the practice.
        """
        master = await _make_verified_master(client, db_session)
        practice_id = await _publish(
            client, master, datetime.now(UTC) + timedelta(days=8),
        )
        users = [
            (await login_user(client, telegram_id=t))["user"]["id"]
            for t in (_TID_P1, _TID_P2, _TID_P3)
        ]
        live = [
            await _seed_booking(
                db_session, practice_id, users[0],
                BookingStatus.CONFIRMED.value,
            ),
            await _seed_booking(
                db_session, practice_id, users[1],
                BookingStatus.CONFIRMED.value,
            ),
        ]
        earlier = await _seed_booking(
            db_session, practice_id, users[2], BookingStatus.CANCELLED.value,
        )

        cancelled = await client.post(
            f"{PRACTICES_URL}/{practice_id}/cancel",
            json={},
            headers=auth_headers(master["session_token"]),
        )
        assert cancelled.status_code in (200, 204), cancelled.text

        per_booking = await _cancels_of(
            db_session, {booking_correlation(b) for b in live},
        )
        assert sorted(c["correlation"] for c in per_booking) == sorted(
            booking_correlation(b) for b in live
        )
        assert {c["target_value"] for c in per_booking} == set(users[:2])
        assert await _cancels_of(
            db_session, {booking_correlation(earlier)},
        ) == []
        master_cancels = await _cancels_of(
            db_session, {practice_correlation(practice_id)},
        )
        assert [c["types"] for c in master_cancels] == [MASTER_REMINDER_TYPES]

    async def test_a_practice_with_no_bookings_cancels_only_the_masters(
        self, client: AsyncClient, db_session: AsyncSession,
    ) -> None:
        """PUSTOTA through the endpoint: an empty fan-out is a success."""
        master = await _make_verified_master(client, db_session)
        practice_id = await _publish(
            client, master, datetime.now(UTC) + timedelta(days=8),
        )
        cancelled = await client.post(
            f"{PRACTICES_URL}/{practice_id}/cancel",
            json={},
            headers=auth_headers(master["session_token"]),
        )
        assert cancelled.status_code in (200, 204), cancelled.text

        booking_types = set(BOOKING_REMINDER_TYPES)
        all_cancels = (
            await db_session.execute(
                select(OutboxEvent).where(
                    OutboxEvent.event_type == EVENT_REMINDER_CANCEL,
                    OutboxEvent.payload["target_value"].astext.in_(
                        [master["user"]["id"]],
                    ),
                )
            )
        ).scalars().all()
        assert [
            e for e in all_cancels
            if booking_types & set(e.payload["types"])
        ] == []
        master_cancels = await _cancels_of(
            db_session, {practice_correlation(practice_id)},
        )
        assert len(master_cancels) == 1

    async def test_moving_there_and_back_keeps_every_key_new(
        self, client: AsyncClient, db_session: AsyncSession,
    ) -> None:
        """A -> B -> A through PATCH: three generations, no key reused.

        The master's reminder, the participant's series and the
        rescheduled message each carry the act of their own move -- with
        the anchor alone, the return to A would repeat the cancelled
        first generation and comms would answer with that dead job.
        """
        master = await _make_verified_master(client, db_session)
        a = (datetime.now(UTC) + timedelta(days=8)).replace(microsecond=0)
        b = a + timedelta(days=4)
        practice_id = await _publish(client, master, a)
        participant = (
            await login_user(client, telegram_id=_TID_P1)
        )["user"]["id"]
        await _seed_booking(
            db_session, practice_id, participant,
            BookingStatus.CONFIRMED.value,
        )

        for when in (b, a):
            moved = await client.patch(
                f"{PRACTICES_URL}/{practice_id}",
                json={"scheduled_at": when.isoformat()},
                headers=auth_headers(master["session_token"]),
            )
            assert moved.status_code == 200, moved.text

        master_reminders = await _requests(
            db_session, type_=MASTER_REMINDER_TYPE, practice_id=practice_id,
        )
        assert len(master_reminders) == 3
        assert len({r["idempotency_key"] for r in master_reminders}) == 3
        assert master_reminders[0]["action_data"]["scheduled_at"] == (
            master_reminders[2]["action_data"]["scheduled_at"]
        )

        series = await _requests(
            db_session, type_="booking.reminder_24h", practice_id=practice_id,
        )
        assert len(series) == 2
        assert len({r["idempotency_key"] for r in series}) == 2

        moves = await _requests(
            db_session, type_="practice.rescheduled", practice_id=practice_id,
        )
        assert len(moves) == 2
        assert len({r["idempotency_key"] for r in moves}) == 2

    async def test_a_repeated_move_to_the_same_time_emits_nothing(
        self, client: AsyncClient, db_session: AsyncSession,
    ) -> None:
        """The domain gate that makes a minted act safe (POVTOR)."""
        master = await _make_verified_master(client, db_session)
        a = (datetime.now(UTC) + timedelta(days=8)).replace(microsecond=0)
        b = a + timedelta(days=4)
        practice_id = await _publish(client, master, a)

        for _ in range(2):
            moved = await client.patch(
                f"{PRACTICES_URL}/{practice_id}",
                json={"scheduled_at": b.isoformat()},
                headers=auth_headers(master["session_token"]),
            )
            assert moved.status_code == 200, moved.text

        master_reminders = await _requests(
            db_session, type_=MASTER_REMINDER_TYPE, practice_id=practice_id,
        )
        # Publication + ONE move: the second PATCH changed nothing.
        assert len(master_reminders) == 2
        master_cancels = await _cancels_of(
            db_session, {practice_correlation(practice_id)},
        )
        assert len(master_cancels) == 1


# ===========================================================================
# 4. The profile (no database)
# ===========================================================================


class TestProfileV2:
    def _doc(self) -> dict:
        return yaml.safe_load((_profile_dir() / "types.yaml").read_text())

    def test_schema_version_and_a_non_empty_dictionary(self) -> None:
        doc = self._doc()
        # BE-325: the profile also carries comms' door's section `oauth`
        # (its rights and the roles' grants); the key set stays exact.
        assert set(doc) == {"version", "types", "oauth"}
        assert doc["version"] == 2
        # 75 since BE-348 (booking.reminder_3d / _3d_past_deadline,
        # practice.master_reminder_3d);
        # 72 since BE-407 (practice.meeting_moved / _meeting_moved_admins /
        # _service_busy_admins);
        # 69 since BE-394 (masters.translate_bio, the fourth llm type);
        # 68 since BE-398 (practice.edited_by_admin / _cancelled_by_admin /
        # _deleted_by_admin);
        # 65 since BE-368 (practice.one_on_one_assigned / _requested /
        # _declined / _expired);
        # 61 since BE-373 (practice.created_by_admin);
        # 60 since BE-346 (practice.price_set_by_admin);
        # 59 since BE-268 (account.email_changed, login.email_code);
        # 57 since BE-272 (account.telegram_linked);
        # 56 since BE-271 (account.exists / account.password_changed);
        # 54 since BE-184 (voice.transcribe, the third llm type);
        # 53 since BE-162 delivery 2 (support.ticket_assigned / _released);
        # 51 since BE-162 delivery 3 (prompt.rate_support);
        # 50 since BE-166 (support.translate_for_support / _for_user, the
        # profile's first llm types, and support.translation_unavailable);
        # 47 after BE-79 (1a) (school.member_blocked/_unblocked);
        # 45 after BE-104 (3) (master.suspended); 44 after BE-104
        # (master.application_submitted); 43 after BE-63
        # (master_practice_published/_edited/_deleted); 40 after BE-102
        # (practice_created_for_master); 39 after BE-59 B1 (member_demoted);
        # 38 after BE-59 A (master_verification_required,
        # master_offer_closed); 36 before.
        assert len(doc["types"]) == 75

    def test_every_record_is_closed(self) -> None:
        """An unknown key refuses comms startup; only x-... is tolerated.

        The allowed set is the fields THIS profile uses, not every field the
        comms loader knows: a new field is a conscious edit here, not a
        silent widening. Until BE-132 that set was {category, channels} and
        was right -- no record used anything else. BE-132 gave four types
        `recipient_schedule: bypass` (comms field since 3.3.0), which widened
        it; which four, and with which value, is TestRecipientSchedule's.
        BE-166 brought the first llm types, a record of another kind: comms
        refuses `category` and `recipient_schedule` on it and needs
        `llm_sets`; so the set is per kind -- a type for people as before,
        an llm type (channels: [llm]) its own. BE-184 widened the llm set
        by the three fields voice declares: retry_max_attempts, answer_keep
        and max_audio_bytes (comms deploy/contract/profile.schema.json, the
        type record). Which llm types, and their values, is
        test_the_llm_types_are_the_two_translations_and_voice's.
        BE-268 (comms v4.4) widened the set for people by three fields:
        `delivery` (first_with_address, part B), `lane` (the code letter,
        part A) and `address_target` (the letter to the old address, part
        G); which types carry them is test_velo_types_are_routed_and_msg_
        types_are_not's.
        """
        people = {
            "category", "channels", "recipient_schedule",
            "delivery", "lane", "address_target",
        }
        llm = {
            "channels",
            "llm_sets",
            "lane",
            "push_on",
            "expires_after",
            "retry_max_attempts",
            "answer_keep",
            "max_audio_bytes",
        }
        for key, record in self._doc()["types"].items():
            assert isinstance(record, dict), key
            allowed = llm if record.get("channels") == ["llm"] else people
            extra = {
                k for k in record
                if k not in allowed
                and not str(k).startswith("x-")
            }
            assert extra == set(), key

    def test_velo_types_are_routed_and_msg_types_are_not(self) -> None:
        """The DEFAULT_CHANNELS the emitter sent now live in the profile.

        NEHVATKA of the pair: a velo type without channels would fall to
        comms' default (in_app only) and lose telegram silently.

        BE-271 brought the first types that are not [in_app, telegram]: the
        account letters (account.*), email only -- the mailbox is the one
        the person proved, and an account signed up by email may have no
        Telegram. "Every velo type is [in_app, telegram]" was right until
        then; it now holds for every velo type but those, and they are
        held to [email] here.
        """
        types = self._doc()["types"]
        account = {k: v for k, v in types.items() if k.startswith("account.")}
        assert sorted(account) == [
            "account.email_changed",
            "account.exists",
            "account.password_changed",
            "account.telegram_linked",
        ]
        for key, record in account.items():
            if key == "account.email_changed":
                # BE-268: the letter to the previous address (comms part G).
                assert record == {"channels": ["email"], "address_target": True}
            else:
                assert record == {"channels": ["email"]}, key
        # BE-268: comms' own code letter (part A), declared by velo.
        assert types["login.email_code"] == {
            "channels": ["email"], "lane": "interactive",
            "recipient_schedule": "bypass",
        }
        velo = {
            k: v for k, v in types.items()
            if not k.startswith(("msg.", "account.", "login."))
            and v.get("channels") != ["llm"]
        }
        comms_own = {k: v for k, v in types.items() if k.startswith("msg.")}
        # 33 pre-BE-59, +2 A, +1 B1, +1 BE-102, +3 BE-63, +2 BE-104,
        # +2 BE-79 (1a), +1 BE-166 (support.translation_unavailable), +1
        # BE-162 delivery 3 (prompt.rate_support), +2 BE-162 delivery 2
        # (support.ticket_assigned / _released), +1 BE-346
        # (practice.price_set_by_admin), +1 BE-373
        # (practice.created_by_admin), +4 BE-368 (practice.one_on_one_*), +3
        # BE-398 (practice.edited_by_admin / _cancelled_by_admin /
        # _deleted_by_admin), +3 BE-407 (practice.meeting_moved /
        # _meeting_moved_admins / _service_busy_admins), +3 BE-348
        # (booking.reminder_3d / _3d_past_deadline,
        # practice.master_reminder_3d). The llm types are not
        # for people and have no telegram to lose:
        # test_the_llm_types_are_the_two_translations_and_voice.
        assert len(velo) == 63
        assert sorted(comms_own) == [
            "msg.participant_message",
            "msg.support_message",
            "msg.thread_closed",
        ]
        # BE-268 (comms v4.4, part B): the bell plus ONE outside channel,
        # the first with the person's address -- Telegram, else e-mail; the
        # money types put the letter first (owner ruling). Until BE-268
        # every one of them was [in_app, telegram], and the test said so.
        for key, record in velo.items():
            first = (
                ["in_app", "email", "telegram"] if key.startswith("wallet.")
                else ["in_app", "telegram", "email"]
            )
            assert record["channels"] == first, key
            assert record["delivery"] == "first_with_address", key
        for key, record in comms_own.items():
            assert "channels" not in record, key
            assert record["category"], key

    def test_the_llm_types_are_the_translations_and_voice(self) -> None:
        """BE-166: one llm type per direction, both in the interactive lane,
        read back at their outcome, given up after 15 minutes (owner
        ruling), routed to the key set the owner defines on the box -- and
        nothing a type for people carries.

        Until BE-184 the two translations were the only llm types, and this
        test said so (test_the_llm_types_are_the_two_translations); BE-184
        added voice.transcribe, pinned below against the backend's own
        numbers rather than as bare literals: each field is a rung of
        modules/ai/transcription.py's time ladder or its size ceiling, and
        the two sides drifting apart is the failure worth catching.

        Until BE-394 the test was test_the_llm_types_are_the_two_
        translations_and_voice: it was right that the support translations
        and voice were the only llm types, and every translation then had a
        person waiting -- hence one record for all of them, interactive and
        15 minutes. BE-394 added masters.translate_bio, a translation nobody
        waits for: its own record below (the bulk lane, a day's life; the
        gate's ruling, comms-profile/types.yaml says why), and the shared
        record now covers the two support translations by name."""
        types = self._doc()["types"]
        llm = {k: v for k, v in types.items() if v.get("channels") == ["llm"]}
        assert sorted(llm) == [
            bio_translation.TRANSLATE_TYPE,
            "support.translate_for_support",
            "support.translate_for_user",
            transcription.VOICE_TYPE,
        ]
        # Read back at its outcome like the support translations; alone in
        # the bulk lane (no type for people there -- comms' lanes_mixing_llm
        # stays silent).
        bio = llm.pop(bio_translation.TRANSLATE_TYPE)
        assert bio == {
            "channels": ["llm"],
            "llm_sets": ["llm.text"],
            "lane": "bulk",
            "push_on": "outcome",
            "expires_after": "24h",
        }
        assert [
            key for key, record in types.items()
            if record.get("lane") == "bulk"
        ] == [bio_translation.TRANSLATE_TYPE]
        # No push_on in it: the backend reads its own job, and the listener
        # claims no llm-voice: key -- a push would be acknowledged unread.
        voice = llm.pop(transcription.VOICE_TYPE)
        assert voice == {
            "channels": ["llm"],
            "llm_sets": ["llm.audio"],
            "lane": "interactive",
            "expires_after": f"{transcription.JOB_EXPIRES_SECONDS}s",
            "retry_max_attempts": 1,
            "answer_keep": "10m",
            "max_audio_bytes": transcription.MAX_AUDIO_BYTES,
        }
        for key, record in llm.items():
            assert record == {
                "channels": ["llm"],
                "llm_sets": ["llm.text"],
                "lane": "interactive",
                "push_on": "outcome",
                "expires_after": "15m",
            }, key
        assert types["support.translation_unavailable"] == {
            "category": "msg_participants",
            "channels": ["in_app", "telegram", "email"],
            "delivery": "first_with_address",
        }

    def test_the_header_states_the_closed_record(self) -> None:
        text = (_profile_dir() / "types.yaml").read_text()
        assert (
            "The type record is closed: an unknown key refuses comms "
            "startup; only `x-...` keys are tolerated."
        ) in text
        assert "Unknown spec keys are tolerated" not in text


# ===========================================================================
# 5. BE-132: who goes past the person's schedule, and what the booking
#    reminders say (no database except the last test)
# ===========================================================================

# Owner ruling 2026-10-11: the four types whose job expires (expiry_at)
# before a held delivery would come out. comms-profile/types.yaml header.
BYPASS_TYPES = {
    "login.email_code",
    "booking.reminder_1h",
    "booking.reminder_10m",
    "practice.master_reminder_1h",
    "waitlist.spot_available",
    "support.message_received",
    "support.ticket_assigned",
    "support.ticket_released",
    "practice.cancelled",
    "practice.rescheduled",
    "practice.cancelled_by_curator",
    "practice.cancelled_by_admin",
    "practice.meeting_moved",
    "practice.meeting_moved_admins",
    "practice.service_busy_admins",
}


class _RefusingDuplicatesLoader(yaml.SafeLoader):
    """yaml.safe_load keeps the LAST of two equal keys without a word; the
    comms loader refuses the profile instead (app/profile/loader.py,
    _DuplicateKeyLoader) and comms does not start. This one refuses too,
    so a duplicated record is caught here and not on the box."""

    def construct_mapping(self, node, deep=False):
        seen: set = set()
        for key_node, _ in node.value:
            key = self.construct_object(key_node, deep=deep)
            assert key not in seen, f"key declared twice: {key!r}"
            seen.add(key)
        return super().construct_mapping(node, deep=deep)


def _strict(path: Path) -> dict:
    return yaml.load(path.read_text(), Loader=_RefusingDuplicatesLoader)


class TestRecipientSchedule:
    def test_no_key_is_declared_twice(self) -> None:
        """POVTOR: one file per check -- the dictionary (and, since BE-268,
        no sheets of its own: the templates are the brands' packages, checked
        by .github/workflows/comms-texts.yml)."""
        _strict(_profile_dir() / "types.yaml")

    def test_exactly_the_bypass_types_bypass_the_schedule(self) -> None:
        """The set of types that go at any hour, written out whole.

        Until BE-172 it was four -- the three reminders and the waitlist
        spot, each a job whose expiry would run out while it waited for the
        person's schedule (BE-132) -- and the test said four, rightly.
        BE-172 added a fifth for another reason, by owner ruling: the admin
        signal support.message_received, addressed to group:admins only,
        reaches the admins at any hour -- and the test said five, rightly.
        BE-162 delivery 2 added the two handover signals for that same
        reason (a ticket handed to an admin, a ticket back in the pool):
        seven, still admins-only beyond the four reminder-like types -- and
        the test said seven, rightly. BE-171 (owner ruling 2026-10-22)
        added three for a third reason: a practice's cancellation and move
        reach the person at any hour, so nobody comes to a cancelled one.
        Ten -- and the test said ten, rightly. BE-268 added the eleventh,
        login.email_code: a code that lives ten minutes cannot wait for the
        person's allowed hours (comms deploy/contract/profile.schema.json,
        recipient_schedule). Eleven -- and the test said eleven, rightly.
        BE-398 added the twelfth, practice.cancelled_by_admin, for BE-171's
        reason: the master must not come to a practice an admin cancelled,
        as to one the curator cancelled -- and the test said twelve,
        rightly. BE-407 added three, for both reasons at once: a session
        moved to another service while it runs -- practice.meeting_moved to its
        people (BE-171's), practice.meeting_moved_admins and
        practice.service_busy_admins to the admins (support.message_received's).
        Fifteen.
        """
        types = _strict(_profile_dir() / "types.yaml")["types"]
        declaring = {k for k, v in types.items() if "recipient_schedule" in v}
        assert declaring == BYPASS_TYPES
        # The value is bypass, written exactly -- comms refuses any other
        # spelling at startup, and `respect` is its default, never written.
        for key in BYPASS_TYPES:
            assert types[key]["recipient_schedule"] == "bypass", key
        # Pair: everyone else declares nothing, and is there.
        others = set(types) - BYPASS_TYPES
        assert len(BYPASS_TYPES) == 15
        assert len(others) == len(types) - 15 > 0
        for key in others:
            assert "recipient_schedule" not in types[key], key

    def test_every_booking_reminder_sends_its_start_time(self) -> None:
        """A reminder that comes after the practice moved says WHICH time it
        is about: _10m did not (BE-132 audit), _24h and _1h already did.
        Until BE-268 this read the profile's own sheets (ru, en) for
        {scheduled_at}; the sheets are the brands' now (comms v4.4, part D),
        so the velo side of the promise is held here -- every reminder's
        texts contract lists scheduled_at -- and the templates' side by the
        brands' check against that contract (check_comms_texts.py, CI).
        The test of the reminders' button label went with the sheets: the
        label is the brands' wording, their package's to keep."""
        contract = load_contract()
        for key in BOOKING_REMINDER_TYPES:
            assert "scheduled_at" in contract[key]["variables"], key


@pytest.mark.asyncio
async def test_every_variable_a_reminders_contract_lists_is_sent(
    db_session: AsyncSession,
) -> None:
    """comms fills a sheet from the job's action_data (comms
    app/engine/formatters.py build_variables) -- so {scheduled_at} reaches
    the _10m sheet only if velo sends it, as a finished string. One series,
    in the reader's zone: each reminder carries the same time, the one
    format_event_time gives, and exactly the variables its texts contract
    lists (BE-268: the contract, not the profile's sheets, which left for
    the brands' packages); its action is open_practice.

    One series was every type until BE-348: the two of three days before
    exclude each other by the deadline, so it takes two series, one under a
    deadline still to come and one under a deadline already over."""
    # Next year's, whenever the suite runs: still to come (BE-447).
    anchor = datetime(datetime.now(UTC).year + 1, 3, 7, 18, 30, tzinfo=UTC)
    for booking_id, deadline in ((SYNTH_BOOKING, 24), (SYNTH_BOOKING_2, 72)):
        await schedule_booking_reminders(
            db_session,
            booking_id=booking_id,
            user_id=SYNTH_USER,
            practice_id=SYNTH_PRACTICE,
            practice_title="Yoga",
            master_name="Anna",
            scheduled_at=anchor,
            act=BOOKED_ACT,
            timezone="Europe/Berlin",
            cancellation_deadline_hours=deadline,
        )
    await db_session.commit()
    events = await _synth_events(db_session)
    sent = {e.payload["type"]: e.payload["action_data"] for e in events}
    await db_session.execute(
        delete(OutboxEvent).where(OutboxEvent.id.in_([e.id for e in events]))
    )
    await db_session.commit()

    assert set(sent) == set(BOOKING_REMINDER_TYPES)
    expected = format_event_time(anchor, "Europe/Berlin")
    assert isinstance(expected, str) and expected
    for key, data in sent.items():
        assert data["scheduled_at"] == expected, key
        assert data["action"] == "open_practice", key
        variables = set(data) - {"action", "params"}
        assert variables == set(load_contract()[key]["variables"]), key

