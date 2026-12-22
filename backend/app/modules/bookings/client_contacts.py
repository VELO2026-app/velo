# =============================================================================
# VELO Backend -- what a master sees of his clients (BE-397, BE-390)
# =============================================================================
#
# Owner's rulings 76 and 35 (21.12, 12.12). The instance's setting
# master_sees_client_email (core/instance_settings.py, an admin's value,
# false at the start) opens to a master, for a person who has booked with
# him at least once:
#   - the confirmed email (users.email -- only a confirmed one is ever
#     stored, CHECK ck_users_email_verified_pair, BE-265), else null;
#   - the companies -- the names of the closed, active schools where the
#     person is a student now (practices/audience_service.py
#     closed_school_names_of_students, the one definition of
#     closed_schools_of_student), by name, else [].
# Off, or a person who never booked with him: null and []. The phone is
# never shown.
#
# "Booked with him" -- a booking of any status (a cancelled one too: "at
# least once") on a practice whose master he is (gate BE-397, B5). A waitlist
# entry, a chat, a group, a block, a join by his link (BE-370), a request
# of a «Личная» (BE-368) -- none is a booking, none opens anything.
#
# THE REQUEST (BE-390, ruling 77) -- its own setting,
# master_sees_client_request, apart from the email's, under the same
# "booked with him" (booked_with): the person's request (users/schemas.py
# request_topic_ids_of / request_text_of, the one reader of the stored
# value) as ClientRequest -- only the SHOWN topics, {id, label} in the
# list's order (topics/service.py shown_topic_refs), and his own words.
# null when the setting is off, when he never booked with him, or when
# nothing of it is left to see (no shown topic and no words: a hidden topic
# alone shows nothing).
#
# ONE RULE, TWO PLACES: the participants of his session
# (GET /practices/{id}/attendance, bookings/router.py) and his client's card
# (GET /masters/me/students/{id}, masters/students_service.py) both call
# client_contacts. The participants list is made of bookings of his practice
# already; it still goes through the booking check here, so the rule lives
# in one place and not in the shape of a list (gate BE-397, R2).
#
# QUERIES, for a whole page, never per person: none for no people; the
# settings' row; then, with either setting on: who booked (booked_with),
# the people -- the emails and the stored requests in ONE select; with the
# email on, their companies; with the request on and a topic held by any of
# them, the topics' labels. At most five, whatever the page's size.
# =============================================================================

from collections.abc import Iterable
from dataclasses import dataclass, field
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.instance_settings import read_instance_settings
from app.modules.bookings.models import Booking
from app.modules.bookings.schemas import ClientRequest
from app.modules.practices.audience_service import closed_school_names_of_students
from app.modules.practices.models import Practice
from app.modules.topics.schemas import TopicRef
from app.modules.topics.service import shown_topic_refs
from app.modules.users.models import User
from app.modules.users.schemas import (
    REQUEST_TEXT_KEY,
    REQUEST_TOPIC_IDS_KEY,
    request_text_of,
    request_topic_ids_of,
)


@dataclass(frozen=True)
class ClientContacts:
    """What a master sees of one person (module header)."""

    email: str | None = None
    companies: list[str] = field(default_factory=list)
    request: ClientRequest | None = None


async def booked_with(
    session: AsyncSession,
    master_id: UUID,
    user_ids: Iterable[UUID],
) -> set[UUID]:
    """Who of `user_ids` has booked with master `master_id` at least once: a
    booking of any status, a cancelled one too, on a practice of his
    (module header). One query; none for no people."""
    people = list(dict.fromkeys(user_ids))
    if not people:
        return set()
    return set(
        await session.scalars(
            select(Booking.user_id)
            .join(Practice, Booking.practice_id == Practice.id)
            .where(Practice.master_id == master_id, Booking.user_id.in_(people))
            .distinct()
        )
    )


async def client_contacts(
    session: AsyncSession,
    master_id: UUID,
    user_ids: Iterable[UUID],
) -> dict[UUID, ClientContacts]:
    """Per person of `user_ids`: what master `master_id` sees of him
    (module header). Every person asked is in the answer, once."""
    people = list(dict.fromkeys(user_ids))
    hidden = {person: ClientContacts() for person in people}
    if not people:
        return hidden
    settings = await read_instance_settings(session)
    sees_email = settings.master_sees_client_email
    sees_request = settings.master_sees_client_request
    if not (sees_email or sees_request):
        return hidden

    clients = await booked_with(session, master_id, people)
    if not clients:
        return hidden

    emails: dict[UUID, str | None] = {}
    held: dict[UUID, list[UUID]] = {}
    texts: dict[UUID, str | None] = {}
    for person, email, topic_ids, text in (
        await session.execute(
            select(
                User.id,
                User.email,
                User.credentials[REQUEST_TOPIC_IDS_KEY],
                User.credentials[REQUEST_TEXT_KEY],
            ).where(User.id.in_(clients))
        )
    ).all():
        emails[person] = email
        held[person] = request_topic_ids_of(topic_ids)
        texts[person] = request_text_of(text)

    companies: dict[UUID, list[str]] = {}
    if sees_email:
        for person, name in (
            await session.execute(closed_school_names_of_students(clients))
        ).all():
            companies.setdefault(person, []).append(name)

    shown: list[TopicRef] = []
    if sees_request:
        every = [topic for person in clients for topic in held.get(person, [])]
        if every:
            shown = await shown_topic_refs(session, every)

    def request_of(person: UUID) -> ClientRequest | None:
        if not sees_request:
            return None
        mine = set(held.get(person, []))
        topics = [ref for ref in shown if ref.id in mine]
        text = texts.get(person)
        if not topics and text is None:
            return None
        return ClientRequest(topics=topics, text=text)

    return {
        person: (
            ClientContacts(
                emails.get(person) if sees_email else None,
                companies.get(person, []),
                request_of(person),
            )
            if person in clients
            else ClientContacts()
        )
        for person in people
    }
