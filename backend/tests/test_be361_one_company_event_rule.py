# =============================================================================
# VELO -- BE-361: one rule "company event" in every report
# =============================================================================
# Band 80540-80579 (plan, rule 6).
#
# The company's invoice leaves out of its sessions exactly what it bills as
# an event, by the predicate the accruals read (finance/events.py
# not_company_event_clause). So a billable B2B booking is in the company's
# invoice (a session, or in its event) AND in the accruals, or in neither.
# Every row of the gate's table of states is checked by the answers of the
# two routes for the same booking:
#   GET /api/v1/admin/finance/invoices/{company}?month&half -- the lines
#       (booking_id) and the event lines (practice_id);
#   GET /api/v1/admin/finance/accruals/{master}?month -- the master's paid
#       sessions and events (one master per test: his counts are its own).
#
# Outcomes are written as rows with their snapshots, as the system writes
# them (as test_be323_event_terms.py does): the reports only read them.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import SessionOutcomeRow
from app.modules.finance.events import set_event_terms
from app.modules.finance.models import FinancePrice, InvoiceMark, PriceKind
from app.modules.finance.prices import set_price
from app.modules.masters.models import MasterProfile
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.practices.service_kind_models import PracticeServiceKind
from app.modules.schools.models import School
from app.modules.schools.service import delete_school
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, login_user

BAND_MIN, BAND_MAX = 80540, 80579
_PEOPLE_FROM = BAND_MIN + 10

INVOICES = "/api/v1/admin/finance/invoices"
ACCRUALS = "/api/v1/admin/finance/accruals/{}"
REPORT = "/api/v1/admin/finance/report"

MONTH, HALF = "2025-03", 1
P = {"month": MONTH, "half": HALF}
IN_HALF = datetime(2025, 3, 5, 10, 0, tzinfo=UTC)
PRICE_FROM = date(2025, 1, 1)
COMPANY_PRICE = 1500
EVENT_PRICE = 20000

# A half ahead, for an event not held yet (the half runs or lies ahead).
AHEAD = {"month": "2030-03", "half": 1}
AHEAD_AT = datetime(2030, 3, 5, 10, 0, tzinfo=UTC)

WEBINAR = "be361_webinar"
CONSULTATION = "be361_consultation"

_made: list[UUID] = []


async def _clean(session: AsyncSession) -> None:
    band_users = select(User.id).where(User.telegram_id.between(BAND_MIN, BAND_MAX))
    band_schools = select(School.id).where(School.curator_user_id.in_(band_users))
    made = _made or [uuid4()]
    for model, column in (
        (InvoiceMark, InvoiceMark.company_id),
        (FinancePrice, FinancePrice.target_id),
    ):
        await session.execute(
            delete(model).where(or_(column.in_(band_schools), column.in_(made)))
        )
    await session.commit()
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
    await session.execute(
        delete(PracticeServiceKind).where(PracticeServiceKind.value.like("be361_%"))
    )
    await session.commit()


@pytest.fixture(autouse=True)
async def _cleanup(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> AsyncGenerator[None, None]:
    monkeypatch.setattr(settings, "timezone", "Europe/Kyiv")
    await _clean(db_session)
    yield
    await _clean(db_session)
    _made.clear()


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    admin = await login_user(client, telegram_id=BAND_MIN, first_name="Olena")
    master = await login_user(client, telegram_id=BAND_MIN + 1, first_name="Iryna")
    admin_id, master_id = UUID(admin["user"]["id"]), UUID(master["user"]["id"])
    async with get_session_factory()() as s:
        (await s.get(User, admin_id)).role = UserRole.ADMIN.value
        (await s.get(User, master_id)).role = UserRole.MASTER.value
        s.add(
            MasterProfile(
                user_id=master_id,
                data={"account": {"status": "verified"}, "profile": {
                    "display_name": "Test Master",
                    "bio": "m",
                }},
            )
        )
        s.add_all(
            [
                PracticeServiceKind(
                    value=WEBINAR, label="Вебінар", billed_per_event=True,
                ),
                PracticeServiceKind(
                    value=CONSULTATION, label="Консультація", billed_per_event=False,
                ),
            ]
        )
        await s.commit()
    return {
        "admin": auth_headers(admin["session_token"]),
        "admin_id": admin_id,
        "master_id": master_id,
        "people": 0,
    }


async def _company(world: dict, *, closed: bool = True, price: bool = True) -> UUID:
    """A school of the band; its company price from PRICE_FROM unless
    `price` is false."""
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=world["master_id"],
            name=f"C{uuid4().hex[:8]}",
            is_closed=closed,
        )
        s.add(school)
        await s.commit()
        _made.append(school.id)
        if price:
            await set_price(
                s,
                admin=await s.get(User, world["admin_id"]),
                kind=PriceKind.COMPANY_PRICE,
                target_id=school.id,
                effective_from=PRICE_FROM,
                amount_cents=COMPANY_PRICE,
            )
            await s.commit()
        return school.id


async def _people(world: dict, count: int) -> list[UUID]:
    async with get_session_factory()() as s:
        users = []
        for _ in range(count):
            world["people"] += 1
            users.append(
                User(
                    telegram_id=_PEOPLE_FROM + world["people"],
                    first_name=f"E{world['people']}",
                )
            )
        s.add_all(users)
        await s.commit()
        return [u.id for u in users]


async def _practice(
    world: dict,
    school: UUID | None,
    kind: str | None,
    *,
    snapshot: UUID | None = None,
    members: int = 2,
    outcome: str = "attended",
    segment: str = "b2b",
    at: datetime = IN_HALF,
    status: str = PracticeStatus.COMPLETED.value,
) -> tuple[UUID, list[UUID]]:
    """A practice of `kind` in `school`, with `members` bookings and their
    outcomes; a b2b snapshot names `snapshot` (by default the school)."""
    company = (snapshot or school) if segment == "b2b" else None
    members_ids = await _people(world, members)
    async with get_session_factory()() as s:
        practice = Practice(
            master_id=world["master_id"],
            practice_type="live",
            status=status,
            title=f"P{uuid4().hex[:8]}",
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
        await s.flush()
        bookings = []
        for who in members_ids:
            booking = Booking(
                practice_id=practice.id,
                user_id=who,
                status=BookingStatus.ATTENDED.value,
            )
            s.add(booking)
            await s.flush()
            bookings.append(booking.id)
            s.add(
                SessionOutcomeRow(
                    booking_id=booking.id,
                    practice_id=practice.id,
                    user_id=who,
                    master_id=world["master_id"],
                    school_id=company,
                    segment=segment,
                    direction=None,
                    service_kind=None,
                    session_at=at,
                    outcome=outcome,
                    decided_by="system",
                )
            )
        await s.commit()
        return practice.id, bookings


async def _event_price(world: dict, practice: UUID) -> None:
    async with get_session_factory()() as s:
        await set_event_terms(
            s,
            admin=await s.get(User, world["admin_id"]),
            practice_id=practice,
            changes={"price_cents": EVENT_PRICE, "rate_cents": 5000},
        )
        await s.commit()


async def _invoice(
    client: AsyncClient, world: dict, company: UUID, params: dict = P,
) -> dict:
    resp = await client.get(
        f"{INVOICES}/{company}", params=params, headers=world["admin"],
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _list_item(client: AsyncClient, world: dict, company: UUID) -> dict | None:
    resp = await client.get(INVOICES, params=P, headers=world["admin"])
    assert resp.status_code == 200, resp.text
    return next(
        (i for i in resp.json()["items"] if i["company_id"] == str(company)), None,
    )


async def _accrual(
    client: AsyncClient, world: dict, month: str = MONTH,
) -> tuple[int, int]:
    """(paid sessions, events) of the master's month."""
    resp = await client.get(
        ACCRUALS.format(world["master_id"]),
        params={"month": month},
        headers=world["admin"],
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    return body["sessions"], body["events"]


def _sessions_of(invoice: dict) -> set[str]:
    return {line["booking_id"] for line in invoice["lines"]}


def _events_of(invoice: dict) -> set[str]:
    return {line["practice_id"] for line in invoice["event_lines"]}


async def _as_sessions_in_both(
    client: AsyncClient, world: dict, company: UUID, bookings: list[UUID],
) -> None:
    invoice = await _invoice(client, world, company)
    assert _sessions_of(invoice) == {str(b) for b in bookings}
    assert invoice["event_lines"] == []
    assert await _accrual(client, world) == (len(bookings), 0)


async def _as_event_in_both(
    client: AsyncClient,
    world: dict,
    company: UUID,
    practice: UUID,
    *,
    snapshot: UUID | None = None,
) -> None:
    invoice = await _invoice(client, world, company)
    assert invoice["lines"] == []
    assert _events_of(invoice) == {str(practice)}
    if snapshot is not None:
        assert (await _invoice(client, world, snapshot))["lines"] == []
    assert await _accrual(client, world) == (0, 1)


async def _open(school: UUID) -> None:
    async with get_session_factory()() as s:
        await s.execute(
            update(School).where(School.id == school).values(is_closed=False)
        )
        await s.commit()


async def _delete(world: dict, school: UUID) -> None:
    """As its curator does (owner ruling I-11): the practices lose it."""
    async with get_session_factory()() as s:
        await delete_school(world["master_id"], school, s)
        await s.commit()


# ===========================================================================
# B2B, a billable outcome: the practice now
# ===========================================================================


async def test_a_company_event_is_an_event_in_both(
    client: AsyncClient, world: dict,
) -> None:
    """Per-event kind, its school closed and the snapshot's: one event line,
    no session -- in the invoice and in the accruals alike."""
    company = await _company(world)
    practice, _ = await _practice(world, company, WEBINAR)
    await _as_event_in_both(client, world, company, practice)


async def test_an_event_of_another_company_is_its_event_in_both(
    client: AsyncClient, world: dict,
) -> None:
    """The snapshot names A, the practice is now an event of the closed
    school B: B's event line, nothing in A's invoice; the accruals -- the
    event."""
    a = await _company(world)
    b = await _company(world)
    practice, _ = await _practice(world, b, WEBINAR, snapshot=a)
    await _as_event_in_both(client, world, b, practice, snapshot=a)


async def test_a_per_event_kind_in_an_open_school_is_sessions_in_both(
    client: AsyncClient, world: dict,
) -> None:
    """The defect: a per-event practice whose school is open is no event --
    its B2B bookings are sessions of the snapshot's company, as the
    accruals pay them (until BE-361 the invoice had them nowhere)."""
    company = await _company(world, closed=False)
    _, bookings = await _practice(world, company, WEBINAR)
    await _as_sessions_in_both(client, world, company, bookings)


async def test_a_per_event_kind_whose_school_is_deleted_is_sessions_in_both(
    client: AsyncClient, world: dict,
) -> None:
    """The defect, other half: the school deleted (practices.school_id
    cleared) -- sessions of the snapshot's company id, in both."""
    company = await _company(world)
    practice, bookings = await _practice(world, company, WEBINAR)
    await _delete(world, company)
    async with get_session_factory()() as s:
        assert (await s.get(Practice, practice)).school_id is None
    await _as_sessions_in_both(client, world, company, bookings)


@pytest.mark.parametrize("school_state", ["closed", "open", "deleted"])
@pytest.mark.parametrize("kind", [CONSULTATION, None], ids=["other-kind", "no-kind"])
async def test_a_practice_that_is_no_event_is_sessions_in_both(
    client: AsyncClient, world: dict, kind: str | None, school_state: str,
) -> None:
    """Another kind, or none, whatever the school: sessions in both. No kind
    in a closed school is the NULL the coalesce keeps (finance/events.py
    not_company_event_clause)."""
    company = await _company(world, closed=school_state != "open")
    _, bookings = await _practice(world, company, kind)
    if school_state == "deleted":
        await _delete(world, company)
    await _as_sessions_in_both(client, world, company, bookings)


async def test_a_kind_changed_away_from_per_event_makes_sessions(
    client: AsyncClient, world: dict,
) -> None:
    """The kind changed after the outcomes, per-event -> another: read now,
    sessions in both."""
    company = await _company(world)
    practice, bookings = await _practice(world, company, WEBINAR)
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice)
            .where(Practice.id == practice)
            .values(service_kind=CONSULTATION)
        )
        await s.commit()
    await _as_sessions_in_both(client, world, company, bookings)


async def test_a_kind_changed_to_per_event_makes_an_event(
    client: AsyncClient, world: dict,
) -> None:
    """The other way, in a closed school: an event in both."""
    company = await _company(world)
    practice, _ = await _practice(world, company, CONSULTATION)
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice)
            .where(Practice.id == practice)
            .values(service_kind=WEBINAR)
        )
        await s.commit()
    await _as_event_in_both(client, world, company, practice)


async def test_a_company_event_not_held_yet_is_in_neither(
    client: AsyncClient, world: dict,
) -> None:
    """A late cancel of an event that has not happened: no session (it is an
    event), no event line (not held) -- in neither."""
    company = await _company(world)
    await _practice(
        world, company, WEBINAR, outcome="late_cancel",
        at=AHEAD_AT, status=PracticeStatus.SCHEDULED.value,
    )
    invoice = await _invoice(client, world, company, AHEAD)
    assert (invoice["lines"], invoice["event_lines"]) == ([], [])
    assert await _accrual(client, world, AHEAD["month"]) == (0, 0)


@pytest.mark.parametrize("closed", [True, False], ids=["event", "no-event"])
async def test_a_booking_not_billable_is_in_neither(
    client: AsyncClient, world: dict, closed: bool,
) -> None:
    """not_billable leaves both, whatever the practice -- the accruals keep
    only the event line where there is one."""
    company = await _company(world, closed=closed)
    await _practice(world, company, WEBINAR, outcome="not_billable")
    invoice = await _invoice(client, world, company)
    assert invoice["lines"] == []
    assert await _accrual(client, world) == (0, 1 if closed else 0)


async def test_all_companies_and_one_see_the_same_sessions(
    client: AsyncClient, world: dict,
) -> None:
    """The list of invoices and one company's invoice read the same rows."""
    company = await _company(world, closed=False)
    _, bookings = await _practice(world, company, WEBINAR)
    item = await _list_item(client, world, company)
    assert item is not None
    assert (item["sessions"], item["events"]) == (len(bookings), 0)
    assert item["amount_cents"] == len(bookings) * COMPANY_PRICE
    assert len((await _invoice(client, world, company))["lines"]) == len(bookings)


# ===========================================================================
# B2C: never a session of a company's invoice
# ===========================================================================


@pytest.mark.parametrize(
    ("closed", "kind"),
    [(True, WEBINAR), (False, WEBINAR), (True, CONSULTATION)],
    ids=["company-event", "open-school", "other-kind"],
)
async def test_a_b2c_booking_is_no_session_of_an_invoice(
    client: AsyncClient, world: dict, closed: bool, kind: str,
) -> None:
    """A B2C snapshot: no session line ever; a company event is its event in
    the invoice and in the accruals; else a session of the accruals alone."""
    company = await _company(world, closed=closed)
    practice, _ = await _practice(world, company, kind, segment="b2c")
    invoice = await _invoice(client, world, company)
    assert invoice["lines"] == []
    event = closed and kind == WEBINAR
    assert _events_of(invoice) == ({str(practice)} if event else set())
    assert await _accrual(client, world) == ((0, 1) if event else (2, 0))


async def test_a_school_that_became_a_company_after_b2c_outcomes(
    client: AsyncClient, world: dict,
) -> None:
    """Gate, stake 4: a per-event practice of an open school, B2C outcomes;
    the school is closed -- the practice is the company's event in both,
    its bookings no session anywhere."""
    school = await _company(world, closed=False)
    practice, _ = await _practice(world, school, WEBINAR, segment="b2c")
    assert await _accrual(client, world) == (2, 0)
    async with get_session_factory()() as s:
        await s.execute(
            update(School).where(School.id == school).values(is_closed=True)
        )
        await s.commit()
    await _as_event_in_both(client, world, school, practice)


# ===========================================================================
# The issued half: changed_since_issue
# ===========================================================================


async def _mark(client: AsyncClient, world: dict, company: UUID):
    return await client.put(
        f"{INVOICES}/{company}",
        params=P,
        json={"issued": True},
        headers=world["admin"],
    )


async def test_an_issued_event_opened_into_sessions_shows_the_change(
    client: AsyncClient, world: dict,
) -> None:
    """Issued while the school was closed: one event line. The school opens:
    no event now, its two bookings are sessions -- sessions 0 -> 2,
    changed_since_issue up."""
    company = await _company(world)
    practice, bookings = await _practice(world, company, WEBINAR)
    await _event_price(world, practice)
    assert (await _mark(client, world, company)).status_code == 200
    before = await _list_item(client, world, company)
    assert (before["sessions"], before["events"], before["changed_since_issue"]) == (
        0, 1, False,
    )
    await _open(company)
    after = await _list_item(client, world, company)
    assert (after["sessions"], after["events"]) == (len(bookings), 0)
    assert after["status"] == "issued" and after["changed_since_issue"] is True
    await _as_sessions_in_both(client, world, company, bookings)


async def test_a_mark_issued_before_be361_shows_the_sessions_it_missed(
    client: AsyncClient, world: dict,
) -> None:
    """A mark that came through the deploy: issued under the old rule while
    the per-event practice's school was already open, it counted the
    company's one consultation and left the webinar's bookings out (they
    were neither sessions nor an event then). Such marks are rows of a live
    base before BE-361 -- reachable, written here as the old code wrote
    them. Read now: three sessions against the mark's one -- changed."""
    company = await _company(world, closed=False)
    await _practice(world, company, CONSULTATION, members=1)
    _, webinar_bookings = await _practice(world, company, WEBINAR)
    async with get_session_factory()() as s:
        s.add(
            InvoiceMark(
                company_id=company,
                period_start=date(2025, 3, 1),
                period_end=date(2025, 3, 15),
                issued_at=datetime(2025, 3, 20, tzinfo=UTC),
                issued_by_user_id=world["admin_id"],
                sessions=1,
                events=0,
                amount_cents=COMPANY_PRICE,
                company_name="Acme",
            )
        )
        await s.commit()
    item = await _list_item(client, world, company)
    assert (item["sessions"], item["events"]) == (1 + len(webinar_bookings), 0)
    assert item["amount_cents"] == 3 * COMPANY_PRICE
    assert item["status"] == "issued" and item["changed_since_issue"] is True


# ===========================================================================
# The money that changes (gate answer, stake 3)
# ===========================================================================


async def test_the_month_report_has_the_revenue_of_what_it_pays(
    client: AsyncClient, world: dict,
) -> None:
    """The month's B2B revenue is the invoices' (b2b_period): the open
    school's per-event bookings are its sessions now, at the company price."""
    company = await _company(world, closed=False)
    _, bookings = await _practice(world, company, WEBINAR)
    resp = await client.get(REPORT, params={"month": MONTH}, headers=world["admin"])
    assert resp.status_code == 200, resp.text
    b2b = next(s for s in resp.json()["segments"] if s["segment"] == "b2b")
    assert (b2b["sessions"], b2b["events"]) == (len(bookings), 0)
    assert b2b["revenue_cents"] == len(bookings) * COMPANY_PRICE


async def test_sessions_without_a_company_price_make_the_half_missing(
    client: AsyncClient, world: dict,
) -> None:
    """No company price on the day: the half is missing, and the mark is
    refused 409 price_missing until a price is set (BE-248, unchanged)."""
    company = await _company(world, closed=False, price=False)
    _, bookings = await _practice(world, company, WEBINAR)
    item = await _list_item(client, world, company)
    assert (item["sessions"], item["price_state"], item["amount_cents"]) == (
        len(bookings), "missing", None,
    )
    resp = await _mark(client, world, company)
    assert resp.status_code == 409, resp.text
    assert resp.json()["error"] == "price_missing"


@pytest.mark.parametrize("named", [True, False], ids=["named-by-a-mark", "nameless"])
async def test_a_deleted_schools_sessions_are_of_its_snapshot_company(
    client: AsyncClient, world: dict, named: bool,
) -> None:
    """The school deleted: the sessions are the snapshot's company id, its
    name from its latest mark that holds one (company_names), else null."""
    company = await _company(world)
    _, bookings = await _practice(world, company, WEBINAR)
    if named:
        async with get_session_factory()() as s:
            s.add(
                InvoiceMark(
                    company_id=company,
                    period_start=date(2025, 2, 16),
                    period_end=date(2025, 2, 28),
                    issued_at=datetime(2025, 3, 2, tzinfo=UTC),
                    issued_by_user_id=world["admin_id"],
                    sessions=1,
                    events=0,
                    amount_cents=COMPANY_PRICE,
                    company_name="Acme Ltd",
                )
            )
            await s.commit()
    await _delete(world, company)
    invoice = await _invoice(client, world, company)
    assert invoice["company_id"] == str(company)
    assert invoice["company_name"] == ("Acme Ltd" if named else None)
    assert _sessions_of(invoice) == {str(b) for b in bookings}
    assert await _accrual(client, world) == (len(bookings), 0)
