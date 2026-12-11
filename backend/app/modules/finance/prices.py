# =============================================================================
# VELO Backend -- prices and rates: the value on a day, the history, the write
# =============================================================================
#
# BE-246. What finance/models.py stores, read and written in one place:
#
#   prices_on / price_on               -- the value of a kind on a day, for
#                                         many (target, day) pairs at once or
#                                         one; None when nothing holds then;
#   master_rates_on / master_rate_on   -- a master's rate on a day: their own
#                                         if one holds that day, else the
#                                         instance's default on that day,
#                                         else None;
#   histories / history                -- every period of targets, each with
#                                         its last day, the latest first;
#   current_period                     -- the period of a history holding
#                                         on a day (today, for the screen);
#   set_price                          -- the value of a target from a day on;
#                                         a company's price never changes a
#                                         day of an issued invoice (BE-248).
#
# THE DAY is a calendar day of the instance's time zone. A report turns the
# moment of a session into it with core/instance_time.py instance_day, and
# asks here with that day -- never with a UTC date.
#
# NONE IS NOT ZERO. 0 is a value an admin set (a free pilot, a volunteer);
# None is "nothing holds that day": before the first value, or never set.
# A report shows the second as "no price", it never counts it as 0.
#
# THE READS ARE TWO QUERIES AT MOST, however many pairs: every row of the
# kinds and targets asked is loaded (a target's history is a handful of
# rows), and the days are found in memory. A report prices a month of
# sessions without a query per session.
# =============================================================================

from bisect import bisect_right
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, timedelta
from uuid import UUID

from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import record_audit
from app.core.exceptions import ConflictError
from app.modules.finance.locks import lock_company_finance
from app.modules.finance.models import (
    TARGETED_KINDS,
    FinancePrice,
    InvoiceMark,
    PriceKind,
)
from app.modules.users.models import User

# One (target, day) pair asked for; target None for the instance's kinds.
Wanted = tuple[UUID | None, date]


@dataclass(frozen=True)
class Period:
    """One value of a target and the days it holds."""

    amount_cents: int
    effective_from: date
    # The last day it holds, included; None -- it holds on.
    effective_to: date | None
    set_by_user_id: UUID


@dataclass(frozen=True)
class MasterRate:
    """A master's rate on a day, and whether it is their own."""

    amount_cents: int
    own: bool


def _check_target(kind: PriceKind, target_id: UUID | None) -> None:
    """A target for the targeted kinds, none for the instance's -- what the
    table's ck_finance_price_target holds. A mismatch is a programming
    error of the caller, not a state of the data."""
    if (kind in TARGETED_KINDS) != (target_id is not None):
        raise ValueError(f"{kind}: target_id {target_id!r} does not fit the kind")


async def _rows(
    session: AsyncSession, kind: PriceKind, targets: set[UUID | None],
) -> dict[UUID | None, list[FinancePrice]]:
    """Every row of `kind` for `targets`, per target, the earliest first."""
    by_target: dict[UUID | None, list[FinancePrice]] = {t: [] for t in targets}
    if not targets:
        return by_target
    ids = [t for t in targets if t is not None]
    matches = []
    if ids:
        matches.append(FinancePrice.target_id.in_(ids))
    if None in targets:
        matches.append(FinancePrice.target_id.is_(None))
    rows = (
        await session.execute(
            select(FinancePrice)
            .where(FinancePrice.kind == kind.value, or_(*matches))
            .order_by(FinancePrice.effective_from)
        )
    ).scalars()
    for row in rows:
        by_target[row.target_id].append(row)
    return by_target


def _value_on(rows: list[FinancePrice], day: date) -> int | None:
    """The amount of the latest row whose first day is `day` or before.

    `rows` are the earliest first, one per first day (uq_finance_prices_day),
    so the row holding on `day` is the last one starting on or before it.
    """
    i = bisect_right([row.effective_from for row in rows], day)
    return rows[i - 1].amount_cents if i else None


async def prices_on(
    session: AsyncSession, kind: PriceKind, wanted: Iterable[Wanted],
) -> dict[Wanted, int | None]:
    """The value of `kind` on each (target, day) asked; None where nothing
    holds that day. A pair asked twice is one answer. Nothing asked -- no
    query. For a master's rate as a report needs it (own, else the
    default), use master_rates_on."""
    pairs = set(wanted)
    for target_id, _ in pairs:
        _check_target(kind, target_id)
    rows = await _rows(session, kind, {target for target, _ in pairs})
    return {(t, day): _value_on(rows[t], day) for t, day in pairs}


async def price_on(
    session: AsyncSession, kind: PriceKind, target_id: UUID | None, day: date,
) -> int | None:
    """The value of one target of `kind` on `day` (prices_on of one pair)."""
    return (await prices_on(session, kind, [(target_id, day)]))[(target_id, day)]


async def master_rates_on(
    session: AsyncSession, wanted: Iterable[tuple[UUID, date]],
) -> dict[tuple[UUID, date], MasterRate | None]:
    """Each master's rate on each day asked: their own if one holds that
    day, else the instance's default on that day, else None.

    Own first, day by day: a master whose own rate starts on the 10th is
    paid the default before it. An own rate of 0 is their rate -- the
    default does not stand in for it.
    """
    pairs = set(wanted)
    if not pairs:
        return {}
    own = await _rows(
        session, PriceKind.MASTER_RATE, {master for master, _ in pairs},
    )
    default = (await _rows(session, PriceKind.DEFAULT_MASTER_RATE, {None}))[None]
    answer: dict[tuple[UUID, date], MasterRate | None] = {}
    for master, day in pairs:
        amount = _value_on(own[master], day)
        if amount is not None:
            answer[(master, day)] = MasterRate(amount, own=True)
            continue
        amount = _value_on(default, day)
        answer[(master, day)] = (
            None if amount is None else MasterRate(amount, own=False)
        )
    return answer


async def master_rate_on(
    session: AsyncSession, master_id: UUID, day: date,
) -> MasterRate | None:
    """One master's rate on `day` (master_rates_on of one pair)."""
    return (await master_rates_on(session, [(master_id, day)]))[(master_id, day)]


def _periods(rows: list[FinancePrice]) -> list[Period]:
    """The periods of one target's rows (the earliest first), the latest
    first: each holds until the day before the next starts, the latest
    holds on (None)."""
    periods: list[Period] = []
    for i, row in enumerate(rows):
        following = rows[i + 1] if i + 1 < len(rows) else None
        periods.append(
            Period(
                amount_cents=row.amount_cents,
                effective_from=row.effective_from,
                effective_to=(
                    following.effective_from - timedelta(days=1) if following else None
                ),
                set_by_user_id=row.set_by_user_id,
            )
        )
    periods.reverse()
    return periods


async def histories(
    session: AsyncSession, kind: PriceKind, targets: Iterable[UUID | None],
) -> dict[UUID | None, list[Period]]:
    """Every period of each target, the latest first -- one query for all
    of them. A period starting after today is in the list too, a coming
    change; a target never set has an empty list."""
    wanted = set(targets)
    for target_id in wanted:
        _check_target(kind, target_id)
    rows = await _rows(session, kind, wanted)
    return {target: _periods(rows[target]) for target in wanted}


async def history(
    session: AsyncSession, kind: PriceKind, target_id: UUID | None,
) -> list[Period]:
    """Every period of one target, the latest first (histories of one)."""
    return (await histories(session, kind, [target_id]))[target_id]


def current_period(periods: list[Period], today: date) -> Period | None:
    """The period holding on `today` of a history (latest first): the
    latest one that has started. None -- nothing set yet, or only coming
    values."""
    return next((p for p in periods if p.effective_from <= today), None)


async def set_price(
    session: AsyncSession,
    *,
    admin: User,
    kind: PriceKind,
    target_id: UUID | None,
    effective_from: date,
    amount_cents: int,
) -> None:
    """The value of a target from `effective_from` on.

    A new first day adds a period; it splits the one it falls into, so the
    days before it keep their value. The same first day again REPLACES that
    day's value (owner ruling at the BE-246 gate): a history holds one
    period per first day, and the audit log keeps what was replaced. The
    same value again writes nothing.

    TWO ADMINS ON ONE DAY: the existing row is taken FOR UPDATE; a row
    neither of them saw is inserted ON CONFLICT DO NOTHING on
    uq_finance_prices_day, and the loser takes the winner's row and
    replaces it -- one row, two audit entries, the later value standing.

    THE LOCK OF ISSUED DAYS (BE-248, owner ruling at the BE-246 and BE-248
    gates). Once a company's invoice of a half-month is marked issued
    (finance/models.py InvoiceMark), the company's price of those days does
    not change: a write whose days touch an issued half is refused, 409
    price_period_closed. The days a write touches run from effective_from
    to the day before the next first day already set -- or on without end
    when none follows; a backdated value for days before an issued half,
    which a later first day already cuts off, passes. A replacement of a day
    is judged the same way. The same value again changes nothing and is not
    refused. Taking the mark back opens the days again. The rates and the
    default price of a practice close no day: nothing is issued against
    them.

    The check and the mark are serialised on the company's finance lock
    (finance/locks.py), taken first: a mark and a price of one company never
    pass each other.
    """
    _check_target(kind, target_id)
    if kind == PriceKind.COMPANY_PRICE:
        await lock_company_finance(session, target_id)
    previous = (
        await session.execute(_same_day(kind, target_id, effective_from))
    ).scalar_one_or_none()
    if previous is not None and previous.amount_cents == amount_cents:
        return
    if kind == PriceKind.COMPANY_PRICE:
        await _refuse_issued_days(session, target_id, effective_from)

    if previous is None:
        inserted = (
            await session.execute(
                insert(FinancePrice)
                .values(
                    kind=kind.value,
                    target_id=target_id,
                    effective_from=effective_from,
                    amount_cents=amount_cents,
                    set_by_user_id=admin.id,
                )
                .on_conflict_do_nothing(constraint="uq_finance_prices_day")
                .returning(FinancePrice.id)
            )
        ).scalar_one_or_none()
        if inserted is not None:
            await _audit(
                session, admin, inserted, kind, target_id, effective_from,
                amount_cents, previous_amount_cents=None,
            )
            return
        # Another admin inserted this day in between: take that row.
        previous = (
            await session.execute(_same_day(kind, target_id, effective_from))
        ).scalar_one()

    if previous.amount_cents == amount_cents:
        return
    replaced = previous.amount_cents
    previous.amount_cents = amount_cents
    previous.set_by_user_id = admin.id
    await session.flush()
    await _audit(
        session, admin, previous.id, kind, target_id, effective_from,
        amount_cents, previous_amount_cents=replaced,
    )


async def _refuse_issued_days(
    session: AsyncSession, company_id: UUID, effective_from: date,
) -> None:
    """409 price_period_closed when a company price from `effective_from`
    would touch a day of an issued half-month of the company (set_price,
    THE LOCK OF ISSUED DAYS)."""
    following = (
        await session.execute(
            select(func.min(FinancePrice.effective_from)).where(
                FinancePrice.kind == PriceKind.COMPANY_PRICE.value,
                FinancePrice.target_id == company_id,
                FinancePrice.effective_from > effective_from,
            )
        )
    ).scalar_one()
    touched = [
        InvoiceMark.company_id == company_id,
        InvoiceMark.period_end >= effective_from,
    ]
    if following is not None:
        touched.append(InvoiceMark.period_start < following)
    closed = (
        await session.execute(
            select(InvoiceMark.period_start, InvoiceMark.period_end)
            .where(*touched)
            .order_by(InvoiceMark.period_start)
            .limit(1)
        )
    ).first()
    if closed is not None:
        raise ConflictError(
            message=(
                f"The company's invoice of {closed.period_start.isoformat()}"
                f"..{closed.period_end.isoformat()} is issued: its price does "
                f"not change"
            ),
            code="price_period_closed",
        )


def _same_day(kind: PriceKind, target_id: UUID | None, day: date):
    """The row of one target's first day, taken FOR UPDATE and read fresh."""
    return (
        select(FinancePrice)
        .where(
            FinancePrice.kind == kind.value,
            FinancePrice.target_id.is_(None)
            if target_id is None
            else FinancePrice.target_id == target_id,
            FinancePrice.effective_from == day,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )


async def _audit(
    session: AsyncSession,
    admin: User,
    row_id: UUID,
    kind: PriceKind,
    target_id: UUID | None,
    effective_from: date,
    amount_cents: int,
    *,
    previous_amount_cents: int | None,
) -> None:
    """One audit row per value written: what, for whom, from which day,
    and what it replaced (None -- a new first day)."""
    await record_audit(
        event="finance_price_set",
        actor_id=admin.id,
        actor_type="admin",
        target_type="finance_price",
        target_id=row_id,
        data={
            "kind": kind.value,
            "target_id": str(target_id) if target_id is not None else None,
            "effective_from": effective_from.isoformat(),
            "amount_cents": amount_cents,
            "previous_amount_cents": previous_amount_cents,
        },
        session=session,
    )
