# =============================================================================
# VELO Backend -- the consents to the legal documents: the rules (BE-225)
# =============================================================================
#
# RECORDED, NEVER ASKED FOR. Nothing in velo refuses a person who has not
# accepted a document: the sign-up and the master's application are held by
# their screens (FE-195, FE-196; owner's ruling). This module writes what was
# accepted and shows it.
#
# WRITTEN ONCE. accept() is the only writer, and it only inserts: a version
# accepted before keeps its first moment and language (ON CONFLICT DO NOTHING
# over uq_legal_consents_once), so a double press, a retry and a second
# sign-up of a "deleted" account double nothing.
#
# ALL OR NOTHING. The form of every document is checked by the request's
# schema before the first row; the rows go in one statement.
#
# LOCK ORDER (app/core/lock_order.py, 6). The rows of a request are inserted in
# the order of (document, version), whatever order they came in: two requests
# of one person naming the same documents in opposite orders would otherwise
# wait for each other.
#
# KNOWN CEILING -- a consent to a document that does not exist is recorded.
#   1. Mechanics: the backend does not read the brand's package, so an id and
#      a version of the right form are taken as they come. A client that
#      invents them fills the table and the admin's list of versions with
#      noise; SEND_LIMIT bounds one person to 30 requests of 20 documents an
#      hour, no more than that.
#   2. Status: acknowledged by design.
#   3. Task: none -- the application sends what the brand's index names, and
#      no card asks the backend to know the documents.
#   4. Unfreeze when: the admin's list of versions shows one that no release
#      of the brand carried.
#   5. Agreed form: the texts slot of primer.yaml mounted into the backend
#      too, and accept() refusing what legal/index.json does not name.
#   6. Rejected: a list of the documents in the backend's code or settings --
#      a second copy of the brand's index, which parts from it at the first
#      release of a brand; deleting the unknown rows -- a consent to an OLD
#      version is unknown to today's index as well, and it is the record.
# =============================================================================

from uuid import UUID

import structlog
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.exceptions import TooManyRequestsError, VeloError
from app.core.ratelimit import count_in_window
from app.core.redis import get_redis
from app.modules.legal.models import LegalConsent
from app.modules.legal.schemas import (
    AdminLegalConsentItem,
    LegalConsentsRequest,
    LegalVersionItem,
    PaginatedLegalConsentsResponse,
)
from app.modules.users.helpers import telegram_username
from app.modules.users.models import User

logger = structlog.get_logger()

SEND_WINDOW_SECONDS = 60 * 60
SEND_LIMIT = 30


async def limit_send(user_id: UUID) -> None:
    """429 over SEND_LIMIT requests an hour of one person."""
    count = await count_in_window(
        get_redis(), f"legal_consents:{user_id}", SEND_WINDOW_SECONDS,
    )
    if count > SEND_LIMIT:
        raise TooManyRequestsError("Too many requests, try again later")


async def list_own(session: AsyncSession, user_id: UUID) -> list[LegalConsent]:
    """Everything the person accepted, the latest first."""
    rows = await session.execute(
        select(LegalConsent)
        .where(LegalConsent.user_id == user_id)
        .order_by(
            LegalConsent.accepted_at.desc(),
            LegalConsent.document,
            LegalConsent.version,
        )
    )
    return list(rows.scalars())


async def accept(
    session: AsyncSession, user_id: UUID, body: LegalConsentsRequest,
) -> list[LegalConsent]:
    """Record what is not recorded yet; everything the person accepted."""
    if body.language not in settings.languages:
        raise VeloError(
            "The language is not one of the instance's: "
            + ", ".join(sorted(settings.languages)),
            code="language_unknown",
            status_code=422,
        )
    # Sorted: LOCK ORDER, module header.
    accepted = sorted({(d.document, d.version) for d in body.documents})
    written = await session.execute(
        pg_insert(LegalConsent)
        .values(
            [
                {
                    "user_id": user_id,
                    "document": document,
                    "version": version,
                    "language": body.language,
                }
                for document, version in accepted
            ]
        )
        .on_conflict_do_nothing(constraint="uq_legal_consents_once")
        .returning(LegalConsent.id)
    )
    logger.info(
        "legal_consents_accepted",
        user_id=str(user_id),
        sent=len(accepted),
        written=len(written.all()),
    )
    return await list_own(session, user_id)


async def list_consents(
    session: AsyncSession,
    *,
    document: str | None,
    version: str | None,
    user_id: UUID | None,
    limit: int,
    offset: int,
) -> PaginatedLegalConsentsResponse:
    """The admin's page: who accepted what, the latest first."""
    wanted = [
        column == value
        for column, value in (
            (LegalConsent.document, document),
            (LegalConsent.version, version),
            (LegalConsent.user_id, user_id),
        )
        if value is not None
    ]
    total = (
        await session.execute(
            select(func.count()).select_from(LegalConsent).where(*wanted)
        )
    ).scalar_one()
    rows = await session.execute(
        select(LegalConsent, User)
        .join(User, User.id == LegalConsent.user_id)
        .where(*wanted)
        # The rows of one request share their moment: the id settles them.
        .order_by(LegalConsent.accepted_at.desc(), LegalConsent.id)
        .limit(limit)
        .offset(offset)
    )
    return PaginatedLegalConsentsResponse(
        items=[
            AdminLegalConsentItem(
                document=consent.document,
                version=consent.version,
                language=consent.language,
                accepted_at=consent.accepted_at,
                user_id=user.id,
                first_name=user.first_name,
                last_name=user.last_name,
                email=user.email,
                telegram_username=telegram_username(
                    (user.credentials or {}).get("telegram_username")
                ),
            )
            for consent, user in rows
        ],
        total=total,
        limit=limit,
        offset=offset,
    )


async def list_versions(session: AsyncSession) -> list[LegalVersionItem]:
    """Every version somebody accepted: by document, the newest first. The
    brand's index names only the current ones."""
    rows = await session.execute(
        select(
            LegalConsent.document,
            LegalConsent.version,
            func.count(),
            func.min(LegalConsent.accepted_at),
            func.max(LegalConsent.accepted_at),
        ).group_by(LegalConsent.document, LegalConsent.version)
    )
    items = [
        LegalVersionItem(
            document=document,
            version=version,
            people=people,
            first_accepted_at=first,
            last_accepted_at=last,
        )
        for document, version, people, first, last in rows
    ]
    # By number: as text, 1.10 stands before 1.9.
    items.sort(key=lambda i: [int(part) for part in i.version.split(".")], reverse=True)
    items.sort(key=lambda i: i.document)
    return items
