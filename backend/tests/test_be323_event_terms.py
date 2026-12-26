# =============================================================================
# VELO -- BE-323: an event for a company -- billed as a whole, at its terms
# =============================================================================
# Band 79600-79699 (free window after BE-312, telegram_id_bands.py).
#
# One test per state of the BE-323 gate (the report maps them): what is an
# event, its line in its company's invoice, its bookings out of the
# per-session count, the terms and their lock, the kind's flag, the mark of
# an invoice of events, the races of terms and mark, the rate for BE-249.
#
# THE WORLD is BE-248's: a closed school is the company, outcomes are written
# as the system writes a B2B one, the half is 1-15 March 2025 in
# Europe/Kyiv. The catalog rows of this file are named be323_* and removed
# around every test: an active kind left behind would make other files'
# practices require one (BE-318).
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.admin.finance.invoices as invoices_module
import app.modules.finance.events as events_module
from app.core.audit import AuditLog
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.exceptions import ConflictError
from app.modules.admin.finance.invoices import half_of, set_invoice_issued
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import SessionOutcome, SessionOutcomeRow
from app.modules.finance.events import event_rate, event_rates, set_event_terms
from app.modules.finance.models import (
    MAX_AMOUNT_CENTS,
    EventTerms,
    FinancePrice,
    InvoiceMark,
    PriceKind,
)
from app.modules.finance.prices import set_price
from app.modules.masters.models import MasterProfile
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.practices.service_kind_models import PracticeServiceKind
from app.modules.schools.models import School
from app.modules.schools.service import delete_school
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 79600, 79699
# Participants of the card's webinar get the band's upper forty.
_PARTICIPANTS_FROM = BAND_MIN + 50

INVOICES = "/api/v1/admin/finance/invoices"
EVENTS = "/api/v1/admin/finance/events/{}"
KINDS = "/api/v1/admin/service-kinds"

MONTH, HALF = "2025-03", 1
P = {"month": MONTH, "half": HALF}
IN_HALF = datetime(2025, 3, 5, 10, 0, tzinfo=UTC)
IN_OTHER_HALF = datetime(2025, 3, 20, 10, 0, tzinfo=UTC)
H1_START = date(2025, 3, 1)

WEBINAR = "be323_webinar"
TRAINING = "be323_training"
CONSULTATION = "be323_consultation"

_made: list[UUID] = []


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


async def _clean(session: AsyncSession) -> None:
    band_users = select(User.id).where(User.telegram_id.between(BAND_MIN, BAND_MAX))
    band_schools = select(School.id).where(School.curator_user_id.in_(band_users))
    made = _made or [uuid4()]
    await session.execute(
        delete(InvoiceMark).where(
            or_(
                InvoiceMark.company_id.in_(band_schools),
                InvoiceMark.company_id.in_(made),
            )
        )
    )
    await session.execute(
        delete(FinancePrice).where(
            or_(
                FinancePrice.target_id.in_(band_schools),
                FinancePrice.target_id.in_(made),
            )
        )
    )
    await session.commit()
    # The band's users take their practices, and the practices their terms
    # (finance_event_terms, ON DELETE CASCADE).
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
    await session.execute(
        delete(PracticeServiceKind).where(PracticeServiceKind.value.like("be323_%"))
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


async def _kinds() -> None:
    async with get_session_factory()() as s:
        s.add_all(
            [
                PracticeServiceKind(
                    value=WEBINAR, label="Вебінар", billed_per_event=True,
                ),
                PracticeServiceKind(
                    value=TRAINING, label="Тренінг", billed_per_event=True,
                ),
                PracticeServiceKind(
                    value=CONSULTATION, label="Консультація",
                    billed_per_event=False,
                ),
            ]
        )
        await s.commit()


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    admin = await _person(client, 0, role=UserRole.ADMIN, name="Olena")
    master = await _person(client, 1, role=UserRole.MASTER, name="Iryna")
    async with get_session_factory()() as s:
        s.add(
            MasterProfile(
                user_id=master["id"],
                data={"account": {"status": "verified"}, "profile": {
                    "display_name": "Test Master",
                    "bio": "m",
                }},
            )
        )
        await s.commit()
    member = await _person(client, 2, name="Pavlo")
    await _kinds()
    return {"admin": admin, "master": master, "member": member}


async def _company(world: dict, *, closed: bool = True) -> UUID:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=world["master"]["id"],
            name=f"C{uuid4().hex[:8]}",
            is_closed=closed,
        )
        s.add(school)
        await s.commit()
        _made.append(school.id)
        return school.id


async def _participants(count: int) -> list[UUID]:
    """`count` people of the band, made as rows -- no login needed."""
    async with get_session_factory()() as s:
        users = [
            User(telegram_id=_PARTICIPANTS_FROM + i, first_name=f"E{i}")
            for i in range(count)
        ]
        s.add_all(users)
        await s.commit()
        return [u.id for u in users]


async def _practice(
    world: dict,
    company: UUID | None,
    at: datetime = IN_HALF,
    *,
    kind: str | None = WEBINAR,
    status: PracticeStatus = PracticeStatus.COMPLETED,
    members: list[UUID] | None = None,
    outcome: SessionOutcome = SessionOutcome.ATTENDED,
) -> UUID:
    """A practice of `kind` held for `company`, with a booking and a B2B
    outcome for each member, as the system writes them."""
    async with get_session_factory()() as s:
        practice = Practice(
            master_id=world["master"]["id"],
            practice_type="live",
            status=status.value,
            title=f"Event {uuid4().hex[:8]}",
            scheduled_at=at,
            duration_minutes=90,
            timezone="UTC",
            is_free=True,
            price_cents=0,
            audience_kind="public",
            school_id=company,
            service_kind=kind,
            data={},
        )
        s.add(practice)
        await s.flush()
        for who in members or []:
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
                    school_id=company,
                    segment="b2b",
                    direction=None,
                    # The snapshot says nothing of the kind: an event is
                    # decided by the practice's kind now (BE-323 gate).
                    service_kind=None,
                    session_at=at,
                    outcome=SessionOutcome(outcome).value,
                    decided_by="system",
                )
            )
        await s.commit()
        return practice.id


async def _price(world: dict, company: UUID, amount: int) -> None:
    async with get_session_factory()() as s:
        await set_price(
            s,
            admin=await s.get(User, world["admin"]["id"]),
            kind=PriceKind.COMPANY_PRICE,
            target_id=company,
            effective_from=H1_START,
            amount_cents=amount,
        )
        await s.commit()


async def _put(client: AsyncClient, world: dict, practice: UUID, body: dict):
    return await client.put(
        EVENTS.format(practice), json=body, headers=world["admin"]["h"],
    )


async def _terms(client: AsyncClient, world: dict, practice: UUID, **body) -> dict:
    resp = await _put(client, world, practice, body)
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _list(client: AsyncClient, world: dict) -> dict:
    resp = await client.get(INVOICES, params=P, headers=world["admin"]["h"])
    assert resp.status_code == 200, resp.text
    return resp.json()


def _item(body: dict, company: UUID) -> dict | None:
    return next((i for i in body["items"] if i["company_id"] == str(company)), None)


async def _detail(client: AsyncClient, world: dict, company: UUID) -> dict:
    resp = await client.get(
        f"{INVOICES}/{company}", params=P, headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _mark(client: AsyncClient, world: dict, company: UUID, issued=True):
    return await client.put(
        f"{INVOICES}/{company}",
        params=P,
        json={"issued": issued},
        headers=world["admin"]["h"],
    )


async def _stored_terms(practice: UUID) -> EventTerms | None:
    async with get_session_factory()() as s:
        return await s.get(EventTerms, practice)


async def _term_audits(practice: UUID) -> list[AuditLog]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(AuditLog)
                    .where(
                        AuditLog.event == "finance_event_terms_set",
                        AuditLog.target_id == practice,
                    )
                    # Each write is its own transaction: written in order.
                    .order_by(AuditLog.created_at)
                )
            ).scalars()
        )


# ---------------------------------------------------------------------------
# The card's example and its pair
# ---------------------------------------------------------------------------


async def test_a_webinar_for_forty_is_one_line_at_its_price(
    client: AsyncClient, world: dict,
) -> None:
    """The card: a webinar for 40 at 20 000 -> 20 000 in the company's
    invoice; the rate 6 000 is what BE-249 reads."""
    company = await _company(world)
    await _price(world, company, 150_00)
    webinar = await _practice(world, company, members=await _participants(40))
    await _terms(client, world, webinar, price_cents=20_000_00, rate_cents=6_000_00)

    row = _item(await _list(client, world), company)
    assert row["sessions"] == 0 and row["events"] == 1
    assert row["price_state"] == "events"
    assert row["unit_price_cents"] is None
    assert (row["events_amount_cents"], row["amount_cents"]) == (20_000_00, 20_000_00)
    detail = await _detail(client, world, company)
    assert detail["lines"] == []
    assert detail["counts"] == {"attended": 0, "late_cancel": 0, "no_show": 0}
    [line] = detail["event_lines"]
    assert (line["practice_id"], line["service_kind"], line["price_cents"]) == (
        str(webinar), WEBINAR, 20_000_00,
    )
    assert line["session_date"] == "2025-03-05"
    async with get_session_factory()() as s:
        assert await event_rate(s, webinar) == 6_000_00


async def test_the_same_forty_as_consultations_are_forty_sessions(
    client: AsyncClient, world: dict,
) -> None:
    """The pair: a kind not billed per event keeps BE-248's count."""
    company = await _company(world)
    await _price(world, company, 150_00)
    await _practice(
        world, company, kind=CONSULTATION, members=await _participants(40),
    )
    row = _item(await _list(client, world), company)
    assert (row["sessions"], row["events"]) == (40, 0)
    assert row["price_state"] == "single"
    assert (row["unit_price_cents"], row["amount_cents"]) == (150_00, 40 * 150_00)
    assert row["events_amount_cents"] == 0


async def test_a_practice_without_a_kind_keeps_the_per_session_count(
    client: AsyncClient, world: dict,
) -> None:
    company = await _company(world)
    await _price(world, company, 100)
    await _practice(world, company, kind=None, members=[world["member"]["id"]])
    row = _item(await _list(client, world), company)
    assert (row["sessions"], row["events"], row["amount_cents"]) == (1, 0, 100)


# ---------------------------------------------------------------------------
# What is an event of the half
# ---------------------------------------------------------------------------


async def test_an_event_without_a_booking_is_billed(
    client: AsyncClient, world: dict,
) -> None:
    """Guests by a link: no booking, no outcome -- the event still is."""
    company = await _company(world)
    event = await _practice(world, company)
    await _terms(client, world, event, price_cents=5_000)
    row = _item(await _list(client, world), company)
    assert (row["events"], row["amount_cents"]) == (1, 5_000)


@pytest.mark.parametrize(
    "status",
    [
        PracticeStatus.CANCELLED,
        PracticeStatus.SCHEDULED,
        PracticeStatus.LIVE,
        PracticeStatus.DRAFT,
        PracticeStatus.DELETED,
    ],
)
async def test_an_event_not_held_is_not_billed_nor_its_bookings(
    client: AsyncClient, world: dict, status: PracticeStatus,
) -> None:
    """Held is completed; a late cancel of a booking on it is no session
    either -- the event is billed whole or not at all."""
    company = await _company(world)
    await _price(world, company, 100)
    await _practice(
        world, company, status=status, members=[world["member"]["id"]],
        outcome=SessionOutcome.LATE_CANCEL,
    )
    assert _item(await _list(client, world), company) is None


async def test_an_event_of_the_other_half_is_not_in_this_one(
    client: AsyncClient, world: dict,
) -> None:
    company = await _company(world)
    event = await _practice(world, company, IN_OTHER_HALF)
    await _terms(client, world, event, price_cents=5_000)
    assert _item(await _list(client, world), company) is None


async def test_an_event_by_the_half_boundary_counts_by_the_instance_day(
    client: AsyncClient, world: dict,
) -> None:
    """23:30 UTC on 15 March is 16 March in Kyiv: the second half."""
    company = await _company(world)
    event = await _practice(world, company, datetime(2025, 3, 15, 23, 30, tzinfo=UTC))
    await _terms(client, world, event, price_cents=5_000)
    assert _item(await _list(client, world), company) is None
    resp = await client.get(
        f"{INVOICES}/{company}", params={"month": MONTH, "half": 2},
        headers=world["admin"]["h"],
    )
    assert [e["session_date"] for e in resp.json()["event_lines"]] == ["2025-03-16"]


@pytest.mark.parametrize("closed", [False, None], ids=["open-school", "no-school"])
async def test_a_flagged_kind_outside_a_company_is_no_company_event(
    client: AsyncClient, world: dict, closed: bool | None,
) -> None:
    school = None if closed is None else await _company(world, closed=closed)
    event = await _practice(world, school)
    resp = await _put(client, world, event, {"price_cents": 5_000})
    assert resp.status_code == 409
    assert resp.json()["error"] == "not_a_company_event"
    got = await client.get(EVENTS.format(event), headers=world["admin"]["h"])
    assert got.status_code == 200 and got.json()["company_id"] is None
    assert await _stored_terms(event) is None
    if school is not None:
        # Nor is it a line of an invoice of its school.
        assert _item(await _list(client, world), school) is None


async def test_a_kind_not_billed_per_event_takes_no_terms(
    client: AsyncClient, world: dict,
) -> None:
    company = await _company(world)
    practice = await _practice(world, company, kind=CONSULTATION)
    resp = await _put(client, world, practice, {"price_cents": 5_000})
    assert resp.status_code == 409
    assert resp.json()["error"] == "not_a_company_event"


async def test_a_retired_kind_still_bills_its_events(
    client: AsyncClient, world: dict,
) -> None:
    """The flag is read by the kind's value, a retired kind included."""
    company = await _company(world)
    event = await _practice(world, company, members=[world["member"]["id"]])
    await _terms(client, world, event, price_cents=5_000)
    async with get_session_factory()() as s:
        kind = await s.scalar(
            select(PracticeServiceKind).where(PracticeServiceKind.value == WEBINAR)
        )
        kind.is_active = False
        await s.commit()
    row = _item(await _list(client, world), company)
    assert (row["sessions"], row["events"], row["amount_cents"]) == (0, 1, 5_000)


async def test_a_deleted_school_takes_its_event_out_of_the_invoice(
    client: AsyncClient, world: dict,
) -> None:
    """Owner ruling I-11: the practice becomes public; the company is read
    now, so the event leaves the invoice -- the consequence of the BE-323
    gate, shown by changed_since_issue on the issued half."""
    company = await _company(world)
    event = await _practice(world, company)
    await _terms(client, world, event, price_cents=5_000)
    assert (await _mark(client, world, company)).status_code == 200
    async with get_session_factory()() as s:
        await delete_school(world["master"]["id"], company, s)
        await s.commit()
    row = _item(await _list(client, world), company)
    assert (row["events"], row["amount_cents"], row["price_state"]) == (0, 0, "empty")
    assert row["status"] == "issued" and row["changed_since_issue"] is True


# ---------------------------------------------------------------------------
# The figures of an invoice with events
# ---------------------------------------------------------------------------


async def test_sessions_and_events_add_up_and_the_unit_is_a_sessions(
    client: AsyncClient, world: dict,
) -> None:
    company = await _company(world)
    await _price(world, company, 100)
    await _practice(world, company, kind=CONSULTATION, members=[world["member"]["id"]])
    second = await _participants(1)
    await _practice(world, company, kind=None, members=second)
    event = await _practice(world, company, kind=TRAINING)
    await _terms(client, world, event, price_cents=5_000)
    body = await _list(client, world)
    row = _item(body, company)
    assert (row["sessions"], row["events"]) == (2, 1)
    assert (row["price_state"], row["unit_price_cents"]) == ("single", 100)
    assert (row["events_amount_cents"], row["amount_cents"]) == (5_000, 5_200)
    assert body["total_events"] == 1 and body["total_sessions"] == 2


@pytest.mark.parametrize(
    "terms", [None, {"rate_cents": 500}], ids=["no-terms", "rate-only"],
)
async def test_an_event_without_a_price_makes_the_invoice_missing(
    client: AsyncClient, world: dict, terms: dict | None,
) -> None:
    company = await _company(world)
    await _price(world, company, 100)
    await _practice(world, company, kind=CONSULTATION, members=[world["member"]["id"]])
    event = await _practice(world, company)
    if terms:
        await _terms(client, world, event, **terms)
    row = _item(await _list(client, world), company)
    assert row["price_state"] == "missing"
    assert (row["amount_cents"], row["events_amount_cents"]) == (None, None)
    [line] = (await _detail(client, world, company))["event_lines"]
    assert line["price_cents"] is None
    resp = await _mark(client, world, company)
    assert resp.status_code == 409 and resp.json()["error"] == "price_missing"
    assert (await _list(client, world))["companies_without_price"] == 1


async def test_an_event_at_zero_is_billed_at_zero(
    client: AsyncClient, world: dict,
) -> None:
    """0 is an agreed value (a pilot), not a missing price."""
    company = await _company(world)
    event = await _practice(world, company)
    await _terms(client, world, event, price_cents=0)
    row = _item(await _list(client, world), company)
    assert (row["price_state"], row["amount_cents"]) == ("events", 0)
    assert (await _mark(client, world, company)).status_code == 200


async def test_two_events_are_two_lines(
    client: AsyncClient, world: dict,
) -> None:
    company = await _company(world)
    first = await _practice(world, company)
    second = await _practice(world, company, datetime(2025, 3, 6, 10, tzinfo=UTC))
    await _terms(client, world, first, price_cents=1_000)
    await _terms(client, world, second, price_cents=3_000)
    row = _item(await _list(client, world), company)
    assert (row["events"], row["amount_cents"]) == (2, 4_000)
    detail = await _detail(client, world, company)
    assert [e["practice_id"] for e in detail["event_lines"]] == [
        str(first), str(second),
    ]


# ---------------------------------------------------------------------------
# The mark of an invoice of events
# ---------------------------------------------------------------------------


async def test_an_invoice_of_events_alone_is_marked_with_its_events(
    client: AsyncClient, world: dict,
) -> None:
    company = await _company(world)
    event = await _practice(world, company)
    await _terms(client, world, event, price_cents=5_000)
    resp = await _mark(client, world, company)
    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == "issued"
    async with get_session_factory()() as s:
        [mark] = (
            await s.execute(
                select(InvoiceMark).where(InvoiceMark.company_id == company)
            )
        ).scalars().all()
    assert (mark.sessions, mark.events, mark.amount_cents) == (0, 1, 5_000)
    audit = (await _audit_of_mark(company))[0]
    assert audit.data["events"] == 1


async def _audit_of_mark(company: UUID) -> list[AuditLog]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(AuditLog).where(
                        AuditLog.event == "invoice_issued",
                        AuditLog.target_id == company,
                    )
                )
            ).scalars()
        )


async def test_an_event_appearing_after_the_mark_shows_as_a_change(
    client: AsyncClient, world: dict,
) -> None:
    """The mark compares sessions, events and sum: a free event the
    lifecycle worker completes only after the mark leaves the sum at 5 000
    and still changes the invoice."""
    company = await _company(world)
    first = await _practice(world, company)
    await _terms(client, world, first, price_cents=5_000)
    late = await _practice(
        world, company, datetime(2025, 3, 7, 10, tzinfo=UTC),
        status=PracticeStatus.SCHEDULED,
    )
    await _terms(client, world, late, price_cents=0)
    assert (await _mark(client, world, company)).status_code == 200
    async with get_session_factory()() as s:
        (await s.get(Practice, late)).status = PracticeStatus.COMPLETED.value
        await s.commit()
    row = _item(await _list(client, world), company)
    assert (row["events"], row["amount_cents"]) == (2, 5_000)
    assert row["changed_since_issue"] is True


async def test_an_event_found_in_an_issued_half_is_priced_after_unmarking(
    client: AsyncClient, world: dict,
) -> None:
    """Entered after its half was issued (an event run in Teams, entered
    late): no price is set on an issued day, from none either -- the admin
    takes the mark back, prices it, marks again."""
    company = await _company(world)
    first = await _practice(world, company)
    await _terms(client, world, first, price_cents=5_000)
    assert (await _mark(client, world, company)).status_code == 200
    found = await _practice(world, company, datetime(2025, 3, 7, 10, tzinfo=UTC))
    resp = await _put(client, world, found, {"price_cents": 3_000})
    assert resp.status_code == 409 and resp.json()["error"] == "price_period_closed"
    rate = await _put(client, world, found, {"rate_cents": 900})
    assert rate.status_code == 200
    row = _item(await _list(client, world), company)
    assert (row["price_state"], row["changed_since_issue"]) == ("missing", True)
    assert (await _mark(client, world, company, issued=False)).status_code == 200
    await _terms(client, world, found, price_cents=3_000)
    assert (await _mark(client, world, company)).status_code == 200
    row = _item(await _list(client, world), company)
    assert (row["events"], row["amount_cents"], row["changed_since_issue"]) == (
        2, 8_000, False,
    )


async def test_a_company_with_nothing_in_the_half_is_not_marked(
    client: AsyncClient, world: dict,
) -> None:
    company = await _company(world)
    resp = await _mark(client, world, company)
    assert resp.status_code == 404 and resp.json()["error"] == "invoice_not_found"


# ---------------------------------------------------------------------------
# The terms
# ---------------------------------------------------------------------------


async def test_a_field_not_sent_is_kept_null_clears_and_none_left_deletes(
    client: AsyncClient, world: dict,
) -> None:
    company = await _company(world)
    event = await _practice(world, company)
    assert await _terms(client, world, event, price_cents=5_000) == {
        "practice_id": str(event), "company_id": str(company),
        "price_cents": 5_000, "rate_cents": None, "currency": settings.currency,
    }
    body = await _terms(client, world, event, rate_cents=700)
    assert (body["price_cents"], body["rate_cents"]) == (5_000, 700)
    body = await _terms(client, world, event, price_cents=None)
    assert (body["price_cents"], body["rate_cents"]) == (None, 700)
    body = await _terms(client, world, event, rate_cents=None)
    assert (body["price_cents"], body["rate_cents"]) == (None, None)
    assert await _stored_terms(event) is None
    moves = [a.data for a in await _term_audits(event)]
    assert len(moves) == 4
    assert moves[0]["price_cents"] == {"from": None, "to": 5_000}
    assert moves[-1] == {
        "company_id": str(company), "rate_cents": {"from": 700, "to": None},
    }


async def test_the_same_terms_again_write_nothing(
    client: AsyncClient, world: dict,
) -> None:
    company = await _company(world)
    event = await _practice(world, company)
    await _terms(client, world, event, price_cents=5_000, rate_cents=700)
    await _terms(client, world, event, price_cents=5_000, rate_cents=700)
    await _terms(client, world, event, price_cents=5_000)
    assert len(await _term_audits(event)) == 1


async def test_a_cleared_term_never_set_writes_nothing(
    client: AsyncClient, world: dict,
) -> None:
    company = await _company(world)
    event = await _practice(world, company)
    await _terms(client, world, event, price_cents=None)
    assert await _stored_terms(event) is None
    assert await _term_audits(event) == []


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"price_cents": -1},
        {"rate_cents": MAX_AMOUNT_CENTS + 1},
        {"price_cents": 10.0},
        {"price_cents": "10"},
        {"price_cents": True},
        {"price_cents": 10, "currency": "UAH"},
    ],
)
async def test_a_malformed_body_is_422(
    client: AsyncClient, world: dict, body: dict,
) -> None:
    company = await _company(world)
    event = await _practice(world, company)
    resp = await _put(client, world, event, body)
    assert resp.status_code == 422, resp.text
    assert await _stored_terms(event) is None


async def test_a_missing_or_deleted_practice_is_404(
    client: AsyncClient, world: dict,
) -> None:
    company = await _company(world)
    deleted = await _practice(world, company, status=PracticeStatus.DELETED)
    for practice in (deleted, uuid4()):
        put = await _put(client, world, practice, {"price_cents": 1})
        got = await client.get(EVENTS.format(practice), headers=world["admin"]["h"])
        assert put.status_code == 404 and got.status_code == 404
        assert put.json()["error"] == "practice_not_found"


async def test_the_terms_are_the_admins(
    client: AsyncClient, world: dict,
) -> None:
    company = await _company(world)
    event = await _practice(world, company)
    for headers in (world["member"]["h"], world["master"]["h"]):
        resp = await client.put(
            EVENTS.format(event), json={"price_cents": 1}, headers=headers,
        )
        assert resp.status_code == 403
    assert (await client.get(EVENTS.format(event))).status_code == 401


async def test_a_cancelled_event_takes_terms_that_bill_nothing(
    client: AsyncClient, world: dict,
) -> None:
    company = await _company(world)
    event = await _practice(world, company, status=PracticeStatus.CANCELLED)
    await _terms(client, world, event, price_cents=5_000, rate_cents=700)
    assert _item(await _list(client, world), company) is None


async def test_event_rates_answer_none_where_no_rate_is_agreed(
    client: AsyncClient, world: dict,
) -> None:
    company = await _company(world)
    with_rate = await _practice(world, company)
    price_only = await _practice(world, company, datetime(2025, 3, 6, tzinfo=UTC))
    bare = await _practice(world, company, datetime(2025, 3, 7, tzinfo=UTC))
    await _terms(client, world, with_rate, rate_cents=0)
    await _terms(client, world, price_only, price_cents=10)
    async with get_session_factory()() as s:
        rates = await event_rates(s, [with_rate, price_only, bare])
        assert await event_rates(s, []) == {}
    assert rates == {with_rate: 0, price_only: None, bare: None}


# ---------------------------------------------------------------------------
# The lock of issued days
# ---------------------------------------------------------------------------


@pytest.fixture
async def issued_event(client: AsyncClient, world: dict) -> tuple[UUID, UUID]:
    company = await _company(world)
    event = await _practice(world, company)
    await _terms(client, world, event, price_cents=5_000, rate_cents=700)
    assert (await _mark(client, world, company)).status_code == 200
    return company, event


@pytest.mark.parametrize("price", [6_000, 0, None], ids=["new", "zero", "clear"])
async def test_the_price_of_an_issued_event_does_not_change(
    client: AsyncClient,
    world: dict,
    issued_event: tuple[UUID, UUID],
    price: int | None,
) -> None:
    company, event = issued_event
    resp = await _put(client, world, event, {"price_cents": price})
    assert resp.status_code == 409 and resp.json()["error"] == "price_period_closed"
    assert (await _stored_terms(event)).price_cents == 5_000
    row = _item(await _list(client, world), company)
    assert (row["amount_cents"], row["changed_since_issue"]) == (5_000, False)


async def test_the_same_price_and_a_new_rate_pass_on_an_issued_event(
    client: AsyncClient, world: dict, issued_event: tuple[UUID, UUID],
) -> None:
    """The rate closes no day (BE-248, gate question 6)."""
    _, event = issued_event
    body = await _terms(client, world, event, price_cents=5_000, rate_cents=900)
    assert (body["price_cents"], body["rate_cents"]) == (5_000, 900)


async def test_taking_the_mark_back_opens_the_price(
    client: AsyncClient, world: dict, issued_event: tuple[UUID, UUID],
) -> None:
    company, event = issued_event
    assert (await _mark(client, world, company, issued=False)).status_code == 200
    body = await _terms(client, world, event, price_cents=6_000)
    assert body["price_cents"] == 6_000


# ---------------------------------------------------------------------------
# The kind's flag
# ---------------------------------------------------------------------------


async def test_the_flag_changes_while_no_practice_holds_the_kind(
    client: AsyncClient, world: dict,
) -> None:
    made = await client.post(
        KINDS,
        json={"value": "be323_group", "label": "Група", "billed_per_event": True},
        headers=world["admin"]["h"],
    )
    assert made.status_code == 201, made.text
    assert made.json()["billed_per_event"] is True
    flipped = await client.patch(
        f"{KINDS}/{made.json()['id']}", json={"billed_per_event": False},
        headers=world["admin"]["h"],
    )
    assert flipped.status_code == 200 and flipped.json()["billed_per_event"] is False
    plain = await client.post(
        KINDS, json={"value": "be323_plain", "label": "P"}, headers=world["admin"]["h"],
    )
    assert plain.json()["billed_per_event"] is False


@pytest.mark.parametrize(
    "status", [PracticeStatus.COMPLETED, PracticeStatus.CANCELLED,
               PracticeStatus.DELETED],
)
async def test_the_flag_of_a_held_kind_is_409_whatever_the_practice(
    client: AsyncClient, world: dict, status: PracticeStatus,
) -> None:
    """Flipping it would re-bill issued halves; any practice holds it."""
    await _practice(world, None, status=status)
    async with get_session_factory()() as s:
        kind_id = await s.scalar(
            select(PracticeServiceKind.id).where(PracticeServiceKind.value == WEBINAR)
        )
    resp = await client.patch(
        f"{KINDS}/{kind_id}", json={"billed_per_event": False},
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 409 and resp.json()["error"] == "service_kind_in_use"
    same = await client.patch(
        f"{KINDS}/{kind_id}", json={"billed_per_event": True, "label": "Вебінар 2"},
        headers=world["admin"]["h"],
    )
    assert same.status_code == 200 and same.json()["label"] == "Вебінар 2"


@pytest.mark.parametrize("body", [{"billed_per_event": None}, {"billed_per_event": 1}])
async def test_a_malformed_flag_is_422(
    client: AsyncClient, world: dict, body: dict,
) -> None:
    async with get_session_factory()() as s:
        kind_id = await s.scalar(
            select(PracticeServiceKind.id).where(PracticeServiceKind.value == WEBINAR)
        )
    resp = await client.patch(
        f"{KINDS}/{kind_id}", json=body, headers=world["admin"]["h"],
    )
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# Races: the terms and the mark take the company's finance lock first
# ---------------------------------------------------------------------------


def _as_admin(world: dict):
    return world["admin"]["id"]


async def test_a_price_racing_a_mark_waits_and_is_refused(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Mark first: the event's price waits on the company's lock, then sees
    the mark and is refused -- the issued sum stands."""
    company = await _company(world)
    event = await _practice(world, company)
    await _terms(client, world, event, price_cents=5_000)
    admin_id = _as_admin(world)
    half = half_of(MONTH, HALF)

    async def mark(s: AsyncSession):
        return await set_invoice_issued(
            s, await s.get(User, admin_id), company, half, True,
        )

    async def price(s: AsyncSession):
        return await set_event_terms(
            s, admin=await s.get(User, admin_id), practice_id=event,
            changes={"price_cents": 9_000},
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
    assert (row["amount_cents"], row["changed_since_issue"]) == (5_000, False)


async def test_a_mark_racing_a_price_waits_and_takes_the_new_sum(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Price first: the mark waits on the company's lock, then counts with
    the new price and stores that sum."""
    company = await _company(world)
    event = await _practice(world, company)
    await _terms(client, world, event, price_cents=5_000)
    admin_id = _as_admin(world)
    half = half_of(MONTH, HALF)

    async def price(s: AsyncSession):
        return await set_event_terms(
            s, admin=await s.get(User, admin_id), practice_id=event,
            changes={"price_cents": 9_000},
        )

    async def mark(s: AsyncSession):
        return await set_invoice_issued(
            s, await s.get(User, admin_id), company, half, True,
        )

    result = await race(
        monkeypatch,
        holder=price,
        pause_in=(events_module, "record_audit"),
        rival=mark,
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    async with get_session_factory()() as s:
        mark_row = await s.scalar(
            select(InvoiceMark).where(InvoiceMark.company_id == company)
        )
        count = await s.scalar(
            select(func.count()).select_from(EventTerms).where(
                EventTerms.practice_id == event
            )
        )
    assert (mark_row.events, mark_row.amount_cents) == (1, 9_000)
    assert count == 1


async def test_two_admins_writing_one_events_terms_leave_one_row(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The first write of a row: the rival waits on the company's lock, then
    reads the holder's row and replaces it -- one row, two audits."""
    company = await _company(world)
    event = await _practice(world, company)
    other = await _person(client, 4, role=UserRole.ADMIN, name="Taras")

    def _write(admin_id: UUID, price: int):
        async def call(s: AsyncSession):
            return await set_event_terms(
                s, admin=await s.get(User, admin_id), practice_id=event,
                changes={"price_cents": price},
            )

        return call

    result = await race(
        monkeypatch,
        holder=_write(world["admin"]["id"], 1_000),
        pause_in=(events_module, "record_audit"),
        rival=_write(other["id"], 2_000),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    stored = await _stored_terms(event)
    assert (stored.price_cents, stored.set_by_user_id) == (2_000, other["id"])
    assert len(await _term_audits(event)) == 2
