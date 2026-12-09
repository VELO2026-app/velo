# =============================================================================
# VELO Backend -- the catalog of service kinds (BE-318)
# =============================================================================
#
# A service kind (вид услуги) -- a consultation, a webinar, group therapy, a
# training -- is what a session is SOLD as. It is not a direction: the
# directions of a client are its schools of therapy (CBT, gestalt), and a
# session has one direction and one service kind (owner ruling, BE-318). It
# is not practice_type either: that one is the format (live, series,
# one_on_one, replay), derived by the form, never chosen as a service.
#
# The catalog is data of the instance, kept by its admin without a rollout
# (admin/service_kinds). It may be empty -- VELO has none -- and then a
# practice carries no kind. Once it holds an active row, a new practice must
# name one (practices/service_kinds.py, the one rule).
#
# is_active: retire only, NEVER delete -- a practice keeps the value it took,
# and the outcome of its sessions snapshots that value (bookings/
# outcome_models.py), whatever the catalog says later.
#
# A practice stores the row's VALUE (practices.service_kind), not its id --
# the same choice as the direction (practice_directions.value): the value is
# the stable name the snapshot and the reports read.
#
# billed_per_event (BE-323): a practice of this kind is BILLED AS A WHOLE --
# an event (a webinar, group therapy, a training) a company pays for at one
# agreed price, whoever and however many come (owner, PM-33 08.12). Its
# bookings leave the per-session invoice, and the event is one line of its
# company's invoice at the price agreed for it (finance/events.py,
# admin/finance/invoices.py). The flag is read by value, a retired kind
# included, and changes only while no practice holds the kind (admin/
# service_kinds/service.py): flipping it under held practices would re-bill
# halves already invoiced.
# =============================================================================

from sqlalchemy import Boolean, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.mixins import TimestampMixin, UUIDMixin

# The width of a value, here and in the two columns that hold one
# (practices.service_kind, session_outcomes.service_kind).
SERVICE_KIND_VALUE_LENGTH = 50


class PracticeServiceKind(UUIDMixin, TimestampMixin, Base):
    """A service kind of the instance -- e.g. "webinar" / "Вебинар"."""

    __tablename__ = "practice_service_kinds"
    __table_args__ = (
        UniqueConstraint("value", name="uq_practice_service_kinds_value"),
    )

    value: Mapped[str] = mapped_column(
        String(SERVICE_KIND_VALUE_LENGTH), nullable=False,
    )
    label: Mapped[str] = mapped_column(String(100), nullable=False)
    display_order: Mapped[int] = mapped_column(
        Integer, default=0, server_default="0", nullable=False,
    )
    is_active: Mapped[bool] = mapped_column(
        Boolean, default=True, server_default="true", nullable=False,
    )
    billed_per_event: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default="false", nullable=False,
    )
