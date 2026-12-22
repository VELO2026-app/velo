# =============================================================================
# VELO Backend -- the daily quotas of paid model calls a person sets off (BE-409)
# =============================================================================
#
# WHAT IT BOUNDS. Two paths reach the model by what one person does, and
# nothing bounded them (owner's ruling, BE-409):
#
#   `support` -- a user's message in support, translated into the support
#     language (support/translation.py): support_translation_daily_limit
#     messages per person per UTC day;
#   `bio` -- a master's «О себе», translated into every language of the
#     instance (masters/bio_translation.py): bio_translation_daily_versions
#     versions of the text per master per UTC day.
#
# Both limits are the instance's settings (BE-360), read at EVERY hold: a
# change reaches the next hold, today's count included. 0 turns that
# translation off: no hold takes a lock, every take is refused, nothing is
# counted. Over the quota nothing is refused to the person -- each caller
# stores its own "over the quota" state and asks no model.
#
# WHY POSTGRES AND NOT REDIS (the BE-409 gate, В2; ai/quota.py's KNOWN
# CEILING names this form as its own fix). The count and the state it
# decides are written together or not at all: a counted message with no
# row would be counted again by the feed's catch-up, and Redis cannot roll
# back. And a support message is already in comms when it is counted (the
# POST comes first, support/service.py _post_and_route): an unreachable
# Redis would answer 500 for a message that was sent.
#
# ONE ROW PER PERSON AND KIND, not per day: `day` is the UTC day `used`
# counts, and a hold on a new day sets it back to zero under the row's lock.
#
# THE LOCK. hold() takes the row FOR UPDATE and keeps it to the end of the
# caller's transaction: "below the limit" and the write it decides are one
# step for that person. LOCK ORDER: a caller takes the hold BEFORE the first
# row it writes under it (support/translation.py header; the bio sweep
# holds a master's counter before his rows) -- a writer that took a row
# first and the counter second could wait on a holder that waits on it.
# =============================================================================

from dataclasses import dataclass
from datetime import UTC, date, datetime
from uuid import UUID

from sqlalchemy import CheckConstraint, Date, ForeignKey, Integer, String, select
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.instance_settings import read_instance_settings

KIND_SUPPORT = "support"
KIND_BIO = "bio"
KINDS = (KIND_SUPPORT, KIND_BIO)

# The setting that limits each kind (core/instance_settings.py).
_LIMIT_OF = {
    KIND_SUPPORT: "support_translation_daily_limit",
    KIND_BIO: "bio_translation_daily_versions",
}


class LlmDailyQuota(Base):
    """What one person has spent of one quota on `day` (module header)."""

    __tablename__ = "llm_daily_quotas"

    subject_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    kind: Mapped[str] = mapped_column(String(16), primary_key=True)
    day: Mapped[date] = mapped_column(Date, nullable=False)
    used: Mapped[int] = mapped_column(Integer, nullable=False)

    __table_args__ = (
        CheckConstraint(
            "kind IN ('support', 'bio')", name="ck_llm_daily_quotas_kind",
        ),
        CheckConstraint("used >= 0", name="ck_llm_daily_quotas_used"),
    )


def today() -> date:
    """The UTC day a hold counts in -- the same boundary for everyone."""
    return datetime.now(UTC).date()


@dataclass
class Hold:
    """One person's quota of one kind, held for the caller's transaction.

    `row` is None exactly when the limit is 0: nothing was locked, and
    nothing can be taken."""

    limit: int
    row: LlmDailyQuota | None

    @property
    def has_room(self) -> bool:
        """One more unit fits today. Asked and spent under the same lock,
        so what it says stays true until take()."""
        return self.row is not None and self.row.used < self.limit

    def take(self) -> None:
        """Spend one unit -- called only after has_room said yes."""
        assert self.row is not None
        self.row.used += 1


async def hold(session: AsyncSession, subject_id: UUID, kind: str) -> Hold:
    """Lock `subject_id`'s counter of `kind` for the caller's transaction,
    on today's UTC day; the limit as the settings have it NOW.

    Limit 0: no lock, no row -- nothing will be counted (module header)."""
    limit = getattr(await read_instance_settings(session), _LIMIT_OF[kind])
    if limit == 0:
        return Hold(limit=0, row=None)
    day = today()
    await session.execute(
        pg_insert(LlmDailyQuota)
        .values(subject_id=subject_id, kind=kind, day=day, used=0)
        .on_conflict_do_nothing(index_elements=["subject_id", "kind"])
    )
    row = (
        await session.execute(
            select(LlmDailyQuota)
            .where(LlmDailyQuota.subject_id == subject_id, LlmDailyQuota.kind == kind)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    if row.day != day:
        row.day, row.used = day, 0
    return Hold(limit=limit, row=row)
