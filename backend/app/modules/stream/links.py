# =============================================================================
# VELO Backend -- a practice's public link and whom it lets in
# (T-35, BE-396, BE-406; BE-422)
# =============================================================================
#
# OUR LINK, NOT A SERVICE'S. The one address a master hands out is
# https://<domains.api>/z/{code}: a service's own address would let his booked
# students in past their registration, and attendance would record a person
# who was there as absent. No address of a service leaves the API to the app.
#
# THE CODE IS NOT A SECRET. It is base64url(practice.id.bytes) -- reversible,
# 22 characters, no padding. Anybody signed in sees practice ids in the feed,
# so the link adds no entropy and NOTHING may be built on the code being hard
# to guess. The one protection is that the anonymous page never gives a
# personal way in, and that rests on the request being anonymous.
#
# The practice is encoded, not its meeting: meetings are moved, replaced and
# made again, the practice stays, and a link posted two weeks ago leads to the
# meeting of now.
#
# SECOND COPY: frontend/src/router/deepLinks.ts decodes the same code (the
# app's route takes a UUID). One table of inputs and outcomes stands VERBATIM
# in tests/test_public_link.py and in the frontend's test, and the CI job
# codec vector compares the two copies. CHANGE THIS DECODER ONLY IN PAIRS.
# =============================================================================

import base64
import binascii
import enum
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.modules.finance.events import company_event_clause, company_of_event
from app.modules.practices.models import AudienceKind, Practice, PracticeStatus

# base64url of 16 bytes is 24 characters with two "=" of padding, stripped.
# Telegram permits exactly this alphabet in a start parameter.
PUBLIC_CODE_LENGTH = 22
_PUBLIC_CODE_ALPHABET = (
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
)


def encode_practice_code(practice_id: UUID) -> str:
    """The practice's code: always the same one, so there is no table of
    links, no term and no collision."""
    return base64.urlsafe_b64encode(practice_id.bytes).decode("ascii").rstrip("=")


def decode_practice_code(code: str) -> UUID | None:
    """The code back into a practice's id; None for what is no code at all --
    a wrong length, a wrong character, nothing. Whether such a practice is
    there is the database's to say.

    22 characters carry 132 bits and an id has 128: a few spellings beside the
    canonical one lead to the same practice. Harmless -- the code opens
    nothing by itself."""
    if len(code) != PUBLIC_CODE_LENGTH:
        return None
    # Not left to the decoder: it takes "+" and "/" as well, which the client's
    # copy refuses (T-44).
    if code.strip(_PUBLIC_CODE_ALPHABET) != "":
        return None
    try:
        return UUID(bytes=base64.urlsafe_b64decode(code + "=="))
    except (binascii.Error, ValueError):
        return None


def build_public_practice_link(practice_id: UUID) -> str:
    """The whole link, put together at the edge: no domain is ever stored."""
    return f"{settings.api_origin}/z/{encode_practice_code(practice_id)}"


def is_publicly_resolvable(practice: Practice) -> bool:
    """A draft and a deleted practice are not there for anybody who holds a
    link or an id: 404, not a state."""
    return practice.status not in (
        PracticeStatus.DRAFT.value,
        PracticeStatus.DELETED.value,
    )


class LinkAccess(enum.StrEnum):
    """Whom the practice's link lets in (BE-406): THE rule of the public page,
    of the guests' entry and of the master's own answer. What the practice IS,
    not its state: a cancelled one keeps its kind."""

    # A company event now, or a free practice open to everyone (owner decision
    # 72, BE-396): whoever has the link comes in.
    GUESTS = "guests"
    # A paid practice open to everyone: the page shows it, booking opens it.
    BOOKED = "booked"
    # For the master's students, groups or school: the page says nothing of it
    # (BE-402).
    OWN = "own"


def _link_access(practice: Practice, *, is_company_event: bool) -> LinkAccess:
    if is_company_event:
        return LinkAccess.GUESTS
    if practice.audience_kind != AudienceKind.PUBLIC.value:
        return LinkAccess.OWN
    return LinkAccess.GUESTS if practice.is_free else LinkAccess.BOOKED


async def link_access(practice: Practice, session: AsyncSession) -> LinkAccess:
    """The kind of this practice's link now: a practice that stops being a
    company event stops letting guests in on the next request."""
    return _link_access(
        practice,
        is_company_event=await company_of_event(session, practice) is not None,
    )


async def link_accesses(
    practices: list[Practice], session: AsyncSession
) -> dict[UUID, LinkAccess]:
    """link_access of each practice of a page, one query."""
    if not practices:
        return {}
    events = set(
        await session.scalars(
            select(Practice.id).where(
                Practice.id.in_([p.id for p in practices]), company_event_clause()
            )
        )
    )
    return {p.id: _link_access(p, is_company_event=p.id in events) for p in practices}


async def lets_guests_in(practice: Practice, session: AsyncSession) -> bool:
    """Whether a person the instance does not know may come in."""
    return await link_access(practice, session) is LinkAccess.GUESTS
