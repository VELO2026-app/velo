# =============================================================================
# VELO Backend -- Purchase Service (Phase 6.4, updated Phase 6.7 Batch 4)
# =============================================================================
#
# Double-entry purchase logic for booking flow.
#
# CREATE PURCHASE (called from create_booking + confirm_waitlist):
#   1. FOR UPDATE on user (balance check, P-07), the object refreshed from
#      the locked row (populate_existing, BE-362)
#   1b. Who pays -- WHO PAYS below: the company, a package of the buyer
#      (BE-307), or the buyer's wallet.
#   1c. A first_purchase_only promo that applies: the check of
#      validate_promo again, now under the buyer's row (BE-425).
#   2. Calculate discount if promo applied; the balance check (the wallet
#      only).
#   3. The shares of this moment (BE-302, SHARES below), and the ledgers'
#      owners locked in one order (LOCKS below).
#   4. Double-entry ledger (varies by promo type):
#      - A package:    company_ledger(-price, package) + master_ledger(+price,
#                      frozen) -- the wallet untouched (packages/service.py)
#      - No promo:     user_ledger(-price) + master_ledger(+price, frozen)
#      - Master promo: user_ledger(-paid)  + master_ledger(+paid, frozen)
#      - Company promo: user_ledger(-paid) + master_ledger(+price, frozen)
#                       + company_ledger(-discount, marketing)
#      - A school's practice, besides (book_school_share):
#                       master_ledger(-school, frozen)
#                       + the curator's master_ledger(+school, frozen)
#   5. Atomic increment promo used_count (P-07).
#   6. Create Purchase (amount_cents, discount_cents, paid_cents, promo_id),
#      with the shares, the school's share in cents and who pays.
#   7. Link booking.purchase_id.
#   8. Audit: purchase_created.
#
# WHO PAYS -- in this order, under the buyer's row FOR UPDATE:
#   1. the company (BE-317, company_limits/service.py decide_payer): the
#      purchase is of 0 to the buyer, without the promo;
#   2. a package of the buyer (BE-307, packages/service.py pick_package):
#      his, of the practice's master, at the practice's price, active, with
#      a session available, the oldest -- the purchase is the practice's
#      whole price, paid out of the package's money, without the promo; its
#      row is held FOR UPDATE and a session taken from it at once;
#   3. the buyer's wallet: the practice's price, a promo included.
# A package pays no session the company pays (ruling 43.5), and no free one.
#
# FINALIZE PURCHASES (called from finalize_practice):
#   1. Lock the ledgers' owners in one order (BE-302, LOCKS below).
#   2. Unfreeze master_ledger entries of the practice (UPDATE
#      is_frozen=False) -- the master's and the curators' -- and refresh
#      every owner's cached balances.
#   3. Book the platform's share of each purchase (book_platform_share).
#   4. Purchase -> completed
#
# SHARES (BE-302, owner 07.12). A paid practice is shared by the platform,
# the practice's school and its master: platform + school + master = 100%.
#   - The platform's share is the instance's settings' (BE-360), read when
#     the purchase is made.
#   - The school's share is School.share_percent, set by an admin; a
#     practice outside any school has none.
#   - The master gets the rest.
# The purchase takes both percents, and the school's curator of that
# moment as the receiver, into itself when it is made (_school_share):
# a share set later, or the school handed to another curator, reaches only
# the purchases made after. Both shares are taken of paid_cents -- the live
# money; a company promo's discount carries no share -- each rounded down,
# so the cents of rounding stay with the master.
#
# WHEN (owner 09.12). The school's share is written AT THE PURCHASE, frozen,
# as the master's money is: the master's -share and the curator's +share
# (book_school_share), for every practice of a school -- a share of 0 and
# a curator who is the master himself included; the rows carry the
# practice, so the completion's bulk unfreeze frees the curator's with the
# master's, to the curator of the snapshot. A refund returns it from both
# (refund.py refund_booking: the master's frozen is the credit less the
# school's share); a late cancel frees it at once (early_finalize_booking).
# The platform's share is booked at the completion only, as it always was
# (book_platform_share).
#
# LOCKS (BE-302). Every writer of a school practice's money writes two
# ledgers: the master's and the curator's -- the purchase, the completion,
# the late cancel, the refund. Each takes the owners' rows first, in one
# order (payments/service.py lock_ledger_owners), after the practice its
# caller holds: two of them where A curates B's school and B curates A's
# would otherwise take the two profiles in opposite orders. A transaction
# of several refunds takes the owners of all of them before the first
# (refund.py lock_refund_owners). The buyer's users row comes before the
# owners: the purchase takes it FOR UPDATE (P-07); the refunds and the late
# cancel take their buyers' FOR NO KEY UPDATE, sorted (payments/service.py
# lock_people) -- owners first, a refund closed a cycle with a purchase by
# the same buyer (BE-353). So does every other row of a person written
# after the owners, a KEY SHARE of an FK included (BE-357): the completion
# takes the participants it projects into the diary (lock_people, in
# bookings/service.py _finalize_practice_core), a withdrawal the master's
# own row (lock_ledger_owners, withdrawals/service.py). The writers that take a master profile
# BEFORE a practice (schools/service.py LOCK ORDER: FOR SHARE by a curator
# creating for a master or publishing his draft, by an offer of
# mastership) hold a draft, a new practice or no practice at all; these
# hold a practice that is bought or being bought, never a draft, so they
# close no cycle with them over a practice. Over the master's users row
# they did -- each wrote a row referencing him after his profile -- and
# they take it before the profile now (BE-357, lock_people).
#
# THE PACKAGE'S ROW (BE-307) comes after the buyer's and before the owners:
# a purchase paid by a package takes it FOR UPDATE after the buyer (WHO
# PAYS), a refund of such a purchase after lock_people of its buyer
# (refund.py lock_package_of), an admin's refund of the rest after the
# buyer FOR UPDATE (packages/service.py refund_remainder). It holds the
# count: two bookings never take its last session twice. Every writer of a
# package holds its buyer's row first, so the buyer's row alone already
# serializes them; the package's row is the lock of the count itself, and
# no writer takes it in another order -- none takes a buyer or a practice
# after it.
#
# LIST USER PURCHASES (Frontend Backlog):
#   Read-only paginated list with practice JOIN for display.
#
# INVARIANTS:
#   - Every Booking has exactly one Purchase (Semaphore 1.1/1.2)
#   - Every Purchase creates paired ledger entries (Semaphore 2.1)
#   - Free practices: paid_cents=0, ledger entries with amount=0
#   - A purchase the company pays (BE-317): paid_cents=0 the same way --
#     the same rows, of 0, the school's pair included; no promo
#   - A purchase a package pays (BE-307): paid_cents = amount_cents = the
#     price > 0, no promo, no company (ck_purchases_package_pays_the_price);
#     its debit is the package's, not the wallet's
#   - Commission entries created even when commission=0 (double-entry)
#   - A school's practice: the school's pair even when its share is 0
#   - paid_cents = amount_cents - discount_cents
#   - SUM(user_ledger + master_ledger + company_ledger) = 0 always
#
# SESSION RULES:
#   No session.commit() (P-01). Caller manages transaction.
# =============================================================================

from datetime import datetime, timezone
from uuid import UUID

import structlog
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import record_audit
from app.core.config import settings
from app.core.exceptions import BadRequestError
from app.core.instance_settings import read_instance_settings
from app.modules.bookings.models import Booking
from app.modules.company_limits.service import decide_payer
from app.modules.packages.service import pick_package, take_session
from app.modules.payments.models import (
    CompanyLedgerType,
    LedgerStatus,
    MasterLedger,
    Purchase,
    PurchaseStatus,
)
from app.modules.payments.service import (
    lock_ledger_owners,
    record_company_ledger,
    record_master_ledger,
    record_user_ledger,
    refresh_master_balances,
)
from app.modules.practices.models import Practice
from app.modules.promos.models import Promo, PromoType
from app.modules.promos.validation import (
    calculate_discount,
    has_standing_purchase,
    increment_promo_usage,
    refuse_not_first_purchase,
)
from app.modules.schools.models import School
from app.modules.users.models import User

logger = structlog.get_logger()

# The titles of the shares in the ledgers' feeds (E2).
PLATFORM_SHARE_TITLE = "Комиссия"
SCHOOL_SHARE_TITLE = "Доля школы"


async def _school_share(
    practice: Practice, platform_share_percent: int, session: AsyncSession,
) -> tuple[int, UUID | None]:
    """The school's share and its receiver for a purchase of this practice
    now: (School.share_percent, the school's curator), or (0, None) for a
    practice outside any school.

    The share is cut to what the platform's leaves (100 - platform) when
    the two exceed 100 together. The writers of the two keep them at most
    100 under one lock (ruling 36.1: admin/settings/service.py,
    admin/schools/service.py set_school_share), but the purchase reads them
    without it, in two statements: an admin may lower the platform's share
    and raise a school's in between, and this purchase then reads the old
    platform's share with the new school's -- over 100. The purchase is not
    refused for that; the cut keeps the purchase's CHECK (the two at most
    100), and it is logged as an error -- in this race with nothing broken.
    """
    # Read through the practice's row as the database has it, not through
    # practice.school_id of the instance: the caller holds the row FOR
    # UPDATE, and a locking SELECT does not refresh an instance the
    # identity map already held.
    row = (
        await session.execute(
            select(School.id, School.share_percent, School.curator_user_id)
            .join(Practice, Practice.school_id == School.id)
            .where(Practice.id == practice.id)
        )
    ).one_or_none()
    if row is None:
        return 0, None
    school_id, share, curator_user_id = row
    room = 100 - platform_share_percent
    if share > room:
        logger.error(
            "school_share_cut_at_purchase",
            school_id=str(school_id),
            practice_id=str(practice.id),
            school_share_percent=share,
            platform_share_percent=platform_share_percent,
            cut_to=room,
        )
        share = room
    return share, curator_user_id


async def create_purchase_for_booking(
    *,
    booking: Booking,
    practice: Practice,
    user: User,
    session: AsyncSession,
    promo: Promo | None = None,
) -> Purchase:
    """Create a Purchase linked to a Booking with double-entry ledger.

    Called from create_booking and confirm_waitlist. Always creates
    ledger entries -- even for free practices (amount_cents=0).

    Who pays is decided here, under the buyer's row (WHO PAYS in the
    header): a purchase the company pays is of 0 to the buyer, without the
    promo -- the rows below, of 0; a purchase a package pays is the
    practice's price out of the package's money, without the promo, the
    wallet untouched.

    A PACKAGE (BE-307, packages/service.py):
        company_ledger: -price_cents (package)
        master_ledger:  +price_cents (credit, frozen)

    Three ledger patterns depending on promo type:

    NO PROMO:
        user_ledger:   -price_cents (debit)
        master_ledger: +price_cents (credit, frozen)

    MASTER PROMO (master absorbs discount):
        user_ledger:   -paid_cents (debit, reduced)
        master_ledger: +paid_cents (credit, frozen, reduced)

    COMPANY PROMO (company pays from marketing budget):
        user_ledger:    -paid_cents     (debit, reduced)
        master_ledger:  +amount_cents   (credit, frozen, FULL price)
        company_ledger: -discount_cents (marketing expense)

    A SCHOOL'S PRACTICE, besides (BE-302, book_school_share):
        master_ledger:  -school share   (frozen, "Доля школы")
        the curator's master_ledger: +school share (frozen, "Доля школы")

    Args:
        booking: Already-created Booking (flushed, has id).
        practice: Practice being purchased (already loaded with FOR UPDATE).
        user: Buyer (current user).
        session: Active async session (caller manages transaction).
        promo: Optional validated Promo to apply.

    Returns:
        The created Purchase.

    Raises:
        BadRequestError: If user balance is insufficient, or a
            first_purchase_only promo meets another purchase of the buyer.
        ConflictError: If promo usage race condition occurs.
    """
    # FOR UPDATE on user row -- serialize concurrent purchases (P-07).
    # populate_existing (BE-362): the balance checked below must be the row
    # as it stands under the lock. A locking get of an object this session
    # already holds takes the lock and keeps the attributes as first loaded
    # -- confirm_waitlist loads the buyer before it calls here -- and a
    # balance another purchase spent in between would pass the check and
    # take the wallet below zero. The session autoflushes before the SELECT,
    # so nothing of the object not yet written is lost to the refresh.
    user_locked = await session.get(
        User, user.id, with_for_update=True, populate_existing=True,
    )

    # WHO PAYS (BE-317, company_limits/service.py) -- under the buyer's row:
    # two bookings of one employee are decided one after the other, and the
    # second counts the first. The company pays: the purchase is of 0 to
    # the buyer, and a promo is neither applied nor used up -- the company
    # pays the session by its invoice. Else the practice's price, the
    # master's, as for any student of velo, a promo included.
    company_school_id = await decide_payer(
        session, user_id=user.id, practice=practice,
    )
    package = None
    if company_school_id is not None:
        promo = None
        price_cents = 0
    else:
        price_cents = practice.price_cents  # 0 for free practices.
        # A package of the buyer pays the session (WHO PAYS, BE-307): the
        # whole price, without the promo -- neither applied nor used up.
        package = await pick_package(
            session, user_id=user.id, practice=practice, lock=True,
        )
        if package is not None:
            promo = None

    # BE-425: the route checked the first purchase before the booking and
    # without a lock; a booking of the same buyer made at the same time was
    # not there to be seen. Under his row it is. This purchase does not exist
    # yet, so any other counts.
    #
    # KNOWN CEILING -- the loser of two bookings at once may get a 500.
    #   1. Mechanics: both bookings are inserted before either takes the
    #      buyer's row (each holds its KEY SHARE through the foreign key, and
    #      waits for the other's); Postgres ends the deadlock by rolling one
    #      back, and it answers 500 instead of the 400 below. One discounted
    #      booking at most passes either way.
    #   2. Status: acknowledged by design.
    #   3. Task: BE-419.
    #   4. Trigger: 40P01 in the log at the creation of a booking or a
    #      purchase of one buyer; or BE-419 closed.
    #   5. Agreed form of the fix: the order of the locks, by BE-419; this
    #      check stays where it is, and its place needs a test of its own
    #      then: today the booking's insert already holds the buyer's row, so
    #      no purchase can appear between a read before the lock and the lock.
    #   6. Rejected: the buyer's row taken before the booking here. The
    #      practice is taken before the buyer today; the opposite order makes
    #      new deadlocks with the cancellations.
    if (
        promo
        and promo.first_purchase_only
        and await has_standing_purchase(user.id, session)
    ):
        refuse_not_first_purchase(promo, user.id)

    # Calculate amounts based on promo.
    if promo:
        amount_cents, discount_cents, paid_cents = calculate_discount(
            promo, price_cents,
        )
    else:
        amount_cents = price_cents
        discount_cents = 0
        paid_cents = price_cents

    # Build reason suffix for ledger entries.
    reason_suffix = f"practice={practice.id}"
    if promo:
        reason_suffix += f",promo:{promo.code}"

    # F-03: unique code so frontend can switch on e.code instead of
    # string-matching the human-readable message. A package pays out of its
    # own money: the wallet is not asked.
    if package is None and user_locked.balance_cents < paid_cents:
        raise BadRequestError("Insufficient balance", code="insufficient_balance")

    # The shares of this moment (SHARES in the header), and the ledgers'
    # owners in one order before the first write (LOCKS).
    platform_share_percent = (
        await read_instance_settings(session)
    ).platform_share_percent
    school_share_percent, school_curator_user_id = await _school_share(
        practice, platform_share_percent, session,
    )
    owners = {practice.master_id}
    if school_curator_user_id is not None:
        owners.add(school_curator_user_id)
    await lock_ledger_owners(user_ids=owners, session=session)

    # Double-entry: the payer's debit -- a package's session out of its
    # money (BE-307), else the user's wallet (what the user actually pays).
    if package is not None:
        await take_session(
            session, package=package, reason_suffix=reason_suffix,
        )
    else:
        await record_user_ledger(
            user_id=user.id,
            amount_cents=-paid_cents,
            reason=f"purchase:{reason_suffix}",
            session=session,
        )

    # Double-entry: master credit (depends on promo type).
    if promo and promo.type == PromoType.COMPANY.value:
        # Company promo: master gets FULL price (company covers gap).
        master_credit = amount_cents
    else:
        # No promo or master promo: master gets what user paid.
        master_credit = paid_cents

    await record_master_ledger(
        user_id=practice.master_id,
        amount_cents=master_credit,
        reason=f"sale:{reason_suffix}",
        is_frozen=True,
        practice_id=practice.id,
        session=session,
        # E2: surface this as a master-facing transaction (the buyer paid).
        title="Оплата за практику",
        counterparty_id=user.id,
    )

    # Company promo: company pays the discount from marketing budget.
    if promo and promo.type == PromoType.COMPANY.value and discount_cents > 0:
        await record_company_ledger(
            amount_cents=-discount_cents,
            ledger_type=CompanyLedgerType.MARKETING.value,
            reason=f"promo:{promo.code},{reason_suffix}",
            session=session,
        )

    # A school's practice: the school's share, frozen (WHEN in the header).
    school_share_cents = await book_school_share(
        paid_cents=paid_cents,
        school_share_percent=school_share_percent,
        curator_user_id=school_curator_user_id,
        practice=practice,
        reason_suffix=reason_suffix,
        session=session,
    )

    # Atomic promo usage increment (P-07).
    if promo:
        await increment_promo_usage(promo_id=promo.id, session=session)

    # Create Purchase record.
    purchase = Purchase(
        user_id=user.id,
        practice_id=practice.id,
        booking_id=booking.id,
        promo_id=promo.id if promo else None,
        amount_cents=amount_cents,
        discount_cents=discount_cents,
        paid_cents=paid_cents,
        currency=settings.currency,
        commission_cents=0,
        platform_share_percent=platform_share_percent,
        school_share_percent=school_share_percent,
        school_curator_user_id=school_curator_user_id,
        school_share_cents=school_share_cents,
        company_school_id=company_school_id,
        package_id=package.id if package is not None else None,
        status=PurchaseStatus.PENDING.value,
    )
    session.add(purchase)
    await session.flush()

    # Link booking -> purchase.
    booking.purchase_id = purchase.id

    # Audit.
    await record_audit(
        event="purchase_created",
        actor_id=user.id,
        actor_type="user",
        target_type="purchase",
        target_id=purchase.id,
        data={
            "practice_id": str(practice.id),
            "booking_id": str(booking.id),
            "amount_cents": amount_cents,
            "discount_cents": discount_cents,
            "paid_cents": paid_cents,
            "promo_code": promo.code if promo else None,
            "promo_type": promo.type if promo else None,
            "is_free": practice.is_free,
            "platform_share_percent": platform_share_percent,
            "school_share_percent": school_share_percent,
            "school_curator_user_id": (
                str(school_curator_user_id) if school_curator_user_id else None
            ),
            "school_share_cents": school_share_cents,
            "company_school_id": (
                str(company_school_id) if company_school_id else None
            ),
            "package_id": str(package.id) if package is not None else None,
        },
        session=session,
    )

    logger.info(
        "purchase_created",
        purchase_id=str(purchase.id),
        booking_id=str(booking.id),
        practice_id=str(practice.id),
        user_id=str(user.id),
        amount_cents=amount_cents,
        discount_cents=discount_cents,
        paid_cents=paid_cents,
        promo_code=promo.code if promo else None,
        company_school_id=str(company_school_id) if company_school_id else None,
        package_id=str(package.id) if package is not None else None,
    )

    return purchase


def ledger_owners(practice: Practice, purchases: list[Purchase]) -> set[UUID]:
    """Whose master ledgers the money of these purchases moves: the
    practice's master and every curator the purchases name."""
    owners = {practice.master_id}
    owners.update(
        p.school_curator_user_id
        for p in purchases
        if p.school_curator_user_id is not None
    )
    return owners


async def book_school_share(
    *,
    paid_cents: int,
    school_share_percent: int,
    curator_user_id: UUID | None,
    practice: Practice,
    reason_suffix: str,
    session: AsyncSession,
) -> int:
    """Write the school's share of a purchase being made, frozen (WHEN in
    the header), and return it in cents: paid_cents * share // 100.

    A school's practice -- the snapshot names a curator -- ALWAYS gets the
    pair, a share of 0 and a curator who is the master himself included:
        master_ledger: -school "Доля школы" (frozen), the curator as
                       counterparty
        master_ledger: +school "Доля школы" (frozen) in the CURATOR's
                       ledger, the master as counterparty
    A practice outside any school gets none: its share is 0.

    The caller has taken the ledgers' owners (lock_ledger_owners).
    """
    school = paid_cents * school_share_percent // 100
    if curator_user_id is None:
        return school
    await record_master_ledger(
        user_id=practice.master_id,
        amount_cents=-school,
        reason=f"school_share:{reason_suffix}",
        is_frozen=True,
        practice_id=practice.id,
        session=session,
        title=SCHOOL_SHARE_TITLE,
        counterparty_id=curator_user_id,
    )
    await record_master_ledger(
        user_id=curator_user_id,
        amount_cents=school,
        reason=f"school_share:{reason_suffix}",
        is_frozen=True,
        practice_id=practice.id,
        session=session,
        title=SCHOOL_SHARE_TITLE,
        counterparty_id=practice.master_id,
    )
    return school


async def book_platform_share(
    *,
    purchase: Purchase,
    practice: Practice,
    session: AsyncSession,
) -> int:
    """Book the platform's share of a completing purchase, by its snapshot
    (SHARES in the header): paid_cents * platform_share_percent // 100.
    Returns it in cents and writes it into the purchase.

    The caller has taken the ledgers' owners (lock_ledger_owners) and
    made the master's money available before this: the share comes out
    of the available balance.

        master_ledger:  -platform "Комиссия"
        company_ledger: +platform (commission)
    """
    platform = purchase.paid_cents * purchase.platform_share_percent // 100
    reason_suffix = f"practice={practice.id}"

    await record_master_ledger(
        user_id=practice.master_id,
        amount_cents=-platform,
        reason=f"commission:{reason_suffix}",
        is_frozen=False,
        practice_id=practice.id,
        session=session,
        # E2: surface as a master-facing transaction (platform fee).
        title=PLATFORM_SHARE_TITLE,
    )
    await record_company_ledger(
        amount_cents=platform,
        ledger_type=CompanyLedgerType.COMMISSION.value,
        reason=f"commission:{reason_suffix}",
        reference_id=purchase.id,
        session=session,
    )

    purchase.commission_cents = platform
    return platform


async def finalize_purchases(
    *,
    practice_id: UUID,
    practice: Practice,
    session: AsyncSession,
) -> list[Purchase]:
    """Finalize all pending purchases for a completed practice.

    For each pending purchase:
    1. Lock the ledgers' owners (LOCKS in the header)
    2. Unfreeze master_ledger entries of the practice (UPDATE
       is_frozen=False) -- the master's sale and school share, and the
       curators' school share written at the purchase -- and refresh the
       cached balances of every owner: the curators get no row here
    3. Book the platform's share (book_platform_share)
    4. Mark purchase as completed

    The platform's share is ALWAYS taken of paid_cents (live money from
    user), by the percent the purchase took when it was made. Promo
    discounts carry no share.

    Even for free purchases (paid_cents=0), the share entries are
    created with amount=0 to maintain double-entry invariant.

    Args:
        practice_id: Practice being finalized.
        practice: Practice object (already loaded with FOR UPDATE).
        session: Active async session (caller manages transaction).

    Returns:
        List of finalized Purchase objects.
    """
    # Get all pending purchases for this practice.
    stmt = (
        select(Purchase)
        .where(
            Purchase.practice_id == practice_id,
            Purchase.status == PurchaseStatus.PENDING.value,
        )
        .with_for_update()
    )
    result = await session.execute(stmt)
    purchases = list(result.scalars().all())

    if not purchases:
        return []

    # LOCKS in the header: every ledger this moves, in one order, before
    # its first write.
    owners = ledger_owners(practice, purchases)
    await lock_ledger_owners(user_ids=owners, session=session)

    # Unfreeze all master_ledger entries for this practice (bulk UPDATE).
    unfreeze_stmt = (
        update(MasterLedger)
        .where(
            MasterLedger.practice_id == practice_id,
            MasterLedger.is_frozen.is_(True),
            MasterLedger.status == LedgerStatus.DONE.value,
        )
        .values(is_frozen=False)
    )
    await session.execute(unfreeze_stmt)
    # The bulk UPDATE bypasses record_master_ledger, which keeps the cached
    # balances; a curator gets no row of this completion to refresh his.
    for owner in sorted(owners):
        await refresh_master_balances(user_id=owner, session=session)

    now = datetime.now(timezone.utc)

    for purchase in purchases:
        # L-07: pure integer math, on live money only (paid_cents).
        commission = await book_platform_share(
            purchase=purchase, practice=practice, session=session,
        )

        # Update purchase.
        purchase.status = PurchaseStatus.COMPLETED.value
        purchase.completed_at = now

        # Audit.
        await record_audit(
            event="purchase_completed",
            actor_id=purchase.user_id,
            actor_type="user",
            target_type="purchase",
            target_id=purchase.id,
            data={
                "practice_id": str(practice_id),
                "paid_cents": purchase.paid_cents,
                "commission_cents": commission,
                "school_share_cents": purchase.school_share_cents,
                "promo_id": str(purchase.promo_id) if purchase.promo_id else None,
            },
            session=session,
        )

        logger.info(
            "purchase_finalized",
            purchase_id=str(purchase.id),
            practice_id=str(practice_id),
            paid_cents=purchase.paid_cents,
            commission_cents=commission,
            school_share_cents=purchase.school_share_cents,
        )

    return purchases


async def list_user_purchases(
    user: User,
    session: AsyncSession,
    *,
    status_filter: str | None = None,
    limit: int = 20,
    offset: int = 0,
) -> tuple[list[tuple[Purchase, Practice]], int]:
    """List purchases for a user with practice details (paginated).

    Fix 2.5: count derived from base query subquery (B-05 pattern) instead
    of a separate count_base with duplicated filter clauses. Adding a new
    filter to base is sufficient -- total stays in sync automatically.

    Returns:
        Tuple of (list of (Purchase, Practice) pairs, total count).
    """
    from app.modules.practices.models import Practice

    base = (
        select(Purchase, Practice)
        .join(Practice, Purchase.practice_id == Practice.id)
        .where(Purchase.user_id == user.id)
    )

    if status_filter:
        base = base.where(Purchase.status == status_filter)

    # B-05: count via subquery -- filters applied once, no duplication.
    total = (
        await session.execute(
            select(func.count()).select_from(base.subquery())
        )
    ).scalar_one()

    items_stmt = (
        base
        .order_by(Purchase.created_at.desc())
        .limit(limit)
        .offset(offset)
    )
    result = await session.execute(items_stmt)
    rows = result.all()

    return [(row[0], row[1]) for row in rows], total
