# =============================================================================
# VELO -- BE-336: an outcome corrected to not_billable refunds the purchase
# =============================================================================
# Band 79980-80019 (the BE-336 handoff, telegram_id_bands.py).
#
# The money follows the outcome an admin aims at (bookings/outcome_service.py
# header; owner 10.12): not_billable refunds a completed purchase with money
# as an early cancel does, out of available (payments/refund.py D); a
# refunded purchase with money cannot be made billable again; a purchase
# without money moves nothing; a master or curator whose available does not
# cover his part refuses the correction, nothing written. One test per row
# of the BE-336 gate's table, every kind of purchase with money, the three
# ledgers summed to 0 and the cached balances checked after each, and the
# races: two admins, a correction and a withdrawal, a correction and a
# purchase of the same person -- each in both orders.
#
# THE PLATFORM'S SHARE IS SET HERE, 15: the sums below are written for it.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.bookings.outcome_service as outcome_module
import app.modules.payments.purchase as purchase_module
import app.modules.payments.refund as refund_module
import app.modules.withdrawals.service as withdrawal_module
from app.core.audit import AuditLog
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.exceptions import ConflictError, VeloError
from app.core.instance_time import instance_day
from app.modules.admin.finance.report import month_report
from app.modules.bookings.models import Booking
from app.modules.bookings.outcome_models import SessionOutcome, SessionOutcomeRow
from app.modules.bookings.outcome_service import (
    correct_session_outcome,
    record_session_outcome,
)
from app.modules.bookings.service import (
    auto_finalize_practice,
    cancel_booking,
    create_booking,
)
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import (
    CompanyLedger,
    MasterLedger,
    Purchase,
    PurchaseStatus,
    UserLedger,
)
from app.modules.payments.service import (
    _sum_master_balances,
    record_master_ledger,
    record_user_ledger,
)
from app.modules.practices.models import Practice
from app.modules.promos.models import Promo, PromoType
from app.modules.schools.models import School, SchoolMember, SchoolMemberKind
from app.modules.users.models import User, UserRole
from app.modules.withdrawals.service import create_withdrawal
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 79980, 80019

BOOKINGS = "/api/v1/bookings"
PRACTICES = "/api/v1/practices"
OUTCOME = "/api/v1/admin/bookings/{}/outcome"
PROMO_PREFIX = "BE336"
PLATFORM = 15
PRICE = 10_000


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


async def _clean(session: AsyncSession) -> None:
    await session.execute(delete(Promo).where(Promo.code.like(f"{PROMO_PREFIX}%")))
    await session.commit()
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
    await session.commit()


@pytest.fixture(autouse=True)
async def _cleanup(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncGenerator[None, None]:
    monkeypatch.setattr(settings, "platform_share_percent", PLATFORM)
    monkeypatch.setattr(settings, "min_withdrawal_cents", 1)
    monkeypatch.setattr(settings, "withdrawal_fee_cents", 0)
    await _clean(db_session)
    yield
    await _clean(db_session)


async def _person(
    client: AsyncClient,
    n: int,
    *,
    role: UserRole | None = None,
    name: str = "P",
) -> dict:
    auth = await login_user(client, telegram_id=BAND_MIN + n, first_name=name)
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        if role is not None:
            (await s.get(User, uid)).role = role.value
        if role is UserRole.MASTER:
            s.add(
                MasterProfile(
                    user_id=uid,
                    data={
                        "account": {"status": "verified"},
                        "profile": {"bio": "m"},
                        "payout": {"method": "card", "card": "4111"},
                    },
                )
            )
        await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    """An admin; master M; curator C, a master too; buyers B and D."""
    world = {
        "admin": await _person(client, 0, role=UserRole.ADMIN, name="Olena"),
        "m": await _person(client, 1, role=UserRole.MASTER, name="Iryna"),
        "c": await _person(client, 2, role=UserRole.MASTER, name="Sofiia"),
        "b": await _person(client, 3, name="Pavlo"),
        "d": await _person(client, 4, name="Marta"),
    }
    for key in ("b", "d", "c"):
        async with get_session_factory()() as s:
            await record_user_ledger(
                user_id=world[key]["id"],
                amount_cents=100_000,
                reason="test:topup",
                session=s,
            )
            await s.commit()
    return world


async def _school(curator: dict, share: int, *, closed: bool = False) -> UUID:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=curator["id"],
            name=f"S{uuid4().hex[:8]}",
            is_closed=closed,
            share_percent=share,
        )
        s.add(school)
        await s.commit()
        return school.id


async def _practice(
    client: AsyncClient,
    master: dict,
    *,
    school_id: UUID | None = None,
    price: int = PRICE,
    at: timedelta = timedelta(days=7),
) -> UUID:
    body = {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": f"BE-336 {uuid4().hex[:8]}",
        "scheduled_at": (datetime.now(UTC) + at).isoformat(),
        "duration_minutes": 60,
        "timezone": "UTC",
        "is_free": price == 0,
        "price_cents": price,
    }
    resp = await client.post(PRACTICES, json=body, headers=master["h"])
    assert resp.status_code == 201, resp.text
    practice_id = UUID(resp.json()["id"])
    resp = await client.patch(
        f"{PRACTICES}/{practice_id}",
        json={"status": "scheduled"},
        headers=master["h"],
    )
    assert resp.status_code == 200, resp.text
    if school_id is not None:
        async with get_session_factory()() as s:
            await s.execute(
                update(Practice)
                .where(Practice.id == practice_id)
                .values(school_id=school_id)
            )
            await s.commit()
    return practice_id


async def _promo(kind: PromoType, percent: int, master: dict | None = None) -> str:
    code = f"{PROMO_PREFIX}{uuid4().hex[:6]}".upper()
    async with get_session_factory()() as s:
        s.add(
            Promo(
                code=code,
                type=kind.value,
                discount_percent=percent,
                master_id=master["id"] if master is not None else None,
                used_count=0,
                valid_from=datetime.now(UTC) - timedelta(hours=1),
                is_active=True,
            )
        )
        await s.commit()
    return code


async def _book(
    client: AsyncClient,
    person: dict,
    practice_id: UUID,
    promo: str | None = None,
) -> UUID:
    body: dict = {"practice_id": str(practice_id)}
    if promo is not None:
        body["promo_code"] = promo
    resp = await client.post(BOOKINGS, json=body, headers=person["h"])
    assert resp.status_code == 201, resp.text
    return UUID(resp.json()["id"])


async def _finalize(practice_id: UUID) -> None:
    async with get_session_factory()() as s:
        await auto_finalize_practice(practice_id, s)
        await s.commit()


async def _cancel(person: dict, booking_id: UUID) -> None:
    async with get_session_factory()() as s:
        await cancel_booking(booking_id, await s.get(User, person["id"]), s)
        await s.commit()


async def _purchase(booking_id: UUID) -> Purchase:
    async with get_session_factory()() as s:
        return (
            await s.execute(select(Purchase).where(Purchase.booking_id == booking_id))
        ).scalar_one()


async def _outcome(booking_id: UUID) -> str:
    async with get_session_factory()() as s:
        return await s.scalar(
            select(SessionOutcomeRow.outcome).where(
                SessionOutcomeRow.booking_id == booking_id
            )
        )


async def _correct(
    client: AsyncClient,
    world: dict,
    booking_id: UUID,
    outcome: str,
):
    return await client.patch(
        OUTCOME.format(booking_id),
        json={"outcome": outcome, "reason": "agreed with the psychologist"},
        headers=world["admin"]["h"],
    )


async def _balance(person: dict) -> int:
    async with get_session_factory()() as s:
        return (await s.get(User, person["id"])).balance_cents


async def _available(person: dict) -> int:
    async with get_session_factory()() as s:
        return (await s.get(MasterProfile, person["id"])).available_cents


async def _set_available(person: dict, amount: int) -> None:
    """Leave the master `amount` available: the rest held, as a withdrawal
    holds it (withdrawals/service.py, its two rows)."""
    surplus = await _available(person) - amount
    async with get_session_factory()() as s:
        for value, frozen in ((-surplus, False), (surplus, True)):
            await record_master_ledger(
                user_id=person["id"],
                amount_cents=value,
                reason=f"withdrawal_hold:test-{uuid4().hex[:6]}",
                is_frozen=frozen,
                session=s,
            )
        await s.commit()


async def _ledger_rows(practice_id: UUID) -> int:
    pattern = f"%practice={practice_id}%"
    total = 0
    async with get_session_factory()() as s:
        for model in (UserLedger, MasterLedger, CompanyLedger):
            total += await s.scalar(
                select(func.count())
                .select_from(model)
                .where(model.reason.like(pattern))
            )
    return total


async def _ledgers_sum(practice_id: UUID) -> int:
    pattern = f"%practice={practice_id}%"
    total = 0
    async with get_session_factory()() as s:
        for model in (UserLedger, MasterLedger, CompanyLedger):
            total += await s.scalar(
                select(func.coalesce(func.sum(model.amount_cents), 0)).where(
                    model.reason.like(pattern)
                )
            )
    return total


async def _titled(practice_id: UUID, person: dict) -> int:
    """The person's income of this practice: his titled rows' sum."""
    async with get_session_factory()() as s:
        return await s.scalar(
            select(func.coalesce(func.sum(MasterLedger.amount_cents), 0)).where(
                MasterLedger.user_id == person["id"],
                MasterLedger.practice_id == practice_id,
                MasterLedger.title.isnot(None),
            )
        )


async def _caches_hold(*people: dict) -> None:
    """Each master's cached balances are his ledger's sums."""
    async with get_session_factory()() as s:
        for person in people:
            profile = await s.get(MasterProfile, person["id"])
            assert (profile.frozen_cents, profile.available_cents) == tuple(
                await _sum_master_balances(person["id"], s)
            )


async def _audits(event: str, target: UUID) -> list[dict]:
    async with get_session_factory()() as s:
        rows = (
            await s.execute(
                select(AuditLog)
                .where(AuditLog.event == event, AuditLog.target_id == target)
                .order_by(AuditLog.created_at)
            )
        ).scalars()
        return [row.data for row in rows]


async def _completed(
    client: AsyncClient,
    world: dict,
    *,
    school_id: UUID | None = None,
    promo: str | None = None,
    price: int = PRICE,
    buyer: str = "b",
) -> tuple[UUID, UUID]:
    """A purchase of B, completed by the practice's end: (practice, booking)."""
    practice_id = await _practice(client, world["m"], school_id=school_id, price=price)
    booking = await _book(client, world[buyer], practice_id, promo)
    await _finalize(practice_id)
    assert (await _purchase(booking)).status == PurchaseStatus.COMPLETED.value
    return practice_id, booking


# ---------------------------------------------------------------------------
# 5.1 -- a completed purchase with money is refunded, each kind
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "case",
    [
        "no_promo",
        "master_promo",
        "company_promo",
        "company_promo_100",
        "school",
        "school_share_0",
        "curator_is_master",
    ],
)
async def test_not_billable_refunds_each_kind_of_purchase(
    client: AsyncClient,
    world: dict,
    case: str,
) -> None:
    """The buyer gets paid_cents back; the purchase is REFUNDED; the three
    ledgers of the practice sum to 0, the master's and the curator's
    income of it is 0, their caches are their ledgers' sums."""
    m, c, b = world["m"], world["c"], world["b"]
    school_id = promo = None
    if case == "master_promo":
        promo = await _promo(PromoType.MASTER, 50, m)
    elif case == "company_promo":
        promo = await _promo(PromoType.COMPANY, 50)
    elif case == "company_promo_100":
        promo = await _promo(PromoType.COMPANY, 100)
    elif case == "school":
        school_id = await _school(c, 10)
    elif case == "school_share_0":
        school_id = await _school(c, 0)
    elif case == "curator_is_master":
        school_id = await _school(m, 10)
    practice_id, booking = await _completed(
        client,
        world,
        school_id=school_id,
        promo=promo,
    )
    bought = await _purchase(booking)
    before = await _balance(b)
    resp = await _correct(client, world, booking, "not_billable")
    assert resp.status_code == 200, resp.text
    refunded = await _purchase(booking)
    assert refunded.status == PurchaseStatus.REFUNDED.value
    assert refunded.commission_cents == bought.commission_cents
    assert await _balance(b) == before + bought.paid_cents
    assert await _outcome(booking) == "not_billable"
    assert await _ledgers_sum(practice_id) == 0
    assert await _titled(practice_id, m) == 0
    assert await _titled(practice_id, c) == 0
    await _caches_hold(m, c)
    (audit,) = await _audits("purchase_refunded", refunded.id)
    assert (audit["trigger"], audit["refunded_cents"]) == (
        "outcome_corrected",
        bought.paid_cents,
    )
    assert await _audits("session_outcome_corrected", booking) == [
        {
            "from": "no_show",
            "to": "not_billable",
            "reason": "agreed with the psychologist",
        },
    ]
    if case == "company_promo_100":
        assert bought.paid_cents == 0 and bought.amount_cents == PRICE


async def test_a_late_cancel_is_refunded_before_and_after_the_practice_ends(
    client: AsyncClient,
    world: dict,
) -> None:
    """A late cancel completes the purchase before the practice ends; its
    money is available, and the refund takes it from there. The practice's
    end, after, unfreezes the late cancel's frozen pair -- 0 -- and the
    ledgers and caches still hold."""
    m, b = world["m"], world["b"]
    practice_id = await _practice(client, m, at=timedelta(hours=2))
    booking = await _book(client, b, practice_id)
    await _cancel(b, booking)
    assert await _outcome(booking) == "late_cancel"
    resp = await _correct(client, world, booking, "not_billable")
    assert resp.status_code == 200, resp.text
    assert (await _purchase(booking)).status == PurchaseStatus.REFUNDED.value
    await _finalize(practice_id)
    assert await _ledgers_sum(practice_id) == 0
    assert await _titled(practice_id, m) == 0
    await _caches_hold(m)


async def test_the_month_report_sees_no_money_of_it(
    client: AsyncClient,
    world: dict,
) -> None:
    """BE-250: a refunded purchase is no B2C revenue."""
    practice_id, booking = await _completed(client, world)
    async with get_session_factory()() as s:
        at = (await s.get(Practice, practice_id)).scheduled_at
    month = instance_day(at).strftime("%Y-%m")

    async def revenue() -> int:
        async with get_session_factory()() as s:
            report = await month_report(s, month)
        (b2c,) = [seg for seg in report.segments if seg.segment == "b2c"]
        return b2c.revenue_cents

    assert await revenue() >= PRICE
    was = await revenue()
    assert (await _correct(client, world, booking, "not_billable")).status_code == 200
    assert await revenue() == was - PRICE


# ---------------------------------------------------------------------------
# 5.2 -- a purchase without money moves nothing
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("case", ["company_pays", "free", "master_promo_100"])
async def test_a_purchase_without_money_moves_nothing(
    client: AsyncClient,
    world: dict,
    case: str,
) -> None:
    """The company's booking (BE-317), a free practice, a master's promo of
    100%: the outcome changes, both ways; no ledger row, the purchase stays
    COMPLETED."""
    m, b = world["m"], world["b"]
    school_id = promo = None
    price = PRICE
    if case == "company_pays":
        school_id = await _school(world["c"], 0, closed=True)
        async with get_session_factory()() as s:
            s.add(
                SchoolMember(
                    school_id=school_id,
                    user_id=b["id"],
                    kind=SchoolMemberKind.STUDENT.value,
                )
            )
            await s.commit()
    elif case == "free":
        price = 0
    else:
        promo = await _promo(PromoType.MASTER, 100, m)
    practice_id, booking = await _completed(
        client,
        world,
        school_id=school_id,
        promo=promo,
        price=price,
    )
    rows = await _ledger_rows(practice_id)
    for outcome in ("not_billable", "attended"):
        resp = await _correct(client, world, booking, outcome)
        assert resp.status_code == 200, resp.text
        assert await _outcome(booking) == outcome
    assert await _ledger_rows(practice_id) == rows
    assert (await _purchase(booking)).status == PurchaseStatus.COMPLETED.value


async def test_a_booking_without_a_purchase_is_corrected_both_ways(
    client: AsyncClient,
    world: dict,
) -> None:
    """The seed's booking (scripts/seed.py ensure_booking): no purchase, no
    money -- the outcome moves both ways."""
    practice_id = await _practice(client, world["m"])
    async with get_session_factory()() as s:
        booking = Booking(
            practice_id=practice_id, user_id=world["d"]["id"], status="attended"
        )
        s.add(booking)
        await s.flush()
        practice = await s.get(Practice, practice_id)
        await record_session_outcome(s, booking, practice, SessionOutcome.ATTENDED)
        await s.commit()
        booking_id = booking.id
    for outcome in ("not_billable", "attended"):
        resp = await _correct(client, world, booking_id, outcome)
        assert resp.status_code == 200, resp.text
    assert await _ledger_rows(practice_id) == 0


# ---------------------------------------------------------------------------
# 5.3 -- not billable back to billable
# ---------------------------------------------------------------------------


async def test_money_given_back_cannot_be_billable_again(
    client: AsyncClient,
    world: dict,
) -> None:
    """An early cancel, and a correction's refund: 409 outcome_money_refunded,
    the outcome and the ledgers as they were."""
    m, b = world["m"], world["b"]
    early = await _practice(client, m)
    cancelled = await _book(client, b, early)
    await _cancel(b, cancelled)
    _, corrected = await _completed(client, world)
    assert (await _correct(client, world, corrected, "not_billable")).status_code == 200
    for booking in (cancelled, corrected):
        rows = await _ledger_rows((await _purchase(booking)).practice_id)
        for outcome in ("attended", "late_cancel", "no_show"):
            resp = await _correct(client, world, booking, outcome)
            assert resp.status_code == 409, resp.text
            assert resp.json()["error"] == "outcome_money_refunded"
        assert await _outcome(booking) == "not_billable"
        assert await _ledger_rows((await _purchase(booking)).practice_id) == rows


async def test_a_refund_without_money_can_be_billable_again(
    client: AsyncClient,
    world: dict,
) -> None:
    """The company's booking cancelled early -- REFUNDED of 0: back to
    billable is allowed."""
    b = world["b"]
    school_id = await _school(world["c"], 0, closed=True)
    async with get_session_factory()() as s:
        s.add(
            SchoolMember(
                school_id=school_id,
                user_id=b["id"],
                kind=SchoolMemberKind.STUDENT.value,
            )
        )
        await s.commit()
    practice_id = await _practice(client, world["m"], school_id=school_id)
    booking = await _book(client, b, practice_id)
    await _cancel(b, booking)
    purchase = await _purchase(booking)
    assert (purchase.status, purchase.company_school_id) == (
        PurchaseStatus.REFUNDED.value,
        school_id,
    )
    resp = await _correct(client, world, booking, "attended")
    assert resp.status_code == 200, resp.text


# ---------------------------------------------------------------------------
# The same outcome again; billable to billable
# ---------------------------------------------------------------------------


async def test_the_same_outcome_again_writes_nothing(
    client: AsyncClient,
    world: dict,
) -> None:
    """no_show again: no row, no audit. not_billable again after the
    refund: no money. attended -> no_show: the outcome, no money."""
    practice_id, booking = await _completed(client, world)
    rows = await _ledger_rows(practice_id)
    assert (await _correct(client, world, booking, "no_show")).status_code == 200
    assert await _audits("session_outcome_corrected", booking) == []
    assert (await _correct(client, world, booking, "attended")).status_code == 200
    assert (await _correct(client, world, booking, "no_show")).status_code == 200
    assert await _ledger_rows(practice_id) == rows
    assert (await _correct(client, world, booking, "not_billable")).status_code == 200
    rows = await _ledger_rows(practice_id)
    balance = await _balance(world["b"])
    assert (await _correct(client, world, booking, "not_billable")).status_code == 200
    assert await _ledger_rows(practice_id) == rows
    assert await _balance(world["b"]) == balance
    assert len(await _audits("session_outcome_corrected", booking)) == 3


async def test_not_billable_again_refunds_a_row_corrected_before(
    client: AsyncClient,
    world: dict,
) -> None:
    """A row corrected to not_billable before BE-336, its purchase still
    completed with money: the same not_billable refunds it -- no event of
    the outcome (it did not change), the purchase's event."""
    practice_id, booking = await _completed(client, world)
    async with get_session_factory()() as s:
        await s.execute(
            update(SessionOutcomeRow)
            .where(SessionOutcomeRow.booking_id == booking)
            .values(outcome="not_billable")
        )
        await s.commit()
    assert (await _correct(client, world, booking, "not_billable")).status_code == 200
    purchase = await _purchase(booking)
    assert purchase.status == PurchaseStatus.REFUNDED.value
    assert await _audits("session_outcome_corrected", booking) == []
    assert len(await _audits("purchase_refunded", purchase.id)) == 1
    assert await _ledgers_sum(practice_id) == 0


# ---------------------------------------------------------------------------
# 5.4 -- nothing to refund with
# ---------------------------------------------------------------------------


async def _not_written(booking: UUID, practice_id: UUID, rows: int) -> None:
    assert await _outcome(booking) == "no_show"
    assert (await _purchase(booking)).status == PurchaseStatus.COMPLETED.value
    assert await _ledger_rows(practice_id) == rows
    assert await _audits("session_outcome_corrected", booking) == []


@pytest.mark.parametrize("short", ["master", "curator", "curator_is_master"])
async def test_a_part_not_covered_refuses_and_writes_nothing(
    client: AsyncClient,
    world: dict,
    short: str,
) -> None:
    """The master's part is credit - school - platform, the curator's the
    school's share; a curator who is the master, both. A cent short: 409
    refund_exceeds_available naming him, nothing written; exactly enough:
    refunded."""
    m, c = world["m"], world["c"]
    curator = m if short == "curator_is_master" else c
    school_id = await _school(curator, 10)
    practice_id, booking = await _completed(client, world, school_id=school_id)
    purchase = await _purchase(booking)
    school, platform = purchase.school_share_cents, purchase.commission_cents
    owner, part = {
        "master": (m, PRICE - school - platform),
        "curator": (c, school),
        "curator_is_master": (m, PRICE - platform),
    }[short]
    await _set_available(owner, part - 1)
    rows = await _ledger_rows(practice_id)
    resp = await _correct(client, world, booking, "not_billable")
    assert resp.status_code == 409, resp.text
    body = resp.json()
    assert body["error"] == "refund_exceeds_available"
    assert (body["user_id"], body["needed_cents"], body["available_cents"]) == (
        str(owner["id"]),
        part,
        part - 1,
    )
    await _not_written(booking, practice_id, rows)
    await _set_available(owner, part)
    resp = await _correct(client, world, booking, "not_billable")
    assert resp.status_code == 200, resp.text
    assert await _available(owner) == 0
    assert await _ledgers_sum(practice_id) == 0
    await _caches_hold(m, c)


# ---------------------------------------------------------------------------
# 5.5 -- races
# ---------------------------------------------------------------------------


def _correction(world: dict, booking: UUID, outcome: SessionOutcome):
    async def call(session: AsyncSession):
        admin = await session.get(User, world["admin"]["id"])
        return await correct_session_outcome(session, booking, outcome, "r", admin)

    return call


@pytest.mark.parametrize(
    "rival_outcome",
    [SessionOutcome.NOT_BILLABLE, SessionOutcome.ATTENDED],
)
async def test_two_admins_correct_one_booking(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
    rival_outcome: SessionOutcome,
) -> None:
    """The holder refunds and stands; the rival waits on the outcome's row
    and finds what the holder left: not_billable again -- nothing; billable
    -- 409 outcome_money_refunded. One refund."""
    practice_id, booking = await _completed(client, world)
    before = await _balance(world["b"])
    result = await race(
        monkeypatch,
        holder=_correction(world, booking, SessionOutcome.NOT_BILLABLE),
        pause_in=(outcome_module, "refund_completed_purchase"),
        pause="after",
        rival=_correction(world, booking, rival_outcome),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed
    if rival_outcome is SessionOutcome.NOT_BILLABLE:
        assert result.rival.committed
    else:
        assert isinstance(result.rival.error, ConflictError)
        assert result.rival.error.code == "outcome_money_refunded"
    assert await _balance(world["b"]) == before + PRICE
    assert await _ledgers_sum(practice_id) == 0


@pytest.mark.parametrize("first", ["correction", "withdrawal"])
async def test_a_correction_and_a_withdrawal_do_not_spend_twice(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
    first: str,
) -> None:
    """The master withdraws all he has while the correction refunds: one of
    them waits on his profile and finds the other done -- the withdrawal
    is short (400), or the refund is (409). His available never goes
    below 0."""
    m = world["m"]
    practice_id, booking = await _completed(client, world)
    everything = await _available(m)

    async def withdraw(session: AsyncSession):
        # As the route has it: the profile of get_current_master, read in
        # its own short session (auth/dependencies.py), not this one.
        async with get_session_factory()() as own:
            profile = await own.get(MasterProfile, m["id"])
        user = await session.get(User, m["id"])
        return await create_withdrawal(user, profile, everything, session)

    correction = _correction(world, booking, SessionOutcome.NOT_BILLABLE)
    if first == "correction":
        result = await race(
            monkeypatch,
            holder=correction,
            pause_in=(refund_module, "lock_ledger_owners"),
            pause="after",
            rival=withdraw,
        )
        assert result.holder.committed
        assert "Insufficient available balance" in str(result.rival.error)
    else:
        result = await race(
            monkeypatch,
            holder=withdraw,
            pause_in=(withdrawal_module, "record_master_ledger"),
            pause="after",
            rival=correction,
        )
        assert result.holder.committed
        assert isinstance(result.rival.error, VeloError)
        assert (result.rival.error.status_code, result.rival.error.code) == (
            409,
            "refund_exceeds_available",
        )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert await _available(m) >= 0
    assert await _ledgers_sum(practice_id) == 0
    await _caches_hold(m)


@pytest.mark.parametrize("first", ["correction", "purchase"])
async def test_a_correction_and_a_purchase_of_the_same_person(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
    first: str,
) -> None:
    """The refund takes the buyer's row before the master's profile, as the
    purchase does (refund.py D): a purchase of the same person from the
    same master, at the same moment, waits or is waited on -- no deadlock
    (BE-353 is the other refunds' cycle)."""
    b = world["b"]
    _, booking = await _completed(client, world)
    other = await _practice(client, world["m"])

    async def buy(session: AsyncSession):
        user = await session.get(User, b["id"])
        return (await create_booking(user, other, session)).id

    correction = _correction(world, booking, SessionOutcome.NOT_BILLABLE)
    if first == "correction":
        result = await race(
            monkeypatch,
            holder=correction,
            pause_in=(refund_module, "lock_ledger_owners"),
            pause="after",
            rival=buy,
        )
    else:
        result = await race(
            monkeypatch,
            holder=buy,
            pause_in=(purchase_module, "decide_payer"),
            pause="after",
            rival=correction,
        )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed, (
        result.holder.error,
        result.rival.error,
    )
    assert (await _purchase(booking)).status == PurchaseStatus.REFUNDED.value
