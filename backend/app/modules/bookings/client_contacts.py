# =============================================================================
# VELO Backend -- what a master sees of his clients: email and companies (BE-397)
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
# ONE RULE, TWO PLACES: the participants of his session
# (GET /practices/{id}/attendance, bookings/router.py) and his client's card
# (GET /masters/me/students/{id}, masters/students_service.py) both call
# client_contacts. The participants list is made of bookings of his practice
# already; it still goes through the booking check here, so the rule lives
# in one place and not in the shape of a list (gate BE-397, R2).
#
# QUERIES: none for no people; the setting's row; then, on, one each for
# who booked, their emails and their companies -- for a whole page, never
# per person.
# =============================================================================

from collections.abc import Iterable
from dataclasses import dataclass, field
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.instance_settings import read_instance_settings
from app.modules.bookings.models import Booking
from app.modules.practices.audience_service import closed_school_names_of_students
from app.modules.practices.models import Practice
from app.modules.users.models import User


@dataclass(frozen=True)
class ClientContacts:
    """What a master sees of one person (module header)."""

    email: str | None = None
    companies: list[str] = field(default_factory=list)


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
    if not (await read_instance_settings(session)).master_sees_client_email:
        return hidden

    clients = set(
        await session.scalars(
            select(Booking.user_id)
            .join(Practice, Booking.practice_id == Practice.id)
            .where(Practice.master_id == master_id, Booking.user_id.in_(people))
            .distinct()
        )
    )
    if not clients:
        return hidden

    emails = dict(
        (
            await session.execute(
                select(User.id, User.email).where(User.id.in_(clients))
            )
        ).all()
    )
    companies: dict[UUID, list[str]] = {}
    for person, name in (
        await session.execute(closed_school_names_of_students(clients))
    ).all():
        companies.setdefault(person, []).append(name)

    return {
        person: (
            ClientContacts(emails.get(person), companies.get(person, []))
            if person in clients
            else ClientContacts()
        )
        for person in people
    }
