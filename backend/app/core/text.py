# =============================================================================
# VELO Backend -- the rules of a text field shared by the schemas
# =============================================================================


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
