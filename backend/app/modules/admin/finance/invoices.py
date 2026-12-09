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
# THE PRICE STATE of an invoice:
#   empty   -- no billable session: sum 0, no unit price;
#   missing -- a session has no price that day: no sum (null);
#   single  -- every session at one price: the unit price and the sum;
#   mixed   -- the price changed inside the half: the sum, no unit price.
#
# THE STATUS: issued while a mark stands (finance/models.py InvoiceMark);
# else open while the half runs -- today, the instance's day, is not past
# its last day; a half ahead is open too -- else due.
#
# THE MARK (set_invoice_issued) is taken on the company's finance lock
# (finance/locks.py), first -- the lock a company's price takes too, so a
# mark and a price of one company never pass each other. A half that runs
# is not marked (409 period_open); an invoice without billable sessions is
# not marked (404 invoice_not_found), nor one missing a price (409
# price_missing) -- the mark would close the days whose price is missing.
# Taking the mark back is always allowed: the row goes, the audit keeps it.
#
# THE COMPANY'S NAME is the school's; a curator may delete a school (owner
# ruling I-11), and then its name comes from its marks -- the mark of the
# half asked, else the latest mark that holds a name -- or is null.
#
# A COMPANY IS KNOWN when it is a school, or any outcome or mark names it;
# an id none of them knows is 404 company_not_found.
# =============================================================================

from collections import Counter
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from uuid import UUID

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import record_audit
from app.core.config import settings
from app.core.exceptions import ConflictError, NotFoundError
from app.core.instance_time import instance_day, instance_day_bounds, instance_today
from app.modules.admin.finance.schemas import (
    CompanyInvoiceDetail,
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
from app.modules.finance.locks import lock_company_finance
from app.modules.finance.models import InvoiceMark, PriceKind
from app.modules.finance.prices import prices_on
from app.modules.practices.models import Practice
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
class _Line:
    booking_id: UUID
    practice_id: UUID
    company_id: UUID
    practice_title: str
    session_at: datetime
    day: date
    member_name: str
    outcome: str


async def _lines(
    session: AsyncSession, half: Half, company_id: UUID | None = None,
) -> list[_Line]:
    """The billable B2B sessions of the half, by their moment -- of one
    company, or of all."""
    start, end = instance_day_bounds(half.start, half.end)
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
        )
        .order_by(SessionOutcomeRow.session_at, SessionOutcomeRow.booking_id)
    )
    if company_id is not None:
        query = query.where(SessionOutcomeRow.school_id == company_id)
    return [
        _Line(
            booking_id=row.booking_id,
            practice_id=row.practice_id,
            company_id=row.school_id,
            practice_title=row.title,
            session_at=row.session_at,
            day=instance_day(row.session_at),
            member_name=display_name(row.first_name, row.last_name),
            outcome=row.outcome,
        )
        for row in (await session.execute(query)).all()
    ]


async def _prices(
    session: AsyncSession, lines: list[_Line],
) -> dict[tuple[UUID, date], int | None]:
    return await prices_on(
        session, PriceKind.COMPANY_PRICE,
        [(line.company_id, line.day) for line in lines],
    )


def _figures(prices: list[int | None]) -> tuple[str, int | None, int | None]:
    """(price_state, unit_price_cents, amount_cents) of an invoice's
    session prices -- the module header's four states."""
    if not prices:
        return "empty", None, 0
    if any(price is None for price in prices):
        return "missing", None, None
    amount = sum(prices)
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


async def _names(
    session: AsyncSession, companies: set[UUID], marks: dict[UUID, InvoiceMark],
) -> dict[UUID, str | None]:
    """Each company's name: the school's; a deleted school's from the mark
    of this half, else from its latest mark that holds a name; else None."""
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
    mark: InvoiceMark | None,
    half: Half,
    today: date,
) -> CompanyInvoiceRow:
    state, unit, amount = _figures(prices)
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
        price_state=state,
        unit_price_cents=unit,
        amount_cents=amount,
        status=status,
        issued_at=mark.issued_at if mark is not None else None,
        changed_since_issue=(
            mark is not None
            and (mark.sessions, mark.amount_cents) != (len(prices), amount)
        ),
    )


async def list_invoices(session: AsyncSession, half: Half) -> CompanyInvoices:
    """Every company's invoice of the half: those with billable sessions,
    and those with a mark on it even if none is billable any more."""
    today = instance_today()
    lines = await _lines(session, half)
    prices = await _prices(session, lines)
    marks = await _marks(session, half)
    by_company: dict[UUID, list[int | None]] = {company: [] for company in marks}
    for line in lines:
        by_company.setdefault(line.company_id, []).append(
            prices[(line.company_id, line.day)]
        )
    names = await _names(session, set(by_company), marks)
    rows = [
        _row(company, names[company], company_prices, marks.get(company), half, today)
        for company, company_prices in by_company.items()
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
) -> tuple[CompanyInvoiceRow, list[_Line], dict[tuple[UUID, date], int | None]]:
    lines = await _lines(session, half, company_id)
    prices = await _prices(session, lines)
    marks = await _marks(session, half, company_id)
    names = await _names(session, {company_id}, marks)
    row = _row(
        company_id,
        names[company_id],
        [prices[(line.company_id, line.day)] for line in lines],
        marks.get(company_id),
        half,
        instance_today(),
    )
    return row, lines, prices


async def company_invoice(
    session: AsyncSession, company_id: UUID, half: Half,
) -> CompanyInvoiceDetail:
    """One company's invoice of the half with every billable session."""
    await _require_known_company(session, company_id)
    row, lines, prices = await _company(session, company_id, half)
    counts = Counter(line.outcome for line in lines)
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
                price_cents=prices[(line.company_id, line.day)],
            )
            for line in lines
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
        row, _, _ = await _company(session, company_id, half)
        if row.sessions == 0:
            raise NotFoundError(
                "The company has no billable session in this half",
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

    row, _, _ = await _company(session, company_id, half)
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
            "amount_cents": mark.amount_cents,
            "company_name": mark.company_name,
            "issued_at": mark.issued_at.isoformat(),
        },
        session=session,
    )
