# =============================================================================
# VELO -- BE-419: two transactions of one buyer do not end in a deadlock
# =============================================================================
#
# telegram_id band: 83720-83839.
#
# Every row that references a person holds KEY SHARE on his users row. A
# transaction that inserted one and then asked for the row FOR UPDATE waited
# for every other such transaction, and two waited for each other: 40P01, a
# 500 (users/service.py, ROW LOCK ON users).
#
#   1. bookings of one buyer at once, by the API: no 500, the money right;
#   2. a booking against everything else that moves the buyer's money, both
#      orders;
#   3. the money of one buyer is decided one act after the other;
#   4. the strength of the lock of each money writer;
#   5. the writers of email and telegram_id against a booking.
#
# The promo of a first purchase: tests/test_be425_first_purchase.py. A
# «Личная»: tests/test_be368_one_on_one.py. The last session of a package and
# the last seat of a company's limit: tests/test_be307_session_packages.py,
# tests/test_be317_company_session_limit.py.
# =============================================================================

import asyncio
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.auth.account as account_module
import app.modules.auth.email_login as email_login_module
import app.modules.auth.pending_router as pending_module
import app.modules.bookings.service as bookings_module
import app.modules.packages.service as packages_module
import app.modules.payments.purchase as purchase_module
import app.modules.waitlist.service as waitlist_module
from app.core.database import get_session_factory
from app.modules.bookings.models import Booking
from app.modules.packages.models import SessionPackage
from app.modules.payments.models import (
    CompanyLedger,
    MasterLedger,
    Purchase,
    UserLedger,
)
from app.modules.payments.service import record_user_ledger
from app.modules.users.models import User, UserRole
from app.modules.waitlist.models import Waitlist, WaitlistStatus
from tests.be254_world import person, practice
from tests.helpers import full_cleanup_range
from tests.school_race_harness import Race, assert_no_deadlock, race

BAND_MIN, BAND_MAX = 83720, 83839

BOOKINGS = "/api/v1/bookings"
PACKAGES = "/api/v1/packages"
PRICE = 10_000
WALLET = 100_000
TOPUP = "test:be419"


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


@pytest.fixture
async def master(client: AsyncClient) -> dict:
    return await person(
        client, BAND_MIN, "Mira", role=UserRole.MASTER, profile={"bio": "m"},
    )


async def _buyer(client: AsyncClient, n: int, cents: int = WALLET) -> dict:
    who = await person(client, BAND_MIN + n, f"B{n}")
    if cents:
        async with get_session_factory()() as s:
            await record_user_ledger(
                user_id=who["id"], amount_cents=cents, reason=TOPUP, session=s,
            )
            await s.commit()
    return who


@pytest.fixture
async def buyer(client: AsyncClient) -> dict:
    return await _buyer(client, 1)


async def _practice(master: dict, price: int = PRICE) -> UUID:
    return await practice(
        master, f"BE-419 {uuid4().hex}", datetime.now(UTC) + timedelta(days=7),
        price_cents=price,
    )


# -- The money ----------------------------------------------------------------------


async def _balance(who: dict) -> int:
    """The wallet: the cache of the row and the sum of the journal, one
    number, never below 0."""
    async with get_session_factory()() as s:
        cached = await s.scalar(
            select(User.balance_cents).where(User.id == who["id"])
        )
        journal = await s.scalar(
            select(func.coalesce(func.sum(UserLedger.amount_cents), 0)).where(
                UserLedger.user_id == who["id"]
            )
        )
    assert cached == journal >= 0
    return cached


async def _assert_ledgers_meet() -> None:
    """The three journals of the band, the top-ups left out, sum to 0."""
    band = select(User.id).where(User.telegram_id.between(BAND_MIN, BAND_MAX))
    refs = (
        select(Purchase.id)
        .where(Purchase.user_id.in_(band))
        .union(select(SessionPackage.id).where(SessionPackage.user_id.in_(band)))
    )
    total = 0
    async with get_session_factory()() as s:
        for ledger, *mine in (
            (UserLedger, UserLedger.user_id.in_(band), UserLedger.reason != TOPUP),
            (MasterLedger, MasterLedger.user_id.in_(band)),
            (CompanyLedger, CompanyLedger.reference_id.in_(refs)),
        ):
            total += await s.scalar(
                select(func.coalesce(func.sum(ledger.amount_cents), 0)).where(*mine)
            )
    assert total == 0


async def _booked(who: dict) -> set[UUID]:
    async with get_session_factory()() as s:
        return set(
            await s.scalars(
                select(Booking.practice_id).where(Booking.user_id == who["id"])
            )
        )


# -- The acts -----------------------------------------------------------------------


def _books(who: dict, practice_id: UUID):
    async def call(session: AsyncSession) -> None:
        await bookings_module.create_booking(
            await session.get(User, who["id"]), practice_id, session,
        )

    return call


def _buys_package(who: dict, practice_id: UUID, sessions: int = 2):
    key = uuid4().hex

    async def call(session: AsyncSession) -> None:
        await packages_module.purchase_package(
            session,
            user=await session.get(User, who["id"]),
            practice_id=practice_id,
            sessions=sessions,
            idempotency_key=key,
        )

    return call


async def _refunds_rest(who: dict, admin: dict, practice_id: UUID):
    """A package of the buyer already bought, and the admin's refund of it."""
    async with get_session_factory()() as s:
        await _buys_package(who, practice_id)(s)
        await s.commit()
        package_id = await s.scalar(
            select(SessionPackage.id).where(SessionPackage.user_id == who["id"])
        )

    async def call(session: AsyncSession) -> None:
        await packages_module.refund_remainder(
            session,
            admin=await session.get(User, admin["id"]),
            package_id=package_id,
        )

    return call


async def _confirms(who: dict, practice_id: UUID):
    """A place offered to the buyer from the waitlist, and his yes."""
    now = datetime.now(UTC)
    async with get_session_factory()() as s:
        entry = Waitlist(
            practice_id=practice_id,
            user_id=who["id"],
            position=1,
            status=WaitlistStatus.NOTIFIED.value,
            joined_at=now,
            notified_at=now,
            expires_at=now + timedelta(minutes=30),
        )
        s.add(entry)
        await s.commit()
        entry_id = entry.id

    async def call(session: AsyncSession) -> None:
        await waitlist_module.confirm_waitlist(
            entry_id, await session.get(User, who["id"]), session,
        )

    return call


# Where a booking stands with its row inserted and the buyer's not yet taken.
BOOKING_INSERTED = (bookings_module, "create_purchase_for_booking")


def _assert_both(result: Race) -> None:
    assert_no_deadlock(result)
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error


# -- 1. By the API ------------------------------------------------------------------


async def test_many_bookings_at_once(client: AsyncClient, master: dict) -> None:
    """Eight buyers, four practices each, all at the same moment. A 500
    raises in this client."""
    buyers = [await _buyer(client, n) for n in range(1, 9)]

    async def book(who: dict, practice_id: UUID) -> int:
        resp = await client.post(
            BOOKINGS, json={"practice_id": str(practice_id)}, headers=who["h"],
        )
        return resp.status_code

    for who in buyers:
        four = [await _practice(master) for _ in range(4)]
        assert await asyncio.gather(*(book(who, p) for p in four)) == [201] * 4
        assert await _booked(who) == set(four)
        assert await _balance(who) == WALLET - 4 * PRICE
    await _assert_ledgers_meet()


@pytest.mark.parametrize(("wallet", "passes"), [(3 * PRICE, 3), (PRICE - 1, 0)])
async def test_the_wallet_pays_for_as_many_as_it_holds(
    client: AsyncClient, master: dict, wallet: int, passes: int,
) -> None:
    who = await _buyer(client, 1, wallet)

    async def book(practice_id: UUID) -> tuple[int, str | None]:
        resp = await client.post(
            BOOKINGS, json={"practice_id": str(practice_id)}, headers=who["h"],
        )
        return resp.status_code, resp.json().get("error")

    answers = await asyncio.gather(
        *(book(p) for p in [await _practice(master) for _ in range(5)])
    )
    assert answers.count((201, None)) == passes
    assert answers.count((400, "insufficient_balance")) == 5 - passes
    assert await _balance(who) == wallet - passes * PRICE
    await _assert_ledgers_meet()


async def test_one_practice_twice_and_free_ones(
    client: AsyncClient, master: dict,
) -> None:
    who = await _buyer(client, 1, 0)
    one, two = await _practice(master, 0), await _practice(master, 0)

    async def book(practice_id: UUID) -> int:
        resp = await client.post(
            BOOKINGS, json={"practice_id": str(practice_id)}, headers=who["h"],
        )
        return resp.status_code

    assert sorted(await asyncio.gather(book(one), book(one), book(two))) == [
        201, 201, 409,
    ]
    assert await _balance(who) == 0


# -- 2. A booking against the rest --------------------------------------------------


@pytest.mark.parametrize("first", ["one", "two"])
async def test_two_bookings(
    master: dict, buyer: dict, monkeypatch: pytest.MonkeyPatch, first: str,
) -> None:
    one, two = await _practice(master), await _practice(master)
    order = (one, two) if first == "one" else (two, one)
    result = await race(
        monkeypatch,
        holder=_books(buyer, order[0]),
        pause_in=BOOKING_INSERTED,
        rival=_books(buyer, order[1]),
    )
    _assert_both(result)
    assert await _booked(buyer) == {one, two}
    assert await _balance(buyer) == WALLET - 2 * PRICE
    await _assert_ledgers_meet()


@pytest.mark.parametrize("first", ["booking", "confirmation"])
async def test_a_booking_and_a_place_from_the_waitlist(
    master: dict, buyer: dict, monkeypatch: pytest.MonkeyPatch, first: str,
) -> None:
    one, two = await _practice(master), await _practice(master)
    booking, confirmation = _books(buyer, one), await _confirms(buyer, two)
    holds = first == "booking"
    result = await race(
        monkeypatch,
        holder=booking if holds else confirmation,
        pause_in=(
            BOOKING_INSERTED if holds
            else (waitlist_module, "create_purchase_for_booking")
        ),
        rival=confirmation if holds else booking,
    )
    _assert_both(result)
    assert await _booked(buyer) == {one, two}
    assert await _balance(buyer) == WALLET - 2 * PRICE
    await _assert_ledgers_meet()


@pytest.mark.parametrize("same", [True, False], ids=["same", "other"])
@pytest.mark.parametrize("first", ["booking", "package"])
async def test_a_booking_and_a_package(
    master: dict, buyer: dict, monkeypatch: pytest.MonkeyPatch, first: str,
    same: bool,
) -> None:
    """The package's row references its practice, which the booking of the
    same practice holds: the purchase of the package comes to the practice
    before the buyer. Who comes first decides who pays the session."""
    one = await _practice(master)
    two = one if same else await _practice(master)
    booking, package = _books(buyer, one), _buys_package(buyer, two)
    if first == "booking":
        sides = {"holder": booking, "rival": package, "pause_in": BOOKING_INSERTED}
    else:
        sides = {
            "holder": package, "rival": booking,
            "pause_in": (packages_module, "_buyable_practice"),
        }
    result = await race(monkeypatch, **sides)
    _assert_both(result)
    assert await _booked(buyer) == {one}
    async with get_session_factory()() as s:
        left = await s.scalar(
            select(SessionPackage.sessions_available).where(
                SessionPackage.user_id == buyer["id"]
            )
        )
    paid_by_package = 2 - left
    # Only the booking that made the package wait at its practice comes to
    # the buyer before there is a package.
    assert paid_by_package == (0 if first == "booking" and same else 1)
    assert await _balance(buyer) == WALLET - (3 - paid_by_package) * PRICE
    await _assert_ledgers_meet()


@pytest.mark.parametrize("first", ["booking", "refund"])
async def test_a_booking_and_the_refund_of_a_package(
    client: AsyncClient, master: dict, buyer: dict,
    monkeypatch: pytest.MonkeyPatch, first: str,
) -> None:
    """The booking stops before the buyer's row, the refund passes it and
    closes the package: the wallet pays the session. The other way the same."""
    boss = await person(client, BAND_MIN + 20, "Boss", role=UserRole.ADMIN)
    one = await _practice(master)
    booking, refund = _books(buyer, one), await _refunds_rest(buyer, boss, one)
    assert await _balance(buyer) == WALLET - 2 * PRICE
    if first == "booking":
        sides = {"holder": booking, "rival": refund, "pause_in": BOOKING_INSERTED}
    else:
        sides = {
            "holder": refund, "rival": booking,
            "pause_in": (packages_module, "record_company_ledger"),
        }
    _assert_both(await race(monkeypatch, **sides))
    assert await _balance(buyer) == WALLET - PRICE
    await _assert_ledgers_meet()


async def test_a_package_of_no_practice(client: AsyncClient, buyer: dict) -> None:
    resp = await client.post(
        PACKAGES,
        json={"practice_id": str(uuid4()), "sessions": 1},
        headers={**buyer["h"], "Idempotency-Key": uuid4().hex},
    )
    assert resp.status_code == 404
    assert await _balance(buyer) == WALLET


# -- 3. One after the other ---------------------------------------------------------


@pytest.mark.parametrize("second", ["booking", "confirmation", "package"])
async def test_the_second_decides_by_what_the_first_left(
    client: AsyncClient, master: dict, monkeypatch: pytest.MonkeyPatch, second: str,
) -> None:
    """The money of one act; the first has spent it and has not committed.
    The second waits for it at the buyer's row and is refused."""
    who = await _buyer(client, 1, PRICE)
    one, two = await _practice(master), await _practice(master)
    rival = {
        "booking": lambda: _books(who, two),
        "package": lambda: _buys_package(who, two, 1),
    }
    result = await race(
        monkeypatch,
        holder=_books(who, one),
        pause_in=BOOKING_INSERTED,
        pause="after",
        rival=(
            await _confirms(who, two) if second == "confirmation"
            else rival[second]()
        ),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed, result.holder.error
    assert getattr(result.rival.error, "code", None) == "insufficient_balance"
    assert await _booked(who) == {one}
    assert await _balance(who) == 0
    await _assert_ledgers_meet()


# -- 4. The strength ----------------------------------------------------------------


async def _passes(user_id: UUID, strength: str) -> bool:
    async with get_session_factory()() as s:
        try:
            await s.execute(
                text(f"SELECT 1 FROM users WHERE id = :id FOR {strength} NOWAIT"),
                {"id": user_id},
            )
        except DBAPIError as exc:
            assert "could not obtain lock" in str(exc.orig), exc
            return False
        finally:
            await s.rollback()
    return True


@pytest.mark.parametrize("act", ["purchase", "package", "refund"])
async def test_the_held_buyer_lets_a_reference_pass_and_no_other_writer(
    client: AsyncClient, master: dict, buyer: dict,
    monkeypatch: pytest.MonkeyPatch, act: str,
) -> None:
    """Each money writer, stopped right after it took the buyer."""
    one = await _practice(master)
    if act == "purchase":
        holder, pause_in = _books(buyer, one), (purchase_module, "decide_payer")
    elif act == "package":
        holder, pause_in = _buys_package(buyer, one), (packages_module, "_of_key")
    else:
        boss = await person(client, BAND_MIN + 20, "Boss", role=UserRole.ADMIN)
        holder = await _refunds_rest(buyer, boss, one)
        pause_in = (packages_module, "record_company_ledger")

    async def probe(_session: AsyncSession) -> tuple[bool, bool]:
        return (
            await _passes(buyer["id"], "KEY SHARE"),
            await _passes(buyer["id"], "NO KEY UPDATE"),
        )

    result = await race(monkeypatch, holder=holder, pause_in=pause_in, rival=probe)
    _assert_both(result)
    assert result.rival.result == (True, False)


# -- 5. The key columns -------------------------------------------------------------


async def _prepared(who: dict, act: str, monkeypatch: pytest.MonkeyPatch):
    """The act that writes email or telegram_id, the account made ready for
    it, and the module whose lock it takes first."""
    old, new = f"old{who['id'].hex}@example.test", f"new{who['id'].hex}@example.test"
    telegram_id = BAND_MIN + 1
    linking = act in ("link_telegram", "pending_link")
    async with get_session_factory()() as s:
        user = await s.get(User, who["id"])
        user.email, user.email_verified_at = old, datetime.now(UTC)
        user.password_hash = "x"
        if linking:
            user.telegram_id = None
        await s.commit()

    async def user_of(session: AsyncSession) -> User:
        return await session.get(User, who["id"])

    async def remove_email(session: AsyncSession) -> None:
        await account_module.remove_email(session, await user_of(session))

    async def unlink_telegram(session: AsyncSession) -> None:
        await account_module.unlink_telegram(session, await user_of(session))

    async def link_telegram(session: AsyncSession) -> None:
        await account_module.link_telegram(
            session, await user_of(session),
            telegram_id=telegram_id, username=None, first_name="B",
        )

    async def verify(session: AsyncSession) -> None:
        await email_login_module.verify_complete(
            session, await user_of(session), token="t", code="000000",
        )

    async def pending_link(session: AsyncSession) -> None:
        await pending_module.pending_link_complete(
            SimpleNamespace(attempt="t", code="000000"), None, session,
        )

    async def _none(*_args, **_kwargs) -> None:
        return None

    if act == "verify":
        # comms has answered already: the address is proved.
        async def flow(*_args) -> dict:
            return {"user_id": str(who["id"]), "attempt": "a"}

        async def answer(*_args) -> dict:
            return {"subject": new}

        monkeypatch.setattr(email_login_module, "_load_flow", flow)
        monkeypatch.setattr(email_login_module, "_comms_complete", answer)
        monkeypatch.setattr(
            email_login_module, "_proved", lambda *_args: datetime.now(UTC),
        )
        monkeypatch.setattr(email_login_module, "_drop_flow", _none)
    if act == "pending_link":
        async def complete(**_kwargs) -> tuple[str, str]:
            return old, "pending"

        async def held(_pending: str) -> dict:
            return {
                "telegram_user": {"id": telegram_id, "first_name": "B"},
                "door": "web",
            }

        monkeypatch.setattr(pending_module.email_login, "link_complete", complete)
        monkeypatch.setattr(pending_module.telegram_pending, "peek", held)
        monkeypatch.setattr(pending_module.telegram_pending, "take", _none)
        monkeypatch.setattr(pending_module, "_signed_in", _none)
    call, module, after = {
        "remove_email": (remove_email, account_module, (None, telegram_id)),
        "unlink_telegram": (unlink_telegram, account_module, (old, None)),
        "link_telegram": (link_telegram, account_module, (old, telegram_id)),
        "verify": (verify, email_login_module, (new, telegram_id)),
        "pending_link": (pending_link, pending_module, (old, telegram_id)),
    }[act]
    return call, module, after


@pytest.mark.parametrize("first", ["booking", "account"])
@pytest.mark.parametrize(
    "act",
    ["remove_email", "unlink_telegram", "link_telegram", "verify", "pending_link"],
)
async def test_a_booking_and_a_change_of_the_ways_in(
    master: dict, buyer: dict, monkeypatch: pytest.MonkeyPatch, act: str, first: str,
) -> None:
    """The change stops right after its first lock, before it writes the
    column; the booking stops with its row inserted."""
    one = await _practice(master)
    change, module, after = await _prepared(buyer, act, monkeypatch)
    booking = _books(buyer, one)
    if first == "booking":
        result = await race(
            monkeypatch, holder=booking, pause_in=BOOKING_INSERTED, rival=change,
        )
    else:
        result = await race(
            monkeypatch, holder=change, pause_in=(module, "lock_user_row"),
            pause="after", rival=booking,
        )
    async with get_session_factory()() as s:
        user = await s.get(User, buyer["id"])
        written = (user.email, user.telegram_id)
        # Back into the band, for the cleanup.
        user.telegram_id = BAND_MIN + 1
        await s.commit()
    _assert_both(result)
    assert result.rival_waited
    assert written == after
    assert await _booked(buyer) == {one}
    assert await _balance(buyer) == WALLET - PRICE
