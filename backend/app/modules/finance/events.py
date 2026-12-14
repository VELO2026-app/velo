# =============================================================================
# VELO Backend -- an event for a company: what it is, its terms (BE-323)
# =============================================================================
#
# A company pays a webinar, group therapy or a training held for it AS A
# WHOLE, at a price agreed for that one event; the psychologist's rate is
# agreed for it too; how many come, and whether they come, changes neither
# (owner, PM-33 08.12). Its participants may be guests by a link, with no
# booking at all, and it may run on the company's side (Teams) -- it is
# entered here all the same, to be invoiced and paid.
#
# A COMPANY EVENT is a practice
#   - whose service kind, read NOW by its value, is billed per event
#     (practice_service_kinds.billed_per_event, a retired kind included), and
#   - whose school, read NOW, is closed -- that school is the company (BE-247).
# It is read when asked, never snapshotted (owner, BE-323 gate): a curator
# who deletes the school (owner ruling I-11) makes the practice public
# (schools/service.py), and the event then leaves the company's invoices --
# an issued half included, which changed_since_issue then shows. That is the
# consequence of reading the company now, not a gap waiting for a fix.
#
# HELD -- what an invoice counts -- is status completed: the lifecycle worker
# completes every scheduled or live practice once its end has passed,
# bookings or none (bookings/autofinalize.py). A draft, a deleted, a
# cancelled practice is never held. Its DAY is instance_day(scheduled_at),
# the day an outcome's session_at gives a session.
#
# THE TERMS (finance_event_terms, finance/models.py EventTerms) are written
# by set_event_terms alone:
#   - a field not sent is kept, null clears it, 0 is a value; a row left
#     with neither is deleted;
#   - the same values again write nothing and audit nothing;
#   - a practice that is not a company event now is refused, 409
#     not_a_company_event; a cancelled one is not -- its terms change no
#     invoice;
#   - THE PRICE of an event whose day lies in an issued half of its company
#     does not change, 409 price_period_closed -- the lock of issued days of
#     finance/prices.py set_price, for one event. The rate closes no day
#     (nothing is issued against it).
#   - the write takes the company's finance lock (finance/locks.py) before
#     it reads the terms or the marks: the mark of an invoice
#     (admin/finance/invoices.py set_invoice_issued) takes it too, so a mark
#     and an event's price never pass each other.
#
# event_rates is what BE-249 reads for the psychologist's line of an event.
#
# ONE RULE IN EVERY REPORT (BE-361): what leaves the per-session count is
# exactly what is an event -- not_company_event_clause() below, the one
# WHERE of "not a company event", read by the company's invoice
# (admin/finance/invoices.py), the accruals (finance/accruals.py), the
# month report (admin/finance/report.py) and the company's limits
# (company_limits/service.py). So a billable B2B booking is in the
# company's invoice (as a session or in its event) and in the accruals, or
# in neither.
# =============================================================================

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import delete, exists, false, func, not_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import record_audit
from app.core.exceptions import ConflictError, NotFoundError
from app.core.instance_time import instance_day
from app.modules.finance.locks import lock_company_finance
from app.modules.finance.models import EventTerms, InvoiceMark
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.practices.service_kind_models import PracticeServiceKind
from app.modules.schools.models import School
from app.modules.users.models import User

TERM_FIELDS = ("price_cents", "rate_cents")


def event_kind_values():
    """SELECT the values of the kinds billed per event -- a subquery for
    Practice.service_kind.in_(...)."""
    return select(PracticeServiceKind.value).where(
        PracticeServiceKind.billed_per_event.is_(True)
    )


def company_event_clause():
    """The WHERE of a company event (module header): the practice's kind is
    billed per event and its school is closed. Correlated on Practice."""
    return (
        Practice.service_kind.in_(event_kind_values())
        & exists().where(School.id == Practice.school_id, School.is_closed.is_(True))
    )


def not_company_event_clause():
    """The WHERE of "not a company event" (module header, ONE RULE IN EVERY
    REPORT). Correlated on Practice, as company_event_clause.

    company_event_clause() is NULL, not FALSE, for a practice without a
    kind in a closed school (NULL IN ... AND TRUE), and NOT NULL keeps no
    row -- such a practice would leave every per-session count. Coalesced
    to false before NOT: a practice without a kind is no event."""
    return not_(func.coalesce(company_event_clause(), false()))


@dataclass(frozen=True)
class EventTermsView:
    practice_id: UUID
    # The company now; None -- the practice is not a company event now.
    company_id: UUID | None
    price_cents: int | None
    rate_cents: int | None


async def _practice(session: AsyncSession, practice_id: UUID) -> Practice:
    practice = await session.get(Practice, practice_id)
    if practice is None or practice.status == PracticeStatus.DELETED.value:
        raise NotFoundError("Practice not found", code="practice_not_found")
    return practice


async def company_of_event(
    session: AsyncSession, practice: Practice,
) -> UUID | None:
    """The company of `practice` if it is a company event now, else None."""
    if practice.school_id is None or practice.service_kind is None:
        return None
    found = await session.scalar(
        select(
            exists().where(
                PracticeServiceKind.value == practice.service_kind,
                PracticeServiceKind.billed_per_event.is_(True),
            )
            & exists().where(
                School.id == practice.school_id, School.is_closed.is_(True),
            )
        )
    )
    return practice.school_id if found else None


async def terms_of(
    session: AsyncSession, practice_ids: list[UUID],
) -> dict[UUID, EventTerms]:
    """The terms of each practice asked that has any; one query."""
    if not practice_ids:
        return {}
    rows = (
        await session.execute(
            select(EventTerms).where(EventTerms.practice_id.in_(practice_ids))
        )
    ).scalars()
    return {row.practice_id: row for row in rows}


async def event_rates(
    session: AsyncSession, practice_ids: list[UUID],
) -> dict[UUID, int | None]:
    """The psychologist's rate of each event asked -- None where none is
    agreed. For BE-249: the line of an event in a master's accruals."""
    terms = await terms_of(session, practice_ids)
    return {
        practice_id: (terms[practice_id].rate_cents if practice_id in terms else None)
        for practice_id in practice_ids
    }


async def event_rate(session: AsyncSession, practice_id: UUID) -> int | None:
    """One event's agreed rate (event_rates of one)."""
    return (await event_rates(session, [practice_id]))[practice_id]


async def get_event_terms(
    session: AsyncSession, practice_id: UUID,
) -> EventTermsView:
    """The terms of a practice and its company now; 404 if it is gone."""
    practice = await _practice(session, practice_id)
    terms = (await terms_of(session, [practice_id])).get(practice_id)
    return EventTermsView(
        practice_id=practice_id,
        company_id=await company_of_event(session, practice),
        price_cents=terms.price_cents if terms else None,
        rate_cents=terms.rate_cents if terms else None,
    )


async def _refuse_issued_day(
    session: AsyncSession, company_id: UUID, practice: Practice,
) -> None:
    day = instance_day(practice.scheduled_at)
    closed = (
        await session.execute(
            select(InvoiceMark.period_start, InvoiceMark.period_end).where(
                InvoiceMark.company_id == company_id,
                InvoiceMark.period_start <= day,
                InvoiceMark.period_end >= day,
            )
        )
    ).first()
    if closed is not None:
        raise ConflictError(
            message=(
                f"The company's invoice of {closed.period_start.isoformat()}"
                f"..{closed.period_end.isoformat()} is issued: the price of "
                f"this event does not change"
            ),
            code="price_period_closed",
        )


async def set_event_terms(
    session: AsyncSession,
    *,
    admin: User,
    practice_id: UUID,
    changes: dict[str, int | None],
) -> EventTermsView:
    """Write the terms of a company event (module header, THE TERMS).

    `changes` holds only the fields sent (TERM_FIELDS), None to clear one.
    """
    practice = await _practice(session, practice_id)
    company_id = await company_of_event(session, practice)
    if company_id is None:
        raise ConflictError(
            message=(
                "Not an event for a company: its service kind is not billed "
                "per event, or its school is not a company"
            ),
            code="not_a_company_event",
        )
    await lock_company_finance(session, company_id)

    terms = (
        await session.execute(
            select(EventTerms)
            .where(EventTerms.practice_id == practice_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    before = {
        field: (getattr(terms, field) if terms is not None else None)
        for field in TERM_FIELDS
    }
    after = {**before, **changes}
    moved = {
        field: {"from": before[field], "to": after[field]}
        for field in TERM_FIELDS
        if before[field] != after[field]
    }
    if not moved:
        return EventTermsView(
            practice_id, company_id, before["price_cents"], before["rate_cents"],
        )
    if "price_cents" in moved:
        await _refuse_issued_day(session, company_id, practice)

    if after["price_cents"] is None and after["rate_cents"] is None:
        await session.execute(
            delete(EventTerms).where(EventTerms.practice_id == practice_id)
        )
    elif terms is None:
        await session.execute(
            insert(EventTerms)
            .values(practice_id=practice_id, set_by_user_id=admin.id, **after)
            .on_conflict_do_update(
                index_elements=["practice_id"],
                set_={**after, "set_by_user_id": admin.id},
            )
        )
    else:
        for field in TERM_FIELDS:
            setattr(terms, field, after[field])
        terms.set_by_user_id = admin.id
    await session.flush()

    await record_audit(
        event="finance_event_terms_set",
        actor_id=admin.id,
        actor_type="admin",
        target_type="practice",
        target_id=practice_id,
        data={"company_id": str(company_id), **moved},
        session=session,
    )
    return EventTermsView(
        practice_id, company_id, after["price_cents"], after["rate_cents"],
    )
