# =============================================================================
# VELO Backend -- a person's education documents (BE-137, BE-338)
# =============================================================================
#
# One row per file: a diploma or a certificate, its caption, its object in the
# bucket `master-documents` (core/storage_registry.yaml) and its status. There
# is ONE kind of document -- education. An identity document is not kept, in
# no form (owner's ruling 93), so there is no column that could name one.
#
# OF THE PERSON, NOT OF THE PROFILE. A candidate uploads before he applies,
# and the master_profiles row is made by the application
# (masters/service.py apply_for_master) -- so user_id points at users.
#
# THE STATUS IS READ, NOT STORED (document_status):
#   draft      -- submitted_at is null: uploaded, the application not sent;
#   on_review  -- sent (or put in by an admin), not verified;
#   verified   -- verified_at is set.
# The CHECKs keep a draft from being verified and a mark from lacking its
# author.
#
# uploaded_by and verified_by carry no foreign key: they say who acted, and
# must outlive neither more nor less than the row itself.
# =============================================================================
from datetime import datetime
from typing import Literal
from uuid import UUID, uuid4

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

# What a file may be, by its content (documents_service.content_type_of).
CONTENT_TYPES: tuple[str, ...] = ("application/pdf", "image/jpeg", "image/png")

CAPTION_LENGTH = 200
YEAR_FROM = 1900

DocumentStatus = Literal["draft", "on_review", "verified"]


class MasterDocument(Base):
    """One education document of one person (module header)."""

    __tablename__ = "master_documents"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True,
    )
    # -- The caption --
    title: Mapped[str] = mapped_column(String(CAPTION_LENGTH))
    institution: Mapped[str] = mapped_column(String(CAPTION_LENGTH))
    year: Mapped[int] = mapped_column(Integer)
    # -- The file: the object `<user_id>/<object_id>` --
    object_id: Mapped[UUID] = mapped_column(unique=True)
    content_type: Mapped[str] = mapped_column(String(32))
    size_bytes: Mapped[int] = mapped_column(Integer)
    # -- Who and when --
    uploaded_by: Mapped[UUID] = mapped_column()
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(),
    )
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    verified_by: Mapped[UUID | None] = mapped_column()

    __table_args__ = (
        CheckConstraint(
            "content_type IN ('application/pdf', 'image/jpeg', 'image/png')",
            name="ck_master_documents_content_type",
        ),
        CheckConstraint("size_bytes > 0", name="ck_master_documents_size"),
        CheckConstraint(f"year >= {YEAR_FROM}", name="ck_master_documents_year"),
        CheckConstraint(
            "(verified_at IS NULL) = (verified_by IS NULL)",
            name="ck_master_documents_verified_pair",
        ),
        CheckConstraint(
            "verified_at IS NULL OR submitted_at IS NOT NULL",
            name="ck_master_documents_draft_unverified",
        ),
    )


def document_status(row: MasterDocument) -> DocumentStatus:
    if row.verified_at is not None:
        return "verified"
    return "draft" if row.submitted_at is None else "on_review"
