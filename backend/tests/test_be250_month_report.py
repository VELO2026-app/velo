# =============================================================================
# VELO -- BE-250: the month report -- revenue B2B and B2C, costs, margin
# =============================================================================
# Band 79780-79819 (the line's plan, telegram_id_bands.py).
#
# One test per state of the BE-250 gate (the report maps them): B2B as the
# sum of the invoices of both halves; B2C as the money of completed
# purchases, by the outcome's kind, whatever its segment and outcome; the
# sessions; the costs as BE-249's accruals; the margin, shares, changes and
# the series; the route.
#
# THE WORLD: outcomes and purchases are written as the system writes them,
# practices as rows. The report counts the whole instance, not one band, so
# the month is September 2023 in Europe/Kyiv (UTC+3 then) and its series
# April..September 2023 -- months no other file of the suite counts in. The
# catalog rows are named be250_* and removed around every test (an active
# kind left behind would make other files' practices require one, BE-318);
# so are the prices and rates this file set.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime
from itertools import count
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, event, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_engine, get_session_factory
from app.core.exceptions import ConflictError
from app.modules.admin.finance.invoices import half_of, list_invoices
from app.modules.admin.finance.report import month_report
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import SessionOutcome, SessionOutcomeRow
from app.modules.bookings.outcome_service import correct_session_outcome
from app.modules.finance.events import set_event_terms
from app.modules.finance.models import FinancePrice, InvoiceMark, PriceKind
from app.modules.finance.prices import set_price
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import MasterLedger, Purchase, PurchaseStatus
from app.modules.payments.service import record_master_ledger
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.practices.service_kind_models import PracticeServiceKind
from app.modules.schools.models import School
from app.modules.schools.service import delete_school
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, login_user

BAND_MIN, BAND_MAX = 79780, 79819
# People made as rows take the band's top.
_ROWS_FROM = BAND_MIN + 10
_row_numbers = count()

REPORT = "/api/v1/admin/finance/report"
ACCRUALS = "/api/v1/admin/finance/accruals"
MONTH, PREVIOUS = "2023-09", "2023-08"
SERIES = ["2023-04", "2023-05", "2023-06", "2023-07", "2023-08", "2023-09"]
SEP_5 = datetime(2023, 9, 5, 10, 0, tzinfo=UTC)
SEP_20 = datetime(2023, 9, 20, 10, 0, tzinfo=UTC)
AUG_10 = datetime(2023, 8, 10, 10, 0, tzinfo=UTC)
# 21:30 UTC is 00:30 the next day in Kyiv (UTC+3 in summer).
AUG_31_LATE = datetime(2023, 8, 31, 21, 30, tzinfo=UTC)  # 1 September in Kyiv
SEP_30_LATE = datetime(2023, 9, 30, 21, 30, tzinfo=UTC)  # 1 October in Kyiv
LONG_AGO = date(2023, 1, 1)

WEBINAR = "be250_webinar"
CONSULTATION = "be250_consultation"
GROUP = "be250_group"

A, L, N, X = (
    SessionOutcome.ATTENDED,
    SessionOutcome.LATE_CANCEL,
    SessionOutcome.NO_SHOW,
    SessionOutcome.NOT_BILLABLE,
)


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


async def _clean(session: AsyncSession) -> None:
    band_users = select(User.id).where(User.telegram_id.between(BAND_MIN, BAND_MAX))
    band_schools = select(School.id).where(School.curator_user_id.in_(band_users))
    await session.execute(
        delete(InvoiceMark).where(InvoiceMark.company_id.in_(band_schools))
    )
    await session.execute(
        delete(FinancePrice).where(
            or_(
                FinancePrice.set_by_user_id.in_(band_users),
                FinancePrice.target_id.in_(band_users),
                FinancePrice.target_id.in_(band_schools),
            )
        )
    )
    await session.execute(
        delete(MasterLedger).where(MasterLedger.user_id.in_(band_users))
    )
    # Committed before the helper: full_cleanup_range opens with a rollback.
    await session.commit()
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
    await session.execute(
        delete(PracticeServiceKind).where(PracticeServiceKind.value.like("be250_%"))
    )
    await session.commit()


@pytest.fixture(autouse=True)
async def _cleanup(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncGenerator[None, None]:
    monkeypatch.setattr(settings, "timezone", "Europe/Kyiv")
    await _clean(db_session)
    yield
    await _clean(db_session)


async def _person(
    client: AsyncClient, n: int, *, role: UserRole | None = None, name: str = "P",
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
                    data={"account": {"status": "verified"}, "profile": {
                        "display_name": "Test Master",
                        "bio": "m",
                    }},
                )
            )
        await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    """An admin, two masters, a person, and the catalog: the webinar (billed
    per event), the consultation and the group."""
    async with get_session_factory()() as s:
        s.add_all(
            [
                PracticeServiceKind(
                    value=WEBINAR, label="Вебінар", display_order=2,
                    billed_per_event=True,
                ),
                PracticeServiceKind(
                    value=CONSULTATION, label="Консультація", display_order=1,
                ),
                PracticeServiceKind(value=GROUP, label="Група", display_order=3),
            ]
        )
        await s.commit()
    return {
        "admin": await _person(client, 0, role=UserRole.ADMIN, name="Olena"),
        "m1": await _person(client, 1, role=UserRole.MASTER, name="Iryna"),
        "m2": await _person(client, 2, role=UserRole.MASTER, name="Bohdan"),
        "u": await _person(client, 3, name="Pavlo"),
    }


async def _row_user(name: str = "E") -> UUID:
    """A person made as a row of the band -- no login needed."""
    async with get_session_factory()() as s:
        user = User(
            telegram_id=_ROWS_FROM + next(_row_numbers) % 30, first_name=name,
        )
        s.add(user)
        await s.commit()
        return user.id


async def _school(curator: dict, *, closed: bool = True) -> UUID:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=curator["id"], name=f"S{uuid4().hex[:8]}",
            is_closed=closed,
        )
        s.add(school)
        await s.commit()
        return school.id


async def _practice(
    master: dict,
    at: datetime = SEP_5,
    *,
    school: UUID | None = None,
    kind: str | None = CONSULTATION,
    status: PracticeStatus = PracticeStatus.COMPLETED,
) -> UUID:
    async with get_session_factory()() as s:
        practice = Practice(
            master_id=master["id"],
            practice_type="live",
            status=status.value,
            title=f"P {uuid4().hex[:8]}",
            scheduled_at=at,
            duration_minutes=60,
            timezone="UTC",
            is_free=True,
            price_cents=0,
            audience_kind="public",
            school_id=school,
            service_kind=kind,
            data={},
        )
        s.add(practice)
        await s.commit()
        return practice.id


async def _booking(
    practice: UUID,
    master: dict,
    outcome: SessionOutcome = A,
    at: datetime = SEP_5,
    *,
    segment: str = "b2c",
    school: UUID | None = None,
    kind: str | None = None,
    paid: int | None = None,
    discount: int = 0,
    status: PurchaseStatus = PurchaseStatus.COMPLETED,
) -> UUID:
    """A booking of a new person, its outcome as the system writes it --
    `kind` is the outcome's snapshot of the practice's kind -- and, when
    `paid` is given, its purchase. A B2B outcome's purchase is the
    company's (BE-317), and the company's purchase holds no money of the
    buyer: its CHECK refuses one with `paid` above 0."""
    who = await _row_user()
    async with get_session_factory()() as s:
        booking = Booking(
            practice_id=practice, user_id=who, status=BookingStatus.ATTENDED.value,
        )
        s.add(booking)
        await s.flush()
        s.add(
            SessionOutcomeRow(
                booking_id=booking.id,
                practice_id=practice,
                user_id=who,
                master_id=master["id"],
                school_id=school,
                segment=segment,
                direction=None,
                service_kind=kind,
                session_at=at,
                outcome=SessionOutcome(outcome).value,
                decided_by="system",
            )
        )
        if paid is not None:
            s.add(
                Purchase(
                    user_id=who,
                    practice_id=practice,
                    booking_id=booking.id,
                    amount_cents=paid + discount,
                    discount_cents=discount,
                    paid_cents=paid,
                    currency=settings.currency,
                    commission_cents=0,
                    platform_share_percent=0,
                    school_share_percent=0,
                    company_school_id=school if segment == "b2b" else None,
                    status=status.value,
                )
            )
        await s.commit()
        return booking.id


async def _sessions(
    master: dict,
    outcomes: list[SessionOutcome],
    at: datetime = SEP_5,
    *,
    company: UUID | None = None,
    kind: str | None = CONSULTATION,
    paid: int | None = None,
) -> UUID:
    """A practice and one booking per outcome: B2B for a company, else
    B2C."""
    practice = await _practice(master, at, school=company, kind=kind)
    for outcome in outcomes:
        await _booking(
            practice, master, outcome, at,
            segment="b2b" if company is not None else "b2c",
            school=company, kind=kind, paid=paid,
        )
    return practice


async def _set(world: dict, kind: PriceKind, target: UUID | None, day: date, amount):
    async with get_session_factory()() as s:
        await set_price(
            s,
            admin=await s.get(User, world["admin"]["id"]),
            kind=kind,
            target_id=target,
            effective_from=day,
            amount_cents=amount,
        )
        await s.commit()


async def _company_price(world: dict, company: UUID, day: date, amount: int) -> None:
    await _set(world, PriceKind.COMPANY_PRICE, company, day, amount)


async def _rate(world: dict, master: dict, day: date, amount: int) -> None:
    await _set(world, PriceKind.MASTER_RATE, master["id"], day, amount)


async def _event_terms(world: dict, practice: UUID, **changes) -> None:
    async with get_session_factory()() as s:
        await set_event_terms(
            s,
            admin=await s.get(User, world["admin"]["id"]),
            practice_id=practice,
            changes=changes,
        )
        await s.commit()


async def _report(client: AsyncClient, world: dict, month: str = MONTH) -> dict:
    resp = await client.get(
        REPORT, params={"month": month}, headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def _segment(body: dict, name: str) -> dict:
    return next(s for s in body["segments"] if s["segment"] == name)


def _kinds(body: dict) -> dict:
    return {
        row["service_kind"]: row for row in _segment(body, "b2c")["service_kinds"]
    }


# ---------------------------------------------------------------------------
# The empty month and the route
# ---------------------------------------------------------------------------


async def test_an_empty_month_is_200_with_zeros_and_both_segments(
    client: AsyncClient, world: dict,
) -> None:
    body = await _report(client, world)
    assert body["month"] == MONTH and body["currency"] == settings.currency
    assert [s["segment"] for s in body["segments"]] == ["b2b", "b2c"]
    for segment in body["segments"]:
        assert (segment["sessions"], segment["events"], segment["revenue_cents"]) == (
            0, 0, 0,
        )
        assert (segment["share_pct"], segment["change_pct"]) == (None, None)
        assert segment["service_kinds"] == []
    assert (body["revenue_cents"], body["revenue_change_pct"]) == (0, None)
    assert (body["billable_sessions"], body["late_cancel_and_no_show_sessions"]) == (
        0, 0,
    )
    assert (body["companies_without_price"], body["masters_without_rate"]) == (0, 0)
    assert (body["master_costs_cents"], body["master_costs_share_pct"]) == (0, None)
    assert (body["margin_cents"], body["margin_share_pct"]) == (0, None)
    assert body["margin_change_pct"] is None
    assert body["series"] == [
        {"month": m, "revenue_cents": 0, "margin_cents": 0} for m in SERIES
    ]


@pytest.mark.parametrize(
    "month", ["2023-13", "2023-9", "2023-09-01", "1999-12", "2101-01", "sept", ""],
)
async def test_a_month_of_another_form_is_422(
    client: AsyncClient, world: dict, month: str,
) -> None:
    resp = await client.get(
        REPORT, params={"month": month}, headers=world["admin"]["h"],
    )
    assert resp.status_code == 422


async def test_no_month_is_422_and_the_report_is_the_admins(
    client: AsyncClient, world: dict,
) -> None:
    assert (await client.get(REPORT, headers=world["admin"]["h"])).status_code == 422
    for who in ("m1", "u"):
        resp = await client.get(
            REPORT, params={"month": MONTH}, headers=world[who]["h"],
        )
        assert resp.status_code == 403
    assert (await client.get(REPORT, params={"month": MONTH})).status_code == 401


# ---------------------------------------------------------------------------
# B2B -- the invoices of both halves
# ---------------------------------------------------------------------------


async def _invoices_of_the_month() -> tuple[int, int, int, set[str]]:
    """(sessions, events, amount, companies missing a price) of every
    invoice of both halves of MONTH, as the invoices screen shows them."""
    async with get_session_factory()() as s:
        halves = [await list_invoices(s, half_of(MONTH, h)) for h in (1, 2)]
    rows = [row for half in halves for row in half.items]
    return (
        sum(r.sessions for r in rows),
        sum(r.events for r in rows),
        sum(r.amount_cents for r in rows if r.amount_cents is not None),
        {str(r.company_id) for r in rows if r.price_state == "missing"},
    )


async def test_b2b_is_the_sum_of_the_invoices_of_both_halves(
    client: AsyncClient, world: dict,
) -> None:
    """Sessions at the price of their day (it changes on the 16th), an event
    at its agreed price, its bookings no session; a second company priced
    from the 16th only -- its first half is out, a priced event of that half
    with it, and the company counted."""
    m1, m2 = world["m1"], world["m2"]
    acme = await _school(m2)
    beta = await _school(m2)
    await _company_price(world, acme, LONG_AGO, 1000)
    await _company_price(world, acme, date(2023, 9, 16), 1200)
    await _company_price(world, beta, date(2023, 9, 16), 700)
    await _sessions(m1, [A, L, N], SEP_5, company=acme)
    await _sessions(m1, [A, A], SEP_20, company=acme)
    webinar = await _practice(m1, SEP_20, school=acme, kind=WEBINAR)
    for _ in range(3):
        await _booking(webinar, m1, A, SEP_20, segment="b2b", school=acme, kind=WEBINAR)
    await _event_terms(world, webinar, price_cents=20000)
    await _sessions(m2, [A], SEP_5, company=beta)
    beta_event = await _practice(m2, SEP_5, school=beta, kind=WEBINAR)
    await _event_terms(world, beta_event, price_cents=3000)
    await _sessions(m2, [A, N], SEP_20, company=beta)

    sessions, events, amount, missing = await _invoices_of_the_month()
    b2b = _segment(body := await _report(client, world), "b2b")
    assert (b2b["sessions"], b2b["events"], b2b["revenue_cents"]) == (
        sessions, events, amount,
    )
    assert (sessions, events, missing) == (8, 2, {str(beta)})
    # 3 x 1000 + 2 x 1200 + 20 000 (acme), 2 x 700 (beta's second half);
    # beta's first half misses a price -- its event's 3 000 is not in it.
    assert amount == 3000 + 2400 + 20000 + 1400
    assert body["companies_without_price"] == 1
    # acme's late cancel and no-show, beta's no-show.
    assert body["late_cancel_and_no_show_sessions"] == 3
    assert b2b["service_kinds"] == []


@pytest.mark.parametrize(
    ("terms", "revenue", "missing"),
    [({}, 0, 1), ({"price_cents": 0}, 0, 0), ({"price_cents": 5000}, 5000, 0)],
    ids=["no-price", "price-0", "priced"],
)
async def test_an_event_without_bookings_by_its_agreed_price(
    client: AsyncClient, world: dict, terms: dict, revenue: int, missing: int,
) -> None:
    company = await _school(world["m2"])
    event_id = await _practice(world["m1"], SEP_5, school=company, kind=WEBINAR)
    if terms:
        await _event_terms(world, event_id, **terms)
    body = await _report(client, world)
    b2b = _segment(body, "b2b")
    assert (b2b["sessions"], b2b["events"], b2b["revenue_cents"]) == (0, 1, revenue)
    assert body["companies_without_price"] == missing


async def test_the_month_is_the_instances_by_the_day_of_kyiv(
    client: AsyncClient, world: dict,
) -> None:
    """21:30 UTC of 31 August is 1 September; of 30 September, 1 October."""
    company = await _school(world["m2"])
    await _company_price(world, company, LONG_AGO, 100)
    await _sessions(world["m1"], [A], AUG_31_LATE, company=company)
    await _sessions(world["m1"], [A, A], SEP_30_LATE, company=company)
    await _sessions(world["m1"], [A], AUG_31_LATE, kind=GROUP, paid=300)
    await _sessions(world["m1"], [A], SEP_30_LATE, kind=GROUP, paid=500)
    body = await _report(client, world)
    assert _segment(body, "b2b")["revenue_cents"] == 100
    assert _kinds(body)[GROUP]["revenue_cents"] == 300
    assert body["billable_sessions"] == 2


# ---------------------------------------------------------------------------
# B2C -- the money of completed purchases
# ---------------------------------------------------------------------------


async def test_b2c_counts_the_money_paid_by_purchase_status(
    client: AsyncClient, world: dict,
) -> None:
    """Completed -- its paid_cents (a late cancel included); refunded -- 0;
    a free practice -- a session without money; a promo -- what was paid,
    not the discount."""
    m1 = world["m1"]
    practice = await _practice(m1, SEP_5)
    await _booking(practice, m1, A, kind=CONSULTATION, paid=1000)
    await _booking(practice, m1, L, kind=CONSULTATION, paid=1000)
    await _booking(
        practice, m1, X, kind=CONSULTATION, paid=1000,
        status=PurchaseStatus.REFUNDED,
    )
    await _booking(practice, m1, A, kind=CONSULTATION, paid=0)
    await _booking(practice, m1, A, kind=CONSULTATION, paid=600, discount=400)
    body = await _report(client, world)
    b2c = _segment(body, "b2c")
    assert (b2c["sessions"], b2c["revenue_cents"]) == (4, 2600)
    assert body["late_cancel_and_no_show_sessions"] == 1
    row = _kinds(body)[CONSULTATION]
    assert (row["label"], row["sessions"], row["revenue_cents"]) == (
        "Консультація", 4, 2600,
    )


async def test_at_the_launch_b2c_has_sessions_and_no_money(
    client: AsyncClient, world: dict,
) -> None:
    """GooDo before the app's payments: outcomes without a purchase."""
    await _sessions(world["m1"], [A, N, A])
    b2c = _segment(await _report(client, world), "b2c")
    assert (b2c["sessions"], b2c["revenue_cents"]) == (3, 0)


async def test_the_kinds_by_the_snapshot_in_the_catalogs_order(
    client: AsyncClient, world: dict,
) -> None:
    """By the outcome's snapshot, a retired kind by its label, sessions
    without a kind last with no label; an open webinar is ordinary B2C in
    its kind's row."""
    m1 = world["m1"]
    await _sessions(m1, [A], kind=GROUP, paid=300)
    await _sessions(m1, [A, A], kind=CONSULTATION, paid=100)
    await _sessions(m1, [A], kind=None, paid=50)
    await _sessions(m1, [A, N], kind=WEBINAR, paid=200)
    async with get_session_factory()() as s:
        group = await s.scalar(
            select(PracticeServiceKind).where(PracticeServiceKind.value == GROUP)
        )
        group.is_active = False
        await s.commit()
    body = await _report(client, world)
    rows = _segment(body, "b2c")["service_kinds"]
    assert [(r["service_kind"], r["label"]) for r in rows] == [
        (CONSULTATION, "Консультація"),
        (WEBINAR, "Вебінар"),
        (GROUP, "Група"),
        (None, None),
    ]
    assert [(r["sessions"], r["revenue_cents"]) for r in rows] == [
        (2, 200), (2, 400), (1, 300), (1, 50),
    ]
    assert sum(r["revenue_cents"] for r in rows) == _segment(body, "b2c")[
        "revenue_cents"
    ]
    assert _segment(body, "b2b")["events"] == 0


async def test_an_outcome_corrected_to_not_billable_takes_its_money_out_of_b2c(
    client: AsyncClient, world: dict,
) -> None:
    """attended -> not_billable, the purchase completed with money: the
    purchase is refunded -- no session, no money in B2C. not_billable ->
    attended, the purchase refunded with money: refused, 409
    outcome_money_refunded -- the report sees neither.

    Until BE-336 the correction moved no money: the first kept its 900 in
    B2C as a completed purchase with no session, the second became a
    session with no money, and this test held both as they stood. BE-336
    (owner 10.12) makes the money follow the outcome: a correction to not
    billable refunds the purchase as an early cancel does, and a refunded
    purchase's outcome cannot be made billable again."""
    m1 = world["m1"]
    practice = await _practice(m1, SEP_5)
    kept = await _booking(practice, m1, A, kind=CONSULTATION, paid=900)
    refunded = await _booking(
        practice, m1, X, kind=CONSULTATION, paid=700,
        status=PurchaseStatus.REFUNDED,
    )
    async with get_session_factory()() as s:
        # The helper writes the purchase without its rows: the master is
        # given the available balance the completion would have left him,
        # which the refund takes back.
        await record_master_ledger(
            user_id=m1["id"], amount_cents=900, reason="test:completed",
            is_frozen=False, session=s,
        )
        admin = await s.get(User, world["admin"]["id"])
        await correct_session_outcome(s, kept, X, "no session", admin)
        with pytest.raises(ConflictError) as refused:
            await correct_session_outcome(s, refunded, A, "was there", admin)
        assert refused.value.code == "outcome_money_refunded"
        await s.commit()
    async with get_session_factory()() as s:
        status = await s.scalar(
            select(Purchase.status).where(Purchase.booking_id == kept)
        )
        assert status == PurchaseStatus.REFUNDED.value
    b2c = _segment(await _report(client, world), "b2c")
    assert (b2c["sessions"], b2c["revenue_cents"]) == (0, 0)


async def test_the_companys_session_is_b2b_without_money_and_one_past_its_limit_b2c(
    client: AsyncClient, world: dict,
) -> None:
    """A priced practice of a company: the session the company pays is B2B
    -- in its invoice, no money of the employee; the session past its limit
    the employee paid in the app is B2C -- his money, and no session of
    the company.

    Until BE-317 this test built one session both ways -- the employee's
    money in B2C and his session B2B in the company's invoice: every
    booking of a company's student was B2B then, whoever paid it, and a
    priced practice took the practice's price from him as well. BE-317
    decides who pays at the booking: the company -- B2B, a purchase of 0;
    the employee -- B2C, his money. A B2B session with the employee's money
    cannot be built any more (the purchase's CHECK)."""
    company = await _school(world["m2"])
    await _company_price(world, company, LONG_AGO, 1000)
    practice = await _practice(world["m1"], SEP_5, school=company)
    await _booking(
        practice, world["m1"], A, segment="b2b", school=company,
        kind=CONSULTATION, paid=0,
    )
    await _booking(practice, world["m1"], A, kind=CONSULTATION, paid=400)
    body = await _report(client, world)
    b2b, b2c = _segment(body, "b2b"), _segment(body, "b2c")
    assert (b2b["sessions"], b2b["revenue_cents"]) == (1, 1000)
    assert (b2c["sessions"], b2c["revenue_cents"]) == (1, 400)
    assert _kinds(body)[CONSULTATION]["sessions"] == 1
    assert body["billable_sessions"] == 2


async def test_a_paid_booking_of_a_company_event_is_money_and_no_session(
    client: AsyncClient, world: dict,
) -> None:
    """A B2C outcome of a company event: the company pays the event whole,
    the booking is no session; what was paid for it is B2C money.

    Reachable after BE-317: the booking of one who is no student of the
    company -- its curator, any person of velo, whom closed_school_clause
    leaves the school as it always was -- is his own (company_limits/
    service.py decide_payer), at the practice's price."""
    m1 = world["m1"]
    company = await _school(world["m2"])
    webinar = await _practice(m1, SEP_5, school=company, kind=WEBINAR)
    await _event_terms(world, webinar, price_cents=10000)
    await _booking(webinar, m1, A, kind=WEBINAR, paid=250)
    body = await _report(client, world)
    b2b, b2c = _segment(body, "b2b"), _segment(body, "b2c")
    assert (b2b["sessions"], b2b["events"], b2b["revenue_cents"]) == (0, 1, 10000)
    assert (b2c["sessions"], b2c["revenue_cents"]) == (0, 250)
    assert body["billable_sessions"] == 0


# ---------------------------------------------------------------------------
# Costs -- BE-249's accruals of the month
# ---------------------------------------------------------------------------


async def test_the_costs_are_the_accruals_of_the_month(
    client: AsyncClient, world: dict,
) -> None:
    """The known accruals, and a master without a rate counted, not summed
    -- the totals of BE-249's own route for the month."""
    m1, m2 = world["m1"], world["m2"]
    await _rate(world, m1, LONG_AGO, 600)
    company = await _school(m2)
    await _sessions(m1, [A, L, N], kind=CONSULTATION)
    await _sessions(m1, [A], company=company)
    webinar = await _practice(m1, SEP_20, school=company, kind=WEBINAR)
    await _event_terms(world, webinar, rate_cents=5000)
    await _sessions(m2, [A, A])  # m2 has no rate
    body = await _report(client, world)
    totals = (
        await client.get(
            ACCRUALS, params={"month": MONTH}, headers=world["admin"]["h"],
        )
    ).json()["totals"]
    assert body["master_costs_cents"] == totals["accrued_cents"] == 4 * 600 + 5000
    assert body["masters_without_rate"] == totals["masters_without_rate"] == 1


async def test_a_company_deleted_after_its_event_bills_its_bookings_as_sessions(
    client: AsyncClient, world: dict,
) -> None:
    """The school is deleted, the practice is public: no company event any
    more, so its two B2B bookings are sessions -- of the company of their
    snapshot at its price, as the accruals pay them per session.

    Until BE-361 this test was "a cost without revenue", the known state of
    the BE-250 gate: the invoice left the bookings out by their kind alone
    and found no event, while the accruals counted them per session -- true
    of the code then. BE-361 made the invoice read the predicate the
    accruals read (finance/events.py not_company_event_clause), and the
    month now has the revenue of what it pays."""
    m1, m2 = world["m1"], world["m2"]
    await _rate(world, m1, LONG_AGO, 600)
    company = await _school(m2)
    await _company_price(world, company, LONG_AGO, 1500)
    webinar = await _practice(m1, SEP_5, school=company, kind=WEBINAR)
    for _ in range(2):
        await _booking(
            webinar, m1, A, SEP_5, segment="b2b", school=company, kind=WEBINAR,
        )
    await _event_terms(world, webinar, price_cents=20000, rate_cents=5000)
    before = await _report(client, world)
    assert (before["revenue_cents"], before["master_costs_cents"]) == (20000, 5000)
    async with get_session_factory()() as s:
        await delete_school(m2["id"], company, s)
        await s.commit()
    after = await _report(client, world)
    b2b = _segment(after, "b2b")
    assert (b2b["sessions"], b2b["events"], b2b["revenue_cents"]) == (2, 0, 2 * 1500)
    assert after["companies_without_price"] == 0
    assert after["master_costs_cents"] == 2 * 600
    assert after["margin_cents"] == 2 * 1500 - 2 * 600


# ---------------------------------------------------------------------------
# Margin, shares, changes, the series
# ---------------------------------------------------------------------------


async def test_shares_changes_and_the_series(
    client: AsyncClient, world: dict,
) -> None:
    """August: B2C 1000, cost 300. September: B2B 3000, B2C 1000, cost 600.
    Shares of the month's revenue, changes against August."""
    m1 = world["m1"]
    company = await _school(world["m2"])
    await _company_price(world, company, LONG_AGO, 1000)
    await _rate(world, m1, LONG_AGO, 300)
    await _sessions(m1, [A], AUG_10, kind=CONSULTATION, paid=1000)
    await _sessions(m1, [A], SEP_5, kind=CONSULTATION, paid=1000)
    await _sessions(m1, [A, A, A], SEP_20, company=company)
    await _rate(world, m1, date(2023, 9, 1), 150)
    body = await _report(client, world)
    b2b, b2c = _segment(body, "b2b"), _segment(body, "b2c")
    assert body["revenue_cents"] == 4000
    assert (b2b["share_pct"], b2c["share_pct"]) == (75, 25)
    # B2B had nothing in August: no base.
    assert (b2b["change_pct"], b2c["change_pct"]) == (None, 0)
    assert _kinds(body)[CONSULTATION]["share_pct"] == 25
    assert _kinds(body)[CONSULTATION]["change_pct"] == 0
    assert body["revenue_change_pct"] == 300
    assert body["master_costs_cents"] == 4 * 150
    assert body["master_costs_share_pct"] == 15
    assert (body["margin_cents"], body["margin_share_pct"]) == (3400, 85)
    # August's margin: 1000 - 300.
    assert body["margin_change_pct"] == round((3400 - 700) / 700 * 100)
    assert body["billable_sessions"] == 4
    assert body["series"] == [
        {"month": m, "revenue_cents": r, "margin_cents": g}
        for m, r, g in zip(
            SERIES, [0, 0, 0, 0, 1000, 4000], [0, 0, 0, 0, 700, 3400], strict=True,
        )
    ]


async def test_a_negative_margin_and_no_change_against_a_negative_one(
    client: AsyncClient, world: dict,
) -> None:
    """At the launch: costs, no money. September's margin is negative and
    its share too; August's was negative -- no base for a change."""
    m1 = world["m1"]
    await _rate(world, m1, LONG_AGO, 500)
    await _sessions(m1, [A], AUG_10)
    await _sessions(m1, [A, A], SEP_5)
    await _sessions(m1, [A], SEP_5, paid=400)
    body = await _report(client, world)
    assert (body["revenue_cents"], body["master_costs_cents"]) == (400, 1500)
    assert (body["margin_cents"], body["margin_share_pct"]) == (-1100, -275)
    assert body["master_costs_share_pct"] == 375
    assert body["margin_change_pct"] is None
    assert body["revenue_change_pct"] is None
    assert body["series"][-2:] == [
        {"month": PREVIOUS, "revenue_cents": 0, "margin_cents": -500},
        {"month": MONTH, "revenue_cents": 400, "margin_cents": -1100},
    ]


# ---------------------------------------------------------------------------
# The number of queries
# ---------------------------------------------------------------------------


async def _selects(session_month: str) -> int:
    statements: list[str] = []

    def seen(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    engine = get_engine().sync_engine
    event.listen(engine, "before_cursor_execute", seen)
    try:
        async with get_session_factory()() as s:
            await month_report(s, session_month)
    finally:
        event.remove(engine, "before_cursor_execute", seen)
    return sum(1 for st in statements if st.lstrip().upper().startswith("SELECT"))


async def test_the_queries_do_not_grow_with_the_sessions(
    client: AsyncClient, world: dict,
) -> None:
    """The same statements for a month of one session of each kind and for
    a month of many: none per session, none per master."""
    m1, m2 = world["m1"], world["m2"]
    company = await _school(m2)
    await _company_price(world, company, LONG_AGO, 100)
    await _rate(world, m1, LONG_AGO, 100)
    await _rate(world, m2, LONG_AGO, 100)
    webinar = await _practice(m1, SEP_5, school=company, kind=WEBINAR)
    await _event_terms(world, webinar, price_cents=1000, rate_cents=100)
    await _sessions(m1, [A], SEP_5, company=company)
    await _sessions(m1, [A], SEP_5, paid=100)
    few = await _selects(MONTH)
    await _sessions(m1, [A, L, N, A], SEP_20, company=company)
    await _sessions(m2, [A, A, N], SEP_20, paid=100)
    await _sessions(m2, [A, A], SEP_20, kind=GROUP, paid=50)
    second = await _practice(m2, SEP_20, school=company, kind=WEBINAR)
    await _event_terms(world, second, price_cents=1000, rate_cents=100)
    many = await _selects(MONTH)
    assert few == many
