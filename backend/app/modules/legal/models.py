# =============================================================================
# VELO Backend -- the consents to the legal documents (BE-225)
# =============================================================================
#
# WHAT A ROW IS. This person accepted this version of this document, reading
# it in this language, at this moment. A legal record: written once, never
# changed, never deleted by the application.
#
# THE DOCUMENTS ARE NOT HERE. Their texts, sets (user, master) and current
# versions live in the brand's package (texts/legal/, owner's ruling 22.12)
# and reach the frontend as static files; the backend does not read them. So
# a row names a document by the id and the version of the package, and what is
# checked here is their FORM -- the same form validate-texts asks of the
# package (frontend/scripts/lib/texts-package.mjs; tests/test_be225_
# legal_consents.py holds the two equal).
#
# ONE ROW per person, document and version: accepting it again leaves the
# first row, with its moment and language. A new version is a new row, so
# both who accepted the old one and who accepted the new one are seen.
#
# RESTRICT ON THE PERSON. Nothing deletes an account today (DELETE /users/me
# sends the person back to onboarding and keeps the data). A deletion, when
# there is one, has to decide about the consents; it cannot take them away
# in silence.
# =============================================================================

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

# A document's id, unique in the package whatever its set.
DOCUMENT_PATTERN = r"^[a-z][a-z0-9-]{0,63}$"
# X.Y and nothing else, no leading zero: 1, 1.0 and 01.0 would otherwise be
# three versions of one text.
VERSION_PATTERN = r"^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$"


class LegalConsent(Base):
    """One accepted version of one document (module header)."""

    __tablename__ = "legal_consents"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"),
    )
    document: Mapped[str] = mapped_column(String(64))
    version: Mapped[str] = mapped_column(String(9))
    # The language of the text the person read: one of the instance's.
    language: Mapped[str] = mapped_column(String(8))
    accepted_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(),
    )

    __table_args__ = (
        UniqueConstraint(
            "user_id", "document", "version", name="uq_legal_consents_once",
        ),
        CheckConstraint(
            f"document ~ '{DOCUMENT_PATTERN}'", name="ck_legal_consents_document",
        ),
        CheckConstraint(
            f"version ~ '{VERSION_PATTERN}'", name="ck_legal_consents_version",
        ),
        Index("ix_legal_consents_document_version", "document", "version"),
    )
