# =============================================================================
# VELO Backend -- the connector of meet, our own calls (BE-400, BE-422)
# =============================================================================
#
# A person enters by an entry made on his press (POST entries) and handed to
# the frontend whole; velo keeps nothing of it and holds no literal of it. The
# host of its service_url is checked against the connection's calls domain
# first: the browser is sent nowhere else. The participant_id is the user's
# id, so the feed names velo's own people and there is nothing to match.
#
# A GUEST has an id of his own, guest:<uuid4>: issued at his first entry and
# sent back by him on every reconnect, so one guest is one person to meet --
# one place (contract §4), not one per reconnect. Attendance never counts him.
# =============================================================================

from collections.abc import Awaitable, Callable, Sequence
from datetime import UTC, datetime, timedelta
from functools import partial
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import VeloError
from app.modules.practices.models import Practice
from app.modules.stream.connections import Connection
from app.modules.stream.connectors.meet import client as meet
from app.modules.stream.connectors.meet.feed import run_feed_reader
from app.modules.stream.connectors.meet.models import MeetEvent
from app.modules.stream.connectors.meet.presence import presence_seconds
from app.modules.stream.contract import (
    Changed,
    Connector,
    GuestIn,
    Made,
    Person,
    ServiceDownError,
    ServiceRefusedError,
    Terms,
)
from app.modules.stream.models import PracticeMeeting

logger = structlog.get_logger()

# Owner decision 15: the meeting lives an hour past the practice's end.
CLOSES_AFTER_END = timedelta(minutes=60)
# meet's feed is in commit order, not in the order of `at`: the `left` of the
# people a close puts out may come after the `closed`.
SETTLE = timedelta(minutes=5)

GUEST_ID_PREFIX = "guest:"

# The fields of an entry the frontend needs (contract §4), each a string but
# stun_urls, a list of strings.
_ENTRY_STRINGS = (
    "token",
    "expires_at",
    "room",
    "service_url",
    "xmpp_domain",
    "muc_domain",
)

# meet's refusals of an entry the person himself is told of.
_REFUSALS_SHOWN = {
    "closed": "meeting_closed",
    "too_early": "meeting_too_early",
    "full": "meeting_full",
}
_FACTS_SHOWN = ("closed_at", "closed_by", "opens_at", "max_participants")


def _closes_at(terms: Terms) -> datetime:
    return terms.ends_at + CLOSES_AFTER_END


def _creation_key(terms: Terms) -> str:
    """The practice and the generation: a retry of one generation is the same
    meeting."""
    return f"{terms.practice_id}:{terms.generation}"


def _told(error: meet.MeetUnavailableError | meet.MeetRefusalError) -> Exception:
    """meet's outcome in the core's words."""
    if isinstance(error, meet.MeetUnavailableError):
        reason = f"unavailable: {error.reason}"
        if error.is_down:
            return ServiceDownError(reason)
        return ServiceRefusedError(reason)
    field = error.facts.get("field")
    reason = f"{error.status} {error.code}" + (f" field={field}" if field else "")
    if error.status >= 500:
        return ServiceDownError(reason)
    return ServiceRefusedError(
        reason,
        # 409 closed: the close is final (§3.4). 422: this version of the
        # practice cannot be sent -- its end is past.
        final=error.status in (409, 422),
        gone=error.status == 404,
        # The key was used with other parameters: an earlier attempt reached
        # meet and the practice changed since. The meeting made under the old
        # key closes by its own term.
        anew=error.code == "creation_key_reused",
    )


def guest_participant_id(given: str | None) -> str:
    """The id he sent, when it is of the form guest:<uuid4>; else a new one --
    a value of another form is not his to choose: it could be a person's id,
    and take his place."""
    if given is not None and given.startswith(GUEST_ID_PREFIX):
        try:
            value = UUID(given[len(GUEST_ID_PREFIX) :])
        except ValueError:
            value = None
        if (
            value is not None
            and value.version == 4
            and given == f"{GUEST_ID_PREFIX}{value}"
        ):
            return given
    return f"{GUEST_ID_PREFIX}{uuid4()}"


def checked_entry(service: Connection, entry: dict[str, Any]) -> dict[str, Any]:
    """The entry whole, if it is of the contract's form and leads to the
    connection's calls domain."""
    missing = [
        name
        for name in _ENTRY_STRINGS
        if not isinstance(entry.get(name), str) or not entry.get(name)
    ]
    stun = entry.get("stun_urls")
    if not isinstance(stun, list) or not all(isinstance(u, str) for u in stun):
        missing.append("stun_urls")
    if missing:
        raise ServiceRefusedError(f"entry without {', '.join(missing)}")
    expected = service.settings["calls_domain"]
    try:
        parts = urlsplit(entry["service_url"])
    except ValueError:
        parts = None
    if parts is None or parts.scheme != "https" or parts.netloc != expected:
        logger.error(
            "meet_entry_host_mismatch",
            connection=service.name,
            service_url_host=parts.hostname if parts is not None else None,
            calls_domain=expected,
        )
        raise ServiceRefusedError("entry to a foreign host")
    return entry


class MeetConnector(Connector):
    """Our own calls."""

    async def create(self, service: Connection, terms: Terms) -> Made:
        if _closes_at(terms) <= datetime.now(UTC):
            # Contract §3.1: closes_at is later than now.
            raise ServiceRefusedError("the practice is over", final=True)
        try:
            meeting_id = await meet.create_meeting(
                service,
                closes_at=_closes_at(terms),
                max_participants=terms.places,
                creation_key=_creation_key(terms),
            )
        except (meet.MeetUnavailableError, meet.MeetRefusalError) as error:
            raise _told(error) from None
        return Made(meeting_id)

    async def change(self, service: Connection, meeting: Made, terms: Terms) -> Changed:
        try:
            await meet.patch_meeting(
                service,
                meeting.external_id,
                closes_at=_closes_at(terms),
                max_participants=terms.places,
            )
        except (meet.MeetUnavailableError, meet.MeetRefusalError) as error:
            raise _told(error) from None
        return Changed()

    async def close(self, service: Connection, meeting: Made) -> None:
        try:
            await meet.close_meeting(service, meeting.external_id)
        except (meet.MeetUnavailableError, meet.MeetRefusalError) as error:
            raise _told(error) from None

    async def _entry(
        self,
        service: Connection,
        meeting: Made,
        *,
        participant_id: str,
        role: str,
        name: str,
    ) -> dict[str, Any]:
        try:
            entry = await meet.create_entry(
                service,
                meeting.external_id,
                participant_id=participant_id,
                role=role,
                display_name=name,
            )
        except meet.MeetRefusalError as error:
            code = _REFUSALS_SHOWN.get(error.code) if error.status == 409 else None
            if code is None:
                raise _told(error) from None
            raise VeloError(
                "The meeting refused the entry",
                code=code,
                status_code=409,
                extra={k: v for k, v in error.facts.items() if k in _FACTS_SHOWN},
            ) from None
        except meet.MeetUnavailableError as error:
            raise _told(error) from None
        return checked_entry(service, entry)

    async def enter(
        self, service: Connection, meeting: Made, person: Person
    ) -> dict[str, Any]:
        return await self._entry(
            service,
            meeting,
            participant_id=str(person.user_id),
            role="host" if person.is_host else "participant",
            name=person.display_name,
        )

    async def enter_guest(
        self, service: Connection, meeting: Made, name: str, guest_id: str | None
    ) -> GuestIn:
        participant_id = guest_participant_id(guest_id)
        entry = await self._entry(
            service,
            meeting,
            participant_id=participant_id,
            role="participant",
            name=name,
        )
        return GuestIn(data=entry, guest_id=participant_id)

    def report_ready(self, meeting: PracticeMeeting, now: datetime) -> bool:
        return meeting.closed_at is not None and meeting.closed_at + SETTLE <= now

    async def seconds(
        self,
        meetings: Sequence[PracticeMeeting],
        practice: Practice,
        session: AsyncSession,
    ) -> dict[UUID, int]:
        closed = {m.external_id: m.closed_at for m in meetings}
        events = await session.scalars(
            select(MeetEvent).where(
                MeetEvent.connection == meetings[0].connection,
                MeetEvent.meeting_id.in_(list(closed)),
            )
        )
        by_id, dropped = presence_seconds(list(events), closed, str(practice.master_id))
        if dropped:
            logger.warning(
                "meet_attendance_open_tail_dropped",
                practice_id=str(practice.id),
                tails=dropped,
            )
        # Only a user's id is a UUID: a guest's is not, he is in no booking.
        users = {}
        for person, seconds in by_id.items():
            try:
                users[UUID(person)] = seconds
            except ValueError:
                continue
        return users

    def background(
        self, service: Connection
    ) -> tuple[Callable[[], Awaitable[None]], ...]:
        return (partial(run_feed_reader, service),)


CONNECTOR = MeetConnector()
