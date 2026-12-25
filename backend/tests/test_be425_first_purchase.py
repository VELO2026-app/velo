# =============================================================================
# BE-425 -- a promo "for the first purchase" is for the first one: a purchase
# not finished yet counts (promos/validation.py, payments/purchase.py)
# =============================================================================
#
# telegram_id band: 83480-83599 (master 83480, buyers from 83481).
#
#   1. another purchase that stands (PENDING, COMPLETED) -> 400, at both
#      routes and in the preview; none, or refunded ones alone -> it passes;
#   2. the check again under the buyer's lock: a booking that waited for the
#      first one's commit is refused, although its own check had passed;
#      where a package pays, the promo is not applied and not asked about;
#   3. bookings at once: one discounted booking at most, whichever way the
#      loser goes (KNOWN CEILING in payments/purchase.py: 400 or, by a
#      deadlock, 500).
# =============================================================================

import asyncio
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session_factory
from app.core.exceptions import BadRequestError
from app.modules.bookings.models import Booking
from app.modules.bookings.service import auto_finalize_practice, create_booking
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import CompanyLedger, Purchase, UserLedger
from app.modules.payments.service import record_user_ledger
from app.modules.practices.models import Practice
from app.modules.promos.models import Promo, PromoType
from app.modules.promos.validation import validate_promo
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, login_user

BAND_MIN, BAND_MAX = 83480, 83599

BOOKINGS = "/api/v1/bookings"
PRACTICES = "/api/v1/practices"
FIRST, ANY = "BE425FIRST", "BE425ANY"
PRICE = 10_000
HALF = PRICE // 2
TOPUP = 100_000


async def _clean(session: AsyncSession) -> None:
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
    await session.execute(delete(Promo).where(Promo.code.like("BE425%")))
    await session.execute(
        delete(CompanyLedger).where(CompanyLedger.reason.like("%BE425%"))
    )
    await session.commit()


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await _clean(db_session)
    yield
    await _clean(db_session)


async def _person(client: AsyncClient, n: int, *, master: bool = False) -> dict:
    auth = await login_user(client, telegram_id=BAND_MIN + n, first_name=f"P{n}")
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        if master:
            (await s.get(User, uid)).role = UserRole.MASTER.value
            s.add(
                MasterProfile(
                    user_id=uid,
                    data={"account": {"status": "verified"}, "profile": {"bio": "m"}},
                )
            )
        else:
            await record_user_ledger(
                user_id=uid, amount_cents=TOPUP, reason="test:topup", session=s
            )
        await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


async def _practice(client: AsyncClient, master: dict, *, price: int = PRICE) -> UUID:
    resp = await client.post(
        PRACTICES,
        json={
            "practice_type": "live",
            "direction": "meditation",
            "difficulty": "beginner",
            "title": f"BE-425 {uuid4().hex[:8]}",
            "scheduled_at": (datetime.now(UTC) + timedelta(days=7)).isoformat(),
            "duration_minutes": 60,
            "timezone": "UTC",
            "is_free": price == 0,
            "price_cents": price,
        },
        headers=master["h"],
    )
    assert resp.status_code == 201, resp.text
    practice_id = UUID(resp.json()["id"])
    resp = await client.patch(
        f"{PRACTICES}/{practice_id}", json={"status": "scheduled"}, headers=master["h"]
    )
    assert resp.status_code == 200, resp.text
    return practice_id


@pytest.fixture
async def master(client: AsyncClient, db_session: AsyncSession) -> dict:
    """The master, and two company promos of 50%: FIRST and ANY."""
    for code in (FIRST, ANY):
        db_session.add(
            Promo(
                code=code,
                type=PromoType.COMPANY.value,
                discount_percent=50,
                used_count=0,
                valid_from=datetime.now(UTC) - timedelta(hours=1),
                first_purchase_only=code == FIRST,
                is_active=True,
            )
        )
    await db_session.commit()
    return await _person(client, 0, master=True)


@pytest.fixture
async def buyer(client: AsyncClient) -> dict:
    return await _person(client, 1)


async def _book(
    client: AsyncClient, person: dict, practice_id: UUID, promo: str | None = FIRST
):
    body = {"practice_id": str(practice_id)}
    if promo is not None:
        body["promo_code"] = promo
    return await client.post(BOOKINGS, json=body, headers=person["h"])


async def _paid(person: dict) -> list[int]:
    """What each purchase of the person cost him, sorted."""
    async with get_session_factory()() as s:
        return sorted(
            await s.scalars(
                select(Purchase.paid_cents).where(Purchase.user_id == person["id"])
            )
        )


async def _used(code: str = FIRST) -> int:
    async with get_session_factory()() as s:
        return await s.scalar(select(Promo.used_count).where(Promo.code == code))


# -- 1. What counts -------------------------------------------------------------


async def test_the_first_booking_takes_the_promo_and_the_second_does_not(
    client: AsyncClient, master: dict, buyer: dict
) -> None:
    one, two = await _practice(client, master), await _practice(client, master)
    assert (await _book(client, buyer, one)).status_code == 201
    assert await _paid(buyer) == [HALF]

    refused = await _book(client, buyer, two)
    assert refused.status_code == 400
    assert "Invalid or expired promo code" in refused.text
    refused = await client.post(
        f"{PRACTICES}/{two}/purchase", json={"promo_code": FIRST}, headers=buyer["h"]
    )
    assert refused.status_code == 400
    refused = await client.post(
        f"{PRACTICES}/{two}/preview-purchase",
        json={"promo_code": FIRST},
        headers=buyer["h"],
    )
    assert refused.status_code == 400
    # Nothing was written by the refusals, and without the promo he books.
    assert (await _paid(buyer), await _used()) == ([HALF], 1)
    assert (await _book(client, buyer, two, promo=None)).status_code == 201


async def test_a_promo_for_any_purchase_is_not_touched(
    client: AsyncClient, master: dict, buyer: dict
) -> None:
    for _ in range(2):
        practice_id = await _practice(client, master)
        assert (await _book(client, buyer, practice_id, ANY)).status_code == 201
    assert (await _paid(buyer), await _used(ANY)) == ([HALF, HALF], 2)


@pytest.mark.parametrize("over", [False, True], ids=["pending", "completed"])
@pytest.mark.parametrize("price", [0, PRICE], ids=["free", "paid"])
async def test_any_purchase_that_stands_counts(
    client: AsyncClient, master: dict, buyer: dict, price: int, over: bool
) -> None:
    """Of a free practice too: what is a purchase has not changed."""
    before = await _practice(client, master, price=price)
    assert (await _book(client, buyer, before, promo=None)).status_code == 201
    if over:
        async with get_session_factory()() as s:
            await auto_finalize_practice(before, s)
            await s.commit()
    async with get_session_factory()() as s:
        status = await s.scalar(
            select(Purchase.status).where(Purchase.user_id == buyer["id"])
        )
    assert status == ("completed" if over else "pending")
    after = await _practice(client, master)
    assert (await _book(client, buyer, after)).status_code == 400


async def test_a_refunded_purchase_does_not_count(
    client: AsyncClient, master: dict, buyer: dict
) -> None:
    one, two = await _practice(client, master), await _practice(client, master)
    booked = await _book(client, buyer, one)
    assert booked.status_code == 201
    gone = await client.delete(f"{BOOKINGS}/{booked.json()['id']}", headers=buyer["h"])
    assert gone.status_code == 200, gone.text
    async with get_session_factory()() as s:
        status = await s.scalar(
            select(Purchase.status).where(Purchase.user_id == buyer["id"])
        )
    assert status == "refunded"
    assert (await _book(client, buyer, two)).status_code == 201


# -- 2. Under the buyer's lock --------------------------------------------------


async def _pid(session: AsyncSession) -> int:
    return await session.scalar(text("SELECT pg_backend_pid()"))


async def _is_blocked(pid: int) -> bool:
    async with get_session_factory()() as s:
        return await s.scalar(
            text("SELECT cardinality(pg_blocking_pids(:pid)) > 0"), {"pid": pid}
        )


async def test_the_booking_that_waited_for_the_first_is_refused(
    client: AsyncClient, master: dict, buyer: dict
) -> None:
    """Both checks before the booking pass; the first holds the buyer when
    the second comes to him, and commits."""
    one, two = await _practice(client, master), await _practice(client, master)
    async with get_session_factory()() as a, get_session_factory()() as b:
        promos = [
            await validate_promo(
                code=FIRST,
                practice=await s.get(Practice, practice_id),
                user_id=buyer["id"],
                session=s,
            )
            for s, practice_id in ((a, one), (b, two))
        ]
        await create_booking(await a.get(User, buyer["id"]), one, a, promo=promos[0])
        user, pid = await b.get(User, buyer["id"]), await _pid(b)
        second = asyncio.create_task(create_booking(user, two, b, promo=promos[1]))
        for _ in range(500):
            if second.done() or await _is_blocked(pid):
                break
            await asyncio.sleep(0.01)
        assert not second.done(), "the second booking did not wait for the first"
        await a.commit()
        with pytest.raises(BadRequestError, match="Invalid or expired promo code"):
            await asyncio.wait_for(second, 10)
        await b.rollback()
    assert (await _paid(buyer), await _used()) == ([HALF], 1)
    async with get_session_factory()() as s:
        booked = list(
            await s.scalars(
                select(Booking.practice_id).where(Booking.user_id == buyer["id"])
            )
        )
        debits = list(
            await s.scalars(
                select(UserLedger.amount_cents).where(
                    UserLedger.user_id == buyer["id"], UserLedger.amount_cents < 0
                )
            )
        )
    assert (booked, debits) == ([one], [-HALF])


async def test_where_a_package_pays_the_promo_is_not_asked_about(
    client: AsyncClient, master: dict, buyer: dict
) -> None:
    """The check under the lock is of a promo that applies: a package pays
    the whole price without it (WHO PAYS), another purchase or none."""
    one, two = await _practice(client, master), await _practice(client, master)
    assert (await _book(client, buyer, one, promo=None)).status_code == 201
    bought = await client.post(
        "/api/v1/packages",
        json={"practice_id": str(two), "sessions": 3},
        headers={**buyer["h"], "Idempotency-Key": f"be425-{uuid4().hex}"},
    )
    assert bought.status_code == 201, bought.text
    async with get_session_factory()() as s:
        promo = await s.scalar(select(Promo).where(Promo.code == FIRST))
        booking = await create_booking(
            await s.get(User, buyer["id"]), two, s, promo=promo
        )
        purchase = await s.get(Purchase, booking.purchase_id)
        assert purchase.package_id == UUID(bought.json()["id"])
        assert (purchase.promo_id, purchase.paid_cents) == (None, PRICE)
        await s.commit()
    assert await _used() == 0


# -- 3. At once -----------------------------------------------------------------


async def test_bookings_at_once_take_the_promo_once(
    client: AsyncClient, master: dict
) -> None:
    """Every buyer books two practices at the same moment. One passes with
    the discount; the other is refused, or rolled back by Postgres as the
    victim of a deadlock (BE-419) -- the suite's client raises what a client
    of the network gets as a 500."""

    async def go(person: dict, practice_id: UUID) -> int:
        try:
            return (await _book(client, person, practice_id)).status_code
        except DBAPIError as exc:
            assert "deadlock detected" in str(exc.orig), exc
            return 500

    buyers = [await _person(client, 10 + n) for n in range(8)]
    for person in buyers:
        pair = [await _practice(client, master) for _ in range(2)]
        won, lost = sorted(await asyncio.gather(*(go(person, p) for p in pair)))
        assert won == 201 and lost in (400, 500), (won, lost)
        assert await _paid(person) == [HALF]
    assert await _used() == len(buyers)
