# =============================================================================
# VELO Backend -- Practice Series Service (E3, W26 split from service.py)
# =============================================================================
#
# Series occurrence generation: compute the child occurrence start times for a
# published series root and materialize them as Practice rows. Leaf area: no
# dependency on practices/service.py. Consumed by practices/service.py
# (update_practice, on draft -> scheduled publication of a series root).
# =============================================================================

import copy
from datetime import UTC, date, datetime, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

import structlog
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.events.reminders import (
    PUBLISHED_ACT,
    schedule_master_practice_reminder,
)
from app.core.exceptions import BadRequestError, ConflictError
from app.core.instance_settings import read_instance_settings
from app.modules.practices.models import (
    AudienceKind,
    Practice,
    PracticeAudienceGroup,
    PracticeStatus,
    PracticeType,
    is_slot_taken,
)
from app.modules.practices.schemas import RecurrenceSpec
from app.modules.stream.meetings import want_meeting

logger = structlog.get_logger()


class _WeekFrom(RecurrenceSpec):
    """A stored recurrence whose fortnight does not begin on a Monday.

    Written by recurrence_in_zone alone: no request brings week_start and no
    answer carries it."""

    # ISO weekday (1=Mon .. 7=Sun) the weeks of the series are counted from.
    week_start: int


def _moved(day: date, by: int) -> date:
    """`day` moved, within the calendar: a request may name its very end."""
    return date.fromordinal(
        max(1, min(day.toordinal() + by, date.max.toordinal()))
    )


def recurrence_in_zone(
    spec: RecurrenceSpec, start: datetime, zone: str, to_zone: str,
) -> RecurrenceSpec:
    """The same sessions, said by the calendar of another zone (BE-438).

    A recurrence is days of a local calendar, and `start`, the root's instant,
    may be a day later or earlier in `to_zone`: Monday 22:00 in Berlin is
    Tuesday 02:00 in Almaty. Every weekday and until_date move by that
    difference; the instant, the count and the period do not change. From the
    root on, the series keeps the hour of `to_zone`, across its own changes of
    the clocks.

    BIWEEKLY counts whole weeks from the root's. When the move carries some of
    its days (the root's among them) over the edge of the week and leaves
    others, the days of one fortnight are no longer in one Monday week:
    Wednesday and Sunday become Thursday and the NEXT Monday. The edge moves
    with them, and only then is it stored (week_start).
    """
    local = start.astimezone(ZoneInfo(zone))
    shift = (start.astimezone(ZoneInfo(to_zone)).date() - local.date()).days
    if shift == 0:
        return spec
    moved = {
        "period": spec.period,
        "days": [(day - 1 + shift) % 7 + 1 for day in spec.days],
        "end": spec.end,
        "count": spec.count,
        "until_date": _moved(spec.until_date, shift) if spec.until_date else None,
    }
    weeks = {
        (day - 1 + shift) // 7 for day in {*spec.days, local.isoweekday()}
    }
    if spec.period == "biweekly" and len(weeks) > 1:
        return _WeekFrom(**moved, week_start=shift % 7 + 1)
    return RecurrenceSpec(**moved)


def _series_occurrence_starts(
    root: Practice,
    spec: dict,
    cap: int,
) -> list[datetime]:
    """Compute UTC start datetimes for a series root's CHILD occurrences.

    The root itself is occurrence #1 (its scheduled_at); this returns the
    subsequent occurrences (#2..N) as tz-aware UTC datetimes.

    DST-safe: each occurrence is built at the root's LOCAL wall-clock time (same
    hour/minute as the root) in the root's IANA timezone, then converted to UTC
    per-occurrence -- so 19:00 local stays 19:00 local across a DST transition
    rather than drifting by an hour.

    period:
      daily    -- every calendar day after the root (days are ignored).
      weekly   -- on the spec's ISO weekdays (1=Mon..7=Sun), every week.
      biweekly -- on the spec's ISO weekdays, every OTHER week (parity measured
                  from the root's week, Monday-anchored unless the spec holds
                  a week_start: recurrence_in_zone).

    end / cap (root included in the total):
      after_count -- total occurrences is min(count, cap).
      until_date  -- occurrences through until_date (inclusive, local date),
                     truncated to the cap.
      never       -- exactly cap occurrences.
    The TOTAL (root + children) never exceeds `cap`, so at most cap-1 children
    are returned.
    """
    period = spec["period"]
    end = spec["end"]
    days = set(spec.get("days") or ())
    count = spec.get("count")
    until_raw = spec.get("until_date")
    until_date = date.fromisoformat(until_raw) if until_raw else None

    # Total occurrences (root included) we are allowed to emit.
    if end == "after_count" and count is not None:
        total_target = min(int(count), cap)
    else:  # never / until_date
        total_target = cap
    max_children = max(0, total_target - 1)
    if max_children == 0:
        return []

    tz = ZoneInfo(root.timezone)
    anchor_local = root.scheduled_at.astimezone(tz)
    anchor_date = anchor_local.date()
    # Days since the week began, of an ISO weekday.
    week_start = spec.get("week_start", 1)
    anchor_week = anchor_date - timedelta(
        days=(anchor_date.isoweekday() - week_start) % 7,
    )

    # Absolute safety ceiling on the forward day-walk so a pathological spec can
    # never loop unbounded. cap=40 with biweekly single-day needs ~78 weeks;
    # five years of days is comfortably beyond any reachable case.
    safety_days = 366 * 5

    starts: list[datetime] = []
    cursor = anchor_date
    for _ in range(safety_days):
        cursor += timedelta(days=1)
        if until_date is not None and cursor > until_date:
            break

        if period == "daily":
            qualifies = True
        else:
            iso_weekday = cursor.isoweekday()  # 1=Mon .. 7=Sun
            if iso_weekday not in days:
                qualifies = False
            elif period == "weekly":
                qualifies = True
            else:  # biweekly: even week offset from the root's week
                week_offset = (cursor - anchor_week).days // 7
                qualifies = week_offset % 2 == 0

        if not qualifies:
            continue

        # Build the local wall-clock instant -- preserving the root's FULL
        # time-of-day (sub-minute included) so occurrences sit exactly one
        # recurrence interval apart -- then convert to UTC (DST-safe).
        local_dt = datetime(
            cursor.year, cursor.month, cursor.day,
            anchor_local.hour, anchor_local.minute,
            anchor_local.second, anchor_local.microsecond,
            tzinfo=tz,
        )
        starts.append(local_dt.astimezone(UTC))
        if len(starts) >= max_children:
            break

    return starts


def _build_child_occurrence(
    root: Practice,
    start_utc: datetime,
) -> Practice:
    """Build one child Practice for a series, copying the root's fields.

    The child links back via parent_practice_id=root.id, starts already
    SCHEDULED (it is created at publication time), and carries only the root's
    taxonomy in its data sandbox and its service kind (BE-318) -- NOT the
    recurrence spec (that lives on the root alone) and NOT any seed marker.
    current_participants resets to 0 (the ORM default).
    """
    child = Practice(
        master_id=root.master_id,
        practice_type=PracticeType.SERIES.value,
        status=PracticeStatus.SCHEDULED.value,
        title=root.title,
        description=root.description,
        what_to_prepare=root.what_to_prepare,
        contraindications=root.contraindications,
        scheduled_at=start_utc,
        duration_minutes=root.duration_minutes,
        timezone=root.timezone,
        max_participants=root.max_participants,
        parent_practice_id=root.id,
        is_free=root.is_free,
        price_cents=root.price_cents,
        # SECURITY (C1): the audience gate is per-occurrence. Without
        # copying this, a child defaults to PUBLIC (column default), so
        # a private/groups series would publish public children --
        # anyone could see and book what the master restricted. The
        # target GROUP rows live in a separate table and are copied
        # after flush in generate_series_occurrences.
        audience_kind=root.audience_kind,
        # BE-74: the owning school is inherited by every session of the
        # series, at birth, and never changes afterwards -- so this copy is
        # the whole of it: propagate_audience_to_children has no school to
        # push down. Copied for every audience, public included: a public
        # course of a school is the school's in each of its sessions.
        school_id=root.school_id,
        # BE-318: the service kind, as the taxonomy below -- copied at birth,
        # unchecked (the root's passed the rule when the root took it). A
        # later change of the root's kind does not reach a child born
        # before it: each session keeps its own (owner, BE-318 gate).
        service_kind=root.service_kind,
    )
    taxonomy = (root.data or {}).get("taxonomy")
    if taxonomy is not None:
        child.set_jsonb("data", {"taxonomy": copy.deepcopy(taxonomy)})
    return child


async def generate_series_occurrences(
    root: Practice,
    session: AsyncSession,
) -> int:
    """Generate child occurrences for a published series root.

    No-op (returns 0) unless the root carries a recurrence spec in
    data.recurrence. Idempotent: if children already exist for this root they
    are left untouched (defends against any re-entry, though draft -> scheduled
    is a one-way transition). Children are added to the session; the router's
    flush + refresh of the root persists them.

    Raises ConflictError (series_slot_taken, BE-424): a session of the series
    falls on another living practice of the master with the same title. The
    whole publication is refused -- a series that skipped the session would
    be shorter than the one the master asked for, without a word.

    Returns the number of children created.
    """
    spec = (root.data or {}).get("recurrence")
    if not spec:
        return 0

    # Idempotency guard: never double-generate for the same root.
    existing = (
        await session.execute(
            select(func.count(Practice.id)).where(
                Practice.parent_practice_id == root.id,
            )
        )
    ).scalar_one()
    if existing > 0:
        logger.info(
            "series_generation_skipped_existing",
            root_practice_id=str(root.id),
            existing_children=existing,
        )
        return 0

    # The cap of THIS birth (BE-360): an explicit count above it is refused,
    # as at creation; never / until_date are cut to it.
    from app.modules.practices.service import check_practice_bounds

    instance = await read_instance_settings(session)
    check_practice_bounds(
        instance,
        duration_minutes=None,
        max_participants=None,
        recurrence_count=(
            spec.get("count") if spec.get("end") == "after_count" else None
        ),
    )
    cap = instance.practice_series_max_occurrences
    starts = _series_occurrence_starts(root, spec, cap)

    # W-1: an until_date earlier than the first recurring occurrence produces no
    # children, which would silently publish a "series" of just the root. Reject
    # it so the master gets clear feedback rather than a degenerate series. Only
    # until_date can be degenerate this way: never always fills to the cap, and
    # after_count with count=1 is an explicit single-occurrence choice.
    if not starts and spec.get("end") == "until_date":
        raise BadRequestError(
            "recurrence until_date is too early -- it yields no sessions "
            "after the first occurrence; choose a later date"
        )

    # E21 (PROMPT №520, closing the series hole): children are created
    # already SCHEDULED (_build_child_occurrence sets status=SCHEDULED at
    # construction) and never pass through update_practice()'s
    # draft->scheduled branch, which is where meeting creation is wired for
    # a non-series practice -- so without this, no recurring practice ever
    # gets a meeting. PROMPT №527: child.id (app-side uuid4) is only
    # populated at flush time, not at `Practice(...)` construction, so each
    # child is flushed before its meeting row is built (that row's FK needs a
    # real id).
    #
    # PROMPT №559 (OWNER-3), BE-422: a child waits for its meeting as the root
    # does (practices/service.py _after_publish); the worker makes them after
    # the commit. Up to 39 calls to a service inside this one transaction
    # once outlasted the frontend's patience: the master believed the publish
    # had failed and pressed the button again.
    #
    # SECURITY (C1): a 'groups' series restricts its audience to the
    # root's target custom groups, stored in PracticeAudienceGroup
    # (separate table, not copied by _build_child_occurrence). Load the
    # root's group ids ONCE; each child gets its own copy after flush so
    # the audience gate (assert_viewer_can_access_practice) resolves the
    # same restriction per occurrence. Without this, children of a
    # groups series would have NO group rows -> visible/bookable by
    # anyone.
    root_group_ids: list[UUID] = []
    if root.audience_kind == AudienceKind.GROUPS.value:
        root_group_ids = list(
            (
                await session.execute(
                    select(PracticeAudienceGroup.group_id).where(
                        PracticeAudienceGroup.practice_id == root.id,
                    )
                )
            ).scalars().all()
        )

    children: list[Practice] = []
    for start_utc in starts:
        child = _build_child_occurrence(root, start_utc)
        session.add(child)
        try:
            await session.flush()
        except IntegrityError as exc:
            if is_slot_taken(exc):
                raise ConflictError(
                    "The master already has a practice with this title at "
                    f"{start_utc.isoformat()}, where the series has a session",
                    code="series_slot_taken",
                ) from None
            raise
        children.append(child)
        for group_id in root_group_ids:
            session.add(
                PracticeAudienceGroup(
                    practice_id=child.id,
                    group_id=group_id,
                )
            )
        want_meeting(child, session)
        # BE-33: the master's own one-hour reminder, per OCCURRENCE. It is
        # scheduled here for the same reason the meeting row above is:
        # children are born SCHEDULED and never pass update_practice()'s
        # draft->scheduled branch, where the root's is wired. Hooking only
        # that branch would remind the master about the first session of a
        # course and about none of the rest.
        await schedule_master_practice_reminder(
            session,
            practice_id=str(child.id),
            master_user_id=str(child.master_id),
            practice_title=child.title,
            scheduled_at=start_utc,
            act=PUBLISHED_ACT,
            timezone=child.timezone,  # the master reads the practice's zone
        )

    logger.info(
        "series_occurrences_generated",
        root_practice_id=str(root.id),
        master_id=str(root.master_id),
        period=spec.get("period"),
        end=spec.get("end"),
        children_created=len(starts),
    )

    return len(starts)


# S-d: statuses whose audience is history, not policy. A child in one of
# these is never rewritten by a root edit.
_TERMINAL_CHILD_STATUSES = (
    PracticeStatus.COMPLETED.value,
    PracticeStatus.CANCELLED.value,
    PracticeStatus.DELETED.value,
)


async def propagate_audience_to_children(
    root: Practice,
    children: list[Practice],
    session: AsyncSession,
) -> int:
    """Push a series root's CURRENT audience (audience_kind + its target
    PracticeAudienceGroup rows) onto its non-terminal children.

    C1-propagation: _build_child_occurrence copies the audience at
    GENERATION time, but a root published as public and later switched to
    'groups' (or re-targeted) via update_practice would leave its already
    -generated children on the OLD audience -- public, bookable, leaking
    the restricted sessions. update_practice calls this after applying an
    audience change to a ROOT so the children track the root.

    children are rows the CALLER already holds: update_practice takes the
    root and its non-terminal children in one statement ORDER BY id
    (practices/service.py::_lock_practice_and_children, PRACTICE ROW
    ORDER), and this function writes exactly those -- it reads no set of
    its own, so the rows it writes are the rows that were locked, and a
    child cancelled while the lock waited for it is not among them.
    Returns the number of children updated. Idempotent: re-running with
    the same audience is a no-op in effect (same rows rewritten).
    """
    # S-d: NON-TERMINAL children only. A completed session already happened
    # in front of whoever was allowed in at the time, and a cancelled or
    # deleted one is not going to happen at all -- rewriting their audience
    # edits history to match a decision taken afterwards. Only sessions that
    # can still be attended (draft / scheduled / live) track the root.
    #
    # The filter lives in the caller's lock statement (_TERMINAL_CHILD_
    # STATUSES, re-checked by FOR UPDATE on every row it waited for), and
    # BOTH writes below act on the one list it produced. Applied to only
    # one of them, a terminal child would end up with the old audience_kind
    # and the new group rows (or the reverse) -- a state worse than either,
    # and one no read path expects.
    child_ids = [child.id for child in children]
    if not child_ids:
        return 0

    # 1. audience_kind column on every non-terminal child.
    await session.execute(
        update(Practice)
        .where(Practice.id.in_(child_ids))
        .values(audience_kind=root.audience_kind)
    )

    # 2. Replace each child's target-group rows with a copy of the root's
    #    (delete-then-insert -- the same shape _set_practice_audience_groups
    #    uses for a single practice, applied per child).
    await session.execute(
        delete(PracticeAudienceGroup).where(
            PracticeAudienceGroup.practice_id.in_(child_ids),
        )
    )
    if root.audience_kind == AudienceKind.GROUPS.value:
        root_group_ids = list(
            (
                await session.execute(
                    select(PracticeAudienceGroup.group_id).where(
                        PracticeAudienceGroup.practice_id == root.id,
                    )
                )
            ).scalars().all()
        )
        for child_id in child_ids:
            for group_id in root_group_ids:
                session.add(
                    PracticeAudienceGroup(
                        practice_id=child_id,
                        group_id=group_id,
                    )
                )

    logger.info(
        "series_audience_propagated",
        root_practice_id=str(root.id),
        children=len(child_ids),
        audience_kind=root.audience_kind,
    )
    return len(child_ids)
