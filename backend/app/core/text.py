# =============================================================================
# VELO Backend -- the rules of a text field shared by the schemas
# =============================================================================

from typing import Annotated

from pydantic import AfterValidator, StringConstraints


def no_nul[T: (str, str | None)](value: T) -> T:
    """Refuse a NUL: Postgres takes none in text or JSONB, so it is a 422 of
    the schema instead of a 500 of the database. For pydantic's
    AfterValidator."""
    if value is not None and "\x00" in value:
        raise ValueError("must not contain a NUL character")
    return value


def blank_is_none(value: str | None) -> str | None:
    """Nothing left of a text -> null. For pydantic's AfterValidator, behind
    a type that cuts the text at its edges."""
    return value or None


# A person's name, as every writer of one takes it (BE-127): the name of a
# master's application (data.profile.display_name -- the application, the
# master himself, the admin) and the account's (users.first_name / last_name
# -- the person himself, the admin, the sign-up by email). Cut at its edges,
# 1-100 long after the cut: a name of blanks is no name, a 422.
PersonName = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=100),
    AfterValidator(no_nul),
]
