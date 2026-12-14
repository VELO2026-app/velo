# =============================================================================
# VELO Backend -- Admin finance service: prices and rates (BE-246)
# =============================================================================
#
# The admin's side of finance/prices.py: whose price or rate a request may
# touch, and the answers of the screens. The values themselves -- the day a
# value holds, the history, the write -- live in finance/prices.py, the one
# place the reports read them from too.
#
# WHO HAS A PRICE OR A RATE:
#   a company -- a CLOSED school (BE-247, owner ruling at the BE-246 gate).
#     Its price is set only while it is closed (422 not_a_company else); it
#     is read for any school, so a company opened again keeps its history
#     in sight. A school that does not exist (deleted, or never) is a 404.
#   a master -- a user with a master profile, of any status: a suspended
#     psychologist still has sessions to be paid for. No profile -- 404.
#   the instance -- the default rate and the default price of a practice,
#     always there.
#
# "TODAY" is the instance's day (core/instance_time.py): the period
# answered as `current` is the one holding on it. Each answer reads it once
# and says which it was (PricedResponse.today, BE-329): the form starts its
# "from" there, so a value set on an untouched day holds from the day the
# screen showed as current -- not from the admin's browser day.
# =============================================================================

from datetime import date
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.exceptions import NotFoundError, VeloError
from app.core.instance_time import instance_today
from app.modules.admin.finance.schemas import (
    CompanyPriceRow,
    FinancePricesResponse,
    PriceChangeRequest,
    PricedResponse,
    PricePeriodResponse,
    RateBucket,
)
from app.modules.finance.models import PriceKind
from app.modules.finance.prices import (
    Period,
    current_period,
    histories,
    master_rates_on,
    set_price,
)
from app.modules.masters.models import MasterProfile
from app.modules.schools.models import School
from app.modules.users.helpers import display_name
from app.modules.users.models import User


async def _company(session: AsyncSession, company_id: UUID) -> School:
    school = await session.get(School, company_id)
    if school is None:
        raise NotFoundError("Company not found", code="company_not_found")
    return school


async def _require_master(session: AsyncSession, master_id: UUID) -> None:
    if await session.get(MasterProfile, master_id) is None:
        raise NotFoundError("Master not found", code="master_not_found")


async def _names(session: AsyncSession, periods: list[Period]) -> dict[UUID, str]:
    """The name of every admin who set a value of `periods`, one query."""
    ids = {p.set_by_user_id for p in periods}
    if not ids:
        return {}
    rows = await session.execute(
        select(User.id, User.first_name, User.last_name).where(User.id.in_(ids))
    )
    return {uid: display_name(first, last) for uid, first, last in rows}


def _period(period: Period, names: dict[UUID, str]) -> PricePeriodResponse:
    return PricePeriodResponse(
        amount_cents=period.amount_cents,
        effective_from=period.effective_from,
        effective_to=period.effective_to,
        # An admin row no longer there reads as anyone without a name does.
        changed_by_name=names.get(period.set_by_user_id, display_name(None, None)),
    )


def _priced(
    periods: list[Period], names: dict[UUID, str], today: date,
) -> PricedResponse:
    current = current_period(periods, today)
    return PricedResponse(
        currency=settings.currency,
        today=today,
        current=_period(current, names) if current is not None else None,
        history=[_period(p, names) for p in periods],
    )


async def priced(
    session: AsyncSession, kind: PriceKind, target_id: UUID | None,
) -> PricedResponse:
    """One price or rate with its history, as the screens show it."""
    periods = (await histories(session, kind, [target_id]))[target_id]
    return _priced(periods, await _names(session, periods), instance_today())


async def company_price(session: AsyncSession, company_id: UUID) -> PricedResponse:
    """A company's price with its history; any school that exists."""
    await _company(session, company_id)
    return await priced(session, PriceKind.COMPANY_PRICE, company_id)


async def master_rate(session: AsyncSession, master_id: UUID) -> PricedResponse:
    """A master's own rate with its history -- without the default: the
    screen shows the default beside it (FinancePricesResponse)."""
    await _require_master(session, master_id)
    return await priced(session, PriceKind.MASTER_RATE, master_id)


async def set_company_price(
    session: AsyncSession, admin: User, company_id: UUID, change: PriceChangeRequest,
) -> PricedResponse:
    """A company's price from a day on; a closed school only."""
    school = await _company(session, company_id)
    if not school.is_closed:
        raise VeloError(
            "Only a company -- a closed school -- has a price",
            code="not_a_company",
            status_code=422,
        )
    return await _set(session, admin, PriceKind.COMPANY_PRICE, company_id, change)


async def set_master_rate(
    session: AsyncSession, admin: User, master_id: UUID, change: PriceChangeRequest,
) -> PricedResponse:
    """A master's own rate from a day on."""
    await _require_master(session, master_id)
    return await _set(session, admin, PriceKind.MASTER_RATE, master_id, change)


async def set_instance_price(
    session: AsyncSession, admin: User, kind: PriceKind, change: PriceChangeRequest,
) -> PricedResponse:
    """The default rate or the default price of a practice from a day on."""
    return await _set(session, admin, kind, None, change)


async def _set(
    session: AsyncSession,
    admin: User,
    kind: PriceKind,
    target_id: UUID | None,
    change: PriceChangeRequest,
) -> PricedResponse:
    await set_price(
        session,
        admin=admin,
        kind=kind,
        target_id=target_id,
        effective_from=change.effective_from,
        amount_cents=change.amount_cents,
    )
    await session.flush()
    return await priced(session, kind, target_id)


async def finance_prices(session: AsyncSession) -> FinancePricesResponse:
    """Everything the "prices and rates" screen shows, all on one day:
    the instance's today, read once."""
    today = instance_today()

    instance = {
        kind: (await histories(session, kind, [None]))[None]
        for kind in (PriceKind.DEFAULT_PRACTICE_PRICE, PriceKind.DEFAULT_MASTER_RATE)
    }

    companies = (
        await session.execute(
            select(School.id, School.name)
            .where(School.is_closed.is_(True))
            .order_by(School.name, School.id)
        )
    ).all()
    company_periods = await histories(
        session, PriceKind.COMPANY_PRICE, [company_id for company_id, _ in companies],
    )

    names = await _names(
        session,
        [p for periods in instance.values() for p in periods]
        + [p for periods in company_periods.values() for p in periods],
    )

    verified = (
        await session.execute(
            select(MasterProfile.user_id).where(
                MasterProfile.data["account"]["status"].astext == "verified"
            )
        )
    ).scalars().all()
    rates = await master_rates_on(session, [(master, today) for master in verified])
    buckets: dict[int, int] = {}
    without = 0
    for rate in rates.values():
        if rate is None:
            without += 1
        else:
            buckets[rate.amount_cents] = buckets.get(rate.amount_cents, 0) + 1

    def _current(periods: list[Period]) -> PricePeriodResponse | None:
        period = current_period(periods, today)
        return _period(period, names) if period is not None else None

    return FinancePricesResponse(
        currency=settings.currency,
        default_practice_price=_priced(
            instance[PriceKind.DEFAULT_PRACTICE_PRICE], names, today,
        ),
        default_master_rate=_priced(
            instance[PriceKind.DEFAULT_MASTER_RATE], names, today,
        ),
        rate_distribution=[
            RateBucket(rate_cents=rate, masters=count)
            for rate, count in sorted(buckets.items(), reverse=True)
        ],
        masters_without_rate=without,
        companies=[
            CompanyPriceRow(
                company_id=company_id,
                company_name=name,
                current=_current(company_periods[company_id]),
            )
            for company_id, name in companies
        ],
    )
