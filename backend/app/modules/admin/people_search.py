# =============================================================================
# VELO Backend -- the search of people in the admin's lists (BE-254)
# =============================================================================
#
# ONE RULE for masters and users. The needle (core/search.py) is a part of:
#   - the name, in either order: "Anna Marsh" and "Marsh Anna";
#   - what else names the person in his list (`names` -- a master's
#     display_name);
#   - the Telegram username;
#   - the account's confirmed address;
#   - the Telegram id, for a needle of digits alone;
#   - the phone the list shows, digits against digits, for a needle typed as
#     a phone.
# "@anna" is a username and nothing else; a lone "@" is no search.
# =============================================================================

from collections.abc import Sequence

from sqlalchemy import ColumnElement, func, or_

from app.core.search import (
    contains,
    id_contains,
    phone_contains,
    phone_digits,
    search_needle,
)
from app.modules.users.models import User


def _name(first: ColumnElement, second: ColumnElement) -> ColumnElement[str]:
    return func.concat_ws(" ", first, second)


def person_clause(
    raw: str | None,
    *,
    phone: ColumnElement,
    names: Sequence[ColumnElement] = (),
) -> ColumnElement[bool] | None:
    """The WHERE of the search (module header) over a query that holds User;
    None -- no search. `phone` is the phone the list's row shows."""
    needle = search_needle(raw)
    if needle is None:
        return None
    username = User.credentials["telegram_username"].astext
    if needle.startswith("@"):
        bare = search_needle(needle.lstrip("@"))
        return None if bare is None else contains(username, bare)

    clauses = [
        contains(_name(User.first_name, User.last_name), needle),
        contains(_name(User.last_name, User.first_name), needle),
        contains(username, needle),
        contains(User.email, needle),
        *(contains(name, needle) for name in names),
    ]
    by_id = id_contains(User.telegram_id, needle)
    if by_id is not None:
        clauses.append(by_id)
    digits = phone_digits(needle)
    if digits is not None:
        clauses.append(phone_contains(phone, digits))
    return or_(*clauses)
