# =============================================================================
# VELO Backend -- Tests: the admin sets the price of a practice (BE-346)
# =============================================================================
#
# - the one price rule (practices/service.py resolve_price_change) through
#   BOTH writers of a practice's price: the admin's PATCH
#   /admin/practices/{id}/price and the master's PATCH /practices/{id}
#   (update_practice) -- CQ-05, the pricing invariant, BE-182;
# - the admin's route: its form (strict, extra forbidden, bounded), its
#   statuses, its audit from -> to, the stored pair resent;
# - the master's notification practice.price_set_by_admin: its contract
#   variables, its revocation of an undelivered earlier one, none when the
#   admin is the practice's master, revoked by a cancellation;
# - the race with a booking, both orders, both roads a booking is born on
#   (create_booking, confirm_waitlist), on the harness that puts both
#   transactions in flight at once (tests/school_race_harness.py).
#
# Doubles on the three axes: REPEAT (the stored pair resent, the same
# request twice, two changes, two active bookings), EMPTINESS (no body, a
# null, no booking, no practice), SHORTAGE (one key of two, a deleted
# practice, only finished bookings, a waitlist entry and no booking).
# =============================================================================
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
import yaml
from httpx import AsyncClient
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditLog
from app.core.config import settings
from app.core.events.models import OutboxEvent
from app.core.events.reminders import (
    CANCELLATION_REVOKES,
    PRACTICE_STATE_TYPES,
    PRICE_SET_REVOKES,
    format_event_time,
    practice_correlation,
)
from app.modules.admin.practices.service import PRICE_SET_TYPE, set_practice_price
from app.modules.bookings import service as bookings_service
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.service import create_booking
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import Purchase
from app.modules.practices import service as practices_service
from app.modules.practices.models import Practice, PracticeStatus, PracticeType
from app.modules.practices.service import PAYMENTS_UNAVAILABLE
from app.modules.users.models import User, UserRole
from app.modules.waitlist import service as waitlist_service
from app.modules.waitlist.models import Waitlist, WaitlistStatus
from app.modules.waitlist.service import confirm_waitlist
from scripts.check_comms_texts import load_contract
from tests.helpers import auth_headers, fresh_execute, full_cleanup_range, login_user
from tests.school_race_harness import race

BAND_MIN, BAND_MAX = 79940, 79979
_ADMIN = BAND_MIN
_MASTER = BAND_MIN + 1
_OTHER = BAND_MIN + 2
_STUDENT = BAND_MIN + 10  # students: BAND_MIN + 10 .. BAND_MIN + 19

PRACTICES_URL = "/api/v1/practices"
PRICE_URL = "/api/v1/admin/practices/{practice_id}/price"
_PROFILE = Path(__file__).resolve().parents[2] / "comms-profile"

_BALANCE = 100_000
_ACTIVE = (BookingStatus.PENDING.value, BookingStatus.CONFIRMED.value)
_FINISHED = (
    BookingStatus.CANCELLED.value,
    BookingStatus.ATTENDED.value,
    BookingStatus.NO_SHOW.value,
)


@pytest.fixture(autouse=True)
async def _band(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()
    yield
    await db_session.rollback()
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()


# -- people -------------------------------------------------------------------


async def _admin(client: AsyncClient, db: AsyncSession) -> tuple[UUID, dict]:
    await login_user(client, telegram_id=_ADMIN, first_name="Admin")
    await db.execute(
        update(User).where(User.telegram_id == _ADMIN).values(
            role=UserRole.ADMIN.value,
        )
    )
    await db.commit()
    auth = await login_user(client, telegram_id=_ADMIN, first_name="Admin")
    return UUID(auth["user"]["id"]), auth_headers(auth["session_token"])


async def _master(client: AsyncClient, db: AsyncSession) -> tuple[UUID, dict]:
    """A verified master in master mode -- the one who owns the practices."""
    auth = await login_user(client, telegram_id=_MASTER, first_name="Master")
    user = await db.get(User, UUID(auth["user"]["id"]))
    user.role = UserRole.MASTER.value
    db.add(
        MasterProfile(
            user_id=user.id,
            data={"account": {"status": "verified"}, "profile": {
                "display_name": "Test Master",
                "bio": "m",
            }},
        )
    )
    await db.commit()
    auth = await login_user(client, telegram_id=_MASTER, first_name="Master")
    return UUID(auth["user"]["id"]), auth_headers(auth["session_token"])


async def _student(client: AsyncClient, db: AsyncSession, n: int = 0) -> UUID:
    auth = await login_user(client, telegram_id=_STUDENT + n, first_name="S")
    user_id = UUID(auth["user"]["id"])
    await db.execute(
        update(User).where(User.id == user_id).values(balance_cents=_BALANCE)
    )
    await db.commit()
    return user_id


# -- practices, bookings ---------------------------------------------------------


async def _practice(
    db: AsyncSession,
    master_id: UUID,
    *,
    is_free: bool = False,
    price_cents: int = 1000,
    status: str = PracticeStatus.SCHEDULED.value,
    parent_practice_id: UUID | None = None,
) -> UUID:
    practice = Practice(
        master_id=master_id,
        title="Price practice",
        description="x",
        practice_type=PracticeType.LIVE.value,
        status=status,
        scheduled_at=datetime.now(UTC) + timedelta(days=3),
        duration_minutes=60,
        timezone="Europe/Moscow",
        max_participants=10,
        current_participants=0,
        is_free=is_free,
        price_cents=price_cents,
        parent_practice_id=parent_practice_id,
        data={"taxonomy": {"direction": "meditation", "difficulty": "beginner"}},
    )
    db.add(practice)
    await db.commit()
    return practice.id


async def _booking(
    db: AsyncSession, practice_id: UUID, user_id: UUID, status: str,
) -> None:
    db.add(Booking(practice_id=practice_id, user_id=user_id, status=status))
    await db.commit()


async def _stored(practice_id: UUID) -> tuple[bool, int]:
    row = (
        await fresh_execute(
            select(Practice.is_free, Practice.price_cents).where(
                Practice.id == practice_id,
            )
        )
    ).one()
    return row.is_free, row.price_cents


async def _audits(practice_id: UUID) -> list[AuditLog]:
    return list(
        (
            await fresh_execute(
                select(AuditLog)
                .where(
                    AuditLog.event == "practice_price_set",
                    AuditLog.target_id == practice_id,
                )
                .order_by(AuditLog.created_at)
            )
        ).scalars()
    )


async def _outbox(practice_id: UUID) -> list[OutboxEvent]:
    """Every outbox row under the practice's correlation, in id order."""
    return list(
        (
            await fresh_execute(
                select(OutboxEvent)
                .where(
                    OutboxEvent.payload["correlation"].astext
                    == practice_correlation(str(practice_id))
                )
                .order_by(OutboxEvent.id)
            )
        ).scalars()
    )


def _notices(rows: list[OutboxEvent]) -> list[OutboxEvent]:
    return [
        r for r in rows
        if r.event_type != "reminder_cancel" and r.payload["type"] == PRICE_SET_TYPE
    ]


def _price_revokes(rows: list[OutboxEvent]) -> list[OutboxEvent]:
    return [
        r for r in rows
        if r.event_type == "reminder_cancel" and r.payload["types"] == PRICE_SET_REVOKES
    ]


def _paid(price_cents: int) -> dict:
    return {"is_free": False, "price_cents": price_cents}


async def _set(
    client: AsyncClient, headers: dict, practice_id: UUID | str, body: dict,
):
    return await client.patch(
        PRICE_URL.format(practice_id=practice_id), json=body, headers=headers,
    )


# =============================================================================
# 1. The type, in the three places it lives
# =============================================================================


def test_the_type_is_declared_contracted_and_revoked() -> None:
    """Declared for people with the channels of the curator's acts, in the
    contract with the title and the time only (no amounts), revoked by a
    newer price and by a cancellation."""
    profile = yaml.safe_load((_PROFILE / "types.yaml").read_text())["types"]
    assert profile[PRICE_SET_TYPE] == {
        "channels": ["in_app", "telegram", "email"],
        "delivery": "first_with_address",
    }
    assert profile[PRICE_SET_TYPE] == profile["school.master_practice_edited"]
    assert load_contract()[PRICE_SET_TYPE] == {
        "words": "core",
        "variables": ["practice_title", "scheduled_at"],
        "from_comms": {"email": ["open_link", "button_text"]},
    }
    assert PRICE_SET_REVOKES == [PRICE_SET_TYPE] == ["practice.price_set_by_admin"]
    assert PRICE_SET_TYPE in CANCELLATION_REVOKES
    assert PRICE_SET_TYPE in PRACTICE_STATE_TYPES


# =============================================================================
# 2. The admin's route: who, which practice, which body
# =============================================================================


async def test_no_login_is_401(client: AsyncClient, db_session: AsyncSession) -> None:
    master_id, _ = await _master(client, db_session)
    practice_id = await _practice(db_session, master_id)
    resp = await _set(client, {}, practice_id, {"is_free": True, "price_cents": 0})
    assert resp.status_code == 401
    assert await _stored(practice_id) == (False, 1000)


async def test_not_an_admin_is_403(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """The practice's own master and a plain user alike: the route is the
    admin's (the master changes his price by his own edit)."""
    master_id, master = await _master(client, db_session)
    practice_id = await _practice(db_session, master_id)
    other = await login_user(client, telegram_id=_OTHER, first_name="Other")
    for headers in (master, auth_headers(other["session_token"])):
        resp = await _set(client, headers, practice_id, _paid(2))
        assert resp.status_code == 403, resp.text
    assert await _stored(practice_id) == (False, 1000)
    assert await _audits(practice_id) == []


async def test_no_such_practice_is_404_and_a_bad_id_422(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    _, admin = await _admin(client, db_session)
    body = {"is_free": True, "price_cents": 0}
    assert (await _set(client, admin, uuid4(), body)).status_code == 404
    assert (await _set(client, admin, "not-a-uuid", body)).status_code == 422


async def test_a_deleted_practice_is_404_and_untouched(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    master_id, _ = await _master(client, db_session)
    _, admin = await _admin(client, db_session)
    practice_id = await _practice(
        db_session, master_id, status=PracticeStatus.DELETED.value,
    )
    resp = await _set(client, admin, practice_id, _paid(2000))
    assert resp.status_code == 404
    assert await _stored(practice_id) == (False, 1000)
    assert await _audits(practice_id) == []
    assert _notices(await _outbox(practice_id)) == []


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"is_free": False},
        {"price_cents": 1000},
        {"is_free": None, "price_cents": 1000},
        {"is_free": False, "price_cents": None},
        {"is_free": False, "price_cents": "2000"},
        {"is_free": False, "price_cents": 2000.0},
        {"is_free": "false", "price_cents": 2000},
        {"is_free": 0, "price_cents": 2000},
        {"is_free": False, "price_cents": 2000, "currency": "RUB"},
        {"is_free": False, "price_cents": -1},
        {"is_free": False, "price_cents": 2_147_483_648},
        {"is_free": True, "price_cents": 500},
    ],
    ids=[
        "empty", "no-price", "no-is_free", "null-is_free", "null-price",
        "price-string", "price-float", "is_free-string", "is_free-int",
        "extra-key", "negative", "above-int4", "free-with-a-price",
    ],
)
async def test_a_body_not_of_the_form_is_422_and_writes_nothing(
    client: AsyncClient, db_session: AsyncSession, body: dict,
) -> None:
    master_id, _ = await _master(client, db_session)
    _, admin = await _admin(client, db_session)
    practice_id = await _practice(db_session, master_id)
    resp = await _set(client, admin, practice_id, body)
    assert resp.status_code == 422, resp.text
    assert await _stored(practice_id) == (False, 1000)
    assert await _audits(practice_id) == []


async def test_the_top_of_int4_is_a_price(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """The pair of `above-int4`: the bound is the column's, not lower."""
    master_id, _ = await _master(client, db_session)
    _, admin = await _admin(client, db_session)
    practice_id = await _practice(db_session, master_id)
    resp = await _set(
        client, admin, practice_id, {"is_free": False, "price_cents": 2_147_483_647},
    )
    assert resp.status_code == 200, resp.text
    assert await _stored(practice_id) == (False, 2_147_483_647)


# =============================================================================
# 3. A change: the answer, the row, the audit, the notification
# =============================================================================


@pytest.mark.parametrize(
    ("before", "after"),
    [
        ((True, 0), (False, 1500)),
        ((False, 1000), (True, 0)),
        ((False, 1000), (False, 2500)),
    ],
    ids=["free-to-paid", "paid-to-free", "paid-to-another-price"],
)
async def test_a_change_is_written_audited_and_told_to_the_master(
    client: AsyncClient, db_session: AsyncSession,
    before: tuple[bool, int], after: tuple[bool, int],
) -> None:
    master_id, _ = await _master(client, db_session)
    admin_id, admin = await _admin(client, db_session)
    practice_id = await _practice(
        db_session, master_id, is_free=before[0], price_cents=before[1],
    )
    resp = await _set(
        client, admin, practice_id, {"is_free": after[0], "price_cents": after[1]},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "practice_id": str(practice_id),
        "is_free": after[0],
        "price_cents": after[1],
    }
    assert await _stored(practice_id) == after

    [audit] = await _audits(practice_id)
    assert audit.actor_id == admin_id
    assert audit.actor_type == "admin"
    assert audit.target_type == "practice"
    assert audit.data == {
        "from": {"is_free": before[0], "price_cents": before[1]},
        "to": {"is_free": after[0], "price_cents": after[1]},
    }

    rows = await _outbox(practice_id)
    [notice] = _notices(rows)
    [revoke] = _price_revokes(rows)
    # BE-171: the revocation goes first, in the same transaction.
    assert revoke.id < notice.id
    practice = (
        await fresh_execute(select(Practice).where(Practice.id == practice_id))
    ).scalar_one()
    assert notice.payload["target_type"] == "user"
    assert notice.payload["target_value"] == str(master_id)
    assert "title" not in notice.payload and "body" not in notice.payload
    assert notice.payload["action_data"] == {
        "action": "open_practice",
        "params": {"practice_id": str(practice_id)},
        "practice_title": "Price practice",
        # The reader is the master: the practice's zone.
        "scheduled_at": format_event_time(practice.scheduled_at, "Europe/Moscow"),
    }
    assert notice.payload["idempotency_key"].startswith(
        f"practice-price-set-by-admin:{practice_id}:"
    )


@pytest.mark.parametrize(
    "status",
    [
        PracticeStatus.DRAFT.value,
        PracticeStatus.SCHEDULED.value,
        PracticeStatus.LIVE.value,
        PracticeStatus.COMPLETED.value,
        PracticeStatus.CANCELLED.value,
    ],
)
async def test_every_status_but_deleted_takes_a_price_and_tells_the_master(
    client: AsyncClient, db_session: AsyncSession, status: str,
) -> None:
    """As update_practice: only a deleted practice is refused. The change is
    a fact about the master's practice in any of these statuses, told
    alike (owner, gate 2.5)."""
    master_id, _ = await _master(client, db_session)
    _, admin = await _admin(client, db_session)
    practice_id = await _practice(db_session, master_id, status=status)
    resp = await _set(client, admin, practice_id, _paid(1200))
    assert resp.status_code == 200, resp.text
    assert await _stored(practice_id) == (False, 1200)
    assert len(await _audits(practice_id)) == 1
    assert len(_notices(await _outbox(practice_id))) == 1


@pytest.mark.parametrize(
    "pair", [(True, 0), (False, 1000)], ids=["free", "paid"],
)
async def test_the_stored_pair_resent_writes_nothing_audits_nothing_tells_nobody(
    client: AsyncClient, db_session: AsyncSession, pair: tuple[bool, int],
) -> None:
    """REPEAT: nothing changes -- 200, and not even CQ-05 refuses it: an
    active booking is there and the pair is the one it paid."""
    master_id, _ = await _master(client, db_session)
    _, admin = await _admin(client, db_session)
    practice_id = await _practice(
        db_session, master_id, is_free=pair[0], price_cents=pair[1],
    )
    await _booking(
        db_session, practice_id, await _student(client, db_session),
        BookingStatus.CONFIRMED.value,
    )
    body = {"is_free": pair[0], "price_cents": pair[1]}
    for _ in range(2):
        resp = await _set(client, admin, practice_id, body)
        assert resp.status_code == 200, resp.text
        assert resp.json() == {
            "practice_id": str(practice_id),
            "is_free": pair[0],
            "price_cents": pair[1],
        }
    assert await _stored(practice_id) == pair
    assert await _audits(practice_id) == []
    assert await _outbox(practice_id) == []


async def test_the_same_change_twice_is_one_change(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """REPEAT of a request: the second finds the pair stored -- one audit,
    one notification."""
    master_id, _ = await _master(client, db_session)
    _, admin = await _admin(client, db_session)
    practice_id = await _practice(db_session, master_id)
    body = {"is_free": False, "price_cents": 3000}
    for _ in range(2):
        assert (await _set(client, admin, practice_id, body)).status_code == 200
    assert len(await _audits(practice_id)) == 1
    assert len(_notices(await _outbox(practice_id))) == 1


async def test_a_newer_price_revokes_the_undelivered_older_one(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """Two changes: two notifications, two audits, and before EACH notice a
    revocation of the type under the practice's correlation -- the second
    takes away the first if comms has not delivered it yet."""
    master_id, _ = await _master(client, db_session)
    _, admin = await _admin(client, db_session)
    practice_id = await _practice(db_session, master_id)
    for price in (2000, 3000):
        resp = await _set(client, admin, practice_id, _paid(price))
        assert resp.status_code == 200, resp.text
    rows = await _outbox(practice_id)
    notices, revokes = _notices(rows), _price_revokes(rows)
    assert len(notices) == len(revokes) == 2
    assert revokes[0].id < notices[0].id < revokes[1].id < notices[1].id
    keys = {n.payload["idempotency_key"] for n in notices}
    assert len(keys) == 2
    audits = await _audits(practice_id)
    assert [a.data["to"]["price_cents"] for a in audits] == [2000, 3000]
    assert audits[1].data["from"] == {"is_free": False, "price_cents": 2000}


async def test_an_admin_who_is_the_master_is_audited_and_not_told(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """Reachable: an admin with master capability switches roles
    (users/service.py switch_role) and owns practices. He changed his own
    price -- nobody to tell; the audit still says who did it."""
    admin_id, admin = await _admin(client, db_session)
    db_session.add(  # the master capability the role switch reads
        MasterProfile(
            user_id=admin_id,
            data={"account": {"status": "verified"}, "profile": {
                "display_name": "Test Master",
                "bio": "a",
            }},
        )
    )
    await db_session.commit()
    practice_id = await _practice(db_session, admin_id)
    resp = await _set(client, admin, practice_id, _paid(2000))
    assert resp.status_code == 200, resp.text
    [audit] = await _audits(practice_id)
    assert audit.actor_id == admin_id
    assert await _outbox(practice_id) == []


async def test_a_series_root_takes_the_price_alone(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """One practice: a child already born keeps its price, and is set on
    its own."""
    master_id, _ = await _master(client, db_session)
    _, admin = await _admin(client, db_session)
    root_id = await _practice(db_session, master_id)
    child_id = await _practice(db_session, master_id, parent_practice_id=root_id)
    resp = await _set(client, admin, root_id, _paid(2000))
    assert resp.status_code == 200, resp.text
    assert await _stored(root_id) == (False, 2000)
    assert await _stored(child_id) == (False, 1000)
    resp = await _set(client, admin, child_id, {"is_free": True, "price_cents": 0})
    assert resp.status_code == 200, resp.text
    assert await _stored(child_id) == (True, 0)
    assert await _stored(root_id) == (False, 2000)


async def test_a_cancellation_revokes_an_undelivered_price_notice(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """The practice's cancellation names the type in its revocation: an
    undelivered "the price changed" on a cancelled practice is stale."""
    master_id, master = await _master(client, db_session)
    _, admin = await _admin(client, db_session)
    practice_id = await _practice(db_session, master_id)
    resp = await _set(client, admin, practice_id, _paid(2000))
    assert resp.status_code == 200, resp.text
    cancelled = await client.post(
        f"{PRACTICES_URL}/{practice_id}/cancel", json={}, headers=master,
    )
    assert cancelled.status_code in (200, 204), cancelled.text
    rows = await _outbox(practice_id)
    [notice] = _notices(rows)
    after = [
        r for r in rows
        if r.event_type == "reminder_cancel" and r.id > notice.id
        and PRICE_SET_TYPE in r.payload["types"]
    ]
    assert [r.payload["types"] for r in after] == [CANCELLATION_REVOKES]


# =============================================================================
# 4. The one price rule, through both writers
# =============================================================================


@pytest.mark.parametrize("status", _ACTIVE)
async def test_admin_active_booking_refuses_a_change(
    client: AsyncClient, db_session: AsyncSession, status: str,
) -> None:
    """CQ-05 on the admin's route -- and a refusal writes, audits and tells
    nothing (the request's transaction rolls back whole)."""
    master_id, _ = await _master(client, db_session)
    _, admin = await _admin(client, db_session)
    practice_id = await _practice(db_session, master_id)
    for n in range(2):  # REPEAT: two active bookings, one refusal
        await _booking(
            db_session, practice_id, await _student(client, db_session, n), status,
        )
    resp = await _set(client, admin, practice_id, {"is_free": True, "price_cents": 0})
    assert resp.status_code == 400
    assert resp.json()["message"] == "Cannot change price with active bookings"
    assert await _stored(practice_id) == (False, 1000)
    assert await _audits(practice_id) == []
    assert await _outbox(practice_id) == []


async def test_admin_finished_bookings_or_a_waitlist_do_not_refuse(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """SHORTAGE of the pair above: bookings that are over (cancelled,
    attended, no-show) and a waitlist entry are no active booking."""
    master_id, _ = await _master(client, db_session)
    _, admin = await _admin(client, db_session)
    practice_id = await _practice(db_session, master_id)
    for n, status in enumerate(_FINISHED):
        await _booking(
            db_session, practice_id, await _student(client, db_session, n), status,
        )
    db_session.add(
        Waitlist(
            practice_id=practice_id,
            user_id=await _student(client, db_session, 5),
            position=1,
            status=WaitlistStatus.WAITING.value,
            joined_at=datetime.now(UTC),
        )
    )
    await db_session.commit()
    resp = await _set(client, admin, practice_id, _paid(2000))
    assert resp.status_code == 200, resp.text
    assert await _stored(practice_id) == (False, 2000)


async def test_admin_paid_at_zero_is_400(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    master_id, _ = await _master(client, db_session)
    _, admin = await _admin(client, db_session)
    practice_id = await _practice(db_session, master_id, is_free=True, price_cents=0)
    resp = await _set(client, admin, practice_id, _paid(0))
    assert resp.status_code == 400
    assert resp.json()["message"] == "price_cents must be > 0 for paid practices"
    assert await _stored(practice_id) == (True, 0)
    assert await _audits(practice_id) == []


async def test_admin_payments_off_refuses_free_to_paid_only(
    client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BE-182 on the admin's route: no practice BECOMES paid; a paid one
    is repriced or made free as before."""
    master_id, _ = await _master(client, db_session)
    _, admin = await _admin(client, db_session)
    free_id = await _practice(db_session, master_id, is_free=True, price_cents=0)
    paid_id = await _practice(db_session, master_id)
    other_paid_id = await _practice(db_session, master_id)
    monkeypatch.setattr(settings, "option_payments", False)

    resp = await _set(client, admin, free_id, _paid(900))
    assert resp.status_code == 409
    assert resp.json()["error"] == PAYMENTS_UNAVAILABLE
    assert await _stored(free_id) == (True, 0)
    assert await _audits(free_id) == []

    resp = await _set(client, admin, paid_id, _paid(2000))
    assert resp.status_code == 200, resp.text
    resp = await _set(client, admin, other_paid_id, {"is_free": True, "price_cents": 0})
    assert resp.status_code == 200, resp.text
    assert await _stored(paid_id) == (False, 2000)
    assert await _stored(other_paid_id) == (True, 0)


async def test_admin_the_rule_runs_in_its_order(
    client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Free -> paid with an active booking AND payments off: CQ-05 first
    (400), as in the master's edit."""
    master_id, _ = await _master(client, db_session)
    _, admin = await _admin(client, db_session)
    practice_id = await _practice(db_session, master_id, is_free=True, price_cents=0)
    await _booking(
        db_session, practice_id, await _student(client, db_session),
        BookingStatus.CONFIRMED.value,
    )
    monkeypatch.setattr(settings, "option_payments", False)
    resp = await _set(client, admin, practice_id, _paid(900))
    assert resp.status_code == 400
    assert resp.json()["message"] == "Cannot change price with active bookings"


async def test_master_active_booking_refuses_a_change_of_price(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """CQ-05 on the master's edit, through the same rule: a price change
    with an active booking is refused, the other fields of the request
    with it; a change of the other fields alone goes on."""
    master_id, master = await _master(client, db_session)
    practice_id = await _practice(db_session, master_id)
    await _booking(
        db_session, practice_id, await _student(client, db_session),
        BookingStatus.CONFIRMED.value,
    )
    resp = await client.patch(
        f"{PRACTICES_URL}/{practice_id}",
        json={"price_cents": 2000, "title": "New title"},
        headers=master,
    )
    assert resp.status_code == 400
    assert resp.json()["message"] == "Cannot change price with active bookings"
    assert await _stored(practice_id) == (False, 1000)
    resp = await client.patch(
        f"{PRACTICES_URL}/{practice_id}", json={"title": "New title"}, headers=master,
    )
    assert resp.status_code == 200, resp.text


async def test_master_paid_at_zero_on_edit_is_400(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    master_id, master = await _master(client, db_session)
    practice_id = await _practice(db_session, master_id, is_free=True, price_cents=0)
    resp = await client.patch(
        f"{PRACTICES_URL}/{practice_id}",
        json={"is_free": False, "price_cents": 0},
        headers=master,
    )
    assert resp.status_code == 400
    assert resp.json()["message"] == "price_cents must be > 0 for paid practices"
    assert await _stored(practice_id) == (True, 0)


async def test_master_free_still_forces_the_price_to_zero(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """The master's edit keeps its own form: free with a price is resolved
    to 0 (the admin's route refuses that body, 422) -- and the admin's
    notification is the admin's alone."""
    master_id, master = await _master(client, db_session)
    practice_id = await _practice(db_session, master_id)
    resp = await client.patch(
        f"{PRACTICES_URL}/{practice_id}",
        json={"is_free": True, "price_cents": 700},
        headers=master,
    )
    assert resp.status_code == 200, resp.text
    assert await _stored(practice_id) == (True, 0)
    assert _notices(await _outbox(practice_id)) == []


async def test_master_a_request_wrong_in_price_and_capacity_is_refused_by_price(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """BE-346 (gate 2.1): the price rule runs before the capacity floor --
    the one change in the master's edit, the text of one of two 400s."""
    master_id, master = await _master(client, db_session)
    practice_id = await _practice(db_session, master_id, is_free=True, price_cents=0)
    for n in range(2):
        await _booking(
            db_session, practice_id, await _student(client, db_session, n),
            BookingStatus.CONFIRMED.value,
        )
    resp = await client.patch(
        f"{PRACTICES_URL}/{practice_id}",
        json={"is_free": False, "price_cents": 900, "max_participants": 1},
        headers=master,
    )
    assert resp.status_code == 400
    assert resp.json()["message"] == "Cannot change price with active bookings"


# =============================================================================
# 5. The race with a booking -- both orders, both roads
# =============================================================================
#
# The admin's FOR UPDATE on the practice is what makes CQ-05 honest: a
# booking takes the same row before it buys. Without it, a booking slips
# between the admin's count of active bookings and his write, and a
# participant has paid a price the practice no longer has. Each test holds
# the one invariant: every purchase of the practice is of its stored price.


async def _race_setup(
    client: AsyncClient, db: AsyncSession,
) -> tuple[UUID, UUID, UUID]:
    master_id, _ = await _master(client, db)
    admin_id, _ = await _admin(client, db)
    practice_id = await _practice(db, master_id)
    student_id = await _student(client, db)
    return admin_id, practice_id, student_id


def _admin_call(practice_id: UUID, admin_id: UUID):
    async def call(session: AsyncSession) -> Practice:
        admin = await session.get(User, admin_id)
        return await set_practice_price(practice_id, False, 2000, admin, session)
    return call


def _booking_call(practice_id: UUID, student_id: UUID):
    async def call(session: AsyncSession) -> Booking:
        student = await session.get(User, student_id)
        return await create_booking(student, practice_id, session)
    return call


async def _notified_entry(
    db: AsyncSession, practice_id: UUID, student_id: UUID,
) -> UUID:
    entry = Waitlist(
        practice_id=practice_id,
        user_id=student_id,
        position=1,
        status=WaitlistStatus.NOTIFIED.value,
        joined_at=datetime.now(UTC),
        notified_at=datetime.now(UTC),
        expires_at=datetime.now(UTC) + timedelta(minutes=30),
    )
    db.add(entry)
    await db.commit()
    return entry.id


def _waitlist_call(entry_id: UUID, student_id: UUID):
    async def call(session: AsyncSession) -> Booking | None:
        student = await session.get(User, student_id)
        _, booking = await confirm_waitlist(entry_id, student, session)
        assert booking is not None
        return booking
    return call


async def _purchases(practice_id: UUID) -> list[int]:
    return list(
        (
            await fresh_execute(
                select(Purchase.amount_cents).where(Purchase.practice_id == practice_id)
            )
        ).scalars()
    )


@pytest.mark.parametrize("road", ["create_booking", "confirm_waitlist"])
async def test_race_admin_first_the_booking_buys_at_the_new_price(
    client: AsyncClient, db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch, road: str,
) -> None:
    """The admin counted no active booking and holds the practice; the
    booking waits on that row, then buys at the price the admin wrote."""
    admin_id, practice_id, student_id = await _race_setup(client, db_session)
    if road == "create_booking":
        rival = _booking_call(practice_id, student_id)
    else:
        rival = _waitlist_call(
            await _notified_entry(db_session, practice_id, student_id), student_id,
        )
    result = await race(
        monkeypatch,
        holder=_admin_call(practice_id, admin_id),
        pause_in=(practices_service, "_has_active_bookings"),
        pause="after",
        rival=rival,
    )
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error
    assert result.rival_waited
    assert await _stored(practice_id) == (False, 2000)
    assert await _purchases(practice_id) == [2000]


@pytest.mark.parametrize(
    ("road", "module"),
    [("create_booking", bookings_service), ("confirm_waitlist", waitlist_service)],
)
async def test_race_booking_first_the_admin_is_refused(
    client: AsyncClient, db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch, road: str, module: object,
) -> None:
    """The booking holds the practice and is about to buy; the admin waits
    on that row, then counts the booking it committed: 400, nothing
    written, the purchase of the old price stands."""
    admin_id, practice_id, student_id = await _race_setup(client, db_session)
    if road == "create_booking":
        holder = _booking_call(practice_id, student_id)
    else:
        holder = _waitlist_call(
            await _notified_entry(db_session, practice_id, student_id), student_id,
        )
    result = await race(
        monkeypatch,
        holder=holder,
        pause_in=(module, "create_purchase_for_booking"),
        pause="before",
        rival=_admin_call(practice_id, admin_id),
    )
    assert result.holder.committed, result.holder.error
    assert result.rival_waited
    assert not result.rival.committed
    assert str(result.rival.error) == "Cannot change price with active bookings"
    assert await _stored(practice_id) == (False, 1000)
    assert await _purchases(practice_id) == [1000]
    assert await _audits(practice_id) == []

