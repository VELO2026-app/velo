# =============================================================================
# VELO Backend -- Refund Service (Phase 6.5, updated Phase 6.7 Batch 4)
# =============================================================================
#
# Refund and early-finalize logic for booking/practice cancellations.
#
# THREE SCENARIOS:
#
#   A) User cancels > 24h before practice (refund_booking):
#      - Reverse frozen master credit + refund user.
#      - No promo / Master promo:
#          master_ledger(-(paid_cents - school), frozen) + user_ledger(+paid_cents)
#      - Company promo:
#          master_ledger(-(amount_cents - school), frozen)
#          + user_ledger(+paid_cents)
#          + company_ledger(+discount_cents, marketing reversal)
#      - A school's practice, besides (BE-302): the curator's
#          master_ledger(-school, frozen) -- his share of the purchase,
#          written frozen at it (purchase.py WHEN).
#      - A session a package paid (BE-307): the same master's and
#          curator's rows, and instead of user_ledger(+paid_cents) the
#          package's company_ledger(+paid_cents, package) with its session
#          available again -- or, the package refunded by an admin before,
#          user_ledger(+paid_cents) as any refund, the package untouched
#          (packages/service.py give_back_session).
#      - Purchase -> REFUNDED.
#
#   B) User cancels <= 24h before practice (early_finalize_booking):
#      - Master keeps the money. Immediate unfreeze + the platform's share
#        (purchase.py book_platform_share), as at the practice's completion.
#      - No promo / Master promo:
#          master_ledger(-(paid_cents - school), frozen reversal)
#          master_ledger(+(paid_cents - school), available)
#      - Company promo:
#          master_ledger(-(amount_cents - school), frozen reversal)
#          master_ledger(+(amount_cents - school), available)
#          (marketing debit stays -- practice was "consumed")
#      - A school's practice, besides: the curator's
#          master_ledger(-school, frozen reversal)
#          master_ledger(+school, available)
#      - Then, of paid_cents:
#          master_ledger(-platform, available) + company_ledger(+platform)
#      - Purchase -> COMPLETED.
#
#   C) Master cancels entire practice (refund_all_bookings_for_practice):
#      - 100% refund to every active booking (uses refund_booking).
#      - All waitlist entries -> left.
#      - Recalculate current_participants -> 0 (Frontend Backlog A-03).
#
#   D) An admin corrects a COMPLETED purchase's outcome to not_billable
#      (refund_completed_purchase, BE-336; owner 10.12: "as an early
#      cancel"). The money is out of frozen already -- the completion, or a
#      late cancel, made it available -- so each movement of the purchase
#      and of B is taken back by its own row, out of available:
#          master_ledger(+platform, available) "Возврат комиссии"
#            + company_ledger(-platform, commission)
#          master_ledger(-(credit - school), available) "Возврат"
#          the curator's master_ledger(-school, available) "Возврат"
#          user_ledger(+paid_cents) -- a session a package paid: back into
#            the package, or to the wallet if the package was refunded by an
#            admin, as in A (BE-307)
#          company promo: company_ledger(+discount_cents, marketing reversal)
#      (credit: what the master was credited at the purchase, KEY PROMO
#      INSIGHT below; platform: the purchase's commission_cents.) Row by
#      row, so the master's income and feed -- the sums of the titled rows
#      -- come to 0 for the purchase, and the platform's commission leaves
#      the company's ledger as commission.
#      Refused, before any write, when the master's or the curator's
#      available balance is below his part (credit - school - platform; the
#      school's share; both when the curator is the master) -- 409
#      refund_exceeds_available: the money was withdrawn, and the owner
#      decides outside the system (10.12); no negative balance, no refund
#      at the platform's expense.
#      - Purchase -> REFUNDED; commission_cents stays, a snapshot.
#
#   Every refund, the late cancel (B) included, takes its buyer's users row
#   before the ledgers' owners (lock_people; BE-353); a refund of a session
#   a package paid takes the package's row between the two (BE-307,
#   packages/service.py lock_package_of; purchase.py LOCKS). Every path of several
#   refunds in one transaction -- C, a block by the master
#   (masters/groups_service.py block_student), a block in a school
#   (schools/service.py) -- takes the buyers, then the ledgers' owners, of
#   all of them before the first (lock_refund_owners; purchase.py LOCKS).
#
# KEY PROMO INSIGHT:
#   "Master reversal amount" = what master originally received (frozen),
#   less the school's share he gave the curator at the purchase (BE-302):
#   - No promo:      paid_cents (= price)                  - school share
#   - Master promo:  paid_cents (master absorbed discount) - school share
#   - Company promo: amount_cents (company covered gap)    - school share
#   The school's share is of paid_cents in every case
#   (purchase.school_share_cents; 0 outside any school).
#
#   Helper _get_master_frozen_amount(purchase) encapsulates this logic.
#
# WHY REVERSAL, NOT UPDATE?
#   master_ledger entries don't carry booking_id, so we can't
#   target a specific frozen entry for UPDATE. Instead, we create
#   an offsetting negative frozen entry. When finalize_purchases
#   later runs bulk UPDATE (is_frozen=False), the original and
#   reversal cancel each other out -- cached balances stay correct.
#
# INVARIANTS:
#   - Every refund/early-finalize creates EVEN number of ledger entries
#   - refund_booking touches pending purchases only, and returns the
#     school's share frozen at the purchase from the curator of its
#     snapshot (BE-302); refund_completed_purchase touches completed ones
#     only, out of available (D)
#   - SUM(all ledgers) = 0 after each operation
#   - Free practices (paid_cents=0) get zero-amount entries (proof of path)
#   - Purchase.status guards against double processing (idempotency)
#
# SESSION RULES:
#   No session.commit() (P-01). Caller manages transaction.
# =============================================================================

from datetime import datetime, timezone
from uuid import UUID

import structlog
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import record_audit
from app.core.exceptions import NotFoundError, VeloError
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import (
    CompanyLedgerType,
    LedgerStatus,
    MasterLedger,
    Purchase,
    PurchaseStatus,
)
from app.modules.packages.models import SessionPackage
from app.modules.packages.service import give_back_session, lock_package_of
from app.modules.payments.purchase import book_platform_share, ledger_owners
from app.modules.payments.service import (
    lock_people,
    lock_ledger_owners,
    record_company_ledger,
    record_master_ledger,
    record_user_ledger,
)
from app.modules.practices.models import Practice
from app.modules.promos.models import Promo, PromoType
from app.modules.users.models import User
from app.modules.waitlist.models import ACTIVE_STATUSES as WL_ACTIVE, WaitlistStatus, Waitlist

logger = structlog.get_logger()


async def _get_master_frozen_amount(
    purchase: Purchase,
    session: AsyncSession,
) -> int:
    """Determine what the master holds frozen of this purchase: what he
    was credited less the school's share (BE-302).

    Loads the promo to determine type. The credit:
    - Company promo: amount_cents (master got full price).
    - Master promo / no promo: paid_cents.
    Less purchase.school_share_cents, which the purchase moved frozen to
    the curator (purchase.py book_school_share); 0 outside any school.
    """
    credit = purchase.paid_cents
    if purchase.promo_id and purchase.discount_cents > 0:
        promo = await session.get(Promo, purchase.promo_id)
        if promo and promo.type == PromoType.COMPANY.value:
            credit = purchase.amount_cents

    return credit - purchase.school_share_cents


async def purchase_credit(purchase: Purchase, session: AsyncSession) -> int:
    """What the master was credited at the purchase: amount_cents under a
    company promo, else paid_cents (KEY PROMO INSIGHT). Above 0 -- the
    purchase moved money, the buyer's or the platform's; 0 -- a purchase
    the company pays (BE-317), a free practice, a master's promo of 100%."""
    return await _get_master_frozen_amount(purchase, session) + (
        purchase.school_share_cents
    )


async def lock_refund_owners(
    *,
    bookings: list[Booking],
    practices: list[Practice],
    session: AsyncSession,
) -> None:
    """Take the buyers of these bookings, then the ledgers' owners of
    every pending purchase of them -- the practices' masters and the
    curators of the purchases' snapshots -- each in one order, before a
    transaction of several refunds writes the first (purchase.py LOCKS).

    refund_booking takes its own buyer and pair; a transaction of several
    would take them booking by booking otherwise -- the master and a
    curator, then another curator below them both (a school handed over
    between two purchases), or the masters of two practices of a school in
    the order of its loop; and the buyers after the first master's profile
    (BE-353, lock_people). Every booking's person, not only the pending
    purchases' buyers: the caller's loop writes rows referencing each of
    them, whatever the purchase. Taking a row it already holds changes
    nothing. Between the two, the packages that paid any of the pending
    purchases (BE-307), in the order of their id: refund_booking gives
    each session back under its package's row, and the order is the
    purchase's -- buyer, package, owners (purchase.py LOCKS).
    """
    booking_ids = [b.id for b in bookings]
    if not booking_ids:
        return
    await lock_people(
        user_ids={b.user_id for b in bookings}, session=session,
    )
    await session.execute(
        select(SessionPackage.id)
        .where(
            SessionPackage.id.in_(
                select(Purchase.package_id).where(
                    Purchase.booking_id.in_(booking_ids),
                    Purchase.status == PurchaseStatus.PENDING.value,
                    Purchase.package_id.isnot(None),
                )
            )
        )
        .order_by(SessionPackage.id)
        .with_for_update()
    )
    curators = (
        await session.execute(
            select(Purchase.school_curator_user_id).where(
                Purchase.booking_id.in_(booking_ids),
                Purchase.status == PurchaseStatus.PENDING.value,
                Purchase.school_curator_user_id.isnot(None),
            )
        )
    ).scalars().all()
    owners = {p.master_id for p in practices} | set(curators)
    await lock_ledger_owners(user_ids=owners, session=session)


async def _is_company_promo(
    purchase: Purchase,
    session: AsyncSession,
) -> bool:
    """Check if purchase used a company promo."""
    if not purchase.promo_id or purchase.discount_cents == 0:
        return False
    promo = await session.get(Promo, purchase.promo_id)
    return promo is not None and promo.type == PromoType.COMPANY.value


async def refund_booking(
    *,
    booking: Booking,
    practice: Practice,
    session: AsyncSession,
    cancelled_by_master: bool = False,
) -> Purchase:
    """Refund a single booking: 100% return to user.

    No promo / Master promo:
        master_ledger: -paid_cents (frozen, reverses original credit)
        user_ledger:   +paid_cents (refund to user wallet)

    Company promo:
        master_ledger:  -amount_cents (frozen, reverses FULL price credit)
        user_ledger:    +paid_cents   (refund what user actually paid)
        company_ledger: +discount_cents (marketing reversal)

    A school's practice (BE-302): the master's reversal is less the
    school's share, and the curator of the snapshot returns it:
        master_ledger: -school (frozen) in the CURATOR's ledger,
                       "Возврат", the master as counterparty

    Even for free practices (paid_cents=0), zero-amount entries
    are created to maintain the double-entry proof-of-path invariant.

    Args:
        booking: The cancelled booking (already status=cancelled).
        practice: The associated practice.
        session: Active async session (caller manages transaction).
        cancelled_by_master: True when master cancelled the practice.

    Returns:
        The updated Purchase (status=REFUNDED).

    Raises:
        NotFoundError: If no purchase exists for this booking (ERR-04).
    """
    # Load purchase with FOR UPDATE (P-12).
    stmt = (
        select(Purchase)
        .where(Purchase.booking_id == booking.id)
        .with_for_update()
    )
    result = await session.execute(stmt)
    # ERR-04: scalar_one_or_none + explicit guard instead of bare
    # scalar_one which raises unhandled NoResultFound -> 500.
    purchase = result.scalar_one_or_none()

    if not purchase:
        raise NotFoundError(
            f"Purchase not found for booking {booking.id}"
        )

    # Idempotency guard: skip if already processed.
    if purchase.status != PurchaseStatus.PENDING.value:
        logger.warning(
            "refund_skipped_not_pending",
            purchase_id=str(purchase.id),
            current_status=purchase.status,
        )
        return purchase

    trigger = "master_cancel" if cancelled_by_master else "user_cancel"
    reason_suffix = f"practice={practice.id}"

    # purchase.py LOCKS: the buyer's row, the package's (BE-307), then every
    # ledger this writes, in one order, before its first write -- owners
    # first closed a cycle with a purchase by the same buyer (BE-353,
    # lock_people).
    await lock_people(user_ids={purchase.user_id}, session=session)
    await lock_package_of(session, purchase)
    await lock_ledger_owners(
        user_ids=ledger_owners(practice, [purchase]), session=session,
    )

    # Determine master frozen amount (depends on promo type).
    master_frozen = await _get_master_frozen_amount(purchase, session)
    is_company = await _is_company_promo(purchase, session)

    # Step 1: Reverse master frozen credit.
    await record_master_ledger(
        user_id=practice.master_id,
        amount_cents=-master_frozen,
        reason=f"refund:{reason_suffix}",
        is_frozen=True,
        practice_id=practice.id,
        session=session,
        # E2: surface as a master-facing transaction -- the booking the master
        # saw as "+ Оплата за практику" was refunded; net for this practice = 0.
        title="Возврат",
        counterparty_id=booking.user_id,
    )

    # Step 1b: A school's practice -- the curator returns the school's
    # share frozen at the purchase (BE-302).
    if purchase.school_curator_user_id is not None:
        await record_master_ledger(
            user_id=purchase.school_curator_user_id,
            amount_cents=-purchase.school_share_cents,
            reason=f"refund:{reason_suffix}",
            is_frozen=True,
            practice_id=practice.id,
            session=session,
            title="Возврат",
            counterparty_id=practice.master_id,
        )

    # Step 2: Refund user (what they actually paid) -- a session a package
    # paid goes back into the package, or to the wallet if an admin
    # refunded the package (scenario A in the header, BE-307).
    to_package = False
    if purchase.package_id is not None:
        to_package = await give_back_session(
            session, purchase=purchase, reason_suffix=reason_suffix,
        )
    else:
        await record_user_ledger(
            user_id=booking.user_id,
            amount_cents=purchase.paid_cents,
            reason=f"refund:{reason_suffix}",
            session=session,
        )

    # Step 3: Company promo marketing reversal.
    if is_company and purchase.discount_cents > 0:
        await record_company_ledger(
            amount_cents=purchase.discount_cents,
            ledger_type=CompanyLedgerType.MARKETING.value,
            reason=f"refund_promo:{reason_suffix}",
            reference_id=purchase.id,
            session=session,
        )

    # Update purchase status.
    purchase.status = PurchaseStatus.REFUNDED.value

    # Audit.
    await record_audit(
        event="purchase_refunded",
        actor_id=booking.user_id,
        actor_type="system" if cancelled_by_master else "user",
        target_type="purchase",
        target_id=purchase.id,
        data={
            "practice_id": str(practice.id),
            "booking_id": str(booking.id),
            "refunded_cents": purchase.paid_cents,
            "master_reversal_cents": master_frozen,
            "school_share_reversal_cents": purchase.school_share_cents,
            "marketing_reversal_cents": purchase.discount_cents if is_company else 0,
            "trigger": trigger,
            "package_id": str(purchase.package_id) if purchase.package_id else None,
            "to_package": to_package,
        },
        session=session,
    )

    logger.info(
        "booking_refunded",
        purchase_id=str(purchase.id),
        booking_id=str(booking.id),
        practice_id=str(practice.id),
        user_id=str(booking.user_id),
        refunded_cents=purchase.paid_cents,
        master_reversal_cents=master_frozen,
        trigger=trigger,
    )

    return purchase


async def early_finalize_booking(
    *,
    booking: Booking,
    practice: Practice,
    session: AsyncSession,
) -> Purchase:
    """Early-finalize a single booking: master keeps the money.

    Used when a user cancels within the deadline window (< 24h).
    The master receives the funds immediately (minus the platform's and the
    school's shares, BE-302), rather than waiting for practice finalization;
    so does the curator his school's share.

    No promo / Master promo (school: the school's share, 0 outside a school):
        master_ledger: -(paid_cents - school) (frozen, reverses the credit)
        master_ledger: +(paid_cents - school) (available)

    Company promo:
        master_ledger: -(amount_cents - school) (frozen, reverses FULL price)
        master_ledger: +(amount_cents - school) (available)
        (marketing debit stays -- practice was "consumed")

    A school's practice, besides -- the curator of the snapshot:
        master_ledger: -school (frozen), +school (available)

    Then the platform's share of paid_cents (book_platform_share):
        master_ledger: -platform (available) + company_ledger: +platform

    Even for free practices (paid_cents=0), zero-amount entries
    are created to maintain the double-entry proof-of-path invariant.

    The buyer's users row is taken (lock_people) before the ledgers'
    owners although nothing here writes it: the CALLER writes it after
    this -- cancel_booking's diary rows reference the buyer, an FK's KEY
    SHARE. With the owners taken first, that write closed the cycle with a
    purchase by the same buyer (BE-353); taken here, as refund_booking
    takes its own, every refund or finalize of a booking takes the rows its
    transaction writes before the owners, in one place.

    Args:
        booking: The cancelled booking (already status=cancelled).
        practice: The associated practice.
        session: Active async session (caller manages transaction).

    Returns:
        The updated Purchase (status=COMPLETED).

    Raises:
        NotFoundError: If no purchase exists for this booking (ERR-04).
    """
    # Load purchase with FOR UPDATE (P-12).
    stmt = (
        select(Purchase)
        .where(Purchase.booking_id == booking.id)
        .with_for_update()
    )
    result = await session.execute(stmt)
    # ERR-04: scalar_one_or_none + explicit guard instead of bare
    # scalar_one which raises unhandled NoResultFound -> 500.
    purchase = result.scalar_one_or_none()

    if not purchase:
        raise NotFoundError(
            f"Purchase not found for booking {booking.id}"
        )

    # Idempotency guard: skip if already processed.
    if purchase.status != PurchaseStatus.PENDING.value:
        logger.warning(
            "early_finalize_skipped_not_pending",
            purchase_id=str(purchase.id),
            current_status=purchase.status,
        )
        return purchase

    reason_suffix = f"practice={practice.id}"

    # purchase.py LOCKS: the buyer's row (for the caller's write, see the
    # docstring), then every ledger this writes, in one order, before its
    # first write.
    await lock_people(user_ids={purchase.user_id}, session=session)
    await lock_ledger_owners(
        user_ids=ledger_owners(practice, [purchase]), session=session,
    )

    # Determine master frozen amount (depends on promo type).
    master_frozen = await _get_master_frozen_amount(purchase, session)

    # Step 1: Reverse the original frozen credit.
    await record_master_ledger(
        user_id=practice.master_id,
        amount_cents=-master_frozen,
        reason=f"late_cancel_reversal:{reason_suffix}",
        is_frozen=True,
        practice_id=practice.id,
        session=session,
    )

    # Step 2: Add to available balance (unfrozen).
    await record_master_ledger(
        user_id=practice.master_id,
        amount_cents=master_frozen,
        reason=f"late_cancel_earnings:{reason_suffix}",
        is_frozen=False,
        practice_id=practice.id,
        session=session,
    )

    # Step 2b: A school's practice -- the curator's share frozen at the
    # purchase, freed the same way (BE-302).
    if purchase.school_curator_user_id is not None:
        await record_master_ledger(
            user_id=purchase.school_curator_user_id,
            amount_cents=-purchase.school_share_cents,
            reason=f"late_cancel_reversal:{reason_suffix}",
            is_frozen=True,
            practice_id=practice.id,
            session=session,
        )
        await record_master_ledger(
            user_id=purchase.school_curator_user_id,
            amount_cents=purchase.school_share_cents,
            reason=f"late_cancel_earnings:{reason_suffix}",
            is_frozen=False,
            practice_id=practice.id,
            session=session,
        )

    # Step 3: the platform's share (L-07: integer math, paid_cents).
    # Steps 1, 2 and 2b above (frozen reversal + available credit) are
    # internal plumbing -- they net to the sale and the school's share
    # already shown at booking time, so they stay untitled and out of the
    # feed. Only the platform's share is a new master-facing transaction.
    commission = await book_platform_share(
        purchase=purchase, practice=practice, session=session,
    )

    # Update purchase.
    now = datetime.now(timezone.utc)
    purchase.status = PurchaseStatus.COMPLETED.value
    purchase.completed_at = now

    # Audit.
    await record_audit(
        event="purchase_completed",
        actor_id=booking.user_id,
        actor_type="user",
        target_type="purchase",
        target_id=purchase.id,
        data={
            "practice_id": str(practice.id),
            "booking_id": str(booking.id),
            "paid_cents": purchase.paid_cents,
            "master_amount": master_frozen,
            "commission_cents": commission,
            "school_share_cents": purchase.school_share_cents,
            "trigger": "late_cancel",
        },
        session=session,
    )

    logger.info(
        "booking_early_finalized",
        purchase_id=str(purchase.id),
        booking_id=str(booking.id),
        practice_id=str(practice.id),
        user_id=str(booking.user_id),
        paid_cents=purchase.paid_cents,
        master_amount=master_frozen,
        commission_cents=commission,
        school_share_cents=purchase.school_share_cents,
    )

    return purchase


async def refund_completed_purchase(
    *,
    purchase: Purchase,
    admin: User,
    session: AsyncSession,
) -> Purchase:
    """Refund a COMPLETED purchase with money -- scenario D in the header
    (BE-336): an admin corrected its session's outcome to not_billable.

    The caller (bookings/outcome_service.py correct_session_outcome) holds
    the outcome's row and this purchase FOR UPDATE, and has decided that
    it is completed and moved money (purchase_credit > 0). Here, in the
    order the purchase takes them (purchase.py LOCKS) -- the buyer's row
    first, then the ledgers' owners: a refund taking the owners first
    closes a cycle with a purchase of the same buyer (BE-353) -- then the
    owners' available balances checked against their parts, then the rows.

    Raises:
        VeloError: 409 refund_exceeds_available -- the master's or the
            curator's available balance is below his part; nothing written.
    """
    practice = await session.get(Practice, purchase.practice_id)
    reason_suffix = f"practice={practice.id}"

    await lock_people(user_ids={purchase.user_id}, session=session)
    await lock_package_of(session, purchase)
    await lock_ledger_owners(
        user_ids=ledger_owners(practice, [purchase]), session=session,
    )

    master_return = await _get_master_frozen_amount(purchase, session)
    platform = purchase.commission_cents
    school = purchase.school_share_cents
    is_company = await _is_company_promo(purchase, session)

    # Each owner's part, a curator who is the master summed into one.
    parts = {practice.master_id: master_return - platform}
    if purchase.school_curator_user_id is not None:
        curator = purchase.school_curator_user_id
        parts[curator] = parts.get(curator, 0) + school
    for owner, needed in sorted(parts.items()):
        # The cache the withdrawal checks (withdrawals/service.py), read
        # fresh under the profile's lock just taken.
        available = (
            await session.execute(
                select(MasterProfile.available_cents).where(
                    MasterProfile.user_id == owner
                )
            )
        ).scalar_one()
        if available < needed:
            raise VeloError(
                "The available balance does not cover this person's part "
                "of the refund: the money was withdrawn",
                code="refund_exceeds_available",
                extra={
                    "user_id": str(owner),
                    "needed_cents": needed,
                    "available_cents": available,
                },
                status_code=409,
            )

    # The platform's share back to the master, then the master's credit
    # less the school's share back to the buyer.
    await record_master_ledger(
        user_id=practice.master_id,
        amount_cents=platform,
        reason=f"commission_refund:{reason_suffix}",
        is_frozen=False,
        practice_id=practice.id,
        session=session,
        title="Возврат комиссии",
    )
    await record_company_ledger(
        amount_cents=-platform,
        ledger_type=CompanyLedgerType.COMMISSION.value,
        reason=f"commission_refund:{reason_suffix}",
        reference_id=purchase.id,
        session=session,
    )
    await record_master_ledger(
        user_id=practice.master_id,
        amount_cents=-master_return,
        reason=f"refund:{reason_suffix}",
        is_frozen=False,
        practice_id=practice.id,
        session=session,
        title="Возврат",
        counterparty_id=purchase.user_id,
    )
    if purchase.school_curator_user_id is not None:
        await record_master_ledger(
            user_id=purchase.school_curator_user_id,
            amount_cents=-school,
            reason=f"refund:{reason_suffix}",
            is_frozen=False,
            practice_id=practice.id,
            session=session,
            title="Возврат",
            counterparty_id=practice.master_id,
        )
    # The buyer's money back -- a session a package paid into the package,
    # or to the wallet if an admin refunded the package (D, BE-307).
    to_package = False
    if purchase.package_id is not None:
        to_package = await give_back_session(
            session, purchase=purchase, reason_suffix=reason_suffix,
        )
    else:
        await record_user_ledger(
            user_id=purchase.user_id,
            amount_cents=purchase.paid_cents,
            reason=f"refund:{reason_suffix}",
            session=session,
        )
    if is_company:
        await record_company_ledger(
            amount_cents=purchase.discount_cents,
            ledger_type=CompanyLedgerType.MARKETING.value,
            reason=f"refund_promo:{reason_suffix}",
            reference_id=purchase.id,
            session=session,
        )

    purchase.status = PurchaseStatus.REFUNDED.value

    await record_audit(
        event="purchase_refunded",
        actor_id=admin.id,
        actor_type="admin",
        target_type="purchase",
        target_id=purchase.id,
        data={
            "practice_id": str(practice.id),
            "booking_id": str(purchase.booking_id),
            "refunded_cents": purchase.paid_cents,
            "master_reversal_cents": master_return,
            "school_share_reversal_cents": school,
            "commission_reversal_cents": platform,
            "marketing_reversal_cents": purchase.discount_cents if is_company else 0,
            "trigger": "outcome_corrected",
            "package_id": str(purchase.package_id) if purchase.package_id else None,
            "to_package": to_package,
        },
        session=session,
    )
    logger.info(
        "completed_purchase_refunded",
        purchase_id=str(purchase.id),
        booking_id=str(purchase.booking_id),
        refunded_cents=purchase.paid_cents,
        master_reversal_cents=master_return,
        commission_reversal_cents=platform,
    )
    return purchase


async def refund_all_bookings_for_practice(
    *,
    practice: Practice,
    session: AsyncSession,
) -> int:
    """Refund all active bookings when master cancels a practice.

    For each confirmed/pending booking:
    1. Set booking status -> cancelled
    2. Call refund_booking (double-entry reversal)
    3. Cancel its Zoom registrant (cancel_registrant_for_booking: our row
       cancelled, the Zoom-side cancel queued for the retry poller -- BE-100)

    Also clears the waitlist: all active entries -> left.
    Recalculates current_participants -> 0 (Frontend Backlog A-03).

    Args:
        practice: The practice being cancelled (already locked FOR UPDATE).
        session: Active async session (caller manages transaction).

    Returns:
        Number of bookings refunded.
    """
    # Load all active bookings with FOR UPDATE (P-12).
    from app.modules.zoom.service import cancel_registrant_for_booking

    stmt = (
        select(Booking)
        .where(
            Booking.practice_id == practice.id,
            Booking.status.in_({
                BookingStatus.PENDING.value,
                BookingStatus.CONFIRMED.value,
            }),
        )
        .with_for_update()
    )
    result = await session.execute(stmt)
    bookings = list(result.scalars().all())
    # purchase.py LOCKS: the buyers, then the owners, of every refund below,
    # before the first.
    await lock_refund_owners(
        bookings=bookings, practices=[practice], session=session,
    )

    now = datetime.now(timezone.utc)
    refunded_count = 0

    for booking in bookings:
        booking.status = BookingStatus.CANCELLED.value
        booking.cancelled_at = now
        booking.cancellation_reason = "Practice cancelled by master"
        # BE-245: the booking's fate is final -- not billable.
        from app.modules.bookings.outcome_models import SessionOutcome
        from app.modules.bookings.outcome_service import record_session_outcome

        await record_session_outcome(
            session, booking, practice, SessionOutcome.NOT_BILLABLE,
        )

        await refund_booking(
            booking=booking,
            practice=practice,
            session=session,
            cancelled_by_master=True,
        )
        # BE-100: the booking's Zoom registrant is cancelled the way
        # cancel_booking and block_student cancel it -- our row goes
        # cancelled here and the Zoom-side cancel is queued for the retry
        # poller (no Zoom HTTP from this call; see
        # cancel_registrant_for_booking and its KNOWN CEILING for the one
        # race in which this transaction still waits on someone else's).
        # Until BE-100 this path set CANCELLED past the registrant: the row
        # stayed live, and our own pages kept handing its link out. The
        # import above is lazy, the same shape as the other two callers.
        await cancel_registrant_for_booking(booking, session)
        refunded_count += 1

    # Clear waitlist: all active entries -> left.
    wl_stmt = (
        update(Waitlist)
        .where(
            Waitlist.practice_id == practice.id,
            Waitlist.status.in_(WL_ACTIVE),
        )
        .values(status=WaitlistStatus.LEFT.value)
    )
    wl_result = await session.execute(wl_stmt)
    waitlist_cleared = wl_result.rowcount  # type: ignore[union-attr]

    # Update cached participant count (Frontend Backlog A-03).
    # Lazy import to avoid circular dependency:
    # bookings.service -> payments.refund -> bookings.service.
    from app.modules.bookings.service import recalculate_participants
    await recalculate_participants(practice.id, session)

    logger.info(
        "practice_bookings_refunded",
        practice_id=str(practice.id),
        master_id=str(practice.master_id),
        refunded_count=refunded_count,
        waitlist_cleared=waitlist_cleared,
    )

    return refunded_count
