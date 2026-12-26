# =============================================================================
# VELO -- BE-362: a purchase checks the buyer's balance as the row stands
# under its lock, not as this session loaded it before
# =============================================================================
# Band 80700-80739 (the BE-362 handoff, telegram_id_bands.py).
#
# create_purchase_for_booking takes the buyer's users row under a lock
# (lock_user_row). A locking read of an object the session already holds takes
# the lock and keeps the attributes as first loaded -- unless it asks for
# populate_existing. confirm_waitlist loads the buyer before it calls the
# purchase; another purchase committed in between left the old balance on
# the object, the check passed, and the wallet went below zero.
#
# Each test builds that state the way the waitlist path does -- the buyer
# loaded into session A before the purchase -- and moves the wallet from
# another transaction before A's lock: a real purchase (B), a top-up, or a
# purchase still holding the row while A waits for it. Every answer is read
# from the database in a new session: the cached balance and the sum of the
# done rows of user_ledger, which must be equal.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.payments.purchase as purchase_module
from app.core.database import get_session_factory
from app.core.exceptions import VeloError
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.service import cancel_booking, create_booking
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import LedgerStatus, UserLedger
from app.modules.payments.service import record_user_ledger
from app.modules.users.models import User, UserRole
from app.modules.waitlist.models import Waitlist, WaitlistStatus
from app.modules.waitlist.service import confirm_waitlist
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 80700, 80739

PRACTICES = "/api/v1/practices"
BOOKINGS = "/api/v1/bookings"
PRICE = 10_000
TOPUP_REASON = "test:topup"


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
    client: AsyncClient, n: int, *, master: bool = False, topup: int = 0
) -> dict:
    auth = await login_user(client, telegram_id=BAND_MIN + n, first_name=f"P{n}")
    uid = UUID(auth["user"]["id"])
    if master:
        async with get_session_factory()() as s:
            (await s.get(User, uid)).role = UserRole.MASTER.value
            s.add(
                MasterProfile(
                    user_id=uid,
                    data={"account": {"status": "verified"}, "profile": {
                        "display_name": "Test Master",
                        "bio": "m",
                    }},
                )
            )
            await s.commit()
    if topup:
        await _topup(uid, topup)
    return {"id": uid, "h": auth_headers(auth["session_token"])}


async def _practice(
    client: AsyncClient, master: dict, *, price: int = PRICE, seats: int | None = None
) -> UUID:
    body = {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": f"BE-362 {uuid4().hex[:8]}",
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


async def _book(client: AsyncClient, person: dict, practice_id: UUID) -> UUID:
    """A real purchase, committed by its own request."""
    resp = await client.post(
        BOOKINGS, json={"practice_id": str(practice_id)}, headers=person["h"]
    )
    assert resp.status_code == 201, resp.text
    return UUID(resp.json()["id"])


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    """Master M with two paid practices P1, P2; buyer B with no money yet."""
    master = await _person(client, 0, master=True)
    return {
        "m": master,
        "b": await _person(client, 1),
        "p1": await _practice(client, master),
        "p2": await _practice(client, master),
    }


async def _wallet(user_id: UUID) -> tuple[int, int]:
    """(the cached balance, the sum of the done rows of the journal), read
    from the database in a session of their own."""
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


async def _journal(user_id: UUID) -> list[int]:
    async with get_session_factory()() as s:
        return sorted(
            (
                await s.execute(
                    select(UserLedger.amount_cents).where(UserLedger.user_id == user_id)
                )
            ).scalars()
        )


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


async def _held(session: AsyncSession, user_id: UUID, balance: int) -> User:
    """The buyer loaded into `session` before any lock, as confirm_waitlist
    loads him -- with the balance of this moment."""
    buyer = await session.get(User, user_id)
    assert buyer.balance_cents == balance
    return buyer


def _code(exc: BaseException | None) -> str | None:
    return getattr(exc, "code", None)


# ---------------------------------------------------------------------------
# The purchase, the buyer held by the session before the lock
# ---------------------------------------------------------------------------


async def test_a_purchase_spent_in_between_leaves_too_little_and_is_refused(
    client: AsyncClient, world: dict
) -> None:
    """State 3: A holds the buyer at 2P-1; B buys P2 and commits (P-1 left);
    A's purchase of P1 is refused -- before BE-362 it passed and left -1."""
    b = world["b"]
    await _topup(b["id"], 2 * PRICE - 1)
    async with get_session_factory()() as a:
        buyer = await _held(a, b["id"], 2 * PRICE - 1)
        await _book(client, b, world["p2"])
        with pytest.raises(VeloError) as refused:
            await create_booking(buyer, world["p1"], a)
        await a.rollback()
    assert refused.value.code == "insufficient_balance"
    assert refused.value.status_code == 400
    assert await _wallet(b["id"]) == (PRICE - 1, PRICE - 1)
    assert await _journal(b["id"]) == [-PRICE, 2 * PRICE - 1]
    assert await _bookings(b["id"], world["p1"]) == []


async def test_a_purchase_spent_in_between_leaving_exactly_enough_passes(
    client: AsyncClient, world: dict
) -> None:
    """State 4, the control pair: the same with 2P -- P left, A's purchase
    passes and the wallet ends at 0, the cache equal to the journal."""
    b = world["b"]
    await _topup(b["id"], 2 * PRICE)
    async with get_session_factory()() as a:
        buyer = await _held(a, b["id"], 2 * PRICE)
        await _book(client, b, world["p2"])
        await create_booking(buyer, world["p1"], a)
        await a.commit()
    assert await _wallet(b["id"]) == (0, 0)
    assert await _journal(b["id"]) == [-PRICE, -PRICE, 2 * PRICE]
    assert await _bookings(b["id"], world["p1"]) == [BookingStatus.CONFIRMED.value]


async def test_a_top_up_in_between_is_seen_by_the_purchase(
    client: AsyncClient, world: dict
) -> None:
    """State 5: A holds an empty wallet; a top-up of P commits; A's purchase
    passes on it -- before BE-362 the held 0 refused it."""
    b = world["b"]
    async with get_session_factory()() as a:
        buyer = await _held(a, b["id"], 0)
        await _topup(b["id"], PRICE)
        await create_booking(buyer, world["p1"], a)
        await a.commit()
    assert await _wallet(b["id"]) == (0, 0)
    assert await _journal(b["id"]) == [-PRICE, PRICE]


async def test_a_free_practice_is_booked_on_an_emptied_wallet(
    client: AsyncClient, world: dict
) -> None:
    """Price 0 (states 9-10): the held balance said P, B spent it all; the
    purchase of 0 passes either way and writes its 0."""
    b = world["b"]
    free = await _practice(client, world["m"], price=0)
    await _topup(b["id"], PRICE)
    async with get_session_factory()() as a:
        buyer = await _held(a, b["id"], PRICE)
        await _book(client, b, world["p2"])
        await create_booking(buyer, free, a)
        await a.commit()
    assert await _wallet(b["id"]) == (0, 0)
    assert await _journal(b["id"]) == [-PRICE, 0, PRICE]
    assert await _bookings(b["id"], free) == [BookingStatus.CONFIRMED.value]


async def test_a_purchase_waiting_on_another_decides_by_what_that_one_left(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    """State 6: B's purchase of P2 holds the buyer's row (paused after the
    wallet's debit, before the master's credit); A, holding the buyer at
    2P-1 from before, waits for the row on its purchase of P1; B commits,
    and A decides by the P-1 B left -- refused."""
    b = world["b"]
    await _topup(b["id"], 2 * PRICE - 1)

    async def holder(session: AsyncSession) -> None:
        await create_booking(await session.get(User, b["id"]), world["p2"], session)

    async def rival(session: AsyncSession) -> None:
        buyer = await _held(session, b["id"], 2 * PRICE - 1)
        await create_booking(buyer, world["p1"], session)

    result = await race(
        monkeypatch,
        holder=holder,
        pause_in=(purchase_module, "record_master_ledger"),
        pause="before",
        rival=rival,
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed, result.holder.error
    assert _code(result.rival.error) == "insufficient_balance"
    assert await _wallet(b["id"]) == (PRICE - 1, PRICE - 1)
    assert await _bookings(b["id"], world["p1"]) == []
    assert await _bookings(b["id"], world["p2"]) == [BookingStatus.CONFIRMED.value]


# ---------------------------------------------------------------------------
# The waitlist's path: confirm_waitlist loads the buyer, then purchases
# ---------------------------------------------------------------------------


async def _notified(client: AsyncClient, world: dict) -> tuple[UUID, UUID]:
    """A practice of one seat; D takes it, B queues, D cancels: B's entry
    is notified. Returns (the practice, B's entry)."""
    d = await _person(client, 2, topup=PRICE)
    practice = await _practice(client, world["m"], seats=1)
    taken = await _book(client, d, practice)
    resp = await client.post(
        f"{PRACTICES}/{practice}/waitlist", headers=world["b"]["h"]
    )
    assert resp.status_code in (200, 201), resp.text
    async with get_session_factory()() as s:
        await cancel_booking(taken, await s.get(User, d["id"]), s)
        await s.commit()
    async with get_session_factory()() as s:
        entry_id, status = (
            await s.execute(
                select(Waitlist.id, Waitlist.status).where(
                    Waitlist.practice_id == practice,
                    Waitlist.user_id == world["b"]["id"],
                )
            )
        ).one()
    assert status == WaitlistStatus.NOTIFIED.value
    return practice, entry_id


async def test_a_spot_from_the_waitlist_is_refused_what_another_purchase_spent(
    client: AsyncClient, world: dict
) -> None:
    """State 3 on the waitlist's path: the buyer is in session A at 2P-1
    (confirm_waitlist's own get returns this object); B buys P2 and commits;
    the confirmation is refused, nothing of it stays."""
    b = world["b"]
    practice, entry_id = await _notified(client, world)
    await _topup(b["id"], 2 * PRICE - 1)
    async with get_session_factory()() as a:
        buyer = await _held(a, b["id"], 2 * PRICE - 1)
        await _book(client, b, world["p2"])
        with pytest.raises(VeloError) as refused:
            await confirm_waitlist(entry_id, buyer, a)
        await a.rollback()
    assert refused.value.code == "insufficient_balance"
    assert await _wallet(b["id"]) == (PRICE - 1, PRICE - 1)
    assert await _bookings(b["id"], practice) == []
    async with get_session_factory()() as s:
        status = (
            await s.execute(select(Waitlist.status).where(Waitlist.id == entry_id))
        ).scalar_one()
    assert status == WaitlistStatus.NOTIFIED.value


async def test_a_spot_from_the_waitlist_with_exactly_enough_left_is_taken(
    client: AsyncClient, world: dict
) -> None:
    """The control pair on the waitlist's path: 2P, B spends P, the spot is
    taken with the P left -- the wallet at 0, the cache equal to the journal."""
    b = world["b"]
    practice, entry_id = await _notified(client, world)
    await _topup(b["id"], 2 * PRICE)
    async with get_session_factory()() as a:
        buyer = await _held(a, b["id"], 2 * PRICE)
        await _book(client, b, world["p2"])
        _, booking = await confirm_waitlist(entry_id, buyer, a)
        await a.commit()
    assert booking is not None
    assert await _wallet(b["id"]) == (0, 0)
    assert await _bookings(b["id"], practice) == [BookingStatus.CONFIRMED.value]
