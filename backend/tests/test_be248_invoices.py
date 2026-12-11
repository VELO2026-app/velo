# =============================================================================
# VELO -- BE-248: invoices to companies by half-month, the mark, the price lock
# =============================================================================
# Band 79520-79559 (free window 79520-79999, telegram_id_bands.py).
#
# One test per row of the BE-248 gate's table of states (the report maps
# them). The outcomes are written as bookings/outcome_service.py writes a
# B2B one -- a booking on a practice of the company, segment b2b, school_id
# the company, session_at the practice's moment -- and corrected through
# correct_session_outcome itself.
#
# THE TIME ZONE IS SET HERE, Europe/Kyiv (UTC+2 in March 2025): the machine's
# passport names its own, and the days of a half depend on it.
#
# THE TABLES WITHOUT FKS (finance_prices, invoice_marks) are cleaned by the
# companies this file made -- including the ones it deleted -- before the
# band's users, whose deletion takes the schools, practices and outcomes.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.admin.finance.invoices as invoices_module
import app.modules.finance.prices as prices_module
from app.core.audit import AuditLog
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.exceptions import ConflictError
from app.core.instance_time import instance_day, instance_day_bounds, instance_today
from app.modules.admin.finance.invoices import half_of, set_invoice_issued
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import SessionOutcome, SessionOutcomeRow
from app.modules.bookings.outcome_service import correct_session_outcome
from app.modules.finance.models import FinancePrice, InvoiceMark, PriceKind
from app.modules.finance.prices import set_price
from app.modules.masters.models import MasterProfile
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.schools.models import School
from app.modules.schools.service import delete_school
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 79520, 79559

INVOICES = "/api/v1/admin/finance/invoices"
PRICE = "/api/v1/admin/finance/companies/{}/price"

# A half long past: March 2025, days 1-15 (Kyiv, UTC+2).
MONTH, HALF = "2025-03", 1
P = {"month": MONTH, "half": HALF}
IN_HALF = datetime(2025, 3, 5, 10, 0, tzinfo=UTC)
H1_START, H1_END = date(2025, 3, 1), date(2025, 3, 15)

_made: list[UUID] = []


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


async def _clean(session: AsyncSession) -> None:
    band_users = select(User.id).where(User.telegram_id.between(BAND_MIN, BAND_MAX))
    band_schools = select(School.id).where(School.curator_user_id.in_(band_users))
    await session.execute(
        delete(InvoiceMark).where(
            or_(
                InvoiceMark.company_id.in_(band_schools),
                InvoiceMark.company_id.in_(_made or [uuid4()]),
            )
        )
    )
    await session.execute(
        delete(FinancePrice).where(
            or_(
                FinancePrice.target_id.in_(band_schools),
                FinancePrice.target_id.in_(_made or [uuid4()]),
            )
        )
    )
    # Committed before the helper: full_cleanup_range opens with a rollback.
    await session.commit()
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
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
    _made.clear()


async def _person(
    client: AsyncClient,
    n: int,
    *,
    role: UserRole | None = None,
    name: str = "P",
) -> dict:
    auth = await login_user(client, telegram_id=BAND_MIN + n, first_name=name)
    uid = UUID(auth["user"]["id"])
    if role is not None:
        async with get_session_factory()() as s:
            (await s.get(User, uid)).role = role.value
            await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    admin = await _person(client, 0, role=UserRole.ADMIN, name="Olena")
    master = await _person(client, 1, role=UserRole.MASTER, name="Iryna")
    async with get_session_factory()() as s:
        s.add(
            MasterProfile(
                user_id=master["id"],
                data={"account": {"status": "verified"}, "profile": {"bio": "m"}},
            )
        )
        await s.commit()
    member = await _person(client, 2, name="Pavlo")
    return {"admin": admin, "master": master, "member": member}


async def _company(world: dict, *, name: str | None = None) -> UUID:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=world["master"]["id"],
            name=name or f"C{uuid4().hex[:8]}",
            is_closed=True,
        )
        s.add(school)
        await s.commit()
        _made.append(school.id)
        return school.id


async def _session(
    world: dict,
    company: UUID,
    at: datetime,
    outcome: SessionOutcome = SessionOutcome.ATTENDED,
    *,
    member: UUID | None = None,
    title: str | None = None,
    segment: str = "b2b",
) -> UUID:
    """One booking on a practice of the company and its outcome, as the
    system writes a B2B one. Returns the booking."""
    async with get_session_factory()() as s:
        practice = Practice(
            master_id=world["master"]["id"],
            practice_type="live",
            status=PracticeStatus.COMPLETED.value,
            # A master holds one practice per (title, moment).
            title=title or f"Session {uuid4().hex[:8]}",
            scheduled_at=at,
            duration_minutes=50,
            timezone="UTC",
            is_free=True,
            price_cents=0,
            audience_kind="public",
            school_id=company,
            data={},
        )
        s.add(practice)
        await s.flush()
        who = member or world["member"]["id"]
        booking = Booking(
            practice_id=practice.id,
            user_id=who,
            status=BookingStatus.ATTENDED.value,
        )
        s.add(booking)
        await s.flush()
        s.add(
            SessionOutcomeRow(
                booking_id=booking.id,
                practice_id=practice.id,
                user_id=who,
                master_id=world["master"]["id"],
                school_id=company if segment == "b2b" else None,
                segment=segment,
                direction=None,
                session_at=at,
                outcome=SessionOutcome(outcome).value,
                decided_by="system",
            )
        )
        await s.commit()
        return booking.id


async def _price(world: dict, company: UUID, day: date, amount: int) -> None:
    async with get_session_factory()() as s:
        await set_price(
            s,
            admin=await s.get(User, world["admin"]["id"]),
            kind=PriceKind.COMPANY_PRICE,
            target_id=company,
            effective_from=day,
            amount_cents=amount,
        )
        await s.commit()


async def _correct(world: dict, booking: UUID, outcome: SessionOutcome) -> None:
    async with get_session_factory()() as s:
        await correct_session_outcome(
            s,
            booking,
            outcome,
            "corrected",
            await s.get(User, world["admin"]["id"]),
        )
        await s.commit()


async def _list(client: AsyncClient, world: dict, **params) -> dict:
    resp = await client.get(INVOICES, params=params or P, headers=world["admin"]["h"])
    assert resp.status_code == 200, resp.text
    return resp.json()


def _item(body: dict, company: UUID) -> dict | None:
    return next((i for i in body["items"] if i["company_id"] == str(company)), None)


async def _detail(client: AsyncClient, world: dict, company: UUID, **params) -> dict:
    resp = await client.get(
        f"{INVOICES}/{company}",
        params=params or P,
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _mark(
    client: AsyncClient,
    world: dict,
    company: UUID,
    issued: bool = True,
    **params,
):
    return await client.put(
        f"{INVOICES}/{company}",
        params=params or P,
        json={"issued": issued},
        headers=world["admin"]["h"],
    )


async def _marks(company: UUID) -> list[InvoiceMark]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(InvoiceMark).where(InvoiceMark.company_id == company)
                )
            ).scalars()
        )


async def _audits(company: UUID, event: str) -> list[AuditLog]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(AuditLog).where(
                        AuditLog.event == event,
                        AuditLog.target_id == company,
                    )
                )
            ).scalars()
        )


async def _set_price_http(
    client: AsyncClient,
    world: dict,
    company: UUID,
    day: date,
    amount: int,
):
    return await client.post(
        PRICE.format(company),
        json={"amount_cents": amount, "effective_from": day.isoformat()},
        headers=world["admin"]["h"],
    )


# ---------------------------------------------------------------------------
# The request
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "params",
    [
        pytest.param({"half": 1}, id="no-month"),
        pytest.param({"month": "2025-03"}, id="no-half"),
        pytest.param({"month": "2025-3", "half": 1}, id="month-form"),
        pytest.param({"month": "2025-13", "half": 1}, id="month-13"),
        pytest.param({"month": "2025-00", "half": 1}, id="month-00"),
        pytest.param({"month": "1999-12", "half": 1}, id="year-before"),
        pytest.param({"month": "2101-01", "half": 1}, id="year-after"),
        pytest.param({"month": "2025-03-01", "half": 1}, id="a-day"),
        pytest.param({"month": "2025-03", "half": 3}, id="half-3"),
        pytest.param({"month": "2025-03", "half": 0}, id="half-0"),
        pytest.param({"month": "2025-03", "half": "1.0"}, id="half-float"),
        pytest.param({"month": "2025-03", "half": "a"}, id="half-text"),
        pytest.param({"month": "2025-03", "half": "01"}, id="half-padded"),
    ],
)
async def test_a_malformed_period_is_422_everywhere(
    client: AsyncClient,
    world: dict,
    params: dict,
) -> None:
    company = await _company(world)
    h = world["admin"]["h"]
    assert (await client.get(INVOICES, params=params, headers=h)).status_code == 422
    assert (
        await client.get(f"{INVOICES}/{company}", params=params, headers=h)
    ).status_code == 422
    assert (
        await client.put(
            f"{INVOICES}/{company}",
            params=params,
            json={"issued": True},
            headers=h,
        )
    ).status_code == 422
    assert await _marks(company) == []


@pytest.mark.parametrize(("month", "half"), [("2000-01", 1), ("2100-12", 2)])
async def test_the_edge_years_are_served(
    client: AsyncClient,
    world: dict,
    month: str,
    half: int,
) -> None:
    body = await _list(client, world, month=month, half=half)
    assert body["period_end"] >= body["period_start"]


@pytest.mark.parametrize(
    "body",
    [
        pytest.param({}, id="empty"),
        pytest.param({"issued": "true"}, id="a-string"),
        pytest.param({"issued": 1}, id="a-number"),
        pytest.param({"issued": None}, id="null"),
        pytest.param({"issued": True, "note": "x"}, id="extra"),
    ],
)
async def test_a_malformed_mark_is_422_and_writes_nothing(
    client: AsyncClient,
    world: dict,
    body: dict,
) -> None:
    company = await _company(world)
    await _session(world, company, IN_HALF)
    await _price(world, company, H1_START, 100)
    resp = await client.put(
        f"{INVOICES}/{company}",
        params=P,
        json=body,
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 422
    assert await _marks(company) == []


async def test_a_non_admin_is_refused_and_an_admin_served(
    client: AsyncClient,
    world: dict,
) -> None:
    company = await _company(world)
    student = world["member"]["h"]
    put = {"params": P, "json": {"issued": False}}
    for method, url, kwargs in (
        ("GET", INVOICES, {"params": P}),
        ("GET", f"{INVOICES}/{company}", {"params": P}),
        ("PUT", f"{INVOICES}/{company}", put),
    ):
        refused = await client.request(method, url, headers=student, **kwargs)
        served = await client.request(
            method, url, headers=world["admin"]["h"], **kwargs
        )
        assert (refused.status_code, served.status_code) == (403, 200)


# ---------------------------------------------------------------------------
# The period and its status
# ---------------------------------------------------------------------------


async def test_the_halves_days_and_the_answer_frame(
    client: AsyncClient, world: dict
) -> None:
    body = await _list(client, world, month="2024-02", half=2)
    assert (body["month"], body["half"]) == ("2024-02", 2)
    assert (body["period_start"], body["period_end"]) == ("2024-02-16", "2024-02-29")
    assert body["currency"] == settings.currency
    first = await _list(client, world, month="2025-03", half=1)
    assert (first["period_start"], first["period_end"]) == ("2025-03-01", "2025-03-15")


async def test_an_empty_period_is_200_with_zeros(
    client: AsyncClient, world: dict
) -> None:
    body = await _list(client, world, month="2025-01", half=2)
    assert (body["items"], body["total_sessions"], body["total_amount_cents"]) == (
        [],
        0,
        0,
    )
    assert body["companies_without_price"] == 0


async def test_a_running_half_is_open_and_is_not_marked(
    client: AsyncClient,
    world: dict,
) -> None:
    """Pair: the same company's ended half is due and is marked."""
    company = await _company(world)
    now = datetime.now(UTC)
    today = instance_today()
    await _session(world, company, now)
    await _price(world, company, date(2025, 1, 1), 100)
    running = {"month": today.strftime("%Y-%m"), "half": 1 if today.day <= 15 else 2}
    row = _item(await _list(client, world, **running), company)
    assert row["status"] == "open"
    for issued in (True, False):
        resp = await _mark(client, world, company, issued, **running)
        assert resp.status_code == 409
        assert resp.json()["error"] == "period_open"
    assert await _marks(company) == []

    await _session(world, company, IN_HALF, title="Past")
    assert _item(await _list(client, world), company)["status"] == "due"
    assert (await _mark(client, world, company)).status_code == 200


async def test_a_half_ahead_is_open(client: AsyncClient, world: dict) -> None:
    company = await _company(world)
    ahead = instance_today() + timedelta(days=40)
    params = {"month": ahead.strftime("%Y-%m"), "half": 1}
    detail = await _detail(client, world, company, **params)
    assert (detail["status"], detail["price_state"]) == ("open", "empty")
    assert (await _mark(client, world, company, **params)).json()[
        "error"
    ] == "period_open"


async def test_ended_marked_unmarked(client: AsyncClient, world: dict) -> None:
    """due -> issued (issued_at, not changed) -> taken back -> due; the
    audit keeps both moves with the snapshot."""
    company = await _company(world, name="Acme")
    await _session(world, company, IN_HALF)
    await _price(world, company, H1_START, 100)
    assert _item(await _list(client, world), company)["status"] == "due"

    resp = await _mark(client, world, company)
    assert resp.status_code == 200, resp.text
    row = resp.json()
    assert (row["status"], row["changed_since_issue"]) == ("issued", False)
    assert row["issued_at"] is not None
    [mark] = await _marks(company)
    assert (mark.sessions, mark.amount_cents, mark.company_name) == (1, 100, "Acme")
    assert (mark.period_start, mark.period_end) == (H1_START, H1_END)

    back = await _mark(client, world, company, issued=False)
    assert back.status_code == 200
    assert (back.json()["status"], back.json()["issued_at"]) == ("due", None)
    assert await _marks(company) == []
    [issued] = await _audits(company, "invoice_issued")
    [unissued] = await _audits(company, "invoice_unissued")
    assert issued.data["amount_cents"] == unissued.data["amount_cents"] == 100


# ---------------------------------------------------------------------------
# The outcomes of the half
# ---------------------------------------------------------------------------


async def test_a_company_without_outcomes_has_a_200_detail_of_zeros(
    client: AsyncClient,
    world: dict,
) -> None:
    company = await _company(world)
    assert _item(await _list(client, world), company) is None
    detail = await _detail(client, world, company)
    assert (detail["sessions"], detail["amount_cents"], detail["price_state"]) == (
        0,
        0,
        "empty",
    )
    assert detail["unit_price_cents"] is None
    assert detail["counts"] == {"attended": 0, "late_cancel": 0, "no_show": 0}
    assert detail["lines"] == []


async def test_only_non_billable_outcomes_and_b2c_are_not_invoiced(
    client: AsyncClient,
    world: dict,
) -> None:
    company = await _company(world)
    await _session(world, company, IN_HALF, SessionOutcome.NOT_BILLABLE)
    await _session(world, company, IN_HALF + timedelta(hours=2), segment="b2c")
    assert _item(await _list(client, world), company) is None
    assert (await _detail(client, world, company))["sessions"] == 0
    resp = await _mark(client, world, company)
    assert resp.status_code == 404
    assert resp.json()["error"] == "invoice_not_found"


async def test_three_billable_outcomes_by_their_moment(
    client: AsyncClient,
    world: dict,
    client_member_second: dict,
) -> None:
    company = await _company(world)
    await _price(world, company, H1_START, 100)
    late = await _session(
        world,
        company,
        IN_HALF + timedelta(days=2),
        SessionOutcome.LATE_CANCEL,
        title="B",
    )
    first = await _session(world, company, IN_HALF, SessionOutcome.ATTENDED, title="A")
    absent = await _session(
        world,
        company,
        IN_HALF + timedelta(days=3),
        SessionOutcome.NO_SHOW,
        title="C",
        member=client_member_second["id"],
    )
    detail = await _detail(client, world, company)
    assert detail["counts"] == {"attended": 1, "late_cancel": 1, "no_show": 1}
    assert [line["booking_id"] for line in detail["lines"]] == [
        str(first),
        str(late),
        str(absent),
    ]
    line = detail["lines"][0]
    assert line["practice_title"] == "A"
    assert line["member_name"] == "Pavlo"
    assert line["scheduled_at"].startswith("2025-03-05T10:00:00")
    assert line["session_date"] == "2025-03-05"
    assert line["price_cents"] == 100
    assert detail["lines"][2]["member_name"] == "Marta"
    assert (detail["sessions"], detail["amount_cents"]) == (3, 300)


@pytest.fixture
async def client_member_second(client: AsyncClient) -> dict:
    return await _person(client, 3, name="Marta")


async def test_a_correction_before_the_mark_counts_as_it_stands(
    client: AsyncClient,
    world: dict,
) -> None:
    company = await _company(world)
    await _price(world, company, H1_START, 100)
    booking = await _session(world, company, IN_HALF)
    await _session(world, company, IN_HALF + timedelta(days=1))
    await _correct(world, booking, SessionOutcome.NOT_BILLABLE)
    assert (await _mark(client, world, company)).json()["sessions"] == 1
    [mark] = await _marks(company)
    assert (mark.sessions, mark.amount_cents) == (1, 100)


async def test_a_correction_after_the_mark_shows_as_changed(
    client: AsyncClient,
    world: dict,
) -> None:
    """The mark keeps what it said; the answer counts now and says so."""
    company = await _company(world)
    await _price(world, company, H1_START, 100)
    booking = await _session(world, company, IN_HALF)
    await _session(world, company, IN_HALF + timedelta(days=1))
    assert (await _mark(client, world, company)).status_code == 200
    await _correct(world, booking, SessionOutcome.NOT_BILLABLE)
    row = _item(await _list(client, world), company)
    assert (row["status"], row["sessions"], row["amount_cents"]) == ("issued", 1, 100)
    assert row["changed_since_issue"] is True
    [mark] = await _marks(company)
    assert (mark.sessions, mark.amount_cents) == (2, 200)


async def test_an_issued_invoice_corrected_to_nothing_stays_listed(
    client: AsyncClient,
    world: dict,
) -> None:
    company = await _company(world)
    await _price(world, company, H1_START, 100)
    booking = await _session(world, company, IN_HALF)
    assert (await _mark(client, world, company)).status_code == 200
    await _correct(world, booking, SessionOutcome.NOT_BILLABLE)
    row = _item(await _list(client, world), company)
    assert (row["sessions"], row["price_state"], row["amount_cents"]) == (0, "empty", 0)
    assert (row["status"], row["changed_since_issue"]) == ("issued", True)
    back = await _mark(client, world, company, issued=False)
    assert back.status_code == 200
    assert await _marks(company) == []
    assert _item(await _list(client, world), company) is None


# ---------------------------------------------------------------------------
# The price of each session
# ---------------------------------------------------------------------------


async def test_the_price_states_and_the_totals(
    client: AsyncClient, world: dict
) -> None:
    single = await _company(world, name="A single")
    mixed = await _company(world, name="B mixed")
    partly = await _company(world, name="C partly")
    none = await _company(world, name="D none")
    zero = await _company(world, name="E zero")
    for company in (single, mixed, partly, none, zero):
        await _session(world, company, IN_HALF)  # day 5
        await _session(world, company, IN_HALF + timedelta(days=6))  # day 11
    await _price(world, single, H1_START, 100)
    await _price(world, mixed, H1_START, 100)
    await _price(world, mixed, date(2025, 3, 10), 150)
    await _price(world, partly, date(2025, 3, 10), 150)
    await _price(world, zero, H1_START, 0)

    body = await _list(client, world)
    rows = {r["company_id"]: r for r in body["items"]}

    def figures(company):
        r = rows[str(company)]
        return (r["price_state"], r["unit_price_cents"], r["amount_cents"])

    assert figures(single) == ("single", 100, 200)
    assert figures(mixed) == ("mixed", None, 250)
    assert figures(partly) == ("missing", None, None)
    assert figures(none) == ("missing", None, None)
    assert figures(zero) == ("single", 0, 0)
    assert [r["company_name"] for r in body["items"]][:5] == [
        "A single",
        "B mixed",
        "C partly",
        "D none",
        "E zero",
    ]
    ours = [rows[str(c)] for c in (single, mixed, partly, none, zero)]
    assert sum(r["sessions"] for r in ours) == 10
    # Totals over the whole half: this file's companies are its only ones
    # in March 2025.
    assert body["total_sessions"] == 10
    assert body["total_amount_cents"] == 200 + 250 + 0
    assert body["companies_without_price"] == 2

    detail = await _detail(client, world, partly)
    assert [line["price_cents"] for line in detail["lines"]] == [None, 150]
    mixed_detail = await _detail(client, world, mixed)
    assert (
        sum(line["price_cents"] for line in mixed_detail["lines"])
        == mixed_detail["amount_cents"]
    )


async def test_an_invoice_missing_a_price_is_not_marked(
    client: AsyncClient,
    world: dict,
) -> None:
    """Pair: once the price is set, it is."""
    company = await _company(world)
    await _session(world, company, IN_HALF)
    resp = await _mark(client, world, company)
    assert resp.status_code == 409
    assert resp.json()["error"] == "price_missing"
    assert await _marks(company) == []
    await _price(world, company, H1_START, 100)
    assert (await _mark(client, world, company)).status_code == 200


# ---------------------------------------------------------------------------
# The school
# ---------------------------------------------------------------------------


async def test_a_school_opened_again_keeps_its_invoice(
    client: AsyncClient,
    world: dict,
) -> None:
    company = await _company(world, name="Reopened")
    await _session(world, company, IN_HALF)
    await _price(world, company, H1_START, 100)
    async with get_session_factory()() as s:
        (await s.get(School, company)).is_closed = False
        await s.commit()
    row = _item(await _list(client, world), company)
    assert (row["company_name"], row["sessions"], row["amount_cents"]) == (
        "Reopened",
        1,
        100,
    )


async def _delete_school(world: dict, company: UUID) -> None:
    """As its curator does (schools/service.py delete_school, owner ruling
    I-11: never blocked)."""
    async with get_session_factory()() as s:
        await delete_school(world["master"]["id"], company, s)
        await s.commit()


async def test_a_deleted_school_is_named_from_its_marks(
    client: AsyncClient,
    world: dict,
) -> None:
    """The mark of the half asked names it; another half's latest mark
    with a name names it there; a deleted school never marked is null --
    and its invoice is still read and marked."""
    named = await _company(world, name="Gone Ltd")
    await _price(world, named, date(2025, 1, 1), 100)
    await _session(world, named, IN_HALF)
    await _session(world, named, datetime(2025, 3, 20, 10, tzinfo=UTC))
    assert (await _mark(client, world, named)).status_code == 200
    await _delete_school(world, named)

    assert _item(await _list(client, world), named)["company_name"] == "Gone Ltd"
    second = {"month": MONTH, "half": 2}
    assert (await _detail(client, world, named, **second))["company_name"] == "Gone Ltd"

    nameless = await _company(world)
    await _price(world, nameless, date(2025, 1, 1), 100)
    await _session(world, nameless, IN_HALF)
    await _delete_school(world, nameless)
    row = _item(await _list(client, world), nameless)
    assert (row["company_name"], row["sessions"]) == (None, 1)
    resp = await _mark(client, world, nameless)
    assert resp.status_code == 200, resp.text
    [mark] = await _marks(nameless)
    assert mark.company_name is None


async def test_an_id_nothing_knows_is_404(client: AsyncClient, world: dict) -> None:
    stranger = uuid4()
    resp = await client.get(
        f"{INVOICES}/{stranger}", params=P, headers=world["admin"]["h"]
    )
    assert (resp.status_code, resp.json()["error"]) == (404, "company_not_found")
    resp = await _mark(client, world, stranger)
    assert (resp.status_code, resp.json()["error"]) == (404, "company_not_found")


# ---------------------------------------------------------------------------
# The day of a session
# ---------------------------------------------------------------------------


async def test_23_30_utc_on_the_15th_is_the_16th_in_kyiv(
    client: AsyncClient,
    world: dict,
) -> None:
    company = await _company(world)
    late = await _session(world, company, datetime(2025, 3, 15, 23, 30, tzinfo=UTC))
    early = await _session(world, company, datetime(2025, 3, 15, 21, 30, tzinfo=UTC))
    first = await _detail(client, world, company)
    second = await _detail(client, world, company, month=MONTH, half=2)
    assert [line["booking_id"] for line in first["lines"]] == [str(early)]
    assert [line["booking_id"] for line in second["lines"]] == [str(late)]
    assert first["lines"][0]["session_date"] == "2025-03-15"
    assert second["lines"][0]["session_date"] == "2025-03-16"


def test_the_bounds_of_days_agree_with_the_day_of_a_moment() -> None:
    start, end = instance_day_bounds(date(2025, 3, 1), date(2025, 3, 15))
    assert start == datetime(2025, 2, 28, 22, 0, tzinfo=UTC)
    assert end == datetime(2025, 3, 15, 22, 0, tzinfo=UTC)
    tick = timedelta(microseconds=1)
    assert instance_day(start) == date(2025, 3, 1)
    assert instance_day(start - tick) == date(2025, 2, 28)
    assert instance_day(end - tick) == date(2025, 3, 15)
    assert instance_day(end) == date(2025, 3, 16)


def test_a_midnight_a_summer_switch_skips_still_bounds_its_day(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """America/Santiago skips 00:00-01:00 on 2026-09-06: the day starts at
    the switch, and the two readings still agree."""
    monkeypatch.setattr(settings, "timezone", "America/Santiago")
    start, end = instance_day_bounds(date(2026, 9, 6), date(2026, 9, 6))
    tick = timedelta(microseconds=1)
    assert instance_day(start) == date(2026, 9, 6)
    assert instance_day(start - tick) == date(2026, 9, 5)
    assert instance_day(end - tick) == date(2026, 9, 6)
    assert end - start == timedelta(hours=23)


def test_the_halves_of_every_month_length() -> None:
    assert (half_of("2025-02", 2).start, half_of("2025-02", 2).end) == (
        date(2025, 2, 16),
        date(2025, 2, 28),
    )
    assert half_of("2024-02", 2).end == date(2024, 2, 29)
    assert half_of("2025-04", 2).end == date(2025, 4, 30)
    assert half_of("2025-12", 2).end == date(2025, 12, 31)
    assert half_of("2025-12", 1).end == date(2025, 12, 15)


# ---------------------------------------------------------------------------
# The mark: repeats and races
# ---------------------------------------------------------------------------


async def test_the_same_mark_again_writes_nothing(
    client: AsyncClient, world: dict
) -> None:
    company = await _company(world)
    await _session(world, company, IN_HALF)
    await _price(world, company, H1_START, 100)
    first = (await _mark(client, world, company)).json()
    again = await _mark(client, world, company)
    assert again.status_code == 200
    assert again.json()["issued_at"] == first["issued_at"]
    assert len(await _marks(company)) == 1
    assert len(await _audits(company, "invoice_issued")) == 1


async def test_taking_back_a_mark_that_is_not_there_writes_nothing(
    client: AsyncClient,
    world: dict,
) -> None:
    company = await _company(world)
    await _session(world, company, IN_HALF)
    resp = await _mark(client, world, company, issued=False)
    assert resp.status_code == 200
    assert resp.json()["status"] == "due"
    assert await _audits(company, "invoice_unissued") == []


async def test_two_admins_marking_one_invoice_leave_one_mark(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The holder marks and is paused before its audit, holding the
    company's finance lock; the rival waits on that lock, then finds the
    mark and writes nothing."""
    company = await _company(world)
    await _session(world, company, IN_HALF)
    await _price(world, company, H1_START, 100)
    other = await _person(client, 4, role=UserRole.ADMIN, name="Taras")
    half = half_of(MONTH, HALF)

    def _as(admin_id: UUID):
        async def call(s: AsyncSession):
            return await set_invoice_issued(
                s,
                await s.get(User, admin_id),
                company,
                half,
                True,
            )

        return call

    result = await race(
        monkeypatch,
        holder=_as(world["admin"]["id"]),
        pause_in=(invoices_module, "_audit"),
        rival=_as(other["id"]),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    [mark] = await _marks(company)
    assert mark.issued_by_user_id == world["admin"]["id"]
    assert len(await _audits(company, "invoice_issued")) == 1


async def test_a_price_racing_a_mark_waits_and_is_refused(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Mark first: the price writer waits on the company's lock, then sees
    the mark and is refused -- the issued sum stands."""
    company = await _company(world)
    await _session(world, company, IN_HALF)
    await _price(world, company, H1_START, 100)
    admin_id = world["admin"]["id"]
    half = half_of(MONTH, HALF)

    async def mark(s: AsyncSession):
        return await set_invoice_issued(
            s, await s.get(User, admin_id), company, half, True
        )

    async def price(s: AsyncSession):
        await set_price(
            s,
            admin=await s.get(User, admin_id),
            kind=PriceKind.COMPANY_PRICE,
            target_id=company,
            effective_from=date(2025, 3, 3),
            amount_cents=500,
        )

    result = await race(
        monkeypatch,
        holder=mark,
        pause_in=(invoices_module, "_audit"),
        rival=price,
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed
    assert isinstance(result.rival.error, ConflictError)
    assert result.rival.error.code == "price_period_closed"
    row = _item(await _list(client, world), company)
    assert (row["amount_cents"], row["changed_since_issue"]) == (100, False)


async def test_a_mark_racing_a_price_waits_and_takes_the_new_sum(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Price first: the mark waits on the company's lock, then counts with
    the new price and stores that sum."""
    company = await _company(world)
    await _session(world, company, IN_HALF)
    await _price(world, company, H1_START, 100)
    admin_id = world["admin"]["id"]
    half = half_of(MONTH, HALF)

    async def price(s: AsyncSession):
        await set_price(
            s,
            admin=await s.get(User, admin_id),
            kind=PriceKind.COMPANY_PRICE,
            target_id=company,
            effective_from=date(2025, 3, 3),
            amount_cents=500,
        )

    async def mark(s: AsyncSession):
        return await set_invoice_issued(
            s, await s.get(User, admin_id), company, half, True
        )

    result = await race(
        monkeypatch,
        holder=price,
        pause_in=(prices_module, "_audit"),
        rival=mark,
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    [stored] = await _marks(company)
    assert (stored.sessions, stored.amount_cents) == (1, 500)


# ---------------------------------------------------------------------------
# The price lock
# ---------------------------------------------------------------------------


@pytest.fixture
async def issued(client: AsyncClient, world: dict) -> UUID:
    """A company with the price 100 from 1 Jan 2025 and its invoice of
    1-15 March 2025 issued."""
    company = await _company(world)
    await _price(world, company, date(2025, 1, 1), 100)
    await _session(world, company, IN_HALF)
    assert (await _mark(client, world, company)).status_code == 200
    return company


async def test_a_day_inside_an_issued_half_is_refused_and_opened_by_taking_back(
    client: AsyncClient,
    world: dict,
    issued: UUID,
) -> None:
    resp = await _set_price_http(client, world, issued, date(2025, 3, 10), 300)
    assert resp.status_code == 409
    assert resp.json()["error"] == "price_period_closed"
    assert [r.amount_cents for r in await _price_rows(issued)] == [100]

    assert (await _mark(client, world, issued, issued=False)).status_code == 200
    again = await _set_price_http(client, world, issued, date(2025, 3, 10), 300)
    assert again.status_code == 200, again.text


async def test_a_day_after_an_issued_half_passes(
    client: AsyncClient,
    world: dict,
    issued: UUID,
) -> None:
    resp = await _set_price_http(client, world, issued, date(2025, 3, 16), 300)
    assert resp.status_code == 200, resp.text


async def test_a_day_before_an_issued_half_cut_off_by_a_later_price_passes(
    client: AsyncClient,
    world: dict,
    issued: UUID,
) -> None:
    """A price from 1 Jan already holds the issued days: a value from a day
    before it touches only days before 1 Jan."""
    resp = await _set_price_http(client, world, issued, date(2024, 10, 1), 90)
    assert resp.status_code == 200, resp.text


async def test_a_day_before_an_issued_half_with_nothing_after_it_is_refused(
    client: AsyncClient,
    world: dict,
    issued: UUID,
) -> None:
    """From 1 Feb with no later first day set: it would hold on through the
    issued half."""
    resp = await _set_price_http(client, world, issued, date(2025, 2, 1), 120)
    assert resp.status_code == 409
    assert resp.json()["error"] == "price_period_closed"


async def test_replacing_a_day_that_holds_the_issued_half_is_refused_unless_the_same(
    client: AsyncClient,
    world: dict,
    issued: UUID,
) -> None:
    replaced = await _set_price_http(client, world, issued, date(2025, 1, 1), 110)
    assert replaced.status_code == 409
    assert replaced.json()["error"] == "price_period_closed"
    same = await _set_price_http(client, world, issued, date(2025, 1, 1), 100)
    assert same.status_code == 200
    [row] = await _price_rows(issued)
    assert (row.amount_cents, row.updated_at) == (100, None)


async def test_rates_and_the_default_practice_price_close_no_day(
    client: AsyncClient,
    world: dict,
    issued: UUID,
) -> None:
    for path in ("prices/default-master-rate", "prices/default-practice-price"):
        resp = await client.post(
            f"/api/v1/admin/finance/{path}",
            json={"amount_cents": 900, "effective_from": "2025-03-10"},
            headers=world["admin"]["h"],
        )
        assert resp.status_code == 200, resp.text
    async with get_session_factory()() as s:
        await s.execute(delete(FinancePrice).where(FinancePrice.target_id.is_(None)))
        await s.commit()


async def test_another_companys_issued_half_does_not_lock_this_one(
    client: AsyncClient,
    world: dict,
    issued: UUID,
) -> None:
    other = await _company(world)
    resp = await _set_price_http(client, world, other, date(2025, 3, 10), 300)
    assert resp.status_code == 200, resp.text


async def _price_rows(company: UUID) -> list[FinancePrice]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(FinancePrice)
                    .where(
                        FinancePrice.kind == PriceKind.COMPANY_PRICE.value,
                        FinancePrice.target_id == company,
                    )
                    .order_by(FinancePrice.effective_from)
                )
            ).scalars()
        )


async def test_the_mark_table_refuses_a_period_that_is_not_a_half() -> None:
    """The CHECKs of invoice_marks: a period starts on the 1st or the 16th
    and holds sessions."""
    async with get_session_factory()() as s:
        s.add(
            InvoiceMark(
                company_id=uuid4(),
                period_start=date(2025, 3, 2),
                period_end=date(2025, 3, 15),
                issued_at=datetime.now(UTC),
                issued_by_user_id=uuid4(),
                sessions=1,
                amount_cents=1,
            )
        )
        with pytest.raises(IntegrityError, match="ck_invoice_mark_period_start"):
            await s.flush()
        await s.rollback()
