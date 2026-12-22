# =============================================================================
# VELO Backend -- Education documents: upload, review, reading (BE-137, BE-338)
# =============================================================================
#
# WHO DOES WHAT:
#   the person   -- uploads a draft while no application of his is open
#                   (LOCKED_STATUSES), deletes a draft, reads his own. A
#                   verified master as well (owner's decision, 22.12.2026):
#                   his draft goes with a method change-request (BE-258). What
#                   is sent is not his to change any more: an admin replaces
#                   it, through support.
#   the admin    -- sees what was sent, never a draft; marks verified and
#                   takes the mark back; puts a file in, replaces one, deletes
#                   one -- in any status of the profile, as he edits the
#                   profile (admin/masters/service.py). Deleting is what keeps
#                   ruling 93: a passport sent in as a diploma must go, and no
#                   other file may ever come in its place.
#   a client     -- the verified documents of a verified master, where
#                   education_documents_public is on. Anything else is one
#                   404, so that nothing tells him a document exists.
#
# THE FILE AND THE ROW. The storage is no part of the transaction, and is
# never called inside one: no connection is held while 10 MB travel.
#   upload  -- the file is checked, the right is checked, the object is put;
#              then, under the locks, the right is checked AGAIN and the row is
#              written. The row refused or failed -> the object is deleted.
#   delete  -- the row goes and commits, then the object. A reader who took the
#              row just before finds no object: 404.
#   replace -- the new row and the old one's end in one transaction, then the
#              old object is deleted.
#
# KNOWN CEILING -- an object can be left in the bucket without a row.
#   1. Mechanics: the process dies between the object and the row of an
#      upload, or the storage refuses the deletion that follows a commit
#      (_discard logs master_document_object_not_deleted). The object stays:
#      the bucket has no expiry rule. No row names it, so no route reads it.
#   2. Status: acknowledged by design.
#   3. Task: none -- it takes a crash inside that window, or the storage down
#      at a deletion; the log line names the object of the second case.
#   4. Unfreeze when: master_document_object_not_deleted is in the log, or
#      the bucket holds more objects than master_documents has rows.
#   5. Agreed fix: a pass that lists the bucket and deletes the objects older
#      than a day that no row names.
#   6. Rejected: the row first and the object after -- a crash then leaves a
#      document that opens nothing, seen by the admin and counted by the
#      application; an expiry rule -- it would delete the kept documents too.
#
# KNOWN CEILING -- a draft of an application never sent stays.
#   1. Mechanics: a draft leaves with its owner's deletion or turns into a
#      sent document with the application or with a method change-request. Who
#      uploads and sends neither leaves both the row and the object,
#      MAX_DOCUMENTS of them at most.
#   2. Status: acknowledged by design.
#   3. Task: none -- no term for a draft is decided (the terms of keeping are
#      the lawyer's, PM-39).
#   4. Unfreeze when: rows with submitted_at null older than a month are seen,
#      or the privacy policy names a term.
#   5. Agreed fix: the pass of the first ceiling deletes such rows as well,
#      by created_at.
#   6. Rejected: deleting drafts at the next sign-in or upload -- a person who
#      comes back to finish the application loses what he uploaded.
#
# LOCKS: users FOR NO KEY UPDATE -> master_profiles FOR UPDATE (LOCK ORDER,
# users/service.py) -> master_documents. The application takes the users row
# first as well, so an upload, a deletion of a draft and the application of
# one person go one after another; the profile's row stands the upload against
# the admin's verdict and the withdrawal, which take that row alone. A method
# change-request takes the profile's row and then the document's
# (submit_document). A mark and a deletion by an admin take the document's
# row alone.
#
# PERSONAL DATA: neither the caption nor the file's name goes to the log or
# the audit -- ids only. The name is not kept at all.
# =============================================================================
from collections.abc import Collection
from datetime import UTC, datetime
from uuid import UUID, uuid4

import structlog
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import storage
from app.core.audit import record_audit
from app.core.database import get_session_factory
from app.core.exceptions import (
    BadRequestError,
    ConflictError,
    NotFoundError,
    VeloError,
)
from app.core.instance_settings import InstanceSettings
from app.modules.masters.documents_models import MasterDocument
from app.modules.masters.documents_schemas import DocumentCaption
from app.modules.masters.models import MasterProfile
from app.modules.users.models import User
from app.modules.users.service import lock_user_row

logger = structlog.get_logger()

# The registry type of the files (core/storage_registry.yaml).
DOCUMENTS_BUCKET = "master-documents"
# The largest file. nginx must pass more than this, or the refusal is its 413
# without a code: max_body of the route `api` in primer.yaml, and
# core/report.py MAX_UPLOAD_MB.
MAX_FILE_BYTES = 10 * 1024 * 1024
# A person's documents, drafts included.
MAX_DOCUMENTS = 20

# While the application is open, what it was sent with is all there is: no
# upload beside it.
LOCKED_STATUSES = frozenset({"pending"})

# What a file is, by its first bytes -- never by its name or by the type the
# client declares.
_SIGNATURES: tuple[tuple[bytes, str], ...] = (
    (b"%PDF-", "application/pdf"),
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"\x89PNG\r\n\x1a\n", "image/png"),
)


# ---------------------------------------------------------------------------
# The file
# ---------------------------------------------------------------------------


def content_type_of(body: bytes) -> str:
    """The type of an acceptable file, or its refusal with a code."""
    if not body:
        raise BadRequestError("The file is empty", code="document_empty")
    if len(body) > MAX_FILE_BYTES:
        raise BadRequestError(
            f"The file exceeds {MAX_FILE_BYTES} bytes", code="document_too_large",
        )
    for signature, content_type in _SIGNATURES:
        if body.startswith(signature):
            return content_type
    raise BadRequestError(
        "The file is not a PDF, a JPEG or a PNG",
        code="document_type_unsupported",
    )


def _where() -> storage.Bucket:
    return storage.bucket(DOCUMENTS_BUCKET)


def _storage_unavailable() -> VeloError:
    return VeloError(
        "The storage did not answer",
        code="storage_unavailable",
        status_code=503,
    )


async def _store(
    owner_id: UUID, object_id: UUID, body: bytes, content_type: str,
) -> None:
    try:
        await storage.put_object(_where(), owner_id, object_id, body, content_type)
    except storage.StorageError as exc:
        logger.warning("master_document_not_stored", error=type(exc).__name__)
        # The answer may be lost after the object was written.
        await _discard(owner_id, object_id)
        raise _storage_unavailable() from exc


async def _discard(owner_id: UUID, object_id: UUID) -> None:
    """Delete the object no row names (any more); a failure is the first
    ceiling of the module header."""
    try:
        await storage.delete_object(_where(), owner_id, object_id)
    except storage.StorageError as exc:
        logger.warning(
            "master_document_object_not_deleted",
            owner_id=str(owner_id),
            object_id=str(object_id),
            error=type(exc).__name__,
        )


async def read_file(row: MasterDocument) -> bytes:
    """The document's bytes. Call it with no transaction open.

    404 document_file_missing -- the row is there, the object is not;
    503 storage_unavailable -- the storage did not give it."""
    try:
        return await storage.get_object(_where(), row.user_id, row.object_id)
    except storage.ObjectMissingError as exc:
        logger.error("master_document_file_missing", document_id=str(row.id))
        raise NotFoundError(
            "The document's file is missing", code="document_file_missing",
        ) from exc
    except storage.StorageError as exc:
        logger.warning(
            "master_document_not_read",
            document_id=str(row.id),
            error=type(exc).__name__,
        )
        raise _storage_unavailable() from exc


# ---------------------------------------------------------------------------
# The rows
# ---------------------------------------------------------------------------


def _not_found() -> NotFoundError:
    return NotFoundError("Document not found", code="document_not_found")


def _refuse_when_locked(status: str | None) -> None:
    if status in LOCKED_STATUSES:
        raise ConflictError(
            "The documents are changed through support", code="documents_locked",
        )


async def _refuse_over_limit(session: AsyncSession, user_id: UUID) -> None:
    if await count_documents(session, user_id) >= MAX_DOCUMENTS:
        raise ConflictError(
            f"At most {MAX_DOCUMENTS} documents", code="documents_limit",
        )


async def count_documents(session: AsyncSession, user_id: UUID) -> int:
    """Every document of the person: sent ones and drafts."""
    return int(
        (
            await session.execute(
                select(func.count())
                .select_from(MasterDocument)
                .where(MasterDocument.user_id == user_id)
            )
        ).scalar_one()
    )


def _profile_status(profile: MasterProfile | None) -> str | None:
    """The status of the profile; None -- the person never applied."""
    if profile is None:
        return None
    return (profile.data or {}).get("account", {}).get("status", "unknown")


async def _lock_person(session: AsyncSession, user_id: UUID) -> str | None:
    """The users row, then the profile's (LOCKS, module header); the
    profile's status under them."""
    await lock_user_row(session, user_id)
    profile = (
        await session.execute(
            select(MasterProfile)
            .where(MasterProfile.user_id == user_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    return _profile_status(profile)


async def _lock_document(
    session: AsyncSession, user_id: UUID, document_id: UUID,
) -> MasterDocument:
    row = (
        await session.execute(
            select(MasterDocument)
            .where(
                MasterDocument.id == document_id,
                MasterDocument.user_id == user_id,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if row is None:
        raise _not_found()
    return row


async def _lock_sent_document(
    session: AsyncSession, user_id: UUID, document_id: UUID,
) -> MasterDocument:
    """What an admin acts on: a draft is not there for him."""
    row = await _lock_document(session, user_id, document_id)
    if row.submitted_at is None:
        raise _not_found()
    return row


async def list_own_documents(
    session: AsyncSession, user_id: UUID,
) -> list[MasterDocument]:
    """Every document of the person, drafts included, the oldest first."""
    return list(
        (
            await session.execute(
                select(MasterDocument)
                .where(MasterDocument.user_id == user_id)
                .order_by(MasterDocument.created_at, MasterDocument.id)
            )
        ).scalars()
    )


async def list_sent_documents(
    session: AsyncSession, user_id: UUID,
) -> list[MasterDocument]:
    """The person's documents as the admin sees them: no draft."""
    return [
        row
        for row in await list_own_documents(session, user_id)
        if row.submitted_at is not None
    ]


async def list_public_documents(
    session: AsyncSession, user_id: UUID, instance: InstanceSettings,
) -> list[MasterDocument]:
    """The verified documents where the instance shows them; else none. The
    caller answers for the master being verified."""
    if not instance.education_documents_public:
        return []
    return [
        row
        for row in await list_own_documents(session, user_id)
        if row.verified_at is not None
    ]


async def get_own_document(
    session: AsyncSession, user_id: UUID, document_id: UUID,
) -> MasterDocument:
    row = await session.get(MasterDocument, document_id)
    if row is None or row.user_id != user_id:
        raise _not_found()
    return row


async def get_sent_document(
    session: AsyncSession, user_id: UUID, document_id: UUID,
) -> MasterDocument:
    row = await get_own_document(session, user_id, document_id)
    if row.submitted_at is None:
        raise _not_found()
    return row


async def get_public_document(
    session: AsyncSession, master_id: UUID, document_id: UUID,
    instance: InstanceSettings,
) -> MasterDocument:
    """A document a client may open; every other case is one 404."""
    profile = await session.get(MasterProfile, master_id)
    if _profile_status(profile) == "verified":
        for row in await list_public_documents(session, master_id, instance):
            if row.id == document_id:
                return row
    raise _not_found()


# ---------------------------------------------------------------------------
# The person
# ---------------------------------------------------------------------------


def _row(
    owner_id: UUID,
    uploaded_by: UUID,
    caption: DocumentCaption,
    *,
    object_id: UUID,
    content_type: str,
    size_bytes: int,
    submitted_at: datetime | None,
) -> MasterDocument:
    return MasterDocument(
        user_id=owner_id,
        title=caption.title,
        institution=caption.institution,
        year=caption.year,
        object_id=object_id,
        content_type=content_type,
        size_bytes=size_bytes,
        uploaded_by=uploaded_by,
        submitted_at=submitted_at,
    )


async def add_draft(session: AsyncSession, row: MasterDocument) -> MasterDocument:
    """Write the uploaded draft under the locks, the right checked again: an
    application sent while the file travelled refuses it."""
    _refuse_when_locked(await _lock_person(session, row.user_id))
    await _refuse_over_limit(session, row.user_id)
    session.add(row)
    await session.flush()
    await session.refresh(row)
    return row


async def upload_draft(
    user: User, caption: DocumentCaption, body: bytes,
) -> MasterDocument:
    """The person's upload (THE FILE AND THE ROW, module header)."""
    content_type = content_type_of(body)
    factory = get_session_factory()
    async with factory() as session:
        _refuse_when_locked(
            _profile_status(await session.get(MasterProfile, user.id))
        )
        await _refuse_over_limit(session, user.id)

    object_id = uuid4()
    await _store(user.id, object_id, body, content_type)
    try:
        async with factory.begin() as session:
            row = await add_draft(
                session,
                _row(
                    user.id,
                    user.id,
                    caption,
                    object_id=object_id,
                    content_type=content_type,
                    size_bytes=len(body),
                    submitted_at=None,
                ),
            )
    except BaseException:
        await _discard(user.id, object_id)
        raise
    logger.info(
        "master_document_uploaded", user_id=str(user.id), document_id=str(row.id),
    )
    return row


async def delete_draft(user_id: UUID, document_id: UUID) -> None:
    """The person takes a draft back. What was sent -- 409."""
    async with get_session_factory().begin() as session:
        await _lock_person(session, user_id)
        row = await _lock_document(session, user_id, document_id)
        if row.submitted_at is not None:
            raise ConflictError(
                "The documents are changed through support",
                code="documents_locked",
            )
        object_id = row.object_id
        await session.delete(row)
    await _discard(user_id, object_id)
    logger.info(
        "master_document_draft_deleted",
        user_id=str(user_id),
        document_id=str(document_id),
    )


async def submit_drafts(session: AsyncSession, user_id: UUID) -> None:
    """The application is sent: every draft goes with it. The caller holds
    the person's users row (masters/service.py apply_for_master)."""
    await session.execute(
        update(MasterDocument)
        .where(
            MasterDocument.user_id == user_id,
            MasterDocument.submitted_at.is_(None),
        )
        .values(submitted_at=datetime.now(UTC))
    )


async def submit_document(
    session: AsyncSession, user_id: UUID, document_id: UUID,
) -> None:
    """A method change-request takes this document of the person's along
    (BE-258): a draft is sent; one sent before stays as it is, its mark
    included -- after a refusal the same certificate goes again without a
    second upload. 404 document_not_found -- no such document of his. The
    caller holds the profile's row (masters/service.py
    submit_method_change_request)."""
    row = await _lock_document(session, user_id, document_id)
    if row.submitted_at is None:
        row.submitted_at = datetime.now(UTC)


async def documents_by_id(
    session: AsyncSession, ids: Collection[UUID],
) -> dict[UUID, MasterDocument]:
    """The documents that are still there; a deleted one is not in the
    answer."""
    if not ids:
        return {}
    rows = await session.execute(
        select(MasterDocument).where(MasterDocument.id.in_(ids))
    )
    return {row.id: row for row in rows.scalars()}


# ---------------------------------------------------------------------------
# The admin
# ---------------------------------------------------------------------------


async def _audit(
    session: AsyncSession, admin: User, user_id: UUID, event: str,
    **data: object,
) -> None:
    await record_audit(
        event=event,
        actor_id=admin.id,
        actor_type="admin",
        target_type="master_profile",
        target_id=user_id,
        data=data,
        session=session,
    )
    logger.info(event, user_id=str(user_id), admin_id=str(admin.id), **data)


def _master_not_found() -> NotFoundError:
    return NotFoundError("Master not found")


async def put_in_document(
    session: AsyncSession,
    admin: User,
    row: MasterDocument,
    replaces: UUID | None,
) -> tuple[MasterDocument, UUID | None]:
    """Write the admin's file, on review; with `replaces`, the old row ends
    in the same transaction. Returns the row and the old object, for the
    caller to delete after the commit."""
    if await _lock_person(session, row.user_id) is None:
        raise _master_not_found()
    old_object: UUID | None = None
    if replaces is None:
        await _refuse_over_limit(session, row.user_id)
    else:
        old = await _lock_sent_document(session, row.user_id, replaces)
        old_object = old.object_id
        await session.delete(old)
    session.add(row)
    await session.flush()
    await session.refresh(row)
    if replaces is None:
        await _audit(
            session, admin, row.user_id, "master_document_put_in",
            document_id=str(row.id),
        )
    else:
        await _audit(
            session, admin, row.user_id, "master_document_replaced",
            document_id=str(row.id), replaced_document_id=str(replaces),
        )
    return row, old_object


async def upload_for_master(
    admin: User,
    user_id: UUID,
    caption: DocumentCaption,
    body: bytes,
    replaces: UUID | None,
) -> MasterDocument:
    """The admin's upload into a master's card, in any status of the
    profile; 404 -- the person never applied, or `replaces` names no sent
    document of his."""
    content_type = content_type_of(body)
    factory = get_session_factory()
    async with factory() as session:
        if await session.get(MasterProfile, user_id) is None:
            raise _master_not_found()
        if replaces is None:
            await _refuse_over_limit(session, user_id)
        else:
            await get_sent_document(session, user_id, replaces)

    object_id = uuid4()
    await _store(user_id, object_id, body, content_type)
    try:
        async with factory.begin() as session:
            row, old_object = await put_in_document(
                session,
                admin,
                _row(
                    user_id,
                    admin.id,
                    caption,
                    object_id=object_id,
                    content_type=content_type,
                    size_bytes=len(body),
                    submitted_at=datetime.now(UTC),
                ),
                replaces,
            )
    except BaseException:
        await _discard(user_id, object_id)
        raise
    if old_object is not None:
        await _discard(user_id, old_object)
    return row


async def set_verified(
    session: AsyncSession,
    admin: User,
    user_id: UUID,
    document_id: UUID,
    verified: bool,
) -> MasterDocument:
    """Mark a sent document verified, or take the mark back. Said again, it
    changes nothing: the first mark's author and time stay, no audit row."""
    row = await _lock_sent_document(session, user_id, document_id)
    if (row.verified_at is not None) == verified:
        return row
    row.verified_at = datetime.now(UTC) if verified else None
    row.verified_by = admin.id if verified else None
    await session.flush()
    await _audit(
        session, admin, user_id,
        "master_document_verified" if verified else "master_document_unverified",
        document_id=str(document_id),
    )
    return row


async def delete_for_master(
    admin: User, user_id: UUID, document_id: UUID,
) -> None:
    """The admin deletes a sent document, row and object."""
    async with get_session_factory().begin() as session:
        row = await _lock_sent_document(session, user_id, document_id)
        object_id = row.object_id
        await session.delete(row)
        await _audit(
            session, admin, user_id, "master_document_deleted",
            document_id=str(document_id),
        )
    await _discard(user_id, object_id)
