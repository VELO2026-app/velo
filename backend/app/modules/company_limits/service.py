# =============================================================================
# VELO Backend -- the sessions a company pays for its employees (BE-317)
# =============================================================================
#
# A company is a closed school (BE-247); its employees are the school's
# students, and they book its practices as any student of velo does. The
# company pays an employee's consultations up to its limit -- N sessions per
# employee and calendar period (School.session_limit, session_limit_period)
# -- or all of them when it set none; past the limit the employee pays the
# practice's price, the price its master set, as any student of velo (owner,
# 10.12: GooDo is a version of velo and does not contradict it).
#
# WHO PAYS is decided once, when the purchase is made (decide_payer), and
# written into it: Purchase.company_school_id, the company, or NULL -- the
# buyer. Both roads of a booking reach it through the one writer of a
# purchase (payments/purchase.py create_purchase_for_booking: create_booking
# and waitlist/service.py confirm_waitlist), AFTER the buyer's row is taken
# FOR UPDATE (P-07): two bookings of one employee are counted one after the
# other, and the second sees the first. Nothing decided is decided again --
# the owner's 10.12, BE-317 gate:
#   - a limit set, raised, lowered or removed reaches the bookings made
#     after it; a booking made keeps what it was decided;
#   - a seat freed later (an early cancel, an outcome corrected to not
#     billable) does not make an employee's own booking the company's.
#
# THE COMPANY PAYS (decide_payer), else the buyer:
#   - the practice's school is a closed, ACTIVE school of which the buyer is
#     a student now -- closed_schools_of_student, the one definition the
#     isolation of BE-247 reads; and
#   - the practice is an event of the company (finance/events.py, BE-323):
#     the company pays it as a whole, its bookings take no seat (owner,
#     10.12) -- or
#   - the company has no limit -- or
#   - the employee's used sessions of the session's period are fewer than
#     the limit.
# A limit of 0 is a value: the company pays no consultation, only its
# events. The limit and the count are of the school whose practice it is;
# an employee of two companies has two (BE-317 gate, R7).
#
# A CONSULTATION is a practice of the company that is not its event now --
# no value of the service kinds' catalog names it: every instance keeps its
# own catalog, and at GooDo all that is not an event is a consultation
# (BE-317 gate, R3). A practice without a kind is a consultation.
#
# THE PERIOD of a session is the calendar period of its DAY -- the day of
# the instance's time zone (core/instance_time.py) of practice.scheduled_at,
# not the day the booking was made: a month; January-June or July-December;
# a year from January 1 (owner, 10.12).
#
# A SEAT is taken (used_sessions, one rule -- the BE-317 gate, R4) by a
# purchase that
#   - the company pays (company_school_id is the school),
#   - whose session's day, practice.scheduled_at READ NOW, lies in the period,
#   - whose practice is not the company's event NOW (company_event_clause),
#   - whose booking has no outcome yet, or a billable one -- attended, a
#     late cancel, a no-show (BILLABLE_OUTCOMES).
# That is exactly what the company is invoiced for (admin/finance/
# invoices.py): an early cancel, a practice the master cancelled, a block
# -- all of them not billable, each written with its refund -- free the
# seat; a cancel agreed with the psychologist, which an admin corrects to
# not billable, frees it too. The purchase's status is not read.
# =============================================================================

from dataclasses import dataclass
from datetime import date
from uuid import UUID

from sqlalchemy import Select, false, func, not_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.instance_time import instance_day, instance_day_bounds
from app.modules.bookings.outcome_models import BILLABLE_OUTCOMES, SessionOutcomeRow
from app.modules.finance.events import company_event_clause, company_of_event
from app.modules.payments.models import Purchase
from app.modules.practices.audience_service import closed_schools_of_student
from app.modules.practices.models import Practice
from app.modules.schools.models import School, SessionLimitPeriod

_BILLABLE = sorted(outcome.value for outcome in BILLABLE_OUTCOMES)


def period_days(period: str, day: date) -> tuple[date, date]:
    """The first and the last day of the calendar `period` that holds
    `day` (module header, THE PERIOD)."""
    match SessionLimitPeriod(period):
        case SessionLimitPeriod.MONTH:
            first = day.replace(day=1)
            last = (
                date(day.year + 1, 1, 1)
                if day.month == 12
                else date(day.year, day.month + 1, 1)
            )
            return first, date.fromordinal(last.toordinal() - 1)
        case SessionLimitPeriod.HALF_YEAR:
            if day.month <= 6:
                return date(day.year, 1, 1), date(day.year, 6, 30)
            return date(day.year, 7, 1), date(day.year, 12, 31)
        case SessionLimitPeriod.YEAR:
            return date(day.year, 1, 1), date(day.year, 12, 31)


def remaining_of(session_limit: int, used: int) -> int:
    """What an employee has left of the limit: never below 0, although
    `used` can be above the limit (used_sessions, KNOWN CEILING)."""
    return max(session_limit - used, 0)


def _used_query(school_id: UUID, first: date, last: date) -> Select:
    """SELECT (user_id, used) of the seats of `school_id` in the days
    first..last -- the rule of used_sessions."""
    lower, upper = instance_day_bounds(first, last)
    return (
        select(Purchase.user_id, func.count(Purchase.id).label("used"))
        .join(Practice, Practice.id == Purchase.practice_id)
        .outerjoin(
            SessionOutcomeRow, SessionOutcomeRow.booking_id == Purchase.booking_id,
        )
        .where(
            Purchase.company_school_id == school_id,
            Practice.scheduled_at >= lower,
            Practice.scheduled_at < upper,
            # The clause is NULL for a practice without a kind (NULL IN
            # ...), and NOT NULL keeps no row: coalesced to false first, as
            # finance/accruals.py does.
            not_(func.coalesce(company_event_clause(), false())),
            or_(
                SessionOutcomeRow.id.is_(None),
                SessionOutcomeRow.outcome.in_(_BILLABLE),
            ),
        )
        .group_by(Purchase.user_id)
    )


async def used_sessions(
    session: AsyncSession,
    school_id: UUID,
    first: date,
    last: date,
    user_ids: list[UUID] | None = None,
) -> dict[UUID, int]:
    """The seats of the company's limit each employee holds in the days
    first..last (module header, A SEAT) -- of the employees asked, or of
    all who hold any. An employee holding none is not in the dict.

    KNOWN CEILING -- used above the limit.
      1. Mechanics: a seat is counted by the session's day and the
         practice's kind READ NOW, and by the outcome as it stands. Three
         things move a booking into a period's count after the decision
         that made it the company's: the session moved by its master to a
         day of another period; the practice's kind changed from an event
         to a consultation; an outcome corrected back from not billable to
         billable. Each can bring an employee's used above the limit of
         that period: the bookings already made are not decided again.
      2. Status: acknowledged by design.
      3. Task: none -- no employee of GooDo holds a booking yet (owner,
         10.12), and the decision what such a booking is to count as is
         the owner's, case by case (5).
      4. Trigger: the admin's GET /admin/schools/{id}/session-limit shows
         an employee with used greater than session_limit.
      5. Agreed form of the fix: no booking is moved to the employee's
         payment automatically; when it fires -- a card with the owner's
         decision which booking counts as what.
      6. Rejected: deciding the booking again at a move or a change of
         kind -- it changes the money of a booking already made, after the
         fact; refusing a move across a period's border -- it breaks the
         move of a master who knows nothing of a company's limits.
    """
    query = _used_query(school_id, first, last)
    if user_ids is not None:
        if not user_ids:
            return {}
        query = query.where(Purchase.user_id.in_(user_ids))
    rows = (await session.execute(query)).all()
    return {row.user_id: int(row.used) for row in rows}


async def decide_payer(
    session: AsyncSession, *, user_id: UUID, practice: Practice,
) -> UUID | None:
    """Who pays a booking of `user_id` on `practice` made now: the company
    -- its school's id -- or the buyer -- None (module header, THE COMPANY
    PAYS).

    The writer of a purchase calls it under the buyer's row FOR UPDATE, so
    the count it reads is final for this booking (module header); the
    price preview calls it without a lock, to show what a booking would
    cost now.
    """
    if practice.school_id is None:
        return None
    company = (
        await session.execute(
            select(School.id, School.session_limit, School.session_limit_period)
            .where(
                School.id == practice.school_id,
                School.id.in_(closed_schools_of_student(user_id)),
            )
        )
    ).one_or_none()
    if company is None:
        return None
    if await company_of_event(session, practice) is not None:
        return company.id
    if company.session_limit is None:
        return company.id
    first, last = period_days(
        company.session_limit_period, instance_day(practice.scheduled_at),
    )
    used = (
        await used_sessions(session, company.id, first, last, [user_id])
    ).get(user_id, 0)
    return company.id if used < company.session_limit else None


@dataclass(frozen=True)
class CompanySessions:
    """An employee's limit in one company, for the day asked."""

    school_id: UUID
    school_name: str
    # None -- the company has no limit: the period and the counts are None.
    session_limit: int | None
    period: str | None
    period_start: date | None
    period_end: date | None
    used: int | None
    remaining: int | None


async def sessions_of_employee(
    session: AsyncSession, user_id: UUID, on: date,
) -> list[CompanySessions]:
    """The limit, used and remaining of `user_id` in every company he is an
    employee of now (a closed, active school's student), in the period of
    the day `on`; by the school's name. Not an employee -- []."""
    schools = (
        await session.execute(
            select(School)
            .where(School.id.in_(closed_schools_of_student(user_id)))
            .order_by(School.name, School.id)
        )
    ).scalars().all()
    result = []
    for school in schools:
        if school.session_limit is None:
            result.append(
                CompanySessions(
                    school_id=school.id,
                    school_name=school.name,
                    session_limit=None,
                    period=None,
                    period_start=None,
                    period_end=None,
                    used=None,
                    remaining=None,
                )
            )
            continue
        first, last = period_days(school.session_limit_period, on)
        used = (
            await used_sessions(session, school.id, first, last, [user_id])
        ).get(user_id, 0)
        result.append(
            CompanySessions(
                school_id=school.id,
                school_name=school.name,
                session_limit=school.session_limit,
                period=school.session_limit_period,
                period_start=first,
                period_end=last,
                used=used,
                remaining=remaining_of(school.session_limit, used),
            )
        )
    return result
