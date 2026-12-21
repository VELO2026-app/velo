# =============================================================================
# VELO Backend -- Topics: the instance's list of topics (BE-314)
# =============================================================================
#
# What a client comes with -- "anxiety", "burnout", "relationships" -- as the
# admin of THIS instance names it (owner's ruling 77: one mechanism on every
# instance; on VELO the onboarding's goals, on GooDo GooDo's topics). The
# admin keeps the list in the console (admin/topics/*); there is no seed and
# no data migration.
#
# A master names his topics by their ids in data.profile.topic_ids
# (masters/*), never by their labels -- a renamed topic stays his.
#
# is_active: hiding, never deleting. A hidden topic leaves the choice, the
#   catalog's facet and the public profile, but stays in the profiles that
#   hold it and comes back with them when it is shown again (BE-314). There
#   is no delete path, so a held id always names a row.
# label: one language, the instance's (as the directions: translation is
#   BE-313). Unique without regard to case among ALL rows, the hidden ones
#   included -- showing a hidden topic again must not make a twin.
# display_order: the admin's order; equal orders fall back to the label
#   (topics/service.py TOPIC_ORDER).
# =============================================================================
from sqlalchemy import Boolean, Index, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.mixins import TimestampMixin, UUIDMixin


class Topic(UUIDMixin, TimestampMixin, Base):
    """One topic of the instance's list (module header)."""

    __tablename__ = "topics"

    label: Mapped[str] = mapped_column(String(100), nullable=False)
    display_order: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default="0",
    )
    is_active: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=True,
        server_default="true",
    )


Index("uq_topics_label_lower", func.lower(Topic.label), unique=True)
