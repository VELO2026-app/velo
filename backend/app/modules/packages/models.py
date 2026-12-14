# =============================================================================
# VELO Backend -- a package of sessions (BE-307)
# =============================================================================
#
# Owner's ruling 43 (14.12):
#   1. bought from the page of a practice of the psychologist; its price is
#      N x the practice's price at the moment of the purchase; it covers the
#      paid sessions of this psychologist at that same price -- a session at
#      another price is paid from the wallet as usual; N is the client's;
#      no discount;
#   2. paid from the wallet; the package is an account of sessions, not
#      money of the wallet;
#   3. the psychologist is paid for each session by its outcome, as at any
#      purchase: attended, late cancel and no-show write the session off,
#      an early cancel writes off nothing;
#   4. no term; what is left goes back to the wallet by an admin's hand
#      only;
#   5. B2C only: a session the company pays takes nothing of a package.
#
# THE COUNT. sessions_available is what a booking may still take: a booking
# paid by the package takes one at once (a reservation, under the package's
# row -- so two bookings at once never take the last one twice), its early
# cancel or a correction to not billable gives it back. The sessions booked
# and not yet decided are the package's PENDING purchases
# (payments/models.py Purchase.package_id); "left" for the client --
# available + booked -- falls by each session's outcome (packages/service.py
# package_view).
#
# THE MONEY is the platform's until a session (packages/service.py header):
# the purchase moves N x price from the wallet to the company's ledger
# (CompanyLedgerType.PACKAGE); a session moves its price from there to the
# master, as a purchase from the wallet would.
#
# REFUNDED: an admin returned what was available to the wallet
# (refund-remainder). The package takes no booking after; a session booked
# before and given back later goes to the wallet, not into the package --
# the admin closed it (gate answer, ставка 5).
# =============================================================================

import enum
from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.comms import IDEMPOTENCY_KEY_MAX
from app.core.database import Base
from app.core.mixins import TimestampMixin, UUIDMixin


class PackageStatus(enum.StrEnum):
    ACTIVE = "active"
    REFUNDED = "refunded"


class SessionPackage(UUIDMixin, TimestampMixin, Base):
    """N sessions of one master at one price, paid in advance (module
    header)."""

    __tablename__ = "session_packages"
    __table_args__ = (
        CheckConstraint("price_cents > 0", name="ck_session_packages_price"),
        CheckConstraint(
            "sessions_bought >= 1",
            name="ck_session_packages_bought",
        ),
        CheckConstraint(
            "sessions_available BETWEEN 0 AND sessions_bought",
            name="ck_session_packages_available",
        ),
        CheckConstraint(
            "status IN ('active', 'refunded')",
            name="ck_session_packages_status",
        ),
        CheckConstraint(
            "status = 'active' OR (sessions_available = 0 "
            "AND refunded_at IS NOT NULL AND refunded_by IS NOT NULL)",
            name="ck_session_packages_refunded_is_empty",
        ),
        # One package per press of one person (packages/service.py, ONE
        # PACKAGE PER PRESS).
        UniqueConstraint(
            "user_id",
            "idempotency_key",
            name="uq_session_packages_idempotency_key",
        ),
        # The packages that may pay a booking: the buyer's, of the master,
        # at the price, active.
        Index(
            "ix_session_packages_user_id_master_id",
            "user_id",
            "master_id",
        ),
    )

    # The buyer.
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    # The psychologist whose sessions it pays: the practice's master at the
    # purchase.
    master_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    # The page it was bought from; the practice may be deleted later.
    practice_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("practices.id", ondelete="SET NULL"),
        nullable=True,
    )
    # The price of one session: the practice's at the purchase.
    price_cents: Mapped[int] = mapped_column(Integer, nullable=False)
    sessions_bought: Mapped[int] = mapped_column(Integer, nullable=False)
    sessions_available: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(
        String(20),
        nullable=False,
        default=PackageStatus.ACTIVE.value,
        server_default=PackageStatus.ACTIVE.value,
    )
    # The client's Idempotency-Key of the press that bought it
    # (core/comms.py IDEMPOTENCY_HEADER, 1..200 characters).
    idempotency_key: Mapped[str] = mapped_column(
        String(IDEMPOTENCY_KEY_MAX),
        nullable=False,
    )
    refunded_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
        default=None,
    )
    # The admin who returned what was left; a snapshot, no FK.
    refunded_by: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        nullable=True,
        default=None,
    )

    def __repr__(self) -> str:
        return (
            f"<SessionPackage id={self.id} user={self.user_id} "
            f"master={self.master_id} price={self.price_cents} "
            f"available={self.sessions_available}/{self.sessions_bought} "
            f"status={self.status}>"
        )
