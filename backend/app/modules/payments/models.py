# =============================================================================
# VELO Backend -- Payment Models (Phase 6.1, updated Phase 6.4, Phase 6.7)
# =============================================================================
#
# Double-entry bookkeeping: every cent is tracked across three journals.
# Golden rule: SUM(user_ledger + master_ledger + company_ledger) = 0,
# less the payouts of approved withdrawals (amount - fee): that money leaves
# the platform, and the approved Withdrawal row is its only record.
#
# THREE LEDGERS:
#   UserLedger    -- all movements on a user's wallet (top-up, purchase, refund)
#   MasterLedger  -- all movements on a master's earnings (sale, commission, withdrawal)
#   CompanyLedger -- platform revenue (commissions, marketing spend, refunds, fees)
#
# PURCHASE (Phase 6.4, updated Phase 6.7):
#   Purchase -- double-entry record linking a booking to financial flow.
#   Created for EVERY booking (free and paid). Semaphore 1.1 requires
#   COUNT(bookings) == COUNT(purchases) for active records.
#   Phase 6.7: added amount_cents, discount_cents, promo_id for promo support.
#
# AMOUNT CONVENTION (TD-033):
#   All amounts in minor units of the instance's currency (integer, BE-295):
#   1500 = 15.00.
#   Positive = credit, negative = debit.
#   Matches Practice.price_cents already in use since Phase 4.3.
#
# IMMUTABILITY:
#   Ledger rows are append-only. No updated_at, no UPDATEs.
#   Status transitions (pending -> done/cancelled) are the ONLY mutation,
#   handled via UPDATE on the status column only.
#   UUIDMixin used for id. No TimestampMixin (no updated_at needed).
#   Exception: Purchase uses TimestampMixin (status + commission updated on finalize).
#
# BALANCE CACHE:
#   User.balance_cents           = SUM(user_ledger.amount_cents) WHERE status='done'
#   MasterProfile.frozen_cents   = SUM(master_ledger.amount_cents) WHERE status='done' AND is_frozen=true
#   MasterProfile.available_cents= SUM(master_ledger.amount_cents) WHERE status='done' AND is_frozen=false
#   Updated by listeners (Phase 6.2), NOT by direct writes.
#
# FK POLICY (CRITICAL-02):
#   Financial tables use ondelete="RESTRICT" on user_id, practice_id,
#   booking_id FKs. Deleting a user/practice/booking that has financial
#   records MUST fail -- audit trail is preserved for 5-year retention.
#   Only promo_id and MasterLedger.practice_id use SET NULL (soft refs).
#
# SESSION RULES:
#   No session.commit() in service functions (P-01).
# =============================================================================

import enum
from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.mixins import TimestampMixin, UUIDMixin


# -- Enums (P-09: StrEnum) --------------------------------------------------


class LedgerStatus(enum.StrEnum):
    """Transaction lifecycle status.

    PENDING: awaiting external confirmation.
    DONE:    confirmed and included in balance calculations.
    """

    PENDING = "pending"
    DONE = "done"


class CompanyLedgerType(enum.StrEnum):
    """Types of company ledger entries.

    COMMISSION:     the platform's share of completed practices
                    (the instance's settings' platform_share_percent,
                    snapshotted in the purchase).
    MARKETING:      company-funded promo spending.
    REFUND:         money returned to users from company funds.
    WITHDRAWAL_FEE: fixed fee charged on master withdrawals.
    TOPUP:          money a person paid in through velpay, owed to them
                    (-N against the user's +N; velpay/facts.py, BE-311).
    REQUEST_HOLD:   the money of a one_on_one request (BE-368), held from
                    the person's wallet while the master decides: +N at
                    the request against the user's -N, -N when it is given
                    back -- at the acceptance (the purchase then pays as
                    any booking does), the decline, the expiry, the
                    cancellation, a block (practices/one_on_one_service.py
                    header). The platform's only while it is held.
    PACKAGE:        a package of sessions paid in advance (BE-307), the
                    platform's until each session: +N x price at its
                    purchase, -price at each session it pays (to the
                    master), +price for a session given back, -left x price
                    at an admin's refund of the rest
                    (packages/service.py header).
    """

    COMMISSION = "commission"
    MARKETING = "marketing"
    REFUND = "refund"
    WITHDRAWAL_FEE = "withdrawal_fee"
    TOPUP = "topup"
    PACKAGE = "package"
    REQUEST_HOLD = "request_hold"


class PurchaseStatus(enum.StrEnum):
    """Purchase lifecycle status.

    PENDING:   Practice not yet completed. Master funds frozen.
    COMPLETED: Practice finalized. Commission deducted, funds unfrozen.
    REFUNDED:  User refund (cancellation or master cancellation).
    CANCELLED: Booking cancelled without refund.
    """

    PENDING = "pending"
    COMPLETED = "completed"
    REFUNDED = "refunded"
    CANCELLED = "cancelled"


# -- Ledger Models -----------------------------------------------------------


class UserLedger(UUIDMixin, Base):
    """User wallet journal -- every movement on a user's balance.

    Positive amount_cents = credit (refund).
    Negative amount_cents = debit (purchase, transfer to master balance).
    """

    __tablename__ = "user_ledger"

    # -- Owner --
    # CRITICAL-02: RESTRICT prevents deleting a user who has financial records.
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"),
        index=True,
    )

    # -- Amount in minor units --
    amount_cents: Mapped[int] = mapped_column(Integer)

    # -- Status --
    status: Mapped[str] = mapped_column(
        String(20),
        default=LedgerStatus.DONE.value,
        server_default=LedgerStatus.DONE.value,
    )

    # -- Context --
    reason: Mapped[str] = mapped_column(String(200))
    notes: Mapped[str | None] = mapped_column(Text, default=None)

    # -- Timestamp (immutable, no updated_at) --
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        index=True,
    )

    def __repr__(self) -> str:
        return (
            f"<UserLedger id={self.id} user={self.user_id} "
            f"amount={self.amount_cents} status={self.status}>"
        )


class MasterLedger(UUIDMixin, Base):
    """Master earnings journal -- sales, commissions, withdrawals.

    Positive amount_cents = credit (sale).
    Negative amount_cents = debit (commission, withdrawal).
    """

    __tablename__ = "master_ledger"

    # -- Owner --
    # CRITICAL-02: RESTRICT prevents deleting a user who has financial records.
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"),
        index=True,
    )

    # -- Amount in minor units --
    amount_cents: Mapped[int] = mapped_column(Integer)

    # -- Frozen flag --
    # True = funds locked until practice completes.
    # False = funds available for withdrawal.
    is_frozen: Mapped[bool] = mapped_column(
        Boolean,
        default=True,
        server_default="true",
    )

    # -- Status --
    status: Mapped[str] = mapped_column(
        String(20),
        default=LedgerStatus.DONE.value,
        server_default=LedgerStatus.DONE.value,
    )

    # -- Context --
    reason: Mapped[str] = mapped_column(String(200))
    practice_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("practices.id", ondelete="SET NULL"),
        index=True,
        default=None,
    )
    notes: Mapped[str | None] = mapped_column(Text, default=None)

    # -- Master-facing transaction projection (E2) --
    # title is the human-readable label shown in the master's transaction
    # feed. ONLY rows the master should see as a "transaction" carry a title;
    # internal plumbing (frozen<->available reversals, withdrawal holds) leaves
    # it NULL and is filtered out of both the feed and the income sum.
    # counterparty_id is the other party to the movement (the paying student
    # for a sale/refund); NULL for platform-side rows such as commission.
    # SET NULL: the audit amount stays even if the counterparty user is gone.
    title: Mapped[str | None] = mapped_column(String(200), default=None)
    counterparty_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"),
        index=True,
        default=None,
    )

    # -- Timestamp (immutable, no updated_at) --
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        index=True,
    )

    def __repr__(self) -> str:
        return (
            f"<MasterLedger id={self.id} user={self.user_id} "
            f"amount={self.amount_cents} frozen={self.is_frozen} "
            f"status={self.status}>"
        )


class CompanyLedger(UUIDMixin, Base):
    """Platform revenue journal -- commissions, marketing, refunds, fees.

    No user_id -- this is the platform's own account.
    reference_id links back to the purchase/withdrawal that triggered
    this entry for audit trail purposes.
    """

    __tablename__ = "company_ledger"

    # -- Amount in minor units --
    amount_cents: Mapped[int] = mapped_column(Integer)

    # -- Type --
    type: Mapped[str] = mapped_column(String(20))

    # -- Status --
    status: Mapped[str] = mapped_column(
        String(20),
        default=LedgerStatus.DONE.value,
        server_default=LedgerStatus.DONE.value,
    )

    # -- Context --
    reason: Mapped[str] = mapped_column(String(200))
    reference_id: Mapped[UUID | None] = mapped_column(
        default=None,
        index=True,
    )

    # -- Timestamp (immutable, no updated_at) --
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        index=True,
    )

    def __repr__(self) -> str:
        return (
            f"<CompanyLedger id={self.id} type={self.type} "
            f"amount={self.amount_cents} status={self.status}>"
        )


# -- Purchase Model (Phase 6.4, updated Phase 6.7) --------------------------


class Purchase(UUIDMixin, TimestampMixin, Base):
    """Purchase -- double-entry record linking a booking to financial flow.

    Created for EVERY booking (free and paid). Semaphore 1.1 requires
    COUNT(bookings) == COUNT(purchases) for active records.

    Double-entry on creation:
        user_ledger:   -paid_cents (debit from user wallet)
        master_ledger: +paid_cents (credit to master, frozen)
        company_ledger: -discount_cents (marketing, company promo only)

    A school's practice, at the purchase (BE-302: of paid_cents, by the
    share snapshotted here), frozen:
        master_ledger: -school_share_cents (the master's, "Доля школы")
        master_ledger: +school_share_cents (the curator's, "Доля школы")

    Double-entry on finalization (the platform's share, of paid_cents):
        master_ledger: unfreeze (UPDATE is_frozen=False) -- the curator's
                       share of the practice too
        master_ledger: -commission_cents (debit from master available)
        company_ledger: +commission_cents (credit to company)

    Phase 6.7 additions:
        amount_cents:   full practice price before discount.
        discount_cents: promo discount amount (0 if no promo).
        promo_id:       FK to promos table (nullable).
        Invariant: paid_cents = amount_cents - discount_cents.
    """

    __tablename__ = "purchases"
    # BE-302: the shares of the snapshot. Older checks of this table live in
    # their migrations only (2026_02_21_*, 2026_07_16_d6e7f8a9b0c1).
    __table_args__ = (
        CheckConstraint(
            "platform_share_percent BETWEEN 0 AND 100",
            name="ck_purchases_platform_share_percent",
        ),
        CheckConstraint(
            "school_share_percent BETWEEN 0 AND 100",
            name="ck_purchases_school_share_percent",
        ),
        CheckConstraint(
            "platform_share_percent + school_share_percent <= 100",
            name="ck_purchases_shares_at_most_100",
        ),
        CheckConstraint(
            "school_curator_user_id IS NOT NULL "
            "OR (school_share_percent = 0 AND school_share_cents = 0)",
            name="ck_purchases_school_share_has_curator",
        ),
        CheckConstraint(
            "school_share_cents >= 0",
            name="ck_purchases_school_share_cents_non_negative",
        ),
        CheckConstraint(
            "commission_cents + school_share_cents <= paid_cents",
            name="ck_purchases_shares_within_paid",
        ),
        # BE-317: a purchase the company pays costs its buyer nothing.
        CheckConstraint(
            "company_school_id IS NULL OR (amount_cents = 0 AND "
            "discount_cents = 0 AND paid_cents = 0 AND promo_id IS NULL)",
            name="ck_purchases_company_pays_nothing_of_buyer",
        ),
        # BE-307: a session a package pays is its whole price, of the
        # package, never the company's, without a promo.
        CheckConstraint(
            "package_id IS NULL OR (company_school_id IS NULL AND "
            "promo_id IS NULL AND discount_cents = 0 AND "
            "paid_cents = amount_cents AND paid_cents > 0)",
            name="ck_purchases_package_pays_the_price",
        ),
        # BE-307: the sessions of a package (packages/service.py
        # package_view, the refunds' return).
        Index(
            "ix_purchases_package_id",
            "package_id",
            postgresql_where=text("package_id IS NOT NULL"),
        ),
        # BE-317: the company's count of an employee's sessions
        # (company_limits/service.py used_sessions).
        Index(
            "ix_purchases_company_school_id_user_id",
            "company_school_id",
            "user_id",
            postgresql_where=text("company_school_id IS NOT NULL"),
        ),
    )

    # -- References --
    # CRITICAL-02: RESTRICT on all three -- audit trail must be preserved.
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"),
        index=True,
    )
    practice_id: Mapped[UUID] = mapped_column(
        ForeignKey("practices.id", ondelete="RESTRICT"),
        index=True,
    )
    booking_id: Mapped[UUID] = mapped_column(
        ForeignKey("bookings.id", ondelete="RESTRICT"),
        unique=True,
    )

    # -- Promo (Phase 6.7) --
    promo_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("promos.id", ondelete="SET NULL"),
        index=True,
        default=None,
    )

    # -- Financial --
    amount_cents: Mapped[int] = mapped_column(
        Integer, default=0, server_default="0",
    )
    discount_cents: Mapped[int] = mapped_column(
        Integer, default=0, server_default="0",
    )
    paid_cents: Mapped[int] = mapped_column(
        Integer, default=0, server_default="0",
    )
    # The instance's currency at the purchase (settings.currency, BE-295),
    # written explicitly; the start compares it with the passport
    # (core/currency_guard.py).
    currency: Mapped[str] = mapped_column(String(3))
    # The platform's share, booked at completion (0 before it).
    commission_cents: Mapped[int] = mapped_column(
        Integer, default=0, server_default="0",
    )

    # -- The shares at the purchase (BE-302) --
    # Taken when the purchase is made and never changed after: a share set
    # later, or the school handed to another curator, does not reach a
    # purchase already made. platform_share_percent is the instance's
    # settings' of that moment (BE-360). school_share_percent and
    # school_curator_user_id are the practice's school's share and its
    # curator of that moment -- the PERSON who receives the share, not the
    # school; both 0 / NULL for a practice outside any school.
    #
    # NO FOREIGN KEY ON THE CURATOR, as on every snapshot: the purchase
    # records who it was. The curator's share is written into his
    # master_ledger at the purchase, and a school is created and accepted by
    # verified masters only (schools/router.py get_current_master,
    # accept_transfer), so a curator has a master profile; nothing in the
    # application deletes one. Were it gone, record_master_ledger refuses
    # (CRITICAL-3) and the purchase -- or the refund, the completion that
    # moves his share -- rolls back whole.
    #
    # Purchases made before BE-302 carry 15 / 0 / NULL: the constant the
    # code had, and no school share.
    platform_share_percent: Mapped[int] = mapped_column(Integer, nullable=False)
    school_share_percent: Mapped[int] = mapped_column(Integer, nullable=False)
    school_curator_user_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True), nullable=True, default=None,
    )
    # The school's share in cents, written frozen at the purchase (0 outside
    # any school). It stays after a refund, as amount_cents and paid_cents
    # do: the refund's rows return it.
    school_share_cents: Mapped[int] = mapped_column(
        Integer, default=0, server_default="0",
    )

    # -- Who pays (BE-317) --
    # The company (a closed school, BE-247) that pays this purchase, decided
    # when it is made (company_limits/service.py decide_payer) and never
    # changed after; NULL -- the buyer pays himself. A purchase the company
    # pays is of 0 to its buyer, without a promo (the CHECK above): the
    # company pays the session by its invoice (BE-248), at its own price.
    # The outcome's segment and company are read from here
    # (bookings/outcome_service.py), not from the school's membership at
    # the outcome. No FK, as on every snapshot: a school deleted later
    # leaves the id it was.
    #
    # Purchases made before BE-317 carry NULL, and it is true of them: the
    # employee paid the practice's price himself then.
    company_school_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True), nullable=True, default=None,
    )
    # -- Paid by a package (BE-307) --
    # The package that pays this session (packages/models.py), decided when
    # the purchase is made, after the company (company_limits/service.py
    # decide_payer) and before the wallet; NULL -- not a package. The
    # buyer's wallet is not touched: the price moves from the package's
    # money, the platform's, to the master (packages/service.py header).
    # RESTRICT: a package with its sessions is never deleted.
    package_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("session_packages.id", ondelete="RESTRICT"),
        nullable=True,
        default=None,
    )

    # -- Status --
    status: Mapped[str] = mapped_column(
        String(20),
        default=PurchaseStatus.PENDING.value,
        server_default=PurchaseStatus.PENDING.value,
    )

    # -- Completion --
    completed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None,
    )

    def __repr__(self) -> str:
        return (
            f"<Purchase id={self.id} user={self.user_id} "
            f"practice={self.practice_id} amount={self.amount_cents} "
            f"discount={self.discount_cents} paid={self.paid_cents} "
            f"status={self.status}>"
        )
