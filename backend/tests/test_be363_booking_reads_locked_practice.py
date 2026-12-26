# =============================================================================
# VELO -- BE-363: a booking checks the practice and its price as the row
# stands under its lock, not as this session loaded it before
# =============================================================================
# Band 80740-80779 (the BE-363 handoff, telegram_id_bands.py).
#
# create_booking takes the practice's row with a locking SELECT. A locking
# SELECT of an object the session already holds takes the lock and keeps
# the attributes as first loaded -- unless it asks for populate_existing.
# With a promo code both routes (POST /bookings, POST /practices/{id}/
# purchase) load the practice before, for validate_promo: a practice
# cancelled in between was booked, a price changed in between (the first
# booking -- CQ-05) was paid at the old one, a package was picked by the
# old price, a lowered seat limit was passed by the old one.
#
# Each test builds that state the way the routes do -- the practice loaded
# into session A before create_booking -- and changes the practice from
# another transaction before A's lock: the master cancels it or lowers its
# limit, the admin sets its price, a student cancels a booking, or the
# admin's price change still holds the row while A waits for it. Every
# answer is read from the database in a new session: the bookings, the
# purchases, the wallet's cache against its journal, the master's frozen
# sale, the practice's seat cache against the real count.
#
# recalculate_participants refreshes its locked object too (BE-363) but has
# no test of its own: after create_booking's refresh no path reaches it
# with a stale object. The seat test below goes through create_booking.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.admin.practices.service as admin_practices_module
from app.core.database import get_session_factory
from app.core.exceptions import VeloError
from app.modules.admin.practices.service import set_practice_price
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.service import cancel_booking, create_booking
from app.modules.masters.models import MasterProfile
from app.modules.packages.models import SessionPackage
from app.modules.payments.models import LedgerStatus, MasterLedger, Purchase, UserLedger
from app.modules.payments.service import record_user_ledger
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.promos.models import Promo, PromoType
from app.modules.promos.validation import validate_promo
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 80740, 80779

PRACTICES = "/api/v1/practices"
BOOKINGS = "/api/v1/bookings"
PACKAGES = "/api/v1/packages"
PRICE_URL = "/api/v1/admin/practices/{practice_id}/price"
OLD = 10_000
NEW = 12_000
TOPUP_REASON = "test:topup"
PROMO_PERCENT = 10
_PARTICIPANTS = (BookingStatus.CONFIRMED.value, BookingStatus.ATTENDED.value)


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()


async def _topup(user_id: UUID, amount: int) -> None:
    async with get_session_factory()() as s:
        await record_user_ledger(
            user_id=user_id, amount_cents=amount, reason=TOPUP_REASON, session=s
        )
        await s.commit()


async def _person(
    client: AsyncClient, n: int, *, role: str | None = None, topup: int = 0
) -> dict:
    auth = await login_user(client, telegram_id=BAND_MIN + n, first_name=f"P{n}")
    uid = UUID(auth["user"]["id"])
    if role is not None:
        async with get_session_factory()() as s:
            await s.execute(update(User).where(User.id == uid).values(role=role))
            if role == UserRole.MASTER.value:
                s.add(
                    MasterProfile(
                        user_id=uid,
                        data={
                            "account": {"status": "verified"},
                            "profile": {"display_name": "Test Master", "bio": "m"},
                        },
                    )
                )
            await s.commit()
        auth = await login_user(client, telegram_id=BAND_MIN + n, first_name=f"P{n}")
    if topup:
        await _topup(uid, topup)
    return {"id": uid, "h": auth_headers(auth["session_token"])}


async def _practice(
    client: AsyncClient, master: dict, *, price: int = OLD, seats: int | None = None
) -> UUID:
    body = {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": f"BE-363 {uuid4().hex[:8]}",
        "scheduled_at": (datetime.now(UTC) + timedelta(days=7)).isoformat(),
        "duration_minutes": 60,
        "timezone": "UTC",
        "is_free": price == 0,
        "price_cents": price,
    }
    if seats is not None:
        body["max_participants"] = seats
    resp = await client.post(PRACTICES, json=body, headers=master["h"])
    assert resp.status_code == 201, resp.text
    practice_id = UUID(resp.json()["id"])
    resp = await client.patch(
        f"{PRACTICES}/{practice_id}", json={"status": "scheduled"}, headers=master["h"]
    )
    assert resp.status_code == 200, resp.text
    return practice_id


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    """Master M with practice P at OLD; buyer B with no money yet; admin A;
    student D."""
    master = await _person(client, 0, role=UserRole.MASTER.value)
    return {
        "m": master,
        "b": await _person(client, 1),
        "admin": await _person(client, 2, role=UserRole.ADMIN.value),
        "d": await _person(client, 3, topup=OLD),
        "p": await _practice(client, master),
    }


# ---------------------------------------------------------------------------
# What another transaction does to the practice -- each its own request
# ---------------------------------------------------------------------------


async def _set_price(client: AsyncClient, world: dict, practice_id: UUID, price: int):
    resp = await client.patch(
        PRICE_URL.format(practice_id=practice_id),
        json={"is_free": price == 0, "price_cents": price},
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text


async def _cancel_practice(client: AsyncClient, world: dict, practice_id: UUID):
    resp = await client.post(
        f"{PRACTICES}/{practice_id}/cancel", headers=world["m"]["h"]
    )
    assert resp.status_code == 200, resp.text


async def _set_seats(client: AsyncClient, world: dict, practice_id: UUID, seats: int):
    resp = await client.patch(
        f"{PRACTICES}/{practice_id}",
        json={"max_participants": seats},
        headers=world["m"]["h"],
    )
    assert resp.status_code == 200, resp.text


async def _book(client: AsyncClient, person: dict, practice_id: UUID) -> UUID:
    resp = await client.post(
        BOOKINGS, json={"practice_id": str(practice_id)}, headers=person["h"]
    )
    assert resp.status_code == 201, resp.text
    return UUID(resp.json()["id"])


async def _package(client: AsyncClient, person: dict, practice_id: UUID) -> UUID:
    resp = await client.post(
        PACKAGES,
        json={"practice_id": str(practice_id), "sessions": 3},
        headers={**person["h"], "Idempotency-Key": f"be363-{uuid4().hex}"},
    )
    assert resp.status_code == 201, resp.text
    return UUID(resp.json()["id"])


# ---------------------------------------------------------------------------
# Session A: the practice loaded as the routes load it, then the booking
# ---------------------------------------------------------------------------


async def _held(session: AsyncSession, practice_id: UUID, **seen) -> Practice:
    """The practice loaded into `session` before any lock, as both routes
    load it for validate_promo -- with the values of this moment.

    The caller keeps the returned object: the identity map holds an object
    without pending changes only weakly, and one nobody references may be
    gone by the lock, which then loads the row afresh. The routes keep it
    in their `practice` variable until they return."""
    practice = await session.get(Practice, practice_id)
    for name, value in seen.items():
        assert getattr(practice, name) == value, name
    return practice


async def _buyer(session: AsyncSession, person: dict) -> User:
    return await session.get(User, person["id"])


# ---------------------------------------------------------------------------
# The database, read in a new session
# ---------------------------------------------------------------------------


async def _wallet(user_id: UUID) -> tuple[int, int]:
    """(the cached balance, the sum of the done rows of the journal)."""
    async with get_session_factory()() as s:
        cached = (
            await s.execute(select(User.balance_cents).where(User.id == user_id))
        ).scalar_one()
        journal = (
            await s.execute(
                select(func.coalesce(func.sum(UserLedger.amount_cents), 0)).where(
                    UserLedger.user_id == user_id,
                    UserLedger.status == LedgerStatus.DONE.value,
                )
            )
        ).scalar_one()
    return cached, journal


async def _bookings(user_id: UUID, practice_id: UUID) -> list[str]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(Booking.status).where(
                        Booking.user_id == user_id, Booking.practice_id == practice_id
                    )
                )
            ).scalars()
        )


async def _purchases(user_id: UUID, practice_id: UUID) -> list[tuple]:
    """(amount, discount, paid, package_id, promo_id) of each purchase."""
    async with get_session_factory()() as s:
        return [
            tuple(row)
            for row in await s.execute(
                select(
                    Purchase.amount_cents,
                    Purchase.discount_cents,
                    Purchase.paid_cents,
                    Purchase.package_id,
                    Purchase.promo_id,
                ).where(
                    Purchase.user_id == user_id, Purchase.practice_id == practice_id
                )
            )
        ]


async def _sales(master_id: UUID, practice_id: UUID) -> list[int]:
    """The master's frozen credits for this practice."""
    async with get_session_factory()() as s:
        return sorted(
            (
                await s.execute(
                    select(MasterLedger.amount_cents).where(
                        MasterLedger.user_id == master_id,
                        MasterLedger.practice_id == practice_id,
                        MasterLedger.is_frozen.is_(True),
                    )
                )
            ).scalars()
        )


async def _seats(practice_id: UUID) -> tuple[int, int]:
    """(the cached current_participants, the real count of participants)."""
    async with get_session_factory()() as s:
        cached = (
            await s.execute(
                select(Practice.current_participants).where(Practice.id == practice_id)
            )
        ).scalar_one()
        real = (
            await s.execute(
                select(func.count(Booking.id)).where(
                    Booking.practice_id == practice_id,
                    Booking.status.in_(_PARTICIPANTS),
                )
            )
        ).scalar_one()
    return cached, real


async def _sessions_left(package_id: UUID) -> int:
    async with get_session_factory()() as s:
        return (
            await s.execute(
                select(SessionPackage.sessions_available).where(
                    SessionPackage.id == package_id
                )
            )
        ).scalar_one()


async def _nothing_written(
    world: dict, practice_id: UUID, balance: int, *, sales: tuple[int, ...] = ()
) -> None:
    """B's booking left no row: no booking, no purchase, the wallet as it
    was, the master's frozen sales on the practice only `sales` (others')."""
    b = world["b"]["id"]
    assert await _bookings(b, practice_id) == []
    assert await _purchases(b, practice_id) == []
    assert await _wallet(b) == (balance, balance)
    assert await _sales(world["m"]["id"], practice_id) == sorted(sales)


# ---------------------------------------------------------------------------
# The booking, the practice held by the session before the lock
# ---------------------------------------------------------------------------


async def test_a_practice_cancelled_in_between_is_not_booked(
    client: AsyncClient, world: dict
) -> None:
    """B cancelled: A holds P as scheduled; the master cancels it and
    commits; A's booking is refused and writes nothing -- before BE-363 it
    booked the cancelled practice and charged the wallet."""
    p = world["p"]
    await _topup(world["b"]["id"], OLD)
    async with get_session_factory()() as a:
        held = await _held(a, p, status=PracticeStatus.SCHEDULED.value)
        await _cancel_practice(client, world, p)
        with pytest.raises(VeloError) as refused:
            await create_booking(await _buyer(a, world["b"]), p, a)
        assert held.status == PracticeStatus.CANCELLED.value
        await a.rollback()
    assert refused.value.status_code == 400
    assert refused.value.message == "Practice is not available for booking"
    await _nothing_written(world, p, OLD)


async def test_a_price_changed_in_between_is_paid_at_the_new_price(
    client: AsyncClient, world: dict
) -> None:
    """B changed the price: A holds P at OLD; the admin sets NEW (the first
    booking, CQ-05) and commits; A's purchase, the wallet's debit and the
    master's frozen sale are all at NEW."""
    p, b = world["p"], world["b"]
    await _topup(b["id"], 2 * NEW)
    async with get_session_factory()() as a:
        held = await _held(a, p, price_cents=OLD)
        await _set_price(client, world, p, NEW)
        await create_booking(await _buyer(a, b), p, a)
        assert held.price_cents == NEW
        await a.commit()
    assert await _purchases(b["id"], p) == [(NEW, 0, NEW, None, None)]
    assert await _wallet(b["id"]) == (NEW, NEW)
    assert await _sales(world["m"]["id"], p) == [NEW]
    assert await _bookings(b["id"], p) == [BookingStatus.CONFIRMED.value]
    assert await _seats(p) == (1, 1)


async def test_a_free_practice_made_paid_in_between_is_paid(
    client: AsyncClient, world: dict
) -> None:
    """Free -> paid: A holds a free practice; the admin makes it NEW; A's
    booking pays NEW -- before BE-363 it was booked for 0."""
    b = world["b"]
    free = await _practice(client, world["m"], price=0)
    await _topup(b["id"], NEW)
    async with get_session_factory()() as a:
        held = await _held(a, free, is_free=True, price_cents=0)
        await _set_price(client, world, free, NEW)
        await create_booking(await _buyer(a, b), free, a)
        assert (held.is_free, held.price_cents) == (False, NEW)
        await a.commit()
    assert await _purchases(b["id"], free) == [(NEW, 0, NEW, None, None)]
    assert await _wallet(b["id"]) == (0, 0)
    assert await _sales(world["m"]["id"], free) == [NEW]


async def test_a_promo_takes_its_discount_from_the_new_price(
    client: AsyncClient, world: dict
) -> None:
    """With a promo, as the routes do it: A loads P at OLD, validate_promo
    reads that object; the admin sets NEW; the purchase is NEW less the
    promo's percent of NEW, and the promo is used once."""
    p, b = world["p"], world["b"]
    code = f"BE363{uuid4().hex[:6]}".upper()
    async with get_session_factory()() as s:
        s.add(
            Promo(
                code=code,
                type=PromoType.MASTER.value,
                discount_percent=PROMO_PERCENT,
                master_id=world["m"]["id"],
                used_count=0,
                valid_from=datetime.now(UTC) - timedelta(hours=1),
                is_active=True,
            )
        )
        await s.commit()
    await _topup(b["id"], NEW)
    discount = NEW * PROMO_PERCENT // 100
    async with get_session_factory()() as a:
        practice = await _held(a, p, price_cents=OLD)
        promo = await validate_promo(
            code=code, practice=practice, user_id=b["id"], session=a
        )
        await _set_price(client, world, p, NEW)
        await create_booking(await _buyer(a, b), p, a, promo=promo)
        assert practice.price_cents == NEW
        await a.commit()
        promo_id = promo.id
    assert await _purchases(b["id"], p) == [
        (NEW, discount, NEW - discount, None, promo_id)
    ]
    assert await _wallet(b["id"]) == (discount, discount)
    assert await _sales(world["m"]["id"], p) == [NEW - discount]
    async with get_session_factory()() as s:
        used = (
            await s.execute(select(Promo.used_count).where(Promo.id == promo_id))
        ).scalar_one()
    assert used == 1


async def test_a_package_at_the_old_price_does_not_pay_at_the_new_one(
    client: AsyncClient, world: dict
) -> None:
    """The buyer holds a package at OLD (bought on P); A holds P at OLD;
    the admin sets NEW; no package is at NEW, so the wallet pays NEW and the
    package keeps its sessions -- before BE-363 the package paid OLD."""
    p, b = world["p"], world["b"]
    await _topup(b["id"], 3 * OLD + NEW)
    package_id = await _package(client, b, p)
    async with get_session_factory()() as a:
        held = await _held(a, p, price_cents=OLD)
        await _set_price(client, world, p, NEW)
        await create_booking(await _buyer(a, b), p, a)
        assert held.price_cents == NEW
        await a.commit()
    assert await _purchases(b["id"], p) == [(NEW, 0, NEW, None, None)]
    assert await _sessions_left(package_id) == 3
    assert await _wallet(b["id"]) == (0, 0)


async def test_a_package_at_the_new_price_pays_at_the_new_one(
    client: AsyncClient, world: dict
) -> None:
    """The mirror: the buyer holds a package at NEW (bought on another
    practice of M at NEW); A holds P at OLD; the admin sets NEW; the package
    pays -- before BE-363 the old price found no package and the wallet
    paid OLD."""
    p, b = world["p"], world["b"]
    other = await _practice(client, world["m"], price=NEW)
    await _topup(b["id"], 3 * NEW)
    package_id = await _package(client, b, other)
    async with get_session_factory()() as a:
        held = await _held(a, p, price_cents=OLD)
        await _set_price(client, world, p, NEW)
        await create_booking(await _buyer(a, b), p, a)
        assert held.price_cents == NEW
        await a.commit()
    assert await _purchases(b["id"], p) == [(NEW, 0, NEW, package_id, None)]
    assert await _sessions_left(package_id) == 2
    assert await _wallet(b["id"]) == (0, 0)


async def test_a_seat_limit_lowered_in_between_refuses_the_booking(
    client: AsyncClient, world: dict
) -> None:
    """B lowered the limit: P has 2 seats and D holds one; A holds P with
    2; the master sets the limit to 1 (equal to the taken, allowed); A's
    booking is refused as full and writes nothing."""
    b = world["b"]
    p = await _practice(client, world["m"], seats=2)
    await _book(client, world["d"], p)
    await _topup(b["id"], OLD)
    async with get_session_factory()() as a:
        held = await _held(a, p, max_participants=2)
        await _set_seats(client, world, p, 1)
        with pytest.raises(VeloError) as refused:
            await create_booking(await _buyer(a, b), p, a)
        assert held.max_participants == 1
        await a.rollback()
    assert refused.value.code == "practice_full"
    await _nothing_written(world, p, OLD, sales=(OLD,))
    assert await _seats(p) == (1, 1)


async def test_a_booking_after_a_cancel_in_between_leaves_the_seat_cache_true(
    client: AsyncClient, world: dict
) -> None:
    """The seat cache: D holds a seat, A holds P with current_participants
    1; D cancels and commits (the cache 0); A books -- the count is 1 again,
    equal to the value A held, and the cache must still say 1. Before
    BE-363 no UPDATE went and the cache stayed 0."""
    p, b = world["p"], world["b"]
    taken = await _book(client, world["d"], p)
    await _topup(b["id"], OLD)
    async with get_session_factory()() as a:
        held = await _held(a, p, current_participants=1)
        async with get_session_factory()() as s:
            await cancel_booking(taken, await s.get(User, world["d"]["id"]), s)
            await s.commit()
        assert await _seats(p) == (0, 0)
        await create_booking(await _buyer(a, b), p, a)
        assert held.current_participants == 1
        await a.commit()
    assert await _seats(p) == (1, 1)
    assert await _bookings(b["id"], p) == [BookingStatus.CONFIRMED.value]


async def test_a_booking_waiting_on_a_price_change_decides_by_what_it_left(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The admin's price change holds P's row (paused after the new price
    is written, before its audit); A, holding P at OLD from before, waits
    for the row on its booking; the change commits, and A pays NEW."""
    p, b = world["p"], world["b"]
    await _topup(b["id"], NEW)

    async def holder(session: AsyncSession) -> None:
        admin = await session.get(User, world["admin"]["id"])
        await set_practice_price(p, False, NEW, admin, session)

    async def rival(session: AsyncSession) -> None:
        held = await _held(session, p, price_cents=OLD)
        await create_booking(await _buyer(session, b), p, session)
        assert held.price_cents == NEW

    result = await race(
        monkeypatch,
        holder=holder,
        pause_in=(admin_practices_module, "record_audit"),
        pause="before",
        rival=rival,
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error
    assert await _purchases(b["id"], p) == [(NEW, 0, NEW, None, None)]
    assert await _wallet(b["id"]) == (0, 0)
    assert await _sales(world["m"]["id"], p) == [NEW]


async def test_a_price_rising_past_the_wallet_in_between_is_refused(
    client: AsyncClient, world: dict
) -> None:
    """The wallet holds OLD, not NEW: A holds P at OLD; the admin sets NEW;
    A's booking is refused for the balance and writes nothing -- before
    BE-363 it passed at OLD."""
    p = world["p"]
    await _topup(world["b"]["id"], OLD)
    async with get_session_factory()() as a:
        held = await _held(a, p, price_cents=OLD)
        await _set_price(client, world, p, NEW)
        with pytest.raises(VeloError) as refused:
            await create_booking(await _buyer(a, world["b"]), p, a)
        assert held.price_cents == NEW
        await a.rollback()
    assert refused.value.code == "insufficient_balance"
    await _nothing_written(world, p, OLD)


# ---------------------------------------------------------------------------
# The controls
# ---------------------------------------------------------------------------


async def test_a_practice_held_and_left_alone_is_booked_at_its_price(
    client: AsyncClient, world: dict
) -> None:
    """Nobody touches P: A holds it at OLD and books -- the booking, the
    purchase at OLD, the master's sale and the seat cache are all there."""
    p, b = world["p"], world["b"]
    await _topup(b["id"], OLD)
    async with get_session_factory()() as a:
        held = await _held(a, p, price_cents=OLD)
        await create_booking(await _buyer(a, b), p, a)
        assert held.price_cents == OLD
        await a.commit()
    assert await _bookings(b["id"], p) == [BookingStatus.CONFIRMED.value]
    assert await _purchases(b["id"], p) == [(OLD, 0, OLD, None, None)]
    assert await _wallet(b["id"]) == (0, 0)
    assert await _sales(world["m"]["id"], p) == [OLD]
    assert await _seats(p) == (1, 1)


async def test_a_practice_not_held_before_the_lock_is_read_by_it(
    client: AsyncClient, world: dict
) -> None:
    """The path without a promo (and MCP's): A has not loaded P; the admin
    sets NEW; the lock loads P and the purchase is at NEW -- as before
    BE-363, the line changes nothing here."""
    p, b = world["p"], world["b"]
    await _topup(b["id"], NEW)
    async with get_session_factory()() as a:
        buyer = await _buyer(a, b)
        await _set_price(client, world, p, NEW)
        await create_booking(buyer, p, a)
        await a.commit()
    assert await _purchases(b["id"], p) == [(NEW, 0, NEW, None, None)]
    assert await _wallet(b["id"]) == (0, 0)
