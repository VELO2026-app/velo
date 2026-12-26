# =============================================================================
# VELO Backend -- a late change of a practice by its master (BE-319)
# =============================================================================
#
# THE RULE (owner, ruling 92 and 23.12), where the instance turned it on
# (InstanceSettings.late_master_change_requires_reason): a practice with
# bookings that starts sooner than cancellation_deadline_hours is cancelled
# or moved only with the word that it was agreed with the client and a
# reason. Nothing is forbidden, and earlier than that nothing is asked.
#
# LATE is the client's own deadline (bookings/service.py cancel_booking): at
# the deadline to the second it is late already, and so is a practice that
# is on. A move is late by the OLD start or by the NEW one: a session of the
# next week put three hours from now leaves its client as little time.
#
# WITH BOOKINGS: a pending or a confirmed one -- the bookings a cancellation
# refunds. A waitlist and an open request of a «Личная» are nobody's booking.
#
# WHO: the master and the curator of the practice's school, who acts for him
# on the same screens. Not an admin (owner, 23.12): his routes never call
# this.
#
# UNDER THE PRACTICE'S LOCK. The callers -- cancel_practice and
# update_practice -- hold every row they pass FOR UPDATE, and a booking takes
# the same row first: one made a moment before is counted, one coming a
# moment after finds the practice changed. Refused before anything is
# written.
#
# MONEY IS NOT HERE. A cancellation by the master refunds everybody and
# leaves the session not billable, late or not (cancel_service.py,
# payments/refund.py): no limit, invoice or accrual counts it.
#
# THE RECORD, late_practice_changes: one row per late practice with bookings,
# read by the admin on the practice's card. The reason can tell of a
# person's health, so it is in the row and nowhere else: not in the audit,
# not in a log, not in a notification.
# =============================================================================
import enum
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID

import structlog
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    func,
    select,
)
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.exceptions import VeloError
from app.core.instance_settings import read_instance_settings
from app.core.mixins import UUIDMixin
from app.core.text import no_nul
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.practices.models import Practice
from app.modules.users.helpers import master_name_sql
from app.modules.users.models import User

logger = structlog.get_logger()

REASON_MAX_LENGTH = 500


class LateChangeKind(enum.StrEnum):
    CANCELLED = "cancelled"
    MOVED = "moved"


class LatePracticeChange(UUIDMixin, Base):
    """One late change of one practice with bookings (module header)."""

    __tablename__ = "late_practice_changes"
    __table_args__ = (
        CheckConstraint(
            "kind IN ('cancelled', 'moved')", name="ck_late_practice_changes_kind",
        ),
        CheckConstraint(
            "(kind = 'moved') = (moved_to IS NOT NULL)",
            name="ck_late_practice_changes_moved_to",
        ),
        CheckConstraint("bookings > 0", name="ck_late_practice_changes_bookings"),
    )

    practice_id: Mapped[UUID] = mapped_column(
        ForeignKey("practices.id", ondelete="CASCADE"), index=True,
    )
    # Who did it: the master or the curator. No FK: its check would lock a
    # users row out of the order in which a cancellation takes the buyers'
    # (app/core/lock_order.py).
    actor_id: Mapped[UUID]
    kind: Mapped[str] = mapped_column(String(10))
    # The start the clients knew, and the new one of a move.
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    moved_to: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # How many bookings it met.
    bookings: Mapped[int] = mapped_column(Integer)
    reason: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(),
    )


class LateChangeConfirmation(BaseModel):
    """The master's word for a late change. Sent when it is not needed, it
    changes nothing and is not kept."""

    model_config = ConfigDict(extra="forbid")

    agreed_with_client: Literal[True]
    reason: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=1, max_length=REASON_MAX_LENGTH,
        ),
        AfterValidator(no_nul),
    ] = Field(description="Shown to the admin, never to the client.")


class LateChangeItem(BaseModel):
    """A late change on the admin's card of the practice."""

    kind: LateChangeKind
    actor_id: UUID
    actor_name: str
    starts_at: datetime
    moved_to: datetime | None
    bookings: int
    reason: str
    created_at: datetime


@dataclass(frozen=True)
class Change:
    """What is about to be done to a locked practice; moved_to None -- it is
    cancelled."""

    practice: Practice
    moved_to: datetime | None = None


async def check_late_changes(
    changes: list[Change],
    actor: User,
    confirmation: LateChangeConfirmation | None,
    session: AsyncSession,
) -> None:
    """409 late_change_needs_reason if one of `changes` is late, booked and
    not confirmed; the record of each such one otherwise (module header).

    One confirmation covers an action over a series: the row is one per
    practice it is late for."""
    instance = await read_instance_settings(session)
    if not instance.late_master_change_requires_reason:
        return
    from_now = datetime.now(UTC) + timedelta(
        hours=instance.cancellation_deadline_hours,
    )
    late = [
        change
        for change in changes
        if change.practice.scheduled_at <= from_now
        or (change.moved_to is not None and change.moved_to <= from_now)
    ]
    if not late:
        return
    booked = dict(
        (
            await session.execute(
                select(Booking.practice_id, func.count(Booking.id))
                .where(
                    Booking.practice_id.in_([c.practice.id for c in late]),
                    Booking.status.in_(
                        (BookingStatus.PENDING.value, BookingStatus.CONFIRMED.value)
                    ),
                )
                .group_by(Booking.practice_id)
            )
        ).tuples().all()
    )
    late = [change for change in late if change.practice.id in booked]
    if not late:
        return
    if confirmation is None:
        raise VeloError(
            "Less than the deadline is left and the practice is booked: say "
            "that it was agreed with the client, and why",
            code="late_change_needs_reason",
            status_code=409,
            extra={"deadline_hours": instance.cancellation_deadline_hours},
        )
    for change in late:
        kind = (
            LateChangeKind.CANCELLED
            if change.moved_to is None
            else LateChangeKind.MOVED
        )
        session.add(
            LatePracticeChange(
                practice_id=change.practice.id,
                actor_id=actor.id,
                kind=kind.value,
                starts_at=change.practice.scheduled_at,
                moved_to=change.moved_to,
                bookings=booked[change.practice.id],
                reason=confirmation.reason,
            )
        )
        logger.info(
            "practice_changed_late",
            practice_id=str(change.practice.id),
            actor_id=str(actor.id),
            kind=kind.value,
            bookings=booked[change.practice.id],
        )


async def list_late_changes(
    practice_id: UUID, session: AsyncSession,
) -> list[LateChangeItem]:
    """The late changes of a practice for the admin, the first one first."""
    rows = await session.execute(
        # The actor is a master: the practice's own, or its school's curator
        # -- an admin is not asked for a reason and leaves no row.
        select(LatePracticeChange, master_name_sql(LatePracticeChange.actor_id))
        .where(LatePracticeChange.practice_id == practice_id)
        .order_by(LatePracticeChange.created_at, LatePracticeChange.id)
    )
    return [
        LateChangeItem(
            kind=LateChangeKind(change.kind),
            actor_id=change.actor_id,
            actor_name=actor,
            starts_at=change.starts_at,
            moved_to=change.moved_to,
            bookings=change.bookings,
            reason=change.reason,
            created_at=change.created_at,
        )
        for change, actor in rows
    ]
