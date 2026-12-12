# =============================================================================
# VELO Backend — Payment Service (Phase 6.2, HIGH-3)
# =============================================================================
#
# Ledger recording functions with automatic balance recalculation.
#
# PATTERN:
#   1. Create ledger entry → session.add()
#   2. Flush (get DB-generated defaults)
#   3. SELECT SUM() with FOR UPDATE on owner row
#   4. Update cached balance field
#
# WHY NOT SQLAlchemy event listeners?
#   @event.listens_for is synchronous. In async context (asyncpg)
#   it cannot execute queries. Explicit service functions are the
#   correct approach for async ORMs. See VELO-Anti-Patterns.
#
# SESSION RULES:
#   No session.commit() (P-01). Caller's session handles transaction.
#   All ledger + balance updates happen in the SAME transaction.
#
# CONCURRENCY:
#   Balance recalculation uses with_for_update() on the owner row
#   (User / MasterProfile) to prevent concurrent writes from
#   producing inconsistent cached balances (P-07).
#
# CRITICAL-3: record_master_ledger raises BadRequestError when
#   MasterProfile is missing. Creating a ledger entry without
#   updating the cached balance would cause a data inconsistency
#   that the consistency semaphores would flag immediately.
#   The correct response is to fail loudly and roll back the
#   entire transaction, not silently produce corrupt state.
# =============================================================================

from uuid import UUID

import structlog
from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import BadRequestError
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import (
    CompanyLedger,
    CompanyLedgerType,
    LedgerStatus,
    MasterLedger,
    UserLedger,
)
from app.modules.users.models import User

logger = structlog.get_logger()


async def record_user_ledger(
    *,
    user_id: UUID,
    amount_cents: int,
    reason: str,
    session: AsyncSession,
    status: str = LedgerStatus.DONE.value,
    notes: str | None = None,
) -> UserLedger:
    """Record a user ledger entry and recalculate cached balance.

    Args:
        user_id: Owner of the wallet.
        amount_cents: Positive = credit, negative = debit.
        reason: Machine-readable reason (e.g. "purchase:practice=456").
        session: Active async session (caller manages transaction).
        status: Ledger status (default: "done").
        notes: Optional human-readable notes.

    Returns:
        The created UserLedger entry.
    """
    entry = UserLedger(
        user_id=user_id,
        amount_cents=amount_cents,
        status=status,
        reason=reason,
        notes=notes,
    )
    session.add(entry)
    await session.flush()

    # Recalculate cached balance with row lock (P-07). FOR NO KEY UPDATE,
    # not FOR UPDATE (§0 §8: the strength follows what is written, and
    # balance_cents is not a key column). It still excludes every other
    # balance writer (NKU x NKU, NKU x purchase's FOR UPDATE), but no longer
    # the KEY SHARE an FK check takes -- which closed a cycle with
    # block_student (its master_student upsert holds KEY SHARE on the
    # student's row while it waits for a practice a refunding cancellation
    # holds): see PRACTICE ROW ORDER in practices/service.py.
    user = await session.get(
        User, user_id, with_for_update={"key_share": True},
    )
    balance = await _sum_user_balance(user_id, session)
    # Set via normal assignment so SQLAlchemy tracks the change.
    # _ledger_update flag suppresses the __setattr__ guard.
    object.__setattr__(user, '_ledger_update', True)
    user.balance_cents = balance
    object.__setattr__(user, '_ledger_update', False)
    await session.flush()

    logger.info(
        "user_ledger_recorded",
        user_id=str(user_id),
        amount_cents=amount_cents,
        reason=reason,
        new_balance=balance,
    )

    return entry


async def record_master_ledger(
    *,
    user_id: UUID,
    amount_cents: int,
    reason: str,
    session: AsyncSession,
    is_frozen: bool = True,
    practice_id: UUID | None = None,
    status: str = LedgerStatus.DONE.value,
    notes: str | None = None,
    title: str | None = None,
    counterparty_id: UUID | None = None,
) -> MasterLedger:
    """Record a master ledger entry and recalculate cached balances.

    Args:
        user_id: Master's user_id.
        amount_cents: Positive = credit, negative = debit.
        reason: Machine-readable reason (e.g. "sale:practice=456").
        session: Active async session (caller manages transaction).
        is_frozen: True = locked until practice completes.
        practice_id: Associated practice (for frozen tracking).
        status: Ledger status (default: "done").
        notes: Optional human-readable notes.
        title: Human-readable label for the master's transaction feed (E2).
            Pass it ONLY for movements that should appear as a master-facing
            transaction (sale, commission, school share, refund). Leave None
            for internal plumbing (frozen<->available reversals, withdrawal
            holds) so they stay out of the feed and the income sum.
        counterparty_id: The other party to the movement (the paying student
            for a sale/refund; the curator and the master to each other for
            a school share and its refund); None for platform-side rows
            (commission).

    Returns:
        The created MasterLedger entry.

    Raises:
        BadRequestError: If MasterProfile is missing for the given user_id.
            Creating a ledger entry without updating the cached balance
            would corrupt the data — fail loudly instead (CRITICAL-3).
    """
    entry = MasterLedger(
        user_id=user_id,
        amount_cents=amount_cents,
        is_frozen=is_frozen,
        status=status,
        reason=reason,
        practice_id=practice_id,
        notes=notes,
        title=title,
        counterparty_id=counterparty_id,
    )
    session.add(entry)
    await session.flush()

    frozen, available = await refresh_master_balances(
        user_id=user_id, session=session, amount_cents=amount_cents,
        reason=reason,
    )

    logger.info(
        "master_ledger_recorded",
        user_id=str(user_id),
        amount_cents=amount_cents,
        is_frozen=is_frozen,
        reason=reason,
        new_frozen=frozen,
        new_available=available,
    )

    return entry


async def record_company_ledger(
    *,
    amount_cents: int,
    ledger_type: str,
    reason: str,
    session: AsyncSession,
    reference_id: UUID | None = None,
    status: str = LedgerStatus.DONE.value,
) -> CompanyLedger:
    """Record a company ledger entry.

    No cached balance to update — company has no profile row.

    Args:
        amount_cents: Positive = revenue, negative = expense.
        ledger_type: One of CompanyLedgerType values.
        reason: Machine-readable reason.
        session: Active async session (caller manages transaction).
        reference_id: UUID of related purchase/withdrawal.
        status: Ledger status (default: "done").

    Returns:
        The created CompanyLedger entry.
    """
    entry = CompanyLedger(
        amount_cents=amount_cents,
        type=ledger_type,
        status=status,
        reason=reason,
        reference_id=reference_id,
    )
    session.add(entry)
    await session.flush()

    logger.info(
        "company_ledger_recorded",
        amount_cents=amount_cents,
        ledger_type=ledger_type,
        reason=reason,
        reference_id=str(reference_id) if reference_id else None,
    )

    return entry


async def refresh_master_balances(
    *,
    user_id: UUID,
    session: AsyncSession,
    amount_cents: int | None = None,
    reason: str | None = None,
) -> tuple[int, int]:
    """Lock the master's profile and set its cached frozen_cents and
    available_cents from the ledger. Returns (frozen, available).

    record_master_ledger calls it after every row. A writer that changes
    rows without writing one calls it itself for every owner it touched:
    finalize_purchases' bulk unfreeze flips the frozen rows of a practice
    -- the curator's school share among them (BE-302) -- and writes no row
    into the curator's ledger.

    amount_cents and reason name the write that needed the refresh, for the
    log of a missing profile; None when the refresh is not a write's.
    """
    # Recalculate both cached fields with row lock (P-07).
    profile = await session.get(
        MasterProfile, user_id, with_for_update=True,
    )

    # CRITICAL-3: Raise if MasterProfile is missing.
    # A missing profile means cached balance cannot be updated,
    # which would immediately break consistency semaphores.
    # Rolling back the entire transaction is safer than silent corruption.
    if profile is None:
        logger.error(
            "master_profile_missing_for_ledger",
            user_id=str(user_id),
            amount_cents=amount_cents,
            reason=reason,
        )
        raise BadRequestError(
            "Cannot record ledger: master profile not found "
            f"for user_id={user_id}"
        )

    frozen, available = await _sum_master_balances(user_id, session)
    # Set via normal assignment so SQLAlchemy tracks the change.
    # _ledger_update flag suppresses the __setattr__ guard.
    object.__setattr__(profile, '_ledger_update', True)
    profile.frozen_cents = frozen
    profile.available_cents = available
    object.__setattr__(profile, '_ledger_update', False)
    await session.flush()
    return frozen, available


async def lock_ledger_owners(
    *, user_ids: set[UUID], session: AsyncSession,
) -> None:
    """Take the rows of every master ledger a writer is about to write, in
    ONE order, before its first write (BE-302).

    The users rows FOR KEY SHARE, then the master_profiles rows FOR UPDATE,
    each in the order of user_id, one statement per row so that the order
    is the order of the statements.

    WHY. record_master_ledger locks the owner's profile FOR UPDATE at each
    write and holds it to the commit. A writer of SEVERAL ledgers -- the
    money of a school's practice moves the master's and the curator's: the
    purchase, the refund, the late cancel write both, the completion
    refreshes both (purchase.py LOCKS) -- would take them in the order of
    its writes. Curation crosses: A curates B's school and B curates A's,
    and two such writers would take A then B and B then A (40P01). Taken
    here in one order, they wait.

    WHY THE USERS ROWS FIRST. Each ledger row's INSERT takes KEY SHARE on
    its owner's users row (and its counterparty's) through the FK, and a
    purchase holds its buyer's users row FOR UPDATE (purchase.py, P-07)
    while it waits for the master's profile. Were the profiles taken first,
    a refund holding master M's profile and waiting for the KEY SHARE on
    curator C's users row (C's row returning the school's share) would face
    a purchase BY C of M's other practice holding C's row and waiting for
    M's profile. Users before profiles is the order users/service.py writes
    down (ORDER: users -> master_profiles); the KEY SHARE taken here early
    is the one the writes would take anyway.

    A missing profile locks nothing here; the write that needs it refuses
    as it always did (CRITICAL-3).
    """
    for user_id in sorted(user_ids):
        await session.execute(
            select(User.id)
            .where(User.id == user_id)
            .with_for_update(key_share=True, read=True)
        )
    for user_id in sorted(user_ids):
        await session.execute(
            select(MasterProfile.user_id)
            .where(MasterProfile.user_id == user_id)
            .with_for_update()
        )


async def lock_buyers(
    *, user_ids: set[UUID], session: AsyncSession,
) -> None:
    """Take the buyers' users rows a refund's transaction is about to
    write, FOR NO KEY UPDATE, in the order of user_id, BEFORE the ledgers'
    owners (lock_ledger_owners) -- the order a purchase takes them
    (purchase.py LOCKS: the buyer FOR UPDATE, then the owners) (BE-353).

    WHY. A refund writes its buyer's row after the owners' profiles: the
    wallet (record_user_ledger, FOR NO KEY UPDATE), and the KEY SHARE every
    INSERT referencing the buyer takes through its FK -- the master's
    "Возврат" row (master_ledger.counterparty_id), the diary rows its caller
    projects after it. A purchase by the same person of another practice of
    the same master holds the buyer's row FOR UPDATE and waits for the
    master's profile; a refund holding the profile and waiting for the
    buyer's row closed the cycle (40P01). Taken here, before the owners,
    the refund waits for the purchase or the purchase for the refund.

    WHY FOR NO KEY UPDATE. The strongest lock the refund's own writes take
    on the row (the wallet's balance, not a key column, §0 §8) -- taken
    early, it is the one the writes would take anyway, and it still lets
    the KEY SHARE of an FK check through (record_user_ledger, P-07).

    WHY SEVERAL, SORTED. A transaction of several refunds (the master
    cancels the practice, a block) writes several buyers; two such
    transactions with buyers in common took them in the order of their
    loops. One statement per row, so the order is the order of the
    statements (as lock_ledger_owners). An empty set takes nothing.
    """
    for user_id in sorted(user_ids):
        await session.execute(
            select(User.id)
            .where(User.id == user_id)
            .with_for_update(key_share=True)
        )


# -- Internal helpers --------------------------------------------------------


async def _sum_user_balance(
    user_id: UUID, session: AsyncSession,
) -> int:
    """SUM(amount_cents) WHERE user_id=X AND status='done'."""
    stmt = (
        select(func.coalesce(func.sum(UserLedger.amount_cents), 0))
        .where(
            UserLedger.user_id == user_id,
            UserLedger.status == LedgerStatus.DONE.value,
        )
    )
    result = await session.execute(stmt)
    return result.scalar_one()


async def _sum_master_balances(
    user_id: UUID, session: AsyncSession,
) -> tuple[int, int]:
    """Calculate frozen and available sums in one query.

    Returns:
        (frozen_cents, available_cents) tuple.
    """
    stmt = select(
        func.coalesce(
            func.sum(
                case(
                    (MasterLedger.is_frozen.is_(True), MasterLedger.amount_cents),
                    else_=0,
                )
            ),
            0,
        ).label("frozen"),
        func.coalesce(
            func.sum(
                case(
                    (MasterLedger.is_frozen.is_(False), MasterLedger.amount_cents),
                    else_=0,
                )
            ),
            0,
        ).label("available"),
    ).where(
        MasterLedger.user_id == user_id,
        MasterLedger.status == LedgerStatus.DONE.value,
    )
    result = await session.execute(stmt)
    row = result.one()
    return row.frozen, row.available
