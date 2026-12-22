# =============================================================================
# VELO Backend -- a rule of text that Postgres has and Python does not
# =============================================================================


def no_nul[T: (str, str | None)](value: T) -> T:
    """Refuse a NUL: Postgres takes none in text or JSONB, so it is a 422 of
    the schema instead of a 500 of the database. For pydantic's
    AfterValidator."""
    if value is not None and "\x00" in value:
        raise ValueError("must not contain a NUL character")
    return value
