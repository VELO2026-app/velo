# =============================================================================
# VELO Backend -- Users Helpers
# =============================================================================
#
# THE NAME OF A PERSON (BE-127; the product's ruling PM-13): it depends on
# the role he is on the screen in.
#   - A MASTER -- a practice's, a school's (its curator too), of a
#     notification, of the diary, of a chat's master side, of the admin's
#     lists: the name of his application, data.profile.display_name.
#     master_name_in, master_name_of, master_names_of, master_name_sql.
#   - ANYBODY ELSE -- a participant, a student, a client of support, an
#     admin: the account's name, users.first_name + last_name. display_name.
#     A master at somebody else's practice is a participant there.
# Nothing else puts a name together.
#
# A MASTER ALWAYS HAS A NAME, so there is no word for one without: the three
# writers of it refuse an empty one (core/text.py PersonName), make_master
# takes the account's and refuses an account without one, and a practice, a
# school or a withdrawal belongs only to a person with a profile, which the
# app never deletes.
# =============================================================================

from collections.abc import Collection
from typing import Any
from uuid import UUID

from sqlalchemy import ColumnElement, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.masters.models import MasterProfile

# The master's name in a query that holds MasterProfile.
MASTER_NAME = MasterProfile.data["profile"]["display_name"].astext


def master_name_sql(master_id: ColumnElement[UUID]) -> ColumnElement[str]:
    """The name of the master whose user id is the column `master_id` of the
    query: to select, to search by; NULL for who has no profile.

    A subquery by the primary key and not a join: a query of practices or
    schools asks of master_profiles in the EXISTS and IN of its WHERE too,
    and a master_profiles in its FROM would correlate those to the joined
    row."""
    return (
        select(MASTER_NAME)
        .where(MasterProfile.user_id == master_id)
        .correlate_except(MasterProfile)
        .scalar_subquery()
    )


def master_name_in(profile_data: dict[str, Any]) -> str:
    """The master's name out of MasterProfile.data."""
    return profile_data["profile"]["display_name"]


async def master_name_of(master_id: UUID, session: AsyncSession) -> str:
    """The master's name by his user id."""
    profile = await session.get_one(MasterProfile, master_id)
    return master_name_in(profile.data)


async def master_names_of(
    master_ids: Collection[UUID], session: AsyncSession,
) -> dict[UUID, str]:
    """The names of a page's masters by their user ids, one query; none for
    no ids."""
    if not master_ids:
        return {}
    rows = await session.execute(
        select(MasterProfile.user_id, MASTER_NAME).where(
            MasterProfile.user_id.in_(master_ids)
        )
    )
    return dict(rows.tuples().all())


def full_name(first_name: str | None, last_name: str | None) -> str:
    """The account's name, "First Last"; "" for an account without one."""
    parts = ((part or "").strip() for part in (first_name, last_name))
    return " ".join(part for part in parts if part)


def display_name(first_name: str | None, last_name: str | None) -> str:
    """The account's name as others see it: "First Last", else the neutral
    "Участник".

    An account without a name is there: Telegram may give none, and the rows
    of before BE-127 may hold none. Parts-based (not User-based) so callers
    holding only first/last -- e.g. an admin roster row -- can use it without
    a User object.
    """
    return full_name(first_name, last_name) or "Участник"


def telegram_username(value: object) -> str | None:
    """A person's Telegram username as velo shows it: the value of
    users.credentials["telegram_username"], trimmed and without "@"; None
    for a missing key, null, a blank, a lone "@" or a non-string.

    THE ONE READER of that key (BE-315). The sign-in writes what Telegram
    gave (auth/service.py upsert_user_on_login, auth/account.py) -- a
    username, or null when the person has none; an account that signs in
    by mail only has no key at all. Callers that show it with "@" add the
    "@" themselves (support/service.py); the admin's answers carry it bare
    (admin/schools, admin/practices).
    """
    if not isinstance(value, str):
        return None
    return value.strip().lstrip("@").strip() or None
