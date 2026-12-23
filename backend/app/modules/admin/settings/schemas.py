# =============================================================================
# VELO Backend -- Admin settings: schemas and THE bounds table (BE-360)
# =============================================================================
#
# BOUNDS is the one place of the code that holds the bounds of each value of
# the instance's settings (core/instance_settings.py). The admin's PATCH
# builds its Field(ge, le) from it; the migration be360a1b2c3d wrote the same
# numbers as CHECKs of its own (be307a1b2c3d those of package_max_sessions,
# be409a1b2c3d those of the two translation quotas) -- a migration is a
# snapshot of its day, so a bound changed later is a new migration and a
# change here, together -- and tests/test_be360_instance_settings.py
# compares the two: a drift is red.
#
# PAIRS: values bound to each other, refused together with both names
# (service.py check_pairs). The database holds each pair as a CHECK too.
#
# The support language is not a number: one of the product's languages
# (core/i18n.py SUPPORTED_LANGUAGES), checked in the service -- a CHECK
# would be a second copy of that list.
#
# FLAGS: the yes/no values (BE-397). A boolean has no bounds, so no CHECK and
# no entry in BOUNDS; the PATCH takes true or false and nothing else.
# =============================================================================
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, create_model

# (least, greatest) of each whole-number value, both included.
BOUNDS: dict[str, tuple[int, int]] = {
    "platform_share_percent": (0, 100),
    "cancellation_deadline_hours": (0, 720),
    "min_withdrawal_cents": (1, 1_000_000_000),
    "withdrawal_fee_cents": (0, 1_000_000_000),
    "practice_min_duration_minutes": (1, 1440),
    "practice_max_duration_minutes": (1, 1440),
    "practice_max_participants_limit": (1, 1_000_000),
    "practice_series_max_occurrences": (1, 366),
    "practice_duration_long_min_minutes": (1, 1440),
    "practice_time_night_start_hour": (0, 23),
    "practice_time_morning_start_hour": (0, 23),
    "practice_time_day_start_hour": (0, 23),
    "practice_time_evening_start_hour": (0, 23),
    "practice_autofinalize_buffer_minutes": (0, 1440),
    "checkin_window_hours": (1, 720),
    "feedback_window_hours": (1, 720),
    "prompt_feedback_delay_seconds": (0, 604_800),
    "prompt_feedback_expiry_seconds": (60, 2_592_000),
    "session_ttl_days": (1, 365),
    "master_invite_ttl_seconds": (60, 2_592_000),
    "mcp_tokens_max_active_per_user": (1, 100),
    # 0 closes the action (ruling 38).
    "mcp_read_calls_per_minute": (0, 10_000),
    "mcp_action_calls_per_hour": (0, 10_000),
    "mcp_diary_writes_per_hour": (0, 10_000),
    "transcription_daily_limit": (0, 10_000),
    # BE-409: the translation quotas; migration be409a1b2c3d.
    "support_translation_daily_limit": (0, 10_000),
    "bio_translation_daily_versions": (0, 100),
    # BE-307: the sessions of one package; migration be307a1b2c3d.
    "package_max_sessions": (1, 1000),
}

# The discounts of a promo code: each whole percent within these, the list
# this long, no value twice.
DISCOUNT_BOUNDS: tuple[int, int] = (1, 100)
DISCOUNTS_LENGTH: tuple[int, int] = (1, 10)

# The yes/no values, each a boolean of the row.
FLAGS: tuple[str, ...] = (
    # BE-397: a master sees his client's email and company (ruling 76).
    "master_sees_client_email",
    # BE-314: a master names at least one shown topic (ruling 77).
    "master_topics_enabled",
    # BE-393: a master states his gender, shown to clients (ruling 78).
    "master_gender_enabled",
    # BE-390: a master sees his client's request (ruling 77).
    "master_sees_client_request",
    # BE-338: an application needs a document of education (ruling 92).
    "education_document_required",
    # BE-338: clients see a master's verified documents (ruling 92).
    "education_documents_public",
    # BE-319: a master's late change needs a reason (ruling 92).
    "late_master_change_requires_reason",
    # BE-374: a stranger is told whose a closed practice is (ruling 98).
    "closed_practice_reveals_master",
)

# Values bound to each other: (lower, higher), the lower strictly below the
# higher unless `or_equal`.
PAIRS: tuple[tuple[str, str, bool], ...] = (
    ("practice_min_duration_minutes", "practice_max_duration_minutes", True),
    ("withdrawal_fee_cents", "min_withdrawal_cents", False),
    ("prompt_feedback_delay_seconds", "prompt_feedback_expiry_seconds", False),
    ("practice_time_night_start_hour", "practice_time_morning_start_hour", False),
    ("practice_time_morning_start_hour", "practice_time_day_start_hour", False),
    ("practice_time_day_start_hour", "practice_time_evening_start_hour", False),
)

# Values the GET shows and the PATCH does not change: each has its own route
# (BE-372: the start of the meetings' platforms list,
# admin/settings/meeting_platform.py -- its change can move the scheduled
# practices too).
READ_ONLY: tuple[str, ...] = ("meeting_platform_start",)

# Every value of the settings, in the order of the response.
NAMES: tuple[str, ...] = (
    *BOUNDS.keys(), "promo_allowed_discounts", "support_language", *FLAGS,
    *READ_ONLY,
)

_STRICT = ConfigDict(extra="forbid", strict=True)


def _change_fields() -> dict[str, Any]:
    """Every value optional, none nullable: a value not named is left as it
    is (the default None is never validated and never dumped -- the router
    takes exclude_unset), a value named with null is refused by its type,
    as every value of the settings is NOT NULL."""
    fields: dict[str, Any] = {
        name: (int, Field(default=None, ge=low, le=high))
        for name, (low, high) in BOUNDS.items()
    }
    low, high = DISCOUNT_BOUNDS
    short, long = DISCOUNTS_LENGTH
    fields["promo_allowed_discounts"] = (
        list[Annotated[int, Field(ge=low, le=high)]],
        Field(default=None, min_length=short, max_length=long),
    )
    fields["support_language"] = (str, Field(default=None))
    for name in FLAGS:
        fields[name] = (bool, Field(default=None))
    return fields


# PATCH /admin/settings: any of the values, by name; an unknown name, a
# value of another type ("5", 5.0, true for a number; "true", 1 for a flag),
# null or out of its bounds is a 422.
SettingsChange = create_model(
    "SettingsChange", __config__=_STRICT, **_change_fields(),
)


def _response_fields() -> dict[str, Any]:
    fields: dict[str, Any] = {name: (int, ...) for name in BOUNDS}
    fields["promo_allowed_discounts"] = (list[int], ...)
    fields["support_language"] = (str, ...)
    for name in FLAGS:
        fields[name] = (bool, ...)
    fields["meeting_platform_start"] = (Literal["meet", "zoom"], ...)
    return fields


# GET and PATCH /admin/settings: every value as it is now.
AdminSettings = create_model("AdminSettings", **_response_fields())


class AppSettings(BaseModel):
    """GET /api/v1/settings: the values the app shows (ruling of the BE-360
    gate, 2.6) -- the windows of the diary, the discounts of a promo code,
    the bounds of the practice form and the "long practice" of the catalog.
    The withdrawal's minimum and fee come with the master's profile.

    master_sees_client_email (BE-397): whether a master sees his clients'
    email and companies on this instance -- the rule, not a secret; the
    answers themselves carry null and [] when it is off.

    master_topics_enabled, master_gender_enabled (BE-314, BE-393): whether
    the application asks for topics and for gender, and whether a master's
    gender is shown -- the application form and the catalog's filter read
    them.

    master_sees_client_request (BE-390): whether a master sees his clients'
    request, apart from the email; off, the answers carry null.

    education_document_required (BE-338): whether the application is refused
    without a document of education -- the application form reads it.
    education_documents_public is not here: no form asks by it, and a
    master's public profile carries the documents or an empty list.

    late_master_change_requires_reason and cancellation_deadline_hours
    (BE-319): whether, and how close to the start, a cancellation or a move
    of a booked practice asks its master for a reason -- the screens warn by
    them, the server decides. closed_practice_reveals_master is not here:
    the answer to the stranger says it."""

    checkin_window_hours: int
    feedback_window_hours: int
    promo_allowed_discounts: list[int]
    practice_min_duration_minutes: int
    practice_max_duration_minutes: int
    practice_max_participants_limit: int
    practice_series_max_occurrences: int
    practice_duration_long_min_minutes: int
    master_sees_client_email: bool
    master_topics_enabled: bool
    master_gender_enabled: bool
    master_sees_client_request: bool
    education_document_required: bool
    late_master_change_requires_reason: bool
    cancellation_deadline_hours: int


class ScheduledByPlatform(BaseModel):
    """How many scheduled, not started practices each platform holds now --
    the ones an admin's move could send to the other (moved to Zoom by
    their psychologist left out: no way back)."""

    meet: int
    zoom: int


class MeetingPlatformState(BaseModel):
    """GET and PUT /admin/settings/meeting-platform (BE-372): the start of
    the list "meet, then Zoom", the scheduled practices of each platform,
    and the practices still waiting for an admin's move."""

    start: Literal["meet", "zoom"]
    scheduled: ScheduledByPlatform
    transferring: int


class MeetingPlatformChange(BaseModel):
    """PUT /admin/settings/meeting-platform: the new start, and whether the
    scheduled practices on the other platform go too. scope may be left out
    only when none is scheduled there."""

    model_config = ConfigDict(extra="forbid", strict=True)

    start: Literal["meet", "zoom"]
    scope: Literal["new", "new_and_scheduled"] | None = None
