"""BE-137 + BE-338: a master's education documents, kept with their files.

Owner's rulings 92, 93 and his word of 22.12 on the texts typed before:

  - `master_documents` -- one row per diploma or certificate of a person: the
    caption (title, institution, year), its object in the bucket
    `master-documents`, who put it in, when it was sent with the application
    and who verified it and when (app/modules/masters/documents_models.py).
    Of the person (users), not of the profile: he uploads before the
    application makes one.
  - `instance_settings.education_document_required` and
    `.education_documents_public` -- booleans, NOT NULL, both starting at
    false on every server. The defaults fill the one row and are dropped
    right after, as BE-397 did: the values are the admin's from then on. No
    CHECK: a boolean has no bounds.
  - Two keys leave every master_profiles.data, WHOLE, with no legacy:
    `documents` (the sandbox of the application's body, which nothing read)
    and `profile.certifications` (the certificates typed as text). The typed
    texts are DELETED, not carried over: a document needs its file, its
    institution and its year, and a line of text holds none of them.

DOWNGRADE DOES NOT RESTORE THE TEXTS. It drops the table and the two columns;
the deleted keys are gone for good, and the code of the revision below reads
their absence as "no certificates". The files stay in the bucket, named by no
row. This is the one-way part of the revision, said here so that nobody
expects a round trip.

Revision ID: be137a1b2c3d
Revises: be409a1b2c3d
Create Date: 2026-12-22
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be137a1b2c3d"
down_revision: str | None = "be409a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

FLAGS: tuple[str, ...] = (
    "education_document_required",
    "education_documents_public",
)


def upgrade() -> None:
    op.create_table(
        "master_documents",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("institution", sa.String(200), nullable=False),
        sa.Column("year", sa.Integer(), nullable=False),
        sa.Column("object_id", sa.Uuid(), nullable=False, unique=True),
        sa.Column("content_type", sa.String(32), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("uploaded_by", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("verified_by", sa.Uuid(), nullable=True),
        sa.CheckConstraint(
            "content_type IN ('application/pdf', 'image/jpeg', 'image/png')",
            name="ck_master_documents_content_type",
        ),
        sa.CheckConstraint("size_bytes > 0", name="ck_master_documents_size"),
        sa.CheckConstraint("year >= 1900", name="ck_master_documents_year"),
        sa.CheckConstraint(
            "(verified_at IS NULL) = (verified_by IS NULL)",
            name="ck_master_documents_verified_pair",
        ),
        sa.CheckConstraint(
            "verified_at IS NULL OR submitted_at IS NOT NULL",
            name="ck_master_documents_draft_unverified",
        ),
    )
    op.create_index("ix_master_documents_user_id", "master_documents", ["user_id"])

    for flag in FLAGS:
        op.add_column(
            "instance_settings",
            sa.Column(
                flag, sa.Boolean(), nullable=False, server_default=sa.false(),
            ),
        )
        # The start fills the one row; the value is the admin's after.
        op.alter_column("instance_settings", flag, server_default=None)

    op.execute(
        "UPDATE master_profiles "
        "SET data = (data - 'documents') #- '{profile,certifications}' "
        "WHERE data ? 'documents' "
        "OR data #> '{profile,certifications}' IS NOT NULL"
    )


def downgrade() -> None:
    for flag in reversed(FLAGS):
        op.drop_column("instance_settings", flag)
    op.drop_index("ix_master_documents_user_id", table_name="master_documents")
    op.drop_table("master_documents")
