# =============================================================================
# VELO Backend -- Admin finance: invoices to companies by half-month (BE-248)
# =============================================================================
#
# A company's invoice of a half-month (days 1-15, or 16 to the month's end,
# days of the instance's time zone): its billable B2B sessions -- the
# outcomes of BILLABLE_OUTCOMES whose segment is b2b and whose company is
# it (bookings/outcome_models.py) -- each at the company's price ON THE DAY
# OF THE SESSION (finance/prices.py prices_on). Counted from sessions and
# prices, never from payments (owner, 07.12). Counted afresh on every read:
# nothing of an invoice is stored but its mark.
#
# THE DAY OF A SESSION is instance_day(session_at) (core/instance_time.py);
# the half's sessions are found by the moments that bound its days
# (instance_day_bounds) -- the same rule, served by the index on session_at.
# session_at is the outcome's snapshot of the session's moment.
#
# EVENTS (BE-323, finance/events.py): a company event held in the half --
# status completed, its day instance_day(scheduled_at) in the half -- is ONE
# line of its company's invoice at the price agreed for it, whoever and
# however many came, guests by a link included. Its bookings are no session
# of any invoice: an outcome of a practice that is a company event leaves
# the per-session count whatever its segment (_session_rows), so the event
# and its bookings are never billed twice -- and both are decided by the
# practice NOW, its kind and its school, not by the outcome's snapshot
# (BE-323 gate). The two sides read one predicate (BE-361,
# finance/events.py not_company_event_clause): a booking of a practice of
# a per-event kind whose school is open or deleted is no event, and so a
# session of the company of its snapshot -- as the accruals pay it.
#
# THE PRICE STATE of an invoice:
#   empty   -- no billable session and no event: sum 0, no unit price;
#   missing -- a session has no price that day, or an event no agreed
#              price: no sum (null);
#   events  -- events alone, every one priced: the sum, no unit price;
#   single  -- every session at one price: the unit price (of a session)
#              and the sum, its events included;
#   mixed   -- the price changed inside the half: the sum, no unit price.
#
# THE STATUS: issued while a mark stands (finance/models.py InvoiceMark);
# else open while the half runs -- today, the instance's day, is not past
# its last day; a half ahead is open too -- else due.
#
# THE MARK (set_invoice_issued) is taken on the company's finance lock
# (finance/locks.py), first -- the lock a company's price takes too, so a
# mark and a price of one company never pass each other. A half that runs
# is not marked (409 period_open); an invoice without billable sessions or
# events is not marked (404 invoice_not_found), nor one missing a price (409
# price_missing) -- the mark would close the days whose price is missing.
# The mark keeps the invoice's sessions, events and sum; changed_since_issue
# compares all three.
# Taking the mark back is always allowed: the row goes, the audit keeps it.
#
# THE COMPANY'S NAME is the school's; a curator may delete a school (owner
# ruling I-11), and then its name comes from its marks -- the mark of the
# half asked, else the latest mark that holds a name -- or is null.
#
# A COMPANY IS KNOWN when it is a school, or any outcome or mark names it;
# an id none of them knows is 404 company_not_found.
#
# THE ARITHMETIC OF B2B is one: b2b_period gives the billable B2B sessions,
# each at its company's price on its day, and the company events, each at its
# agreed price, of any days; invoice_figures turns one invoice's prices into
# its price state and sum. An invoice is them over a half; the month report
# (admin/finance/report.py, BE-250) is them over a month, summed by company
# and half -- so its B2B revenue is the sum of the invoices by construction.
# =============================================================================

from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from uuid import UUID

from sqlalchemy import Row, exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import record_audit
from app.core.config import settings
from app.core.exceptions import ConflictError, NotFoundError
from app.core.instance_time import instance_day, instance_day_bounds, instance_today
from app.modules.admin.finance.schemas import (
    CompanyInvoiceDetail,
    CompanyInvoiceEventLine,
    CompanyInvoiceLine,
    CompanyInvoiceRow,
    CompanyInvoices,
    InvoiceOutcomeCounts,
)
from app.modules.bookings.outcome_models import (
    BILLABLE_OUTCOMES,
    Segment,
    SessionOutcomeRow,
)
from app.modules.finance.events import (
    company_event_clause,
    not_company_event_clause,
    terms_of,
)
from app.modules.finance.locks import lock_company_finance
from app.modules.finance.models import InvoiceMark, PriceKind
from app.modules.finance.prices import prices_on
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.schools.models import School
from app.modules.users.helpers import display_name
from app.modules.users.models import User

_BILLABLE = sorted(outcome.value for outcome in BILLABLE_OUTCOMES)


@dataclass(frozen=True)
class Half:
    """One half of a month: its `YYYY-MM`, 1 or 2, and its days."""

    month: str
    half: int
    start: date
    end: date


def half_of(month: str, half: int) -> Half:
    """The half `half` (1 or 2) of `month` (`YYYY-MM`). The router has
    checked both forms; a month out of range is the router's 422."""
    first = date.fromisoformat(f"{month}-01")
    if half == 1:
        return Half(month, 1, first, first.replace(day=15))
    following = (first.replace(day=28) + timedelta(days=4)).replace(day=1)
    return Half(month, 2, first.replace(day=16), following - timedelta(days=1))


@dataclass(frozen=True)
class B2BSession:
    """A billable B2B session: its booking, company, day and outcome, and
    the company's price on that day (None -- no price that day)."""

    booking_id: UUID
    practice_id: UUID
    company_id: UUID
    practice_title: str
    session_at: datetime
    day: date
    member_name: str
    outcome: str
    price_cents: int | None


@dataclass(frozen=True)
class B2BEvent:
    """A company event held on a day of the period, at its agreed price
    (None -- not agreed)."""

    practice_id: UUID
    company_id: UUID
    practice_title: str
    scheduled_at: datetime
    day: date
    service_kind: str
    master_name: str
    price_cents: int | None


@dataclass(frozen=True)
class B2BPeriod:
    """The billable B2B sessions and the company events of some days, each
    by its moment (module header, THE ARITHMETIC OF B2B)."""

    sessions: list[B2BSession]
    events: list[B2BEvent]


async def b2b_period(
    session: AsyncSession,
    start: date,
    end: date,
    company_id: UUID | None = None,
) -> B2BPeriod:
    """The billable B2B sessions and the company events of the days `start`
    to `end` of the instance's time zone, both included -- of one company,
    or of all. Four queries, whatever the period holds."""
    rows = await _session_rows(session, start, end, company_id)
    prices = await prices_on(
        session, PriceKind.COMPANY_PRICE,
        [(row.school_id, instance_day(row.session_at)) for row in rows],
    )
    sessions = []
    for row in rows:
        day = instance_day(row.session_at)
        sessions.append(
            B2BSession(
                booking_id=row.booking_id,
                practice_id=row.practice_id,
                company_id=row.school_id,
                practice_title=row.title,
                session_at=row.session_at,
                day=day,
                member_name=display_name(row.first_name, row.last_name),
                outcome=row.outcome,
                price_cents=prices[(row.school_id, day)],
            )
        )
    return B2BPeriod(
        sessions=sessions,
        events=await _events(session, start, end, company_id),
    )


async def _session_rows(
    session: AsyncSession,
    start_day: date,
    end_day: date,
    company_id: UUID | None,
) -> Sequence[Row]:
    """The billable B2B outcomes of the days, by their moment."""
    start, end = instance_day_bounds(start_day, end_day)
    query = (
        select(
            SessionOutcomeRow.booking_id,
            SessionOutcomeRow.practice_id,
            SessionOutcomeRow.school_id,
            SessionOutcomeRow.session_at,
            SessionOutcomeRow.outcome,
            Practice.title,
            User.first_name,
            User.last_name,
        )
        .join(Practice, Practice.id == SessionOutcomeRow.practice_id)
        .outerjoin(User, User.id == SessionOutcomeRow.user_id)
        .where(
            SessionOutcomeRow.segment == Segment.B2B.value,
            SessionOutcomeRow.outcome.in_(_BILLABLE),
            SessionOutcomeRow.session_at >= start,
            SessionOutcomeRow.session_at < end,
            # BE-323: a booking of a company event is billed by the event.
            not_company_event_clause(),
        )
        .order_by(SessionOutcomeRow.session_at, SessionOutcomeRow.booking_id)
    )
    if company_id is not None:
        query = query.where(SessionOutcomeRow.school_id == company_id)
    return (await session.execute(query)).all()


async def _events(
    session: AsyncSession,
    start_day: date,
    end_day: date,
    company_id: UUID | None,
) -> list[B2BEvent]:
    """The company events held on the days, by their moment, each with its
    agreed price (module header, EVENTS)."""
    start, end = instance_day_bounds(start_day, end_day)
    query = (
        select(
            Practice.id,
            Practice.school_id,
            Practice.title,
            Practice.scheduled_at,
            Practice.service_kind,
            User.first_name,
            User.last_name,
        )
        .outerjoin(User, User.id == Practice.master_id)
        .where(
            Practice.status == PracticeStatus.COMPLETED.value,
            Practice.scheduled_at >= start,
            Practice.scheduled_at < end,
            company_event_clause(),
        )
        .order_by(Practice.scheduled_at, Practice.id)
    )
    if company_id is not None:
        query = query.where(Practice.school_id == company_id)
    rows = (await session.execute(query)).all()
    terms = await terms_of(session, [row.id for row in rows])
    return [
        B2BEvent(
            practice_id=row.id,
            company_id=row.school_id,
            practice_title=row.title,
            scheduled_at=row.scheduled_at,
            day=instance_day(row.scheduled_at),
            service_kind=row.service_kind,
            master_name=display_name(row.first_name, row.last_name),
            price_cents=terms[row.id].price_cents if row.id in terms else None,
        )
        for row in rows
    ]


def invoice_figures(
    prices: list[int | None], event_prices: list[int | None],
) -> tuple[str, int | None, int | None]:
    """(price_state, unit_price_cents, amount_cents) of an invoice's session
    and event prices -- the module header's five states."""
    if not prices and not event_prices:
        return "empty", None, 0
    if any(price is None for price in [*prices, *event_prices]):
        return "missing", None, None
    amount = sum(prices) + sum(event_prices)
    if not prices:
        return "events", None, amount
    if len(set(prices)) == 1:
        return "single", prices[0], amount
    return "mixed", None, amount


async def _marks(
    session: AsyncSession, half: Half, company_id: UUID | None = None,
) -> dict[UUID, InvoiceMark]:
    query = select(InvoiceMark).where(InvoiceMark.period_start == half.start)
    if company_id is not None:
        query = query.where(InvoiceMark.company_id == company_id)
    marks = (await session.execute(query)).scalars()
    return {mark.company_id: mark for mark in marks}


async def company_names(
    session: AsyncSession, companies: set[UUID], marks: dict[UUID, InvoiceMark],
) -> dict[UUID, str | None]:
    """Each company's name: the school's; a deleted school's from the mark
    of this half, else from its latest mark that holds a name; else None.

    The one rule of a company's name (module header, THE COMPANY'S NAME),
    read by the invoices with the marks of their half and by the roster of
    the admin's practice detail (admin/practices/service.py, BE-339) with
    none -- a roster has no half, so a deleted school's name comes from its
    latest mark that holds one."""
    if not companies:
        return {}
    names: dict[UUID, str | None] = dict(
        (
            await session.execute(
                select(School.id, School.name).where(School.id.in_(companies))
            )
        ).all()
    )
    gone = companies - set(names)
    for company in gone:
        mark = marks.get(company)
        if mark is not None and mark.company_name is not None:
            names[company] = mark.company_name
    still = {company for company in gone if company not in names}
    if still:
        rows = await session.execute(
            select(InvoiceMark.company_id, InvoiceMark.company_name)
            .where(
                InvoiceMark.company_id.in_(still),
                InvoiceMark.company_name.is_not(None),
            )
            .order_by(InvoiceMark.period_start.desc())
        )
        for company, name in rows.all():
            names.setdefault(company, name)
    return {company: names.get(company) for company in companies}


def _row(
    company_id: UUID,
    name: str | None,
    prices: list[int | None],
    event_prices: list[int | None],
    mark: InvoiceMark | None,
    half: Half,
    today: date,
) -> CompanyInvoiceRow:
    state, unit, amount = invoice_figures(prices, event_prices)
    events_amount = (
        None if any(p is None for p in event_prices) else sum(event_prices)
    )
    if mark is not None:
        status = "issued"
    elif today <= half.end:
        status = "open"
    else:
        status = "due"
    return CompanyInvoiceRow(
        company_id=company_id,
        company_name=name,
        sessions=len(prices),
        events=len(event_prices),
        price_state=state,
        unit_price_cents=unit,
        events_amount_cents=events_amount,
        amount_cents=amount,
        status=status,
        issued_at=mark.issued_at if mark is not None else None,
        changed_since_issue=(
            mark is not None
            and (mark.sessions, mark.events, mark.amount_cents)
            != (len(prices), len(event_prices), amount)
        ),
    )


async def list_invoices(session: AsyncSession, half: Half) -> CompanyInvoices:
    """Every company's invoice of the half: those with billable sessions or
    events, and those with a mark on it even if none is billable any more."""
    today = instance_today()
    period = await b2b_period(session, half.start, half.end)
    marks = await _marks(session, half)
    by_company: dict[UUID, tuple[list[int | None], list[int | None]]] = {
        company: ([], []) for company in marks
    }
    for line in period.sessions:
        by_company.setdefault(line.company_id, ([], []))[0].append(
            line.price_cents
        )
    for event in period.events:
        by_company.setdefault(event.company_id, ([], []))[1].append(
            event.price_cents
        )
    names = await company_names(session, set(by_company), marks)
    rows = [
        _row(
            company, names[company], session_prices, event_prices,
            marks.get(company), half, today,
        )
        for company, (session_prices, event_prices) in by_company.items()
    ]
    rows.sort(
        key=lambda r: (r.company_name is None, r.company_name or "", str(r.company_id))
    )
    return CompanyInvoices(
        month=half.month,
        half=half.half,
        period_start=half.start,
        period_end=half.end,
        currency=settings.currency,
        items=rows,
        total_sessions=sum(r.sessions for r in rows),
        total_events=sum(r.events for r in rows),
        total_amount_cents=sum(
            r.amount_cents for r in rows if r.amount_cents is not None
        ),
        companies_without_price=sum(1 for r in rows if r.price_state == "missing"),
    )


async def _require_known_company(session: AsyncSession, company_id: UUID) -> None:
    known = (
        await session.execute(
            select(
                exists().where(School.id == company_id)
                | exists().where(SessionOutcomeRow.school_id == company_id)
                | exists().where(InvoiceMark.company_id == company_id)
            )
        )
    ).scalar_one()
    if not known:
        raise NotFoundError("Company not found", code="company_not_found")


async def _company(
    session: AsyncSession, company_id: UUID, half: Half,
) -> tuple[CompanyInvoiceRow, B2BPeriod]:
    period = await b2b_period(session, half.start, half.end, company_id)
    marks = await _marks(session, half, company_id)
    names = await company_names(session, {company_id}, marks)
    row = _row(
        company_id,
        names[company_id],
        [line.price_cents for line in period.sessions],
        [event.price_cents for event in period.events],
        marks.get(company_id),
        half,
        instance_today(),
    )
    return row, period


async def company_invoice(
    session: AsyncSession, company_id: UUID, half: Half,
) -> CompanyInvoiceDetail:
    """One company's invoice of the half with every billable session and
    every event."""
    await _require_known_company(session, company_id)
    row, period = await _company(session, company_id, half)
    counts = Counter(line.outcome for line in period.sessions)
    return CompanyInvoiceDetail(
        **row.model_dump(),
        month=half.month,
        half=half.half,
        period_start=half.start,
        period_end=half.end,
        currency=settings.currency,
        counts=InvoiceOutcomeCounts(
            attended=counts["attended"],
            late_cancel=counts["late_cancel"],
            no_show=counts["no_show"],
        ),
        lines=[
            CompanyInvoiceLine(
                booking_id=line.booking_id,
                practice_id=line.practice_id,
                practice_title=line.practice_title,
                scheduled_at=line.session_at,
                session_date=line.day,
                member_name=line.member_name,
                outcome=line.outcome,
                price_cents=line.price_cents,
            )
            for line in period.sessions
        ],
        event_lines=[
            CompanyInvoiceEventLine(
                practice_id=event.practice_id,
                practice_title=event.practice_title,
                scheduled_at=event.scheduled_at,
                session_date=event.day,
                service_kind=event.service_kind,
                master_name=event.master_name,
                price_cents=event.price_cents,
            )
            for event in period.events
        ],
    )


async def set_invoice_issued(
    session: AsyncSession,
    admin: User,
    company_id: UUID,
    half: Half,
    issued: bool,
) -> CompanyInvoiceRow:
    """Mark the company's invoice of the half issued, or take the mark
    back (module header, THE MARK). The same value again writes nothing."""
    if instance_today() <= half.end:
        raise ConflictError(
            message="The half still runs: its invoice is not issued yet",
            code="period_open",
        )
    await lock_company_finance(session, company_id)
    await _require_known_company(session, company_id)
    mark = (await _marks(session, half, company_id)).get(company_id)

    if issued and mark is None:
        row, _ = await _company(session, company_id, half)
        if row.sessions == 0 and row.events == 0:
            raise NotFoundError(
                "The company has no billable session and no event in this half",
                code="invoice_not_found",
            )
        if row.price_state == "missing":
            raise ConflictError(
                message="A session of this invoice has no price: set it first",
                code="price_missing",
            )
        mark = InvoiceMark(
            company_id=company_id,
            period_start=half.start,
            period_end=half.end,
            issued_at=datetime.now(UTC),
            issued_by_user_id=admin.id,
            sessions=row.sessions,
            events=row.events,
            amount_cents=row.amount_cents,
            company_name=row.company_name,
        )
        session.add(mark)
        await session.flush()
        await _audit(session, admin, "invoice_issued", mark)
    elif not issued and mark is not None:
        await _audit(session, admin, "invoice_unissued", mark)
        await session.delete(mark)
        await session.flush()

    row, _ = await _company(session, company_id, half)
    return row


async def _audit(
    session: AsyncSession, admin: User, event: str, mark: InvoiceMark,
) -> None:
    """One audit row per move of a mark, with what the mark holds."""
    await record_audit(
        event=event,
        actor_id=admin.id,
        actor_type="admin",
        target_type="company",
        target_id=mark.company_id,
        data={
            "period_start": mark.period_start.isoformat(),
            "period_end": mark.period_end.isoformat(),
            "sessions": mark.sessions,
            "events": mark.events,
            "amount_cents": mark.amount_cents,
            "company_name": mark.company_name,
            "issued_at": mark.issued_at.isoformat(),
        },
        session=session,
    )
