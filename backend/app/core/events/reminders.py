# =============================================================================
# VELO Backend -- Reminder orchestration over comms (Phase 6 / T1, item 2)
# =============================================================================
#
# The domain orchestration the comms donor "left behind" (comms
# app/engine/reminders.py header: booking loops, reschedule =
# cancel + schedule by the caller) -- rebuilt product-side on the
# frozen contract:
#
#   SCHEDULE = notification_request with a FUTURE scheduled_at
#     ("a reminder is just a Notification with a FUTURE scheduled_at";
#     scheduled_at = anchor - lead, expiry_at = anchor -- no point
#     reminding about something that already started). The mute gate
#     for the `reminders` category applies at due time (comms §2.5).
#   CANCEL   = reminder_cancel event matched by the ENVELOPE
#     correlation, on equality (comms 3.0.0 never reads the letter). ONE
#     JOB HAS ONE CORRELATION, so each reminder is cancelled along its
#     own axis only:
#       "booking:<booking_id>"   -- a participant's series, cancelled
#                                   per booking (user-targeted);
#       "practice:<practice_id>" -- the master's own reminders, cancelled
#                                   per practice (no target).
#     The prefixes exist only so the two axes can never collide by
#     accident. "Cancel the whole practice" is therefore not one event
#     but a fan-out the CALLER supplies: one per-booking cancel for every
#     booking that holds a series, plus the one master cancel -- see
#     cancel_practice_reminders.
#   RESCHEDULE = cancel + schedule by the caller (donor rule).
#
# IDEMPOTENCY KEYS name the scheduling ACT, not only the reminder. comms
# holds a key forever, whatever became of its job: a cancelled reminder
# still owns its key. Re-scheduling a moved practice under the key of the
# cancelled series would be refused as a conflict (other bytes) or, on a
# move back to an earlier time, answered with the cancelled job (same
# bytes) -- either way no reminder. So every key carries the act that
# scheduled it: BOOKED_ACT / PUBLISHED_ACT for the one-off acts whose
# identity the booking / practice id already is, first_booking_act() for the
# booking that made a practice booked, and a freshly minted
# reschedule act (new_reschedule_act) per move of the practice. Minting
# is safe because the move itself is gated in the domain: the reschedule
# branch of update_practice runs only when scheduled_at actually changes,
# on a row taken FOR UPDATE -- a repeated request to the same time emits
# nothing, and two concurrent moves are serialized.
#
# SERIES: the donor triple 24h / 1h / 10min re-keyed to the dot
# dictionary (booking.reminder_24h / _1h / _10m), minimum lead from
# settings (donor default 5 min): a reminder already (almost) due is
# skipped, not scheduled into the past. The donor's master_reminder_*
# series was deferred here with a dictionary-amendment trigger; BE-33
# fired that trigger and rebuilt the 1h leg as
# practice.master_reminder_1h -- per PRACTICE, not per booking, so it
# is a sibling of the series rather than a fourth member of it.
#
# THREE DAYS BEFORE (BE-348) both sides get one more, held by the person's
# quiet hours as _24h is:
#   - the participant, while there is time to cancel for nothing: the text
#     names the moment until which he may (InstanceSettings
#     cancellation_deadline_hours). A template has no conditions, so a
#     deadline that is over by then is ANOTHER TYPE, without that line;
#   - the master, ONLY IF SOMEBODY IS BOOKED (owner, 30.12). So it hangs on
#     the bookings, not on the publication: scheduled by the booking that
#     makes a practice booked, cancelled with the last one that leaves.
# FROM THE BOOKINGS AND MOVES MADE SINCE (owner, 30.12): a booking of before
# BE-348 has none, and a practice booked by then has none for its master
# until it is moved or empties and is booked again.
#
# PROMPTS (ID-6): practice_outcome schedules prompt.leave_feedback at
# outcome + delay (settings), expiring after the settings window. v1
# schedules feedback ONLY (the single live donor emit);
# prompt.leave_review is registered in the profile but deliberately
# unscheduled -- enabling it is one more _schedule_prompt call here.
#
# Everything rides the transactional outbox: a reminder/cancel exists
# exactly when the booking / cancellation / outcome commits.
# =============================================================================

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, NamedTuple
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.events.notify import (
    emit_notification,
    emit_reminder_cancel,
)
from app.core.instance_settings import read_instance_settings

logger = structlog.get_logger()

# The act identities of the two one-off scheduling acts (see header).
BOOKED_ACT = "booked"
PUBLISHED_ACT = "published"


def first_booking_act(booking_id: str) -> str:
    """The act of the booking that made its practice booked (BE-348). It can
    happen again -- the last person leaves, another comes -- and each time
    it is another booking."""
    return f"booked-{booking_id}"


def new_reschedule_act() -> str:
    """A fresh act identity for ONE move of a practice (see header)."""
    return f"reschedule-{uuid4().hex}"


def booking_correlation(booking_id: str) -> str:
    """The envelope correlation of one booking's reminder series."""
    return f"booking:{booking_id}"


def one_on_one_request_correlation(request_id: str) -> str:
    """The envelope correlation of one «Личная» request (BE-368)."""
    return f"one_on_one_request:{request_id}"


def practice_correlation(practice_id: str) -> str:
    """The envelope correlation of a practice's master reminders."""
    return f"practice:{practice_id}"


class BookingRef(NamedTuple):
    """A booking whose reminder series is to be cancelled."""

    booking_id: str
    user_id: str


@dataclass(frozen=True)
class ReminderSpec:
    """One reminder in the series: profile type key + lead. Its words are
    the brands' templates (BE-269 part 2), in the reader's language."""

    type: str
    lead: timedelta


# The donor series (reminders.py: 24h / 1h / 10min before
# practice.scheduled_at), re-keyed to the dot dictionary.
BOOKING_REMINDER_SPECS: tuple[ReminderSpec, ...] = (
    ReminderSpec(
        type="booking.reminder_24h",
        lead=timedelta(hours=24),
    ),
    ReminderSpec(
        type="booking.reminder_1h",
        lead=timedelta(hours=1),
    ),
    ReminderSpec(
        type="booking.reminder_10m",
        lead=timedelta(minutes=10),
    ),
)

# BE-348: three days before, one of the two (module header).
REMINDER_3D_LEAD = timedelta(days=3)
REMINDER_3D_TYPE = "booking.reminder_3d"
REMINDER_3D_PAST_DEADLINE_TYPE = "booking.reminder_3d_past_deadline"

# Every type of a booking's series: what its cancellation names.
BOOKING_REMINDER_TYPES = [
    REMINDER_3D_TYPE,
    REMINDER_3D_PAST_DEADLINE_TYPE,
    *(spec.type for spec in BOOKING_REMINDER_SPECS),
]

# BE-33: the master's own session, one hour out. A SEPARATE constant rather
# than a fourth entry in the series above -- the series is per BOOKING and
# fans out to participants; this one is per PRACTICE and goes to the person
# teaching it. They share an anchor and nothing else.
MASTER_REMINDER_TYPE = "practice.master_reminder_1h"
MASTER_REMINDER_LEAD = timedelta(hours=1)
# BE-348: three days before, only for a practice somebody is booked on.
MASTER_REMINDER_3D_TYPE = "practice.master_reminder_3d"
MASTER_REMINDER_TYPES = [MASTER_REMINDER_TYPE, MASTER_REMINDER_3D_TYPE]

PROMPT_FEEDBACK_TYPE = "prompt.leave_feedback"


def format_event_time(dt: datetime, tz: str) -> str:
    """Pre-format a timestamp for the wire (arch §2.3: datetime does
    not survive action_data -- dates travel as finished strings), in the
    READER's zone (BE-102 notification time, owner 3 October).

    The zone is the one the app shows the same practice in, so Telegram and
    the screen never disagree: a STUDENT reads users.timezone (the student
    zone formats in the viewer's zone, useViewerTimezone), a MASTER reads
    practice.timezone (the master zone formats in the practice's own
    zone). `tz` is required -- there is no zone-less copy of this function,
    the 16:00-vs-19:00 defect was exactly that. No zone label in the text:
    it is the reader's own clock. An unknown zone name reads as UTC rather
    than failing a notification.
    """
    try:
        zone = ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError):
        zone = ZoneInfo("UTC")
    aware = dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)
    return aware.astimezone(zone).strftime("%d.%m.%Y %H:%M")


async def user_timezones(
    session: AsyncSession, user_ids: Iterable[UUID | str],
) -> dict[str, str]:
    """users.timezone for many readers in ONE query, keyed by str(user id)
    -- for the fan-outs (reschedule, cancellation) that tell a list."""
    ids = {UUID(str(u)) for u in user_ids}
    if not ids:
        return {}
    from app.modules.users.models import User

    rows = await session.execute(
        select(User.id, User.timezone).where(User.id.in_(ids))
    )
    return {str(uid): tz for uid, tz in rows.all()}


async def schedule_booking_reminders(
    session: AsyncSession,
    *,
    booking_id: str,
    user_id: str,
    practice_id: str,
    practice_title: str,
    master_name: str,
    scheduled_at: datetime,
    act: str,
    timezone: str,
    cancellation_deadline_hours: int,
) -> int:
    """Schedule the reminder series for one booking (anchor =
    practice.scheduled_at). Returns the number of reminders emitted
    (0..4 -- leads already inside the min-lead cutoff are skipped).

    act: BOOKED_ACT when the booking is made, a new_reschedule_act()
    when the practice moves -- part of every key (see header).

    cancellation_deadline_hours: the instance's setting as it stands, read
    by the caller -- once for all the bookings of a move.
    """
    now = datetime.now(UTC)
    cutoff = now + timedelta(
        seconds=settings.booking_reminder_min_lead_seconds,
    )
    emitted = 0
    when_text = format_event_time(scheduled_at, timezone)

    # BE-348. A reminder that names the deadline LIVES UNTIL IT, not until
    # the start: held longer by the person's quiet hours it would say "free
    # until" a moment already gone; comms expires it instead, and _24h comes
    # as ever. At the deadline to the second a cancellation is late
    # (bookings/service.py cancel_booking), so equal is past.
    #
    # KNOWN CEILING -- the deadline in the text is the one of the moment of
    # scheduling.
    #   1. Mechanics: a cancellation is judged by the setting that stands
    #      when it is made (cancel_booking). An admin who raises
    #      cancellation_deadline_hours leaves the reminders already
    #      scheduled with the later moment: a person who cancels by the text
    #      is late by the setting and is charged.
    #   2. Status: acknowledged by design.
    #   3. Task: none -- owner, 30.12: not rebuilt, the setting is changed
    #      seldom.
    #   4. Trigger: a person charged for a cancellation made within the time
    #      his reminder named, or the setting changed while such reminders
    #      are scheduled.
    #   5. Agreed fix: the change of the setting cancels and schedules anew
    #      the reminders naming a deadline, of every booking still to come,
    #      in its own transaction.
    #   6. Rejected: the deadline frozen on the booking -- it changes the
    #      rule of cancellation, which is money and the owner's; no deadline
    #      in the text -- the reminder exists for it.
    send_3d_at = scheduled_at - REMINDER_3D_LEAD
    free_until = scheduled_at - timedelta(hours=cancellation_deadline_hours)
    in_time = free_until > send_3d_at
    # (type, when it is sent, until when it lives, its own variables)
    series: list[tuple[str, datetime, datetime, dict[str, str]]] = [
        (
            REMINDER_3D_TYPE,
            send_3d_at,
            free_until,
            {"free_cancel_until": format_event_time(free_until, timezone)},
        )
        if in_time
        else (REMINDER_3D_PAST_DEADLINE_TYPE, send_3d_at, scheduled_at, {}),
        *(
            (spec.type, scheduled_at - spec.lead, scheduled_at, {})
            for spec in BOOKING_REMINDER_SPECS
        ),
    ]

    for type_, send_at, expiry_at, own in series:
        if send_at < cutoff:
            continue
        await emit_notification(
            session,
            idempotency_key=f"reminder:{booking_id}:{type_}:{act}",
            type=type_,
            target_type="user",
            target_value=user_id,
            action_data={
                "action": "open_practice",
                "params": {"practice_id": practice_id},
                # Template variables (pre-rendered scalars):
                "practice_title": practice_title,
                "master_name": master_name,
                "scheduled_at": when_text,
                **own,
            },
            scheduled_at=send_at,
            expiry_at=expiry_at,
            correlation=booking_correlation(booking_id),
        )
        emitted += 1

    if emitted:
        logger.info(
            "booking_reminders_scheduled",
            booking_id=booking_id,
            practice_id=practice_id,
            count=emitted,
        )
    return emitted


async def cancel_booking_reminders(
    session: AsyncSession,
    *,
    booking_id: str,
    user_id: str,
) -> None:
    """Cancel one booking's pending reminder series: correlation
    "booking:<booking_id>", scoped to the booker's user target (donor
    semantics of the per-booking cancel). Sent whether or not the series
    was ever scheduled -- a no-match cancel is a zero-row update."""
    await emit_reminder_cancel(
        session,
        types=BOOKING_REMINDER_TYPES,
        correlation=booking_correlation(booking_id),
        target_type="user",
        target_value=user_id,
    )


async def cancel_practice_reminders(
    session: AsyncSession,
    *,
    practice_id: str,
    bookings: Sequence[BookingRef],
) -> int:
    """Cancel every pending reminder of a practice (cancelled or
    rescheduled): one per-booking cancel for each of `bookings`, plus
    ONE cancel of the master's reminders by "practice:<practice_id>".

    A FAN-OUT, NOT ONE EVENT: comms cancels by equality on the job's one
    correlation, and a participant's series carries its booking's, not
    the practice's (module header). So which bookings to cancel is the
    CALLER'S answer, and only the caller knows it at the right moment --
    a practice cancellation refunds (and so cancels) the bookings BEFORE
    their reminders are cancelled, and a query here would find none of
    them still confirmed. Pass every booking that holds a series.

    The master cancel goes out even for a practice with no bookings: the
    master teaches it anyway, and a no-match cancel is a zero-row update.

    THE TYPE LIST IS THE OTHER HALF OF THE FILTER: comms cancels
    `Notification.type.in_(types)` AND the correlation, so a reminder
    type missing from its list survives. prompt.leave_feedback is on
    neither axis on purpose -- it is scheduled after the practice has
    already happened, so there is no cancellation of that practice left
    to apply, and it carries no correlation at all.

    Everything is queued in the caller's transaction: the practice change
    and the whole fan-out commit together or not at all.

    Returns the number of reminder_cancel events queued (len(bookings) + 1).
    """
    for ref in bookings:
        await cancel_booking_reminders(
            session, booking_id=ref.booking_id, user_id=ref.user_id,
        )
    await emit_reminder_cancel(
        session,
        types=MASTER_REMINDER_TYPES,
        correlation=practice_correlation(practice_id),
    )
    return len(bookings) + 1


async def schedule_master_practice_reminder(
    session: AsyncSession,
    *,
    practice_id: str,
    master_user_id: str,
    practice_title: str,
    scheduled_at: datetime,
    act: str,
    timezone: str,
) -> bool:
    """Schedule the master's own one-hour reminder for one practice.

    PER PRACTICE, NOT PER BOOKING, and that is the whole difference from
    schedule_booking_reminders: a master teaches the session whether or not
    anybody booked it, so an empty practice still gets its reminder. Its
    correlation is "practice:<practice_id>" for the same reason, which is
    what cancel_practice_reminders' master cancel matches on.

    act: PUBLISHED_ACT at publication (root or series child), a
    new_reschedule_act() when the practice moves (module header).

    Returns True when a reminder was emitted, False when the practice
    starts inside the min-lead cutoff (published an hour before it begins:
    the reminder would be due already, and scheduling into the past is what
    the cutoff exists to prevent).
    """
    return await _schedule_for_master(
        session,
        type_=MASTER_REMINDER_TYPE,
        lead=MASTER_REMINDER_LEAD,
        idempotency_key=f"master-reminder:{practice_id}:{act}",
        practice_id=practice_id,
        master_user_id=master_user_id,
        practice_title=practice_title,
        scheduled_at=scheduled_at,
        timezone=timezone,
    )


async def schedule_master_reminder_3d(
    session: AsyncSession,
    *,
    practice_id: str,
    master_user_id: str,
    practice_title: str,
    scheduled_at: datetime,
    act: str,
    timezone: str,
) -> bool:
    """Schedule the master's reminder three days before a practice somebody
    is booked on (BE-348). That somebody is, the CALLER knows, under the
    practice's lock.

    act: first_booking_act() of the booking that made it booked, a
    new_reschedule_act() when a booked practice moves.

    Returns False when the practice starts sooner than that."""
    return await _schedule_for_master(
        session,
        type_=MASTER_REMINDER_3D_TYPE,
        lead=REMINDER_3D_LEAD,
        idempotency_key=f"master-reminder-3d:{practice_id}:{act}",
        practice_id=practice_id,
        master_user_id=master_user_id,
        practice_title=practice_title,
        scheduled_at=scheduled_at,
        timezone=timezone,
    )


async def cancel_master_reminder_3d(
    session: AsyncSession, *, practice_id: str,
) -> None:
    """The last booking of a practice is gone, the practice is not: its
    master has nobody to be reminded of three days before. The hour's
    reminder stays -- he teaches it whether or not anybody booked."""
    await emit_reminder_cancel(
        session,
        types=[MASTER_REMINDER_3D_TYPE],
        correlation=practice_correlation(practice_id),
    )


async def _schedule_for_master(
    session: AsyncSession,
    *,
    type_: str,
    lead: timedelta,
    idempotency_key: str,
    practice_id: str,
    master_user_id: str,
    practice_title: str,
    scheduled_at: datetime,
    timezone: str,
) -> bool:
    """One reminder of a practice to its master, `lead` before it; False
    inside the min-lead cutoff."""
    send_at = scheduled_at - lead
    cutoff = datetime.now(UTC) + timedelta(
        seconds=settings.booking_reminder_min_lead_seconds,
    )
    if send_at < cutoff:
        return False

    await emit_notification(
        session,
        idempotency_key=idempotency_key,
        type=type_,
        target_type="user",
        target_value=master_user_id,
        action_data={
            "action": "open_practice",
            "params": {"practice_id": practice_id},
            "practice_title": practice_title,
            "scheduled_at": format_event_time(scheduled_at, timezone),
        },
        scheduled_at=send_at,
        expiry_at=scheduled_at,
        correlation=practice_correlation(practice_id),
    )
    logger.info(
        "master_practice_reminder_scheduled",
        type=type_,
        practice_id=practice_id,
        master_user_id=master_user_id,
    )
    return True


async def schedule_feedback_prompt(
    session: AsyncSession,
    *,
    user_id: str,
    practice_id: str,
    practice_title: str,
) -> None:
    """practice_outcome -> a delayed prompt.leave_feedback nudge for
    one attendee (ID-6: the prompt rides the reminder mechanic, not a
    direct emit). Never cancelled, so it carries no correlation; its key
    is the fact "this attendee of this practice was asked" -- one per
    pair."""
    now = datetime.now(UTC)
    # The delay and the life of THIS moment (the instance's settings,
    # BE-360); a prompt already queued keeps its own.
    instance = await read_instance_settings(session)
    action_data: dict[str, Any] = {
        "action": "open_feedback",
        "params": {"practice_id": practice_id},
        "practice_title": practice_title,
    }
    await emit_notification(
        session,
        idempotency_key=f"feedback-prompt:{practice_id}:{user_id}",
        type=PROMPT_FEEDBACK_TYPE,
        target_type="user",
        target_value=user_id,
        action_data=action_data,
        scheduled_at=now + timedelta(
            seconds=instance.prompt_feedback_delay_seconds,
        ),
        expiry_at=now + timedelta(
            seconds=instance.prompt_feedback_expiry_seconds,
        ),
    )


# =============================================================================
# A new state revokes the undelivered old one (BE-171)
# =============================================================================
#
# Since comms 3.6 the jobs of one lane go in parallel, and whatever waited
# for a recipient's schedule at night is let go in the morning at once, in
# any order: "cancelled" before "rescheduled", "you're booked" after
# "cancelled", a spot offer on a cancelled practice. Owner ruling (BE-171):
# before a new state is sent, the undelivered notifications it makes stale
# are revoked -- reminder_cancel by correlation, the same mechanism as the
# reminders above -- then the new one goes, in ONE transaction. The outbox
# keeps the order: emit_event flushes each row, so the revocation's id is
# the lower one, and the relay (one, BE-47) and comms (one consumer) take
# rows in id order.
#
# WHAT A TRANSITION REVOKES IS LISTED PER TRANSITION, not "the whole
# family": a reschedule must not take a school's announcement of the
# practice away, a cancellation must. And no list here names a reminder
# type -- booking.reminder_* and practice.master_reminder_* are moved and
# cancelled by the functions above, a reschedule re-schedules them right
# after; a revocation naming them would take the new ones too
# (tests/test_notification_states_be171.py holds the lists apart).
#
# THE TWO AXES of booking.confirmed / practice.checkin_received: they carry
# the BOOKING's correlation (a booking is the one thing they are about); a
# practice's cancellation revokes them booking by booking, like
# cancel_practice_reminders -- revoke_booking_state per booking.
# =============================================================================

# Carry the booking's correlation (booking_correlation).
BOOKING_STATE_TYPES = ["booking.confirmed", "practice.checkin_received"]

# What a curator tells a master about the master's practice; each act is
# the practice's current state for the master. Carry the practice's
# correlation.
CURATOR_ACT_TYPES = [
    "school.practice_created_for_master",
    "school.master_practice_published",
    "school.master_practice_edited",
    "school.master_practice_deleted",
]

# A reschedule makes an earlier, undelivered reschedule stale.
RESCHEDULE_REVOKES = ["practice.rescheduled"]

# What an admin tells a master about the price of the master's practice
# (BE-346): each change is the practice's current price for the master, so
# a new one makes an earlier, undelivered one stale. Carries the
# practice's correlation.
PRICE_SET_REVOKES = ["practice.price_set_by_admin"]

# What an admin tells a master about the master's practice: its birth
# (BE-373), an edit, the deletion of its draft (BE-398) -- each act is the
# practice's current state for the master, as the curator's acts are, so a
# new one revokes an earlier, undelivered one. Carry the practice's
# correlation. The admin's cancellation is not here: a cancellation
# revokes CANCELLATION_REVOKES, these among them, and would revoke itself
# (PRACTICE_STATE_TYPES, beside the curator's).
ADMIN_ACT_TYPES = [
    "practice.created_by_admin",
    "practice.edited_by_admin",
    "practice.deleted_by_admin",
]

# What a «Личная» (one_on_one, BE-368) tells its addressee: "this practice
# is for you" (path 1 of ruling 49, and a request accepted with no booking
# yet, ruling 57). Carries the practice's correlation: a new addressee, or
# the practice's cancellation, makes it stale.
ONE_ON_ONE_ADDRESSEE_TYPES = ["practice.one_on_one_assigned"]

# What a «Личная» tells its master: "a request came by the link" (BE-368).
# Carries the REQUEST's correlation (one_on_one_request_correlation): its
# decision, expiry or cancellation makes it stale.
ONE_ON_ONE_REQUEST_TYPES = ["practice.one_on_one_requested"]

# What the people booked are told when the master moves the session to the
# next stream service (BE-407, BE-422): "it goes on". Carries the practice's
# correlation: a cancellation makes it stale.
MEETING_MOVED_TYPES = ["practice.meeting_moved"]

# A cancellation makes everything about the practice going ahead stale --
# per practice; the bookings' own states go per booking
# (revoke_booking_state).
CANCELLATION_REVOKES = [
    "practice.rescheduled",
    "waitlist.spot_available",
    "school.practice_published",
    *CURATOR_ACT_TYPES,
    *PRICE_SET_REVOKES,
    *ADMIN_ACT_TYPES,
    *ONE_ON_ONE_ADDRESSEE_TYPES,
    *MEETING_MOVED_TYPES,
]

# Every type that carries the practice's correlation since BE-171 (besides
# the master's reminder): the cancellation notices themselves, so a later
# state could revoke them too, and everything the lists above revoke.
PRACTICE_STATE_TYPES = [
    "practice.cancelled",
    "practice.cancelled_waitlist",
    "practice.cancelled_by_curator",
    "practice.cancelled_by_admin",
    *CANCELLATION_REVOKES,
]


async def revoke_booking_state(session: AsyncSession, *, booking_id: str) -> None:
    """A booking has ended (cancelled by its student, by its practice's
    cancellation, by a block): revoke what is still undelivered about it --
    the student's "you're booked", the master's "a participant checked in".
    No target: the booking's correlation is that booking's alone, and the
    two have two recipients. NOT for a reschedule -- the booking lives on.
    A no-match cancel is a zero-row update."""
    await emit_reminder_cancel(
        session,
        types=BOOKING_STATE_TYPES,
        correlation=booking_correlation(booking_id),
    )


async def revoke_practice_state(
    session: AsyncSession, *, practice_id: str, types: Sequence[str],
) -> None:
    """Revoke the practice's undelivered notifications of `types` -- for
    every recipient (no target: the practice's new state is news to all of
    them). The caller names the transition's list (RESCHEDULE_REVOKES,
    CANCELLATION_REVOKES, CURATOR_ACT_TYPES, ADMIN_ACT_TYPES,
    PRICE_SET_REVOKES)."""
    await emit_reminder_cancel(
        session,
        types=list(types),
        correlation=practice_correlation(practice_id),
    )
