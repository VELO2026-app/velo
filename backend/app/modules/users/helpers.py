# =============================================================================
# VELO Backend -- Users Helpers
# =============================================================================
#
# Small pure helpers for user presentation, defined once and shared across
# modules. display_name is the platform-wide formatter for a (non-master)
# person's display name with the neutral "Участник" fallback. Master display
# names are intentionally NOT routed here -- they fall back to "Мастер" and may
# prefer a MasterProfile display_name (see practices.master_full_name and
# admin.practices._master_name), which is a different rule.
# =============================================================================


def display_name(first_name: str | None, last_name: str | None) -> str:
    """Person display name: "First Last", else the neutral "Участник".

    Empty / None parts are dropped, so there is never a trailing space or a
    literal "None"; when both parts are empty the neutral participant label is
    used. Parts-based (not User-based) so callers holding only first/last --
    e.g. an admin roster row -- can use it without a User object.
    """
    name = " ".join(part for part in (first_name, last_name) if part).strip()
    return name or "Участник"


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
