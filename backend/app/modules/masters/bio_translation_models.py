# =============================================================================
# VELO Backend -- the stored translations of a master's «О себе» (BE-394)
# =============================================================================
#
# One row per (master, language of the instance): the translation of the
# text the row was made for, or the state of its job. The text itself is
# never kept here -- only its digest (masters/bio_translation.py
# bio_digest), so a row says which text it belongs to and a changed text
# makes it stale by itself: the page shows a translation only when the
# row's digest is the digest of the text the profile holds NOW.
#
# The one writer is masters/bio_translation.py (the listener's sweep and the
# outcome by key); the one reader that gives it outward is the master's page
# (masters/service.py get_public_master_profile). The row goes with the
# master's profile (ON DELETE CASCADE); a row no longer needed -- a language
# taken off the instance, a master no longer verified -- is not deleted and
# not shown.
# =============================================================================

from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

# The row's outcome. NULL -- the job of (generation, attempt) is in work.
OUTCOME_TEXT = "text"  # `translation` holds the text in `locale`
OUTCOME_NOT_NEEDED = "not_needed"  # the model found it in `locale` already
OUTCOME_DECLINED = "declined"  # the model said it cannot
OUTCOME_EXHAUSTED = "exhausted"  # no usable answer after MAX_ATTEMPTS
OUTCOMES = (OUTCOME_TEXT, OUTCOME_NOT_NEEDED, OUTCOME_DECLINED, OUTCOME_EXHAUSTED)

# sha256, hex.
DIGEST_LENGTH = 64


def _sql_in(values: tuple[str, ...]) -> str:
    return ", ".join(f"'{v}'" for v in values)


class MasterBioTranslation(Base):
    """The translation of one master's «О себе» into one language."""

    __tablename__ = "master_bio_translations"

    master_id: Mapped[UUID] = mapped_column(
        ForeignKey("master_profiles.user_id", ondelete="CASCADE"),
        primary_key=True,
    )
    # One of the instance's languages (settings.languages) at the time the
    # row was made.
    locale: Mapped[str] = mapped_column(String(8), primary_key=True)
    # The digest of the text this row was made for (bio_digest).
    source_digest: Mapped[str] = mapped_column(String(DIGEST_LENGTH))
    # A new value every time the sweep (re)writes the row: the job key is
    # built from it and the attempt (bio_translation.job_key), so a key is
    # never used twice -- a text that comes back gets a new job, not the
    # answer comms may already have purged.
    generation: Mapped[UUID] = mapped_column()
    attempt: Mapped[int] = mapped_column(Integer)
    outcome: Mapped[str | None] = mapped_column(String(16), nullable=True)
    translation: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )
    # Written by every change of the row explicitly: its writers are core
    # statements as well as the ORM.
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )

    __table_args__ = (
        CheckConstraint(
            f"outcome IS NULL OR outcome IN ({_sql_in(OUTCOMES)})",
            name="ck_master_bio_translations_outcome",
        ),
        CheckConstraint(
            f"(outcome IS NOT DISTINCT FROM '{OUTCOME_TEXT}') "
            "= (translation IS NOT NULL)",
            name="ck_master_bio_translations_translation",
        ),
        CheckConstraint(
            "attempt >= 1",
            name="ck_master_bio_translations_attempt",
        ),
        CheckConstraint(
            f"char_length(source_digest) = {DIGEST_LENGTH}",
            name="ck_master_bio_translations_digest",
        ),
    )
