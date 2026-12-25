# =============================================================================
# VELO Backend -- packages of sessions: buy, pay a session, give it back,
# refund what is left (BE-307)
# =============================================================================
#
# The owner's five points (ruling 43) and the count: packages/models.py.
#
# THE MONEY -- the three ledgers sum to 0 after every step:
#   buy N at price p (purchase_package):
#       user_ledger    -N*p   the wallet
#       company_ledger +N*p   PACKAGE -- the platform holds it
#   a session the package pays (take_session, from
#   payments/purchase.py create_purchase_for_booking):
#       company_ledger -p     PACKAGE
#       master_ledger  +p     frozen, "Оплата за практику" -- and the rest
#                             is the purchase as any: the school's pair,
#                             the completion's unfreeze and commission
#   a session given back -- an early cancel, the practice cancelled, a
#   block, an exclusion, a correction to not billable (give_back_session,
#   from payments/refund.py refund_booking, refund_completed_purchase): the
#   master's and the curator's rows as any refund, and instead of the
#   wallet's +p:
#       company_ledger +p     PACKAGE, the session back into the package
#     the package REFUNDED by an admin before: the wallet's +p, as any
#     refund, the package untouched -- the admin closed it;
#   the rest refunded by an admin (refund_remainder), r sessions available:
#       company_ledger -r*p   PACKAGE
#       user_ledger    +r*p   the wallet
# Every PACKAGE row names the package (reference_id).
#
# LOCKS -- the order of payments/purchase.py LOCKS: the buyer's users row,
# then the package's row FOR UPDATE, then the ledgers' owners. A purchase
# of a package takes the buyer's row (lock_user_row: its wallet; and it
# serializes the presses of one person); a session paid holds the buyer
# already (the purchase), the refunds take him with lock_people; an admin's
# refund of the rest takes him, then the package.
# THE PRACTICE BEFORE THE BUYER (BE-419), as the booking takes them: a
# package's row references the practice it was bought from, and its INSERT
# takes KEY SHARE on it. Taken there, after the buyer, it closed a cycle with
# a booking of that practice by the same person, which holds the practice FOR
# UPDATE and comes to the buyer: 40P01. So the purchase of a package takes
# that KEY SHARE first of all. Nothing else here takes a practice after the
# buyer.
#
# ONE PACKAGE PER PRESS. The client names a press by its Idempotency-Key,
# as a top-up does (core/idempotency.py): the same key
# with the same practice and number -- the package of the first press,
# nothing written again; with another -- 409 idempotency_conflict. Under the
# buyer's row a second press finds the first's package; UNIQUE (user_id,
# idempotency_key) holds it in the database as well.
# =============================================================================

from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

import structlog
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import record_audit
from app.core.exceptions import (
    BadRequestError,
    ConflictError,
    ForbiddenError,
    NotFoundError,
    VeloError,
)
from app.core.idempotency import IDEMPOTENCY_CONFLICT
from app.core.instance_settings import read_instance_settings
from app.modules.company_limits.service import decide_payer
from app.modules.masters.models import MasterProfile
from app.modules.packages.models import PackageStatus, SessionPackage
from app.modules.payments.models import (
    CompanyLedgerType,
    Purchase,
    PurchaseStatus,
)
from app.modules.payments.service import record_company_ledger, record_user_ledger
from app.modules.practices.audience_service import assert_viewer_can_access_practice
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.users.models import User
from app.modules.users.service import lock_user_row

logger = structlog.get_logger()

# A practice a package may be bought from: one a booking could be made on
# now (bookings/service.py create_booking).
_BUYABLE = {PracticeStatus.SCHEDULED.value, PracticeStatus.LIVE.value}
_VERIFIED = "verified"


@dataclass(frozen=True)
class PackageView:
    """A package with the counts the client reads (packages/models.py, THE
    COUNT)."""

    package: SessionPackage
    # Booked and not yet decided: the package's PENDING purchases.
    sessions_booked: int

    @property
    def sessions_left(self) -> int:
        """What the client still has: available + booked -- it falls by
        each session's outcome."""
        return self.package.sessions_available + self.sessions_booked


def covers(practice: Practice) -> bool:
    """Whether a package can pay a booking of this practice at all: a paid
    one (ruling 43.1)."""
    return not practice.is_free and practice.price_cents > 0


async def pick_package(
    session: AsyncSession,
    *,
    user_id: UUID,
    practice: Practice,
    lock: bool,
) -> SessionPackage | None:
    """The package that pays a booking of `user_id` on `practice` made now,
    or None (ruling 43.1): his, of the practice's master, at the practice's
    price, active, with a session available -- the oldest of them (bought
    first, then by id). `lock`: FOR UPDATE, for the purchase that takes
    its session; the price preview reads it without.

    The company comes first (payments/purchase.py, WHO PAYS): the caller
    asks this only when the company does not pay."""
    if not covers(practice):
        return None
    query = (
        select(SessionPackage)
        .where(
            SessionPackage.user_id == user_id,
            SessionPackage.master_id == practice.master_id,
            SessionPackage.price_cents == practice.price_cents,
            SessionPackage.status == PackageStatus.ACTIVE.value,
            SessionPackage.sessions_available > 0,
        )
        .order_by(SessionPackage.created_at, SessionPackage.id)
        .limit(1)
    )
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    return (await session.execute(query)).scalar_one_or_none()


async def take_session(
    session: AsyncSession,
    *,
    package: SessionPackage,
    reason_suffix: str,
) -> None:
    """One session of `package` (held FOR UPDATE, picked by pick_package)
    pays a booking: available -1 and the price out of the package's money
    (module header, THE MONEY); the caller writes the master's credit and
    the purchase."""
    package.sessions_available -= 1
    await record_company_ledger(
        amount_cents=-package.price_cents,
        ledger_type=CompanyLedgerType.PACKAGE.value,
        reason=f"package_session:{reason_suffix}",
        reference_id=package.id,
        session=session,
    )


async def give_back_session(
    session: AsyncSession,
    *,
    purchase: Purchase,
    reason_suffix: str,
) -> bool:
    """The money of a session `purchase`'s package paid, given back by a
    refund (payments/refund.py), in the place of the wallet's +paid: into
    the package, a session available again -- True; the package refunded
    by an admin, to the wallet -- False (module header, THE MONEY).

    The caller holds the buyer's row (lock_people) and writes the
    master's and the curator's rows; the package's row is taken here,
    after the buyer, before the ledgers' owners the caller takes next."""
    package = (
        await session.execute(
            select(SessionPackage)
            .where(SessionPackage.id == purchase.package_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    if package.status == PackageStatus.REFUNDED.value:
        await record_user_ledger(
            user_id=purchase.user_id,
            amount_cents=purchase.paid_cents,
            reason=f"refund:{reason_suffix}",
            session=session,
        )
        return False
    package.sessions_available += 1
    await record_company_ledger(
        amount_cents=purchase.paid_cents,
        ledger_type=CompanyLedgerType.PACKAGE.value,
        reason=f"package_session_back:{reason_suffix}",
        reference_id=package.id,
        session=session,
    )
    return True


async def lock_package_of(session: AsyncSession, purchase: Purchase) -> None:
    """Take the row of `purchase`'s package FOR UPDATE, if it has one -- the
    refunds call it after the buyer and before the ledgers' owners
    (module header, LOCKS); give_back_session reads it again under it."""
    if purchase.package_id is None:
        return
    await session.execute(
        select(SessionPackage.id)
        .where(SessionPackage.id == purchase.package_id)
        .with_for_update()
    )


async def _of_key(
    session: AsyncSession,
    user_id: UUID,
    idempotency_key: str,
) -> SessionPackage | None:
    return (
        await session.execute(
            select(SessionPackage).where(
                SessionPackage.user_id == user_id,
                SessionPackage.idempotency_key == idempotency_key,
            )
        )
    ).scalar_one_or_none()


async def _master_verified(session: AsyncSession, master_id: UUID) -> bool:
    status = await session.scalar(
        select(MasterProfile.data["account"]["status"].astext).where(
            MasterProfile.user_id == master_id
        )
    )
    return status == _VERIFIED


async def _buyable_practice(
    session: AsyncSession,
    user_id: UUID,
    practice_id: UUID,
) -> Practice:
    """The practice a package of `user_id` may be bought from, or the
    refusal: the guards of a booking (bookings/service.py create_booking)
    but the seats, and a paid practice of a verified master whose sessions
    the buyer pays himself (gate answer, Р2, В2, В3)."""
    practice = await session.get(Practice, practice_id)
    if practice is None:
        raise NotFoundError("Practice not found")
    # A practice the buyer cannot see is one he cannot buy from: the 404 of
    # the price preview (payments/purchase_router.py).
    try:
        await assert_viewer_can_access_practice(user_id, practice, session)
    except ForbiddenError:
        raise NotFoundError("Practice not found") from None
    if practice.master_id == user_id:
        raise BadRequestError(
            "Cannot buy a package of your own practice",
            code="own_practice",
        )
    if practice.status not in _BUYABLE or practice.scheduled_at <= datetime.now(UTC):
        raise BadRequestError(
            "A package is bought from a practice that can be booked now",
            code="practice_not_available",
        )
    if not covers(practice):
        raise BadRequestError(
            "A package pays paid sessions only",
            code="practice_free",
        )
    if await decide_payer(session, user_id=user_id, practice=practice) is not None:
        raise ConflictError(
            "The company pays the sessions of this practice: a package "
            "would pay none of them",
            code="company_pays",
        )
    if not await _master_verified(session, practice.master_id):
        raise ConflictError(
            "The master of this practice cannot take sessions",
            code="master_not_verified",
        )
    return practice


async def purchase_package(
    session: AsyncSession,
    *,
    user: User,
    practice_id: UUID,
    sessions: int,
    idempotency_key: str,
) -> tuple[SessionPackage, bool]:
    """Buy `sessions` sessions from the practice's page, from the wallet --
    (the package, True) for a new one, (the first press's, False) for the
    same press again (module header, ONE PACKAGE PER PRESS).

    `sessions` is >= 1 (the schema); its greatest is the instance's
    settings' package_max_sessions, read now."""
    # The practice first, in the strength of the INSERT's FK (module header,
    # LOCKS). A practice that is not there locks nothing and is refused below.
    await session.execute(
        select(Practice.id)
        .where(Practice.id == practice_id)
        .with_for_update(key_share=True, read=True)
    )
    # Refreshed by lock_user_row: the balance checked below and the cache
    # record_user_ledger recomputes on this object must be the row as it
    # stands under the lock, not an object this session held before.
    buyer = await lock_user_row(session, user.id)
    known = await _of_key(session, user.id, idempotency_key)
    if known is not None:
        if known.practice_id != practice_id or known.sessions_bought != sessions:
            raise VeloError(
                "This Idempotency-Key bought another package",
                code=IDEMPOTENCY_CONFLICT,
                status_code=409,
            )
        return known, False

    practice = await _buyable_practice(session, user.id, practice_id)
    greatest = (await read_instance_settings(session)).package_max_sessions
    if sessions > greatest:
        raise VeloError(
            f"A package holds at most {greatest} sessions",
            code="package_sessions_over_limit",
            status_code=400,
            extra={"max_sessions": greatest},
        )
    total = sessions * practice.price_cents
    if buyer.balance_cents < total:
        raise BadRequestError("Insufficient balance", code="insufficient_balance")

    package = SessionPackage(
        user_id=user.id,
        master_id=practice.master_id,
        practice_id=practice.id,
        price_cents=practice.price_cents,
        sessions_bought=sessions,
        sessions_available=sessions,
        status=PackageStatus.ACTIVE.value,
        idempotency_key=idempotency_key,
    )
    session.add(package)
    await session.flush()
    reason_suffix = f"package={package.id},practice={practice.id}"
    await record_user_ledger(
        user_id=user.id,
        amount_cents=-total,
        reason=f"package:{reason_suffix}",
        session=session,
    )
    await record_company_ledger(
        amount_cents=total,
        ledger_type=CompanyLedgerType.PACKAGE.value,
        reason=f"package:{reason_suffix}",
        reference_id=package.id,
        session=session,
    )
    await record_audit(
        event="package_purchased",
        actor_id=user.id,
        actor_type="user",
        target_type="session_package",
        target_id=package.id,
        data={
            "practice_id": str(practice.id),
            "master_id": str(practice.master_id),
            "price_cents": practice.price_cents,
            "sessions": sessions,
            "total_cents": total,
        },
        session=session,
    )
    logger.info(
        "package_purchased",
        package_id=str(package.id),
        user_id=str(user.id),
        master_id=str(practice.master_id),
        sessions=sessions,
        total_cents=total,
    )
    return package, True


async def refund_remainder(
    session: AsyncSession,
    *,
    admin: User,
    package_id: UUID,
) -> SessionPackage:
    """An admin returns what is available of a package to its buyer's
    wallet (ruling 43.4; module header, THE MONEY) and closes it: the
    sessions booked stay with their bookings.

    Raises: 404 package_not_found; 409 package_refunded (closed already),
    409 package_empty (nothing available) -- nothing written."""
    owner = await session.scalar(
        select(SessionPackage.user_id).where(SessionPackage.id == package_id)
    )
    if owner is None:
        raise NotFoundError("Package not found", code="package_not_found")
    # Refreshed: the cached balance is recomputed on this object
    # (payments/service.py record_user_ledger) -- read it as it stands.
    await lock_user_row(session, owner)
    package = (
        await session.execute(
            select(SessionPackage)
            .where(SessionPackage.id == package_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    if package.status == PackageStatus.REFUNDED.value:
        raise ConflictError(
            "This package was refunded already",
            code="package_refunded",
        )
    if package.sessions_available == 0:
        raise ConflictError(
            "Nothing of this package is available to refund",
            code="package_empty",
        )
    sessions = package.sessions_available
    amount = sessions * package.price_cents
    reason_suffix = f"package={package.id}"
    await record_company_ledger(
        amount_cents=-amount,
        ledger_type=CompanyLedgerType.PACKAGE.value,
        reason=f"package_refund:{reason_suffix}",
        reference_id=package.id,
        session=session,
    )
    await record_user_ledger(
        user_id=package.user_id,
        amount_cents=amount,
        reason=f"package_refund:{reason_suffix}",
        session=session,
    )
    package.sessions_available = 0
    package.status = PackageStatus.REFUNDED.value
    package.refunded_at = datetime.now(UTC)
    package.refunded_by = admin.id
    await session.flush()
    await record_audit(
        event="package_refunded",
        actor_id=admin.id,
        actor_type="admin",
        target_type="session_package",
        target_id=package.id,
        data={
            "user_id": str(package.user_id),
            "sessions": sessions,
            "refunded_cents": amount,
        },
        session=session,
    )
    logger.info(
        "package_refunded",
        package_id=str(package.id),
        admin_id=str(admin.id),
        sessions=sessions,
        refunded_cents=amount,
    )
    return package


async def package_views(
    session: AsyncSession,
    packages: list[SessionPackage],
) -> list[PackageView]:
    """The packages with their booked sessions (PackageView)."""
    if not packages:
        return []
    booked = dict(
        (
            await session.execute(
                select(Purchase.package_id, func.count())
                .where(
                    Purchase.package_id.in_([p.id for p in packages]),
                    Purchase.status == PurchaseStatus.PENDING.value,
                )
                .group_by(Purchase.package_id)
            )
        ).all()
    )
    return [PackageView(p, int(booked.get(p.id, 0))) for p in packages]


async def packages_of(session: AsyncSession, user_id: UUID) -> list[PackageView]:
    """Every package of `user_id`, active and refunded, the newest first."""
    packages = list(
        (
            await session.execute(
                select(SessionPackage)
                .where(SessionPackage.user_id == user_id)
                .order_by(SessionPackage.created_at.desc(), SessionPackage.id)
            )
        ).scalars()
    )
    return await package_views(session, packages)


async def view_of(session: AsyncSession, package: SessionPackage) -> PackageView:
    return (await package_views(session, [package]))[0]
