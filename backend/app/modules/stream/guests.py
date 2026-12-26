# =============================================================================
# VELO Backend -- the guests of the public page (GT-21, BE-66, BE-396; BE-422)
# =============================================================================
#
# For a service whose guests come in from our page (Connector.guest_page). The
# page shows a guest a generated name; he may ask for another or type his own,
# and enters under it. Two moments, apart (owner ruling):
#
#   CLAIM on display -- a row of meeting_guest_names: the name on the screen
#     is the one this guest gets;
#   ENTRY on "Войти", once -- the service is asked then only: it limits how
#     often it registers people.
#
# A name is not given back: the earlier ones of a guest who asks again stay
# taken. A name he TYPES is written nowhere: namesakes are allowed, only the
# generated ones are unique (owner ruling).
#
# WHEN THE SERVICE REFUSES, the guest takes the meeting's shared address: an
# entry without his name is better than none. With a crowd and a service that
# registers a few people a second it is a usual way, not an emergency.
#
# NO DATABASE CONNECTION DURING THE CALL (BE-66): the caller's session is
# committed before it, the outcome written by one of its own.
# =============================================================================

import enum
import random
from dataclasses import dataclass
from uuid import UUID

import structlog
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.core.exceptions import VeloError
from app.modules.practices.models import Practice
from app.modules.stream import contract
from app.modules.stream.connected import connection
from app.modules.stream.contract import (
    ServiceDownError,
    ServiceRefusedError,
    held,
)
from app.modules.stream.entry import Entry, EntryKind, guests_come
from app.modules.stream.guest_names import generate
from app.modules.stream.links import lets_guests_in
from app.modules.stream.models import (
    MeetingGuestName,
    MeetingParticipant,
    ParticipantRole,
    PracticeMeeting,
)
from app.modules.stream.people import names_of
from app.modules.users.models import User

logger = structlog.get_logger()

# Tries to win the unique index: each reads the names in use again.
NAME_MAX_ATTEMPTS = 5
NAME_MAX_LENGTH = 64
# Production randomness; tests pass a seeded one.
_RNG = random.SystemRandom()


class GuestDoor(enum.Enum):
    """What the public page can give a guest, in one place (BE-66)."""

    NAMED = "named"  # the name page
    SHARED = "shared"  # the shared address, nothing written
    APP = "app"  # the service's guests come in inside the app
    NONE = "none"


@dataclass(frozen=True)
class GuestWay:
    """The page's answer, and the address to fall back to."""

    door: GuestDoor
    shared_url: str | None = None
    # Where the page's form may lead, for its CSP; and the word the service's
    # connector adds to a name of one word, for the page to say so.
    form_sources: tuple[str, ...] = ()
    second_word: str | None = None


def _https(url: str | None) -> str | None:
    return url if isinstance(url, str) and url.startswith("https://") else None


async def guest_way(
    practice: Practice, entry: Entry, session: AsyncSession
) -> GuestWay:
    """THE rule for "is there a guest entry from the page, and which": the
    landing's button and both handlers of the guest page ask this alone.

    The ladder first -- `entry` is its answer to nobody, so only `guest` leads
    anywhere; then whether the practice lets guests in at all; then by name
    while it is on, by the shared address after."""
    if entry.kind is not EntryKind.GUEST or not await lets_guests_in(practice, session):
        return GuestWay(GuestDoor.NONE)
    row = entry.facts.row
    connector = contract.connector_of(row.connector)
    if connector.guest_page is None:
        return GuestWay(GuestDoor.APP)
    shared = _https(connector.shared_url(held(row)))
    if guests_come(practice):
        return GuestWay(
            GuestDoor.NAMED, shared, connector.guest_page, connector.guest_second_word
        )
    return GuestWay(GuestDoor.SHARED if shared else GuestDoor.NONE, shared)


def typed_name(raw: str | None) -> str | None:
    """A typed name as it will be sent, None for "not given": every run of
    whitespace is one space, cut to the length, and a name with nothing to
    read in it -- a lone zero-width space -- is not one."""
    if raw is None:
        return None
    name = " ".join(raw.split())[:NAME_MAX_LENGTH].rstrip()
    if not any(ch.isprintable() and not ch.isspace() for ch in name):
        return None
    return name


async def _names_in_use(
    practice: Practice, row: PracticeMeeting, session: AsyncSession
) -> list[str]:
    """What a generated name must not repeat: the names given out here,
    everybody registered, and the master."""
    names = list(
        await session.scalars(
            select(MeetingGuestName.display_name).where(
                MeetingGuestName.practice_id == practice.id
            )
        )
    )
    registered = await session.execute(
        select(User, MeetingParticipant.role)
        .join(MeetingParticipant, MeetingParticipant.user_id == User.id)
        .where(MeetingParticipant.meeting_id == row.id)
    )
    for user, role in registered.all():
        is_host = role == ParticipantRole.HOST.value
        names.append(" ".join(await names_of(user, is_host=is_host, session=session)))
    master = await session.get(User, practice.master_id)
    names.append(" ".join(await names_of(master, is_host=True, session=session)))
    return names


async def claim_guest_name(
    practice: Practice,
    row: PracticeMeeting,
    session: AsyncSession,
    *,
    rng: random.Random | None = None,
    max_attempts: int = NAME_MAX_ATTEMPTS,
) -> MeetingGuestName | None:
    """A generated name made this guest's by its row. None -- the practice
    holds its ceiling of names (soft: concurrent guests may pass it by their
    number), or every try lost its race: the page is shown without a name and
    entry still works."""
    issued = await session.scalar(
        select(func.count(MeetingGuestName.id)).where(
            MeetingGuestName.practice_id == practice.id
        )
    )
    if issued >= settings.guest_names_max_per_practice:
        logger.info(
            "guest_name_cap_reached", practice_id=str(practice.id), issued=issued
        )
        return None
    for _ in range(max_attempts):
        in_use = await _names_in_use(practice, row, session)
        name = MeetingGuestName(
            practice_id=practice.id, display_name=generate(in_use, rng or _RNG).display
        )
        try:
            # A savepoint: a lost race must not doom the caller's transaction.
            async with session.begin_nested():
                session.add(name)
                await session.flush()
        except IntegrityError:
            logger.info("guest_name_race_lost", practice_id=str(practice.id))
            continue
        return name
    logger.warning("guest_name_attempts_exhausted", practice_id=str(practice.id))
    return None


async def guest_comes_in(
    practice: Practice,
    row: PracticeMeeting,
    session: AsyncSession,
    *,
    typed: str | None,
    name_id: UUID | None,
    shared_url: str | None,
) -> str | None:
    """Where to send this guest: his own address, or the shared one; None --
    there is neither. ENDS THE CALLER'S TRANSACTION (module header).

    The name: the typed one; else the shown one, by its row OF THIS PRACTICE
    -- the id comes in a form's hidden field, and a foreign one finds nothing;
    else a fresh one. Two presses enter twice, and the row keeps the first."""
    claimed: MeetingGuestName | None = None
    if typed is None:
        if name_id is not None:
            claimed = await session.scalar(
                select(MeetingGuestName).where(
                    MeetingGuestName.id == name_id,
                    MeetingGuestName.practice_id == practice.id,
                )
            )
        if claimed is None:
            claimed = await claim_guest_name(practice, row, session)
    name = typed or (claimed.display_name if claimed else None)
    claimed_id = claimed.id if claimed else None
    await session.commit()
    service = connection(row.connection)
    if name is None or service is None:
        return shared_url
    try:
        entered = await contract.connector_of(row.connector).enter_guest(
            service, held(row), name, None
        )
    except (ServiceDownError, ServiceRefusedError) as error:
        logger.warning(
            "guest_not_registered", practice_id=str(practice.id), error=error.reason
        )
        return shared_url
    except VeloError:
        return shared_url
    except Exception:
        logger.exception("guest_entry_error", practice_id=str(practice.id))
        return shared_url
    url = _https(entered.url)
    if claimed_id is not None and entered.external_id:
        await _record(claimed_id, entered.external_id, url)
    return url or shared_url


async def _record(name_id: UUID, external_id: str, url: str | None) -> None:
    """The guest is in under this name; a failure to write it does not undo
    his entry."""
    try:
        async with get_session_factory()() as session:
            await session.execute(
                update(MeetingGuestName)
                .where(
                    MeetingGuestName.id == name_id,
                    MeetingGuestName.external_id.is_(None),
                )
                .values(external_id=external_id, entry_url=url)
            )
            await session.commit()
    except Exception:
        logger.exception("guest_name_record_failed")
