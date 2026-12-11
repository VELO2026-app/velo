# =============================================================================
# VELO Backend -- the outcome of a session (BE-245)
# =============================================================================
#
# One row per booking, once the booking's fate is final: attended, a late
# cancel, a no-show -- the three a session is paid for, the rules of velo's
# money -- or not billable (an early cancel, a practice the master cancelled,
# a booking cut by a block). The reports of a client (to invoice companies,
# accruals to psychologists, the month) are counted from these rows and the
# prices, never from payments.
#
# SNAPSHOTS, taken when the outcome is written and never re-derived: the
# segment and the company (B2B -- a booking the company pays, as its
# purchase says, BE-317; else B2C), the direction (the practice's stored
# catalog value, BE-303), the service kind (the practice's stored value,
# BE-318), the session's date, the master, the student, the practice. A
# student who left the company before the session, a direction or a service
# kind retired or changed later, a practice moved later -- the row keeps
# what was true at the outcome; the segment, what was decided when the
# booking was made.
#
# "Billable" is not stored: it is the outcome (BILLABLE_OUTCOMES), one rule.
#
# WRITERS: bookings/outcome_service.py record_session_outcome -- the system,
# once (ON CONFLICT DO NOTHING) -- and correct_session_outcome -- an admin,
# with a reason and an audit row. See that module for the six places that
# call the first.
# =============================================================================
import enum
from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.mixins import TimestampMixin, UUIDMixin
from app.modules.practices.service_kind_models import SERVICE_KIND_VALUE_LENGTH


class SessionOutcome(enum.StrEnum):
    ATTENDED = "attended"
    LATE_CANCEL = "late_cancel"
    NO_SHOW = "no_show"
    NOT_BILLABLE = "not_billable"


# The outcomes a session is paid for -- the rule of velo's money: a no-show
# and a cancel inside the deadline are paid as a session held.
BILLABLE_OUTCOMES = frozenset({
    SessionOutcome.ATTENDED, SessionOutcome.LATE_CANCEL, SessionOutcome.NO_SHOW,
})


class Segment(enum.StrEnum):
    B2B = "b2b"
    B2C = "b2c"


class DecidedBy(enum.StrEnum):
    SYSTEM = "system"
    ADMIN = "admin"


def _in(column: str, values: type[enum.StrEnum]) -> str:
    return f"{column} IN ({', '.join(repr(v.value) for v in values)})"


class SessionOutcomeRow(UUIDMixin, TimestampMixin, Base):
    """The outcome of one booking, with the snapshots of its moment."""

    __tablename__ = "session_outcomes"
    __table_args__ = (
        CheckConstraint(_in("outcome", SessionOutcome), name="ck_session_outcome"),
        CheckConstraint(_in("segment", Segment), name="ck_session_segment"),
        CheckConstraint(_in("decided_by", DecidedBy), name="ck_session_decided_by"),
        CheckConstraint(
            "(segment = 'b2b') = (school_id IS NOT NULL)",
            name="ck_session_b2b_has_school",
        ),
        UniqueConstraint("booking_id", name="uq_session_outcomes_booking_id"),
    )

    # The booking it closes: one outcome per booking, gone with the booking.
    booking_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("bookings.id", ondelete="CASCADE"),
        nullable=False,
    )
    practice_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("practices.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    # Snapshots (ids as they were; no FKs -- a snapshot outlives a change).
    user_id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), nullable=False)
    master_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), nullable=False, index=True,
    )
    # The company of a B2B session (a closed school), the purchase's
    # company_school_id (BE-317); NULL for B2C.
    school_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True), nullable=True, index=True,
    )
    segment: Mapped[str] = mapped_column(String(3), nullable=False)
    # practice.data.taxonomy.direction (a practice_directions.value).
    direction: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # practice.service_kind (a practice_service_kinds.value, BE-318); NULL
    # for a practice without one.
    service_kind: Mapped[str | None] = mapped_column(
        String(SERVICE_KIND_VALUE_LENGTH), nullable=True,
    )
    session_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, index=True,
    )
    outcome: Mapped[str] = mapped_column(String(20), nullable=False)
    decided_by: Mapped[str] = mapped_column(String(10), nullable=False)
    # Why an admin corrected it (required then); NULL for the system's.
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
