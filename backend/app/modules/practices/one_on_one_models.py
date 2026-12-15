# =============================================================================
# VELO Backend -- the one-time link and the request of a «Личная» (BE-368)
# =============================================================================
#
# Owner's rulings 49, 56, 57 (15.12). A one_on_one practice ("Тет-а-тет" in
# VELO, "Личная сессия" in GooDo) is for one person. When that person is not
# yet among the master's «Мои ученики», or not in the app at all, the master
# hands out a ONE-TIME LINK to the practice; whoever opens it signed in
# spends it, and sends a REQUEST, which only the master accepts or declines.
#
#   one_on_one_link    -- a link of one practice. The token is stored as its
#                         sha256 only (as the master's one-time invite,
#                         admin/masters/service.py): the database never
#                         holds a usable token. Spent once, by the first
#                         signed-in person who opens it (spent_at,
#                         spent_by_user_id); revoked when the master issues
#                         a new one (revoked_at). At most one LIVE link --
#                         neither spent nor revoked -- per practice.
#   one_on_one_request -- what the holder of a spent link sends: open until
#                         the master accepts or declines it, the practice
#                         starts (expired) or is cancelled (cancelled). At
#                         most one OPEN request per practice, one request
#                         per link. held_cents: the money held from his
#                         wallet while it is open (payments: user_ledger
#                         -held, company_ledger +held, REQUEST_HOLD) -- 0
#                         when the company or a package of his would pay,
#                         or the practice is free.
#
# A REQUEST IS NOT A BOOKING, on purpose (ruling 49, the note of BE-369): a
# booking in any status is a link between the master and the person
# (has_master_link) and a source of «Ученики» -- a declined person would
# become a student. Accepting it makes the booking (and the student).
#
# References: the practice CASCADE for a link (it is nothing without its
# practice), RESTRICT for a request (it can hold money, as a purchase is
# RESTRICT); the holder of a request RESTRICT for the same reason.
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
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.mixins import UUIDMixin


class OneOnOneRequestStatus(enum.StrEnum):
    """Where a request stands. OPEN until one of the four ends."""

    OPEN = "open"
    ACCEPTED = "accepted"
    DECLINED = "declined"  # by the master, or by a block
    EXPIRED = "expired"  # the practice started with the request open
    CANCELLED = "cancelled"  # the practice was cancelled with it open


class OneOnOneLink(UUIDMixin, Base):
    """A one-time link of a one_on_one practice (module header)."""

    __tablename__ = "one_on_one_link"
    __table_args__ = (
        Index("uq_one_on_one_link_token", "token_sha256", unique=True),
        Index(
            "uq_one_on_one_link_live",
            "practice_id",
            unique=True,
            postgresql_where=text("spent_at IS NULL AND revoked_at IS NULL"),
        ),
        CheckConstraint(
            "(spent_at IS NULL) = (spent_by_user_id IS NULL)",
            name="ck_one_on_one_link_spent_pair",
        ),
    )

    practice_id: Mapped[UUID] = mapped_column(
        ForeignKey("practices.id", ondelete="CASCADE"),
        index=True,
    )
    token_sha256: Mapped[str] = mapped_column(String(64))
    # Who issued it: the master, the curator of the school or an admin
    # (ruling 51). An audit fact, not a reference -- no FK.
    issued_by_user_id: Mapped[UUID | None] = mapped_column(default=None)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(),
    )
    spent_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None,
    )
    spent_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        default=None,
        index=True,
    )
    revoked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None,
    )


class OneOnOneRequest(UUIDMixin, Base):
    """The holder's request to be the practice's addressee (module header)."""

    __tablename__ = "one_on_one_request"
    __table_args__ = (
        Index("uq_one_on_one_request_link", "link_id", unique=True),
        Index(
            "uq_one_on_one_request_open",
            "practice_id",
            unique=True,
            postgresql_where=text("status = 'open'"),
        ),
        CheckConstraint(
            "status IN ('open', 'accepted', 'declined', 'expired', "
            "'cancelled')",
            name="ck_one_on_one_request_status",
        ),
        CheckConstraint(
            "held_cents >= 0", name="ck_one_on_one_request_held",
        ),
        CheckConstraint(
            "(status = 'open') = (decided_at IS NULL)",
            name="ck_one_on_one_request_decided",
        ),
    )

    practice_id: Mapped[UUID] = mapped_column(
        ForeignKey("practices.id", ondelete="RESTRICT"),
        index=True,
    )
    link_id: Mapped[UUID] = mapped_column(
        ForeignKey("one_on_one_link.id", ondelete="RESTRICT"),
    )
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"),
        index=True,
    )
    status: Mapped[str] = mapped_column(
        String(20),
        default=OneOnOneRequestStatus.OPEN.value,
        server_default=OneOnOneRequestStatus.OPEN.value,
    )
    held_cents: Mapped[int] = mapped_column(
        Integer, default=0, server_default="0",
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(),
    )
    decided_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None,
    )
    # Who decided: the master, or nobody (the system -- an expiry, a
    # cancellation, a block). An audit fact, no FK.
    decided_by_user_id: Mapped[UUID | None] = mapped_column(default=None)
