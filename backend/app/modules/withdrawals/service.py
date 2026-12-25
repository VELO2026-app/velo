# =============================================================================
# VELO Backend -- Withdrawal Service (Phase 6.6)
# =============================================================================
#
# Business logic for master withdrawal requests.
#
# CREATE FLOW:
#   1. Lock the master's users row FOR KEY SHARE, then MasterProfile FOR
#      UPDATE (P-07) -- lock_ledger_owners, users -> master_profiles -- and
#      read the profile under it. Every decision below is taken on that
#      row (BE-403): its status is verified (refuse_unverified_profile --
#      a master revoked after get_current_master read his profile writes
#      nothing), its payout details exist, and their snapshot is its.
#   1a. A request with the client's Idempotency-Key that was here before is
#      answered with its row (BE-243), before the checks below.
#   2. Validate payout details exist in MasterProfile.data.payout.
#   3. Validate amount >= min_withdrawal_cents.
#   4. Validate available_cents >= amount_cents.
#   5. Create Withdrawal record with payout_details snapshot.
#   6. Transfer available -> frozen via double-entry master_ledger.
#   7. Audit log.
#
# DOUBLE-ENTRY (create):
#   master_ledger: -amount_cents (frozen=False)  -> available decreases
#   master_ledger: +amount_cents (frozen=True)   -> frozen increases
#   SUM = 0
#
# SESSION RULES:
#   No session.commit() (P-01). Router handles flush + refresh.
# =============================================================================

from uuid import UUID

import structlog
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import record_audit
from app.core.config import settings
from app.core.exceptions import BadRequestError
from app.core.idempotency import key_of_another_body
from app.core.instance_settings import read_instance_settings
from app.modules.masters.models import MasterProfile
from app.modules.masters.service import refuse_unverified_profile
from app.modules.payments.service import lock_ledger_owners, record_master_ledger
from app.modules.users.models import User
from app.modules.withdrawals.models import Withdrawal, WithdrawalStatus
from app.modules.withdrawals.schemas import (
    PaginatedWithdrawalsResponse,
    WithdrawalResponse,
)

logger = structlog.get_logger()


async def create_withdrawal(
    user: User,
    amount_cents: int,
    session: AsyncSession,
    *,
    idempotency_key: str | None = None,
) -> tuple[Withdrawal, bool]:
    """Create a withdrawal request and freeze the amount -- (the request,
    True), or (the one this key made before, False), nothing written again
    (BE-243; core/idempotency.py).

    Args:
        user: The master user.
        amount_cents: Total withdrawal amount in minor units (fee deducted from this).
        session: Active async session (caller manages transaction).
        idempotency_key: The client's key of this press; None -- it sent none,
            and every request is its own.

    Every decision is taken on the master's profile read under its row
    lock (BE-403), none on the one get_current_master read in its own
    session: the status, the payout details and their snapshot.

    Returns:
        The Withdrawal record and whether this call made it. The one made
        before is answered as it stands now: an admin may have decided it.

    Raises:
        VeloError 409 (idempotency_conflict): the key asked for another
            amount before.
        ForbiddenError (master_profile_not_verified): the master was revoked
            after the dependency read his profile -- nothing is written.
        BadRequestError: If payout details missing, amount too low,
            or insufficient available balance.
    """
    # 1. Lock MasterProfile, before the first check (P-07, BE-403).
    # BE-357: the master is the owner of the ledger this writes, and the
    # rows below reference his users row (Withdrawal.user_id,
    # master_ledger.user_id: an FK's KEY SHARE). Taken after the profile,
    # that KEY SHARE closed a cycle with a purchase by the same person --
    # a curator buying a place in his own school held his row FOR UPDATE
    # (until BE-419) and waited for his profile among the owners (purchase.py
    # LOCKS): 40P01.
    # lock_ledger_owners takes the row, then the profile, as the purchase
    # does; the get below takes the profile again and reads it.
    # populate_existing (BE-362): the row as it stands under the lock, also
    # when this session already held the profile -- a locking get of a held
    # object keeps its old attributes. No path loads it before this today;
    # the read does not depend on that.
    await lock_ledger_owners(user_ids={user.id}, session=session)
    locked_profile = await session.get(
        MasterProfile, user.id, with_for_update=True, populate_existing=True,
    )
    if not locked_profile:
        raise BadRequestError("Master profile not found")
    refuse_unverified_profile(locked_profile)

    # 1a. The same press again (BE-243). Under the lock: a second request of
    # the press waited above for the first and finds its row. Before the
    # details, the minimum and the balance: the first press has frozen the
    # money, and the repeat is answered with it, not refused for want of it.
    if idempotency_key is not None:
        known = (
            await session.execute(
                select(Withdrawal).where(
                    Withdrawal.user_id == user.id,
                    Withdrawal.idempotency_key == idempotency_key,
                )
            )
        ).scalar_one_or_none()
        if known is not None:
            if known.amount_cents != amount_cents:
                raise key_of_another_body("amount")
            return known, False

    # 2. Validate payout details -- the locked row's.
    payout = locked_profile.data.get("payout")
    if not payout or not payout.get("method"):
        raise BadRequestError(
            "Payout details not configured. "
            "Update them via PATCH /masters/me/payout first."
        )

    # 3. Validate minimum amount -- the instance's settings of THIS request
    # (BE-360): a request already made is not checked again.
    instance = await read_instance_settings(session)
    if amount_cents < instance.min_withdrawal_cents:
        raise BadRequestError(
            f"Minimum withdrawal amount is "
            f"{instance.min_withdrawal_cents} cents"
        )

    # The fee is below the amount without a check of its own: the one row
    # read above holds fee < minimum (ck_instance_settings_pair_withdrawal,
    # BE-360), and the amount is at least that minimum.
    fee_cents = instance.withdrawal_fee_cents

    # 4. Available balance, on the locked row.
    if locked_profile.available_cents < amount_cents:
        raise BadRequestError(
            "Insufficient available balance"
        )

    # 5. Create Withdrawal with payout snapshot.
    withdrawal = Withdrawal(
        user_id=user.id,
        amount_cents=amount_cents,
        fee_cents=fee_cents,
        currency=settings.currency,
        payout_details=dict(payout),
        idempotency_key=idempotency_key,
    )
    session.add(withdrawal)
    await session.flush()

    # 6. Double-entry: transfer available -> frozen.
    reason = f"withdrawal_hold:{withdrawal.id}"

    await record_master_ledger(
        user_id=user.id,
        amount_cents=-amount_cents,
        reason=reason,
        is_frozen=False,
        session=session,
    )
    await record_master_ledger(
        user_id=user.id,
        amount_cents=amount_cents,
        reason=reason,
        is_frozen=True,
        session=session,
    )

    # 7. Audit.
    await record_audit(
        event="withdrawal_created",
        actor_id=user.id,
        actor_type="user",
        target_type="withdrawal",
        target_id=withdrawal.id,
        data={
            "amount_cents": amount_cents,
            "fee_cents": fee_cents,
            "currency": settings.currency,
        },
        session=session,
    )

    logger.info(
        "withdrawal_created",
        withdrawal_id=str(withdrawal.id),
        user_id=str(user.id),
        amount_cents=amount_cents,
        fee_cents=fee_cents,
    )

    return withdrawal, True


async def list_my_withdrawals(
    user_id: UUID,
    session: AsyncSession,
    *,
    limit: int = 20,
    offset: int = 0,
) -> PaginatedWithdrawalsResponse:
    """List withdrawals for the current master (paginated)."""
    base = select(Withdrawal).where(Withdrawal.user_id == user_id)

    # Total count.
    count_stmt = select(func.count(Withdrawal.id)).where(
        Withdrawal.user_id == user_id,
    )
    total = (await session.execute(count_stmt)).scalar_one()

    # Paginated items (newest first).
    items_stmt = (
        base
        .order_by(Withdrawal.created_at.desc())
        .limit(limit)
        .offset(offset)
    )
    result = await session.execute(items_stmt)
    rows = result.scalars().all()

    return PaginatedWithdrawalsResponse(
        items=[
            WithdrawalResponse.model_validate(w, from_attributes=True)
            for w in rows
        ],
        total=total,
        limit=limit,
        offset=offset,
    )
