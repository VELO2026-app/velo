# =============================================================================
# VELO Backend -- the connector of Zoom (E21, BE-422)
# =============================================================================
#
# PEOPLE ENTER REGISTERED. Every participant is registered with the meeting
# under an address of his own, and enters inside the app, by Zoom's Meeting
# SDK, with his registration's token: the `tk` of the join_url Zoom answered
# with. That is what ties a row of the report to him. The master is registered
# too -- the report does not say who the host is -- and enters with the host's
# key (ZAK). The passcode and the key are read at the moment of entering and
# kept nowhere.
#
# A GUEST enters from our public page: registered on "Войти" under the name on
# the screen and sent to Zoom's own address. When Zoom refuses, he takes the
# meeting's shared registration, made with the meeting. Neither is a
# meeting_participant: a guest is no one attendance may recognize.
#
# THE REPORT is matched registrant_id -> address -> nobody. Addresses of ours
# made up for a person without one are never a key, on either side: two of
# them must not match each other. The host's rows are recognized first and
# left out of every total.
# =============================================================================

import time
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4

import structlog
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import VeloError
from app.modules.practices.models import Practice
from app.modules.stream.connections import Connection
from app.modules.stream.connectors.zoom import client as zoom
from app.modules.stream.connectors.zoom.client import ZoomAPIError
from app.modules.stream.connectors.zoom.sdk import SdkRole, signature
from app.modules.stream.contract import (
    Changed,
    Connector,
    GuestIn,
    Made,
    Person,
    Registered,
    ServiceDownError,
    ServiceRefusedError,
    Terms,
)
from app.modules.stream.models import (
    MeetingParticipant,
    MeetingPresence,
    ParticipantRole,
    PracticeMeeting,
)
from app.modules.stream.people import NO_ADDRESS

logger = structlog.get_logger()

# The SDK reads the host's key once, right after we answer. Zoom documents no
# least lifetime; five minutes cover a slow phone loading the SDK.
ZAK_TTL_SECONDS = 300

# The addresses of those who are no users: never confused with NO_ADDRESS.
_GUESTS_DOMAIN = "@meetings.velo.invalid"
_SHARED_NAME = ("Guest", "Link")
# Zoom refuses an empty last name; a typed name may be one word.
GUEST_LAST_NAME = "Гость"


def _told(error: ZoomAPIError) -> Exception:
    """Zoom's outcome in the core's words."""
    if error.status is None or error.status >= 500:
        return ServiceDownError(error.reason)
    return ServiceRefusedError(
        error.reason, later=error.status == 429, gone=error.status == 404
    )


def _start(terms: Terms) -> str:
    return terms.starts_at.astimezone(UTC).isoformat()


def _text(value: Any) -> str | None:
    return str(value) if value else None


def entry_token(join_url: str | None) -> str | None:
    """The registration's token of a join_url. None for no address, no `tk`,
    an empty one, and two of them: which is the person's would be a guess."""
    if not join_url:
        return None
    values = parse_qs(urlsplit(join_url).query, keep_blank_values=True).get("tk")
    if not values or len(values) != 1:
        return None
    return values[0].strip() or None


def split_guest_name(name: str) -> tuple[str, str]:
    """The first word, then the rest: the two parts Zoom asks for."""
    first, _, rest = name.partition(" ")
    return first, rest or GUEST_LAST_NAME


def _matchable(email: str | None) -> str | None:
    """An address as a key; None for a blank one and one of ours made up."""
    key = (email or "").strip().lower()
    return None if not key or key.endswith(NO_ADDRESS) else key


def _moment(value: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None


def recognize(
    row: dict, people: Sequence[MeetingParticipant]
) -> tuple[MeetingParticipant | None, str]:
    """Whose row of the report this is, and by what."""
    keys = {
        "registrant_id": (row.get("registrant_id") or None, lambda p: p.external_id),
        "email": (
            _matchable(row.get("user_email")),
            lambda p: _matchable(p.contact_email),
        ),
    }
    hosts = [p for p in people if p.role == ParticipantRole.HOST.value]
    others = [p for p in people if p.role != ParticipantRole.HOST.value]
    for group, called in ((hosts, "host"), (others, None)):
        for by, (key, of) in keys.items():
            if key is None:
                continue
            for person in group:
                if of(person) == key:
                    return person, called or by
    return None, "unmatched"


def _host_unavailable() -> VeloError:
    return VeloError(
        "The service did not give the host's key",
        code="meeting_host_unavailable",
        status_code=502,
    )


class ZoomConnector(Connector):
    """Zoom, inside the app by its Meeting SDK."""

    registers_people = True
    report_after = timedelta(minutes=15)
    counts_everybody = False
    # Both: the wildcard does not cover the bare host, and a guest's address is
    # on a subdomain.
    guest_page = ("https://zoom.us", "https://*.zoom.us")
    guest_second_word = GUEST_LAST_NAME

    async def create(self, service: Connection, terms: Terms) -> Made:
        try:
            answer = await zoom.create_meeting(
                service,
                topic=terms.title,
                start_time=_start(terms),
                duration_minutes=terms.duration_minutes,
                timezone=terms.timezone,
            )
        except ZoomAPIError as error:
            raise _told(error) from None
        meeting_id = _text(answer.get("id"))
        if meeting_id is None:
            raise ServiceRefusedError("create a meeting: no id in the answer")
        data = {"host_id": _text(answer.get("host_id"))}
        first, last = _SHARED_NAME
        try:
            shared = await zoom.create_registrant(
                service,
                meeting_id,
                email=f"shared-{terms.practice_id}-{terms.generation}{_GUESTS_DOMAIN}",
                first_name=first,
                last_name=last,
            )
            data["shared_id"] = _text(shared.get("registrant_id") or shared.get("id"))
            data["shared_url"] = _text(shared.get("join_url"))
        except ZoomAPIError as error:
            # The meeting is there: guests enter by their own registrations.
            logger.warning(
                "zoom_no_shared_registration",
                practice_id=str(terms.practice_id),
                error=error.reason,
            )
        return Made(meeting_id, data)

    async def change(self, service: Connection, meeting: Made, terms: Terms) -> Changed:
        """The new time, and the registrations' addresses read again: whether
        they outlive a new time Zoom does not say."""
        try:
            await zoom.patch_meeting(
                service,
                meeting.external_id,
                start_time=_start(terms),
                duration_minutes=terms.duration_minutes,
            )
        except ZoomAPIError as error:
            raise _told(error) from None
        try:
            listed = await zoom.list_registrants(service, meeting.external_id)
        except ZoomAPIError as error:
            logger.warning(
                "zoom_registrations_not_read",
                practice_id=str(terms.practice_id),
                error=error.reason,
            )
            return Changed()
        urls = {
            str(r.get("registrant_id") or r.get("id")): r["join_url"]
            for r in listed
            if r.get("join_url")
        }
        data = dict(meeting.data)
        shared = urls.pop(str(data.get("shared_id")), None)
        if shared is None:
            return Changed(entry_urls=urls)
        return Changed(data={**data, "shared_url": shared}, entry_urls=urls)

    async def close(self, service: Connection, meeting: Made) -> None:
        try:
            await zoom.delete_meeting(service, meeting.external_id)
        except ZoomAPIError as error:
            raise _told(error) from None

    async def occupied(self, service: Connection) -> bool:
        """Whether the licence runs as many meetings as it may already.

        KNOWN CEILING -- a session of another instance on the same licence.
        Mechanics: two instances (VELO and GooDo) may be connected to one Zoom
          account, whose user runs one meeting at a time; each counts places
          by its own database. A meeting running now is seen here, by Zoom's
          list -- but Zoom may leave out one with only its host in it, and a
          meeting of the other instance PLANNED for the same time is not seen
          at all: neither here, where only "now" is asked, nor at a creation,
          which does not ask. Then the second to start is refused by Zoom.
        Status: acknowledged by design.
        Task: none -- the owner accepted one licence for both (22.12).
        Thaw trigger: a session that its master could not start in Zoom while
          the other instance ran one at that time.
        Fix: a licence of its own for each instance, a new app and keys in its
          passport; no code.
        Rejected: one database of places for both -- instances share nothing;
          reading Zoom's scheduled meetings at a creation -- it would count
          the leftovers nobody will come to, and refuse a free licence.
        """
        try:
            live = await zoom.list_live_meetings(service)
        except ZoomAPIError as error:
            raise _told(error) from None
        return service.limit is not None and len(live) >= service.limit

    # -- people --

    async def register(
        self, service: Connection, meeting: Made, person: Person
    ) -> Registered:
        try:
            answer = await zoom.create_registrant(
                service,
                meeting.external_id,
                email=person.email,
                first_name=person.first_name,
                last_name=person.last_name,
            )
        except ZoomAPIError as error:
            raise _told(error) from None
        return Registered(
            external_id=_text(answer.get("registrant_id") or answer.get("id")),
            entry_url=_text(answer.get("join_url")),
        )

    async def unregister(
        self, service: Connection, meeting: Made, external_id: str, email: str
    ) -> None:
        try:
            await zoom.cancel_registrant(
                service, meeting.external_id, registrant_id=external_id, email=email
            )
        except ZoomAPIError as error:
            raise _told(error) from None

    def can_enter(self, registration: MeetingParticipant) -> bool:
        return entry_token(registration.entry_url) is not None

    async def enter(
        self, service: Connection, meeting: Made, person: Person
    ) -> dict[str, Any]:
        """What ZoomMtg.join() takes: an attendee's token and address, or the
        host's key -- never both."""
        try:
            details = await zoom.get_meeting(service, meeting.external_id)
        except ZoomAPIError as error:
            raise _told(error) from None
        password = details.get("password")
        role = SdkRole.HOST if person.is_host else SdkRole.ATTENDEE
        keys = service.settings
        entry: dict[str, Any] = {
            "sdk_key": keys["sdk_client_id"],
            "signature": signature(
                client_id=keys["sdk_client_id"],
                client_secret=keys["sdk_client_secret"],
                meeting_number=meeting.external_id,
                role=role,
                now=int(time.time()),
            ),
            "meeting_number": meeting.external_id,
            # A meeting without a passcode: the SDK takes "".
            "password": password if isinstance(password, str) else "",
            "user_name": f"{person.first_name} {person.last_name}",
            "role": int(role),
            "tk": None,
            "user_email": None,
            "zak": None,
        }
        if person.is_host:
            # Whoever Zoom says hosts it now, else who did at its creation.
            host_id = _text(details.get("host_id")) or meeting.data.get("host_id")
            entry["zak"] = await self._host_key(service, host_id)
        else:
            entry["tk"] = entry_token(person.registration.entry_url)
            entry["user_email"] = person.registration.contact_email
        return entry

    async def _host_key(self, service: Connection, host_id: str | None) -> str:
        if not host_id:
            logger.warning("zoom_host_unknown", connection=service.name)
            raise _host_unavailable()
        try:
            answer = await zoom.get_user_zak(
                service, host_id, ttl_seconds=ZAK_TTL_SECONDS
            )
        except ZoomAPIError as error:
            logger.warning(
                "zoom_host_key_failed", connection=service.name, error=error.reason
            )
            raise _host_unavailable() from None
        key = answer.get("token")
        if not isinstance(key, str) or not key:
            logger.warning("zoom_host_key_missing", connection=service.name)
            raise _host_unavailable()
        return key

    async def enter_guest(
        self, service: Connection, meeting: Made, name: str, guest_id: str | None
    ) -> GuestIn:
        """A new address every time: two guests under one would be one."""
        first, last = split_guest_name(name)
        try:
            answer = await zoom.create_registrant(
                service,
                meeting.external_id,
                email=f"guest-{uuid4()}{_GUESTS_DOMAIN}",
                first_name=first,
                last_name=last,
            )
        except ZoomAPIError as error:
            raise _told(error) from None
        return GuestIn(
            data={},
            external_id=_text(answer.get("registrant_id") or answer.get("id")),
            url=_text(answer.get("join_url")),
        )

    def shared_url(self, meeting: Made) -> str | None:
        return meeting.data.get("shared_url")

    # -- after the session --

    async def recording(self, service: Connection, meeting: Made) -> str | None:
        """Asked for every time: Zoom deletes a recording by its own term. The
        address carries the passcode -- never logged."""
        try:
            answer = await zoom.get_recordings(service, meeting.external_id)
        except ZoomAPIError as error:
            if error.status == 404:
                return None
            raise _told(error) from None
        url = answer.get("share_url")
        if not isinstance(url, str) or not url.startswith("https://"):
            return None
        passcode = answer.get("recording_play_passcode") or answer.get("password")
        if not passcode:
            # Zoom will ask for it: better than no recording.
            logger.warning("zoom_recording_no_passcode", connection=service.name)
            return url
        return f"{url}?pwd={passcode}"

    async def report(self, service: Connection, meeting: Made) -> list[dict]:
        """Read with and without registrant_id asked for, the one that has
        more of them kept -- never both, a row would count twice. Zoom's "no
        past instance" (404 / 3001: nobody came) is a refusal like the others:
        whether it also means "not ready yet" is not established."""
        try:
            variants = [
                await zoom.participants_report(
                    service, meeting.external_id, with_registrant_id=asked
                )
                for asked in (True, False)
            ]
        except ZoomAPIError as error:
            raise _told(error) from None
        return max(
            variants,
            key=lambda rows: sum(bool(r.get("registrant_id")) for r in rows),
        )

    def presence(
        self, rows: list[dict], people: Sequence[MeetingParticipant]
    ) -> list[MeetingPresence]:
        there = []
        for row in rows:
            person, method = recognize(row, people)
            duration = row.get("duration")
            there.append(
                MeetingPresence(
                    participant_id=person.id if person else None,
                    match_method=method,
                    external_participant_id=row.get("registrant_id") or None,
                    contact_email=row.get("user_email") or None,
                    joined_at=_moment(row.get("join_time")),
                    left_at=_moment(row.get("leave_time")),
                    duration_seconds=None if duration is None else int(duration),
                    raw_row=row,
                )
            )
        return there

    async def seconds(
        self,
        meetings: Sequence[PracticeMeeting],
        practice: Practice,
        session: AsyncSession,
    ) -> dict[UUID, int]:
        """Every row of a person summed: Zoom gives one a rejoin. Only of
        those Zoom could see (BE-72): without its id, or without a way in, a
        person's zero proves nothing, and he is not in the answer."""
        people = await session.scalars(
            select(MeetingParticipant).where(
                MeetingParticipant.meeting_id.in_([m.id for m in meetings]),
                MeetingParticipant.role == ParticipantRole.STUDENT.value,
            )
        )
        seen = {p.id: p.user_id for p in people if p.external_id and self.can_enter(p)}
        rows = await session.execute(
            select(
                MeetingPresence.participant_id,
                func.coalesce(func.sum(MeetingPresence.duration_seconds), 0),
            )
            .where(MeetingPresence.participant_id.in_(list(seen)))
            .group_by(MeetingPresence.participant_id)
        )
        there = dict(rows.tuples().all())
        totals: dict[UUID, int] = {}
        for participant_id, user_id in seen.items():
            totals[user_id] = totals.get(user_id, 0) + int(there.get(participant_id, 0))
        return totals


CONNECTOR = ZoomConnector()
