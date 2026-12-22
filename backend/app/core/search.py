# =============================================================================
# VELO Backend -- the search string of the admin's lists (BE-254, BE-331)
# =============================================================================
#
# ONE RULE for the lists that search: schools and companies, masters, users,
# practices.
#   - at most SEARCH_MAX characters, no NUL -- else 422 (Postgres refuses a
#     NUL in text, which was a 500);
#   - trimmed; empty or blank is no search (search_needle);
#   - a part of the value, any case; %, _ and the escape character are
#     themselves, not wildcards (contains).
# The case folding is the database's lower(): Cyrillic folds, and an
# alphabet is not turned into another -- "Anna" does not find «Анна».
# =============================================================================

import re
from typing import Annotated

from fastapi import Query
from pydantic import AfterValidator
from sqlalchemy import ColumnElement, String, cast, func

from app.core.text import no_nul

SEARCH_MAX = 100

# What a phone is typed with. Fewer digits than PHONE_DIGITS_MIN name nobody:
# half of the phones hold any two.
_PHONE_FORM = re.compile(r"^[0-9+()\-.\s]+$")
PHONE_DIGITS_MIN = 3


SearchText = Annotated[
    str | None, Query(max_length=SEARCH_MAX), AfterValidator(no_nul)
]
# The value of a direction of the catalog, as a filter: compared whole. One the
# catalog does not have finds nothing (practice_directions.value is 50 long).
DirectionValue = Annotated[
    str | None, Query(max_length=50), AfterValidator(no_nul)
]


def search_needle(raw: str | None) -> str | None:
    """What to look for, trimmed; None -- no search."""
    return (raw or "").strip() or None


def contains(value: ColumnElement, needle: str) -> ColumnElement[bool]:
    """`needle` is a part of `value`, any case, no wildcards."""
    return value.icontains(needle, autoescape=True)


def phone_digits(needle: str) -> str | None:
    """The digits of a needle that is typed as a phone, or None."""
    if not _PHONE_FORM.match(needle):
        return None
    digits = re.sub(r"[^0-9]", "", needle)
    return digits if len(digits) >= PHONE_DIGITS_MIN else None


def phone_contains(phone: ColumnElement, digits: str) -> ColumnElement[bool]:
    """The phone's digits hold `digits`: "+38 (067) 123" is found by
    "067123" and by "+38067". A country's trunk prefix is not translated:
    "8916..." does not find "+7916..."."""
    return func.regexp_replace(phone, "[^0-9]", "", "g").contains(digits)


def id_contains(value: ColumnElement, needle: str) -> ColumnElement[bool] | None:
    """A numeric id holds the needle -- for a needle of digits alone, else
    None."""
    if not re.fullmatch(r"[0-9]+", needle):
        return None
    return cast(value, String).contains(needle)
