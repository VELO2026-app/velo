# =============================================================================
# VELO Backend -- Notification emitters' seam (Phase 6 / T1, item 1)
# =============================================================================
#
# ONE way to say "notify" from domain code: emit_notification() builds
# a notification_request document per the comms protocol 3.0.0 and
# hands it to the transactional outbox (emit_event, ID-2) -- the
# notification exists exactly when the domain change commits.
#
# WHAT DOMAIN CODE OWNS (integration design):
#   - the TYPE: a dot-notation key of the profile dictionary §2 --
#     which types exist is profile knowledge (ID-3), velo only names
#     them at the emit site;
#   - the AUDIENCE, per the C-boundary ID-4: domain relations (who is
#     booked, who queues on the waitlist) are expanded by VELO into N
#     user-targeted emits; communication audiences (group:admins,
#     group:all, group:masters, all) go as ONE emit that comms
#     resolves over its contact book;
#   - NO WORDS (BE-269 part 2, comms v4.4 part E): the words of every
#     message are the brands' templates (texts/comms/<locale>.yaml), in
#     the recipient's language, the bell included; a request carries the
#     variables alone and comms takes title and body from the template of
#     each channel. title/body go only with a type whose words a PERSON
#     wrote (`words: request` in contracts/comms-texts.yaml: an admin's
#     announcement) -- tests/notification_guard.py holds both ways;
#   - action_data: the deep-link intent {action, params} plus SCALAR
#     template variables; dates as pre-formatted strings (arch §2.3 --
#     datetime does not survive the wire).
#
# idempotency_key: the identity of the DOMAIN FACT, passed by the emit
# site (required) -- e.g. "booking-confirmed:<booking_id>". comms holds
# one job per key FOREVER (unique index, whatever the job's outcome): the
# same key with the same bytes is the same job, the same key with other
# bytes is refused as a conflict. So a key names one fact, and a fact
# that can legitimately happen again (a practice moved twice) carries the
# identity of the act in its key -- see core/events/reminders.py. A fan-out
# (one fact, N recipients) puts the recipient in the key.
#
# CHANNELS and PRIORITY are not ours to send (comms protocol 3.0.0): the
# profile routes each type to its channels (comms-profile/types.yaml),
# and the request's field set is closed -- a request that still carried
# either would be refused at intake.
#
# correlation: the product's own opaque reference, stored untouched by
# comms; reminder_cancel matches it by EQUALITY. comms never reads the
# letter (title/body/action_data) to find a job.
# MAILINGS (BE-276): the types a person may unsubscribe from carry one
# variable more, `unsubscribe_url` -- the app's page of notification
# settings, which the letter's template links to. Added HERE, for every
# type of MAILING_TYPES, so no emit site can forget it; the contract
# (contracts/comms-texts.yaml) lists it for exactly these types. A
# transactional type -- a code, money, a booking, the account -- has none.
# A LETTER TO AN ADDRESS (BE-276, comms v4.4 section 3 address_target):
# target_type "address", the address as target_value, and the letter's
# `language` -- the one target comms takes a language with.
# =============================================================================

from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.events.models import OutboxEvent
from app.core.events.service import (
    EVENT_NOTIFICATION_REQUEST,
    EVENT_REMINDER_CANCEL,
    emit_event,
)

# comms bounds both opaque strings of the envelope to 1..200 characters.
# Checked HERE so a bad key names its emit site, instead of surfacing as
# an intake rejection after the outbox and the relay.
ENVELOPE_STRING_MAX = 200

# Communication-audience target values (comms resolves over its synced
# contact book; group keys mirror core/events/service.py sync keys).
TARGET_ALL = ("all", "*")
TARGET_GROUP_ADMINS = ("group", "admins")
TARGET_GROUP_MASTERS = ("group", "masters")


def _envelope_string(name: str, value: str) -> str:
    """Refuse an envelope string comms would refuse (1..200 characters)."""
    if not isinstance(value, str) or not 1 <= len(value) <= ENVELOPE_STRING_MAX:
        raise ValueError(
            f"{name} must be a string of 1..{ENVELOPE_STRING_MAX} "
            f"characters, got {value!r}"
        )
    return value


# The mailings (BE-276, owner at the gate 2026-11-30): the types a person
# may switch off and whose letters say how. Every other type a person reads
# is transactional.
MAILING_TYPES = frozenset(
    {
        "system.announcement",
        "school.practice_published",
        "prompt.leave_review",
        "prompt.leave_feedback",
        "prompt.rate_support",
    }
)

# The settings screen as the frontend's /open/ door names it (FE-287:
# <app>/open/<startapp value>; the verb is the frontend's).
UNSUBSCRIBE_PATH = "/open/notification_settings"


def unsubscribe_url() -> str:
    """Where a mailing's "unsubscribe" leads: the notification settings."""
    return f"{settings.frontend_origin}{UNSUBSCRIBE_PATH}"


async def emit_notification(
    session: AsyncSession,
    *,
    idempotency_key: str,
    type: str,
    target_type: str,
    target_value: str,
    title: str | None = None,
    body: str | None = None,
    action_data: dict[str, Any] | None = None,
    scheduled_at: datetime | None = None,
    expiry_at: datetime | None = None,
    correlation: str | None = None,
    language: str | None = None,
) -> OutboxEvent:
    """Queue one notification_request in the caller's transaction.

    Args:
        session: The caller's read-write session (commit is the
            caller's; the event lives or dies with the domain change).
        idempotency_key: The identity of the domain fact (1..200
            chars). Repeating the fact must repeat the key; two facts
            must never share one (see the module header).
        type: Profile dictionary type key (e.g. "booking.confirmed");
            the profile routes it to its channels.
        target_type: "user" | "group" | "all" | "address" (BE-276: a
            letter to an address outside the address book, for a type
            that declares address_target).
        target_value: Bare target: user uuid string, group key, "*", the
            address.
        title: The words a PERSON wrote (a `words: request` type, the
            announcement) -- None for every other type, whose words are
            its templates (module header). Both or neither.
        body: Same rules.
        action_data: Deep-link intent + scalar template variables;
            datetimes must already be formatted strings.
        scheduled_at: "Not before" -- this is how a REMINDER is
            expressed ("a reminder is just a Notification with a
            FUTURE scheduled_at").
        expiry_at: TTL; for reminders defaults to the anchor at the
            call site.
        correlation: The product's reference for reminder_cancel
            (1..200 chars), matched by equality. None = the job is never
            cancelled; the field is then absent from the envelope.
        language: The letter's language, one of the instance's
            LANGUAGES -- ONLY with target_type "address" (comms refuses it
            with any other); None = comms' default.

    Raises:
        ValueError: a language with another target than "address".

    Returns:
        The pending OutboxEvent row.
    """
    if (title is None) != (body is None):
        raise ValueError(f"{type}: title and body go together, or neither")
    if language is not None and target_type != "address":
        raise ValueError("a notification's language goes with an address only")
    if type in MAILING_TYPES:
        action_data = {**(action_data or {}), "unsubscribe_url": unsubscribe_url()}
    data: dict[str, Any] = {
        "idempotency_key": _envelope_string(
            "idempotency_key", idempotency_key,
        ),
        "type": type,
        "target_type": target_type,
        "target_value": target_value,
    }
    if title is not None:
        data["title"] = title
        data["body"] = body
    if action_data is not None:
        data["action_data"] = action_data
    if scheduled_at is not None:
        data["scheduled_at"] = scheduled_at.isoformat()
    if expiry_at is not None:
        data["expiry_at"] = expiry_at.isoformat()
    if correlation is not None:
        data["correlation"] = _envelope_string("correlation", correlation)
    if language is not None:
        data["language"] = language
    return await emit_event(session, EVENT_NOTIFICATION_REQUEST, data)


async def emit_reminder_cancel(
    session: AsyncSession,
    *,
    types: list[str],
    correlation: str,
    target_type: str | None = None,
    target_value: str | None = None,
) -> OutboxEvent:
    """Queue a reminder_cancel in the caller's transaction.

    Cancels the jobs of these types that were sent with EXACTLY this
    envelope correlation (an equality test on an opaque string; comms
    never reads the letter). One job has one correlation, so a job is
    cancelled along one axis only -- a reminder the product may need to
    cancel for two reasons is cancelled by the caller once per job,
    along its own correlation. Naturally idempotent on the comms side
    (a no-match set is a zero-row update). Target fields go together or
    not at all (wire rule).
    """
    if not types:
        raise ValueError("reminder_cancel needs at least one type")
    if (target_type is None) != (target_value is None):
        raise ValueError(
            "reminder_cancel target fields go together or not at all"
        )
    data: dict[str, Any] = {
        "types": list(types),
        "correlation": _envelope_string("correlation", correlation),
    }
    if target_type is not None:
        data["target_type"] = target_type
        data["target_value"] = target_value
    return await emit_event(session, EVENT_REMINDER_CANCEL, data)
