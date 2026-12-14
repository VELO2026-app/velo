# =============================================================================
# VELO Backend -- the held velpay facts for the admin, and the mark
# "refund made" (BE-330)
# =============================================================================
#
# A held fact (velpay/models.py VelpayHeldFact, facts.py _hold) is one velo
# did not apply. The admin sees each with what the server reads out of it
# -- by the readers of facts.py, the same functions the reader of the feed
# acts on, never a second parse -- the invoice its key finds and that
# invoice's person, all read now.
#
# WHAT IS SHOWN of the fact, a third party's JSON: a field of the wrong
# form is null and the answer still 200; the fact whole is in `fact`.
#   fact_type     -- `type`, a string that fits velpay_facts.type
#   fact_at       -- `at`, ISO 8601 with its zone, else null
#   amount_cents  -- `data.amount`, an integer > 0
#   currency      -- `data.currency`, three capital letters ([A-Z]{3})
#   payment       -- `data.payment`, a string not empty
# Amount and currency are read apart: one of the wrong form does not take
# the other with it. The invoice's currency is velo's own form, lower case
# (velpay/models.py TopupInvoice.currency); the fact's is velpay's border
# form, upper case.
#
# REFUNDABLE (owner's ruling 47): the mark is for a fact whose money left
# the client's card and was not credited by velo --
#   overpaid, key_already_paid, amount_mismatch, currency_mismatch,
#   currency_not_instance, and unknown_key of invoice.paid or
#   invoice.overpaid (the key is checked before the type, facts.py
#   _apply_invoice_fact, so a fact of either type with its money of form
#   may be held for its key).
# Not bad_field -- not even a payment that came without its id, seq or key
# (ruling 47, 14.12: velpay's breach of contract 5.1, seen in the list,
# sorted out with PAYMENTS) -- nor bad_profile, nor unknown_key of a type
# with no money. The rule is ONE expression, refundable_clause(): the
# element's `refundable`, the list's filter and the mark's check all read
# it; there is no copy of it in Python.
#
# THE MARK is a record that the admin gave the money back at the agent; it
# moves no money in velo (owner, 08.12). set_refunded:
#   - takes the fact's row FOR NO KEY UPDATE, refreshed (populate_existing),
#     before it reads the mark: two admins at once -- the second waits and
#     finds the first's mark, so the same value again holds under a race;
#   - no such row -- 404 held_fact_not_found; a fact that is not
#     refundable -- 409 held_fact_not_refundable, whatever the body: it has
#     no mark to set or take back;
#   - the same value again changes nothing and audits nothing;
#   - set: refunded_at now, refunded_by_user_id the admin; taken back: both
#     null (CHECK ck_velpay_held_refund_mark). Each move is an audit row,
#     held_fact_refunded / held_fact_unrefunded, its target the held fact.
# The reader of the feed only inserts held rows (INSERT ... ON CONFLICT DO
# NOTHING, which locks no row that is there): it never meets the mark.
#
# THE LIST: newest first -- held_at, then id, both descending (rows held in
# one transaction share held_at); `total` counts what the filters let
# through, not the page.
# =============================================================================

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import Select, and_, false, func, not_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.audit import record_audit
from app.core.exceptions import ConflictError, NotFoundError
from app.modules.users.helpers import display_name
from app.modules.users.models import User
from app.modules.velpay.facts import (
    MONEY_TYPES,
    fact_amount,
    fact_at,
    fact_currency,
    fact_payment,
    fact_type,
)
from app.modules.velpay.held_schemas import (
    AdminHeldFact,
    AdminHeldFactInvoice,
    AdminHeldFactPerson,
    AdminHeldFactsPage,
)
from app.modules.velpay.models import HeldReason, TopupInvoice, VelpayHeldFact

# The reasons whose fact always carried money (module header, REFUNDABLE).
REFUNDABLE_REASONS = (
    HeldReason.OVERPAID,
    HeldReason.KEY_ALREADY_PAID,
    HeldReason.AMOUNT_MISMATCH,
    HeldReason.CURRENCY_MISMATCH,
    HeldReason.CURRENCY_NOT_INSTANCE,
)

EVENT_REFUNDED = "held_fact_refunded"
EVENT_UNREFUNDED = "held_fact_unrefunded"
AUDIT_TARGET = "velpay_held_fact"


def refundable_clause():
    """Whether a held fact takes the mark (module header, REFUNDABLE): never
    NULL -- an unknown_key fact whose `type` is missing would make the OR
    NULL, and NOT NULL keeps no row."""
    return func.coalesce(
        or_(
            VelpayHeldFact.reason.in_([r.value for r in REFUNDABLE_REASONS]),
            and_(
                VelpayHeldFact.reason == HeldReason.UNKNOWN_KEY.value,
                VelpayHeldFact.fact["type"].astext.in_(
                    sorted(t.value for t in MONEY_TYPES)
                ),
            ),
        ),
        false(),
    )


def _query() -> Select:
    """Each held fact with its refundability, the invoice of its key, that
    invoice's person and the admin of its mark -- a row per held fact (the
    invoice's key is unique, a user is one row)."""
    person = aliased(User)
    marker = aliased(User)
    return (
        select(
            VelpayHeldFact,
            refundable_clause().label("refundable"),
            TopupInvoice,
            person.first_name.label("person_first"),
            person.last_name.label("person_last"),
            marker.first_name.label("marker_first"),
            marker.last_name.label("marker_last"),
        )
        .outerjoin(TopupInvoice, TopupInvoice.key == VelpayHeldFact.key)
        .outerjoin(person, person.id == TopupInvoice.user_id)
        .outerjoin(marker, marker.id == VelpayHeldFact.refunded_by_user_id)
    )


def _item(row: Any) -> AdminHeldFact:
    held: VelpayHeldFact = row.VelpayHeldFact
    invoice: TopupInvoice | None = row.TopupInvoice
    fact = held.fact
    return AdminHeldFact(
        id=held.id,
        reason=held.reason,
        held_at=held.held_at,
        fact_id=held.fact_id,
        fact_type=fact_type(fact),
        fact_at=fact_at(fact),
        key=held.key,
        amount_cents=fact_amount(fact),
        currency=fact_currency(fact),
        payment=fact_payment(fact),
        invoice=(
            AdminHeldFactInvoice(
                id=invoice.id,
                status=invoice.status,
                amount_cents=invoice.amount_cents,
                currency=invoice.currency,
                issued_at=invoice.issued_at,
            )
            if invoice is not None
            else None
        ),
        person=(
            AdminHeldFactPerson(
                id=invoice.user_id,
                name=display_name(row.person_first, row.person_last),
            )
            if invoice is not None
            else None
        ),
        fact=fact,
        refundable=row.refundable,
        refunded_at=held.refunded_at,
        refunded_by=(
            AdminHeldFactPerson(
                id=held.refunded_by_user_id,
                name=display_name(row.marker_first, row.marker_last),
            )
            if held.refunded_by_user_id is not None
            else None
        ),
    )


def _filters(
    reason: HeldReason | None,
    refunded: bool | None,
    refundable: bool | None,
) -> list:
    where = []
    if reason is not None:
        where.append(VelpayHeldFact.reason == reason.value)
    if refunded is not None:
        mark = VelpayHeldFact.refunded_at
        where.append(mark.is_not(None) if refunded else mark.is_(None))
    if refundable is not None:
        clause = refundable_clause()
        where.append(clause if refundable else not_(clause))
    return where


async def list_held_facts(
    session: AsyncSession,
    *,
    reason: HeldReason | None,
    refunded: bool | None,
    refundable: bool | None,
    limit: int,
    offset: int,
) -> AdminHeldFactsPage:
    """One page of the held facts, newest first (module header, THE LIST)."""
    where = _filters(reason, refunded, refundable)
    total = await session.scalar(
        select(func.count()).select_from(VelpayHeldFact).where(*where)
    )
    rows = (
        await session.execute(
            _query()
            .where(*where)
            .order_by(VelpayHeldFact.held_at.desc(), VelpayHeldFact.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    return AdminHeldFactsPage(
        items=[_item(row) for row in rows],
        total=total or 0,
        limit=limit,
        offset=offset,
    )


async def _one(session: AsyncSession, held_id: UUID) -> AdminHeldFact:
    row = (
        await session.execute(_query().where(VelpayHeldFact.id == held_id))
    ).one()
    return _item(row)


async def set_refunded(
    session: AsyncSession,
    admin: User,
    held_id: UUID,
    refunded: bool,
) -> AdminHeldFact:
    """Set the mark "refund made" on a held fact, or take it back (module
    header, THE MARK). The same value again writes nothing."""
    found = (
        await session.execute(
            select(VelpayHeldFact, refundable_clause().label("refundable"))
            .where(VelpayHeldFact.id == held_id)
            .with_for_update(key_share=True)
            .execution_options(populate_existing=True)
        )
    ).one_or_none()
    if found is None:
        raise NotFoundError("Held fact not found", code="held_fact_not_found")
    held: VelpayHeldFact = found.VelpayHeldFact
    if not found.refundable:
        raise ConflictError(
            message=(
                "This held fact carried no money that left the client's card: "
                "it has no mark of a refund"
            ),
            code="held_fact_not_refundable",
        )

    if refunded and held.refunded_at is None:
        held.refunded_at = datetime.now(UTC)
        held.refunded_by_user_id = admin.id
        await _audit(session, admin, EVENT_REFUNDED, held, held.refunded_at)
    elif not refunded and held.refunded_at is not None:
        await _audit(session, admin, EVENT_UNREFUNDED, held, held.refunded_at)
        held.refunded_at = None
        held.refunded_by_user_id = None
    await session.flush()
    return await _one(session, held_id)


async def _audit(
    session: AsyncSession,
    admin: User,
    event: str,
    held: VelpayHeldFact,
    refunded_at: datetime,
) -> None:
    """One audit row per move of a mark, with what the list shows of the
    fact and the moment of the mark set or taken back."""
    fact = held.fact
    await record_audit(
        event=event,
        actor_id=admin.id,
        actor_type="admin",
        target_type=AUDIT_TARGET,
        target_id=held.id,
        data={
            "reason": held.reason,
            "key": held.key,
            "fact_id": str(held.fact_id) if held.fact_id is not None else None,
            "amount_cents": fact_amount(fact),
            "currency": fact_currency(fact),
            "payment": fact_payment(fact),
            "refunded_at": refunded_at.isoformat(),
        },
        session=session,
    )
