# =============================================================================
# VELO Backend -- Practice Listing Service (W26 split from service.py)
# =============================================================================
#
# Master-facing list (list_master_practices) and public feed
# (list_public_practices), plus the time_of_day facet helpers. The only area
# consumed by TWO routers: masters/router.py (list_master_practices) and
# practices/router.py (list_public_practices).
# =============================================================================

from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from sqlalchemy import and_, extract, false, func, or_, select
from sqlalchemy.dialects.postgresql import array
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.instance_settings import InstanceSettings, read_instance_settings
from app.modules.masters.models import MasterProfile
from app.modules.practices.audience_service import viewer_audience_clause
from app.modules.practices.enrichment_service import (
    attendance_counts_for_practices,
    attendance_counts_kwargs,
    series_meta_for_practices,
    series_meta_kwargs,
)
from app.modules.practices.models import Practice, PracticeStatus, PracticeType
from app.modules.practices.schemas import PaginatedPracticesResponse
from app.modules.practices.service import (
    master_full_name,
    practice_to_response,
    user_flags_for_practices,
)
from app.modules.topics.service import shown_topic_ids
from app.modules.users.models import User

# Statuses shown in public feed (4.3).
_FEED_STATUSES = {
    PracticeStatus.SCHEDULED.value,
    PracticeStatus.LIVE.value,
}


# T22-3/T22-5 (PROMPT №561): the two master-list tabs ask fundamentally
# different questions ("what's next" vs "what happened"), each wanting the
# OPPOSITE ordering -- one shared futures-first cursor can never answer both
# without one tab drowning in the other's rows. "upcoming" = draft/scheduled/
# live, nearest first; "past" = completed only, most-recent first. Cancelled
# practices are excluded from BOTH (they didn't happen -- matches the prior
# client-side behavior, now enforced server-side).
_UPCOMING_STATUSES = (
    PracticeStatus.DRAFT.value,
    PracticeStatus.SCHEDULED.value,
    PracticeStatus.LIVE.value,
)


async def list_master_practices(
    user: User,
    session: AsyncSession,
    limit: int = 20,
    offset: int = 0,
    status: str | None = None,
    bucket: Literal["upcoming", "past"] | None = None,
) -> PaginatedPracticesResponse:
    """List practices owned by the current master.

    R-04 fix: returns PaginatedPracticesResponse (with total count),
    consistent with list_public_practices().

    Excludes deleted practices. Master sees their own drafts.

    E3a: optional exact-status filter (draft/scheduled/live/completed/
    cancelled), mirroring list_public_practices' explicit `status` param.
    None (default) keeps the prior behavior -- every non-deleted status,
    futures-first.

    bucket (T22-3/T22-5, PROMPT №561): the tab-shaped alternative to `status`.
    "upcoming" filters to draft/scheduled/live and orders NEAREST FIRST
    (ascending); "past" filters to completed and orders MOST RECENT FIRST
    (descending). When given, `bucket` OWNS both the filter and the
    ordering and `status` is ignored -- the two params serve different
    callers (bucket: the two-tab master list; status: exact-match tooling)
    and are not meant to compose.
    """
    base_filter = (
        Practice.master_id == user.id,
        Practice.status != PracticeStatus.DELETED.value,
    )
    if bucket == "upcoming":
        base_filter = (*base_filter, Practice.status.in_(_UPCOMING_STATUSES))
        order_clause = Practice.scheduled_at.asc()
    elif bucket == "past":
        base_filter = (*base_filter, Practice.status == PracticeStatus.COMPLETED.value)
        order_clause = Practice.scheduled_at.desc()
    else:
        if status is not None:
            base_filter = (*base_filter, Practice.status == status)
        order_clause = Practice.scheduled_at.desc()

    # -- Total count --
    count_query = select(func.count(Practice.id)).where(*base_filter)
    total_result = await session.execute(count_query)
    total = total_result.scalar_one()

    # -- Paginated items with master name --
    stmt = (
        select(Practice, User.first_name, User.last_name)
        .join(User, Practice.master_id == User.id)
        .where(*base_filter)
        .order_by(order_clause)
        .limit(limit)
        .offset(offset)
    )
    result = await session.execute(stmt)
    rows = result.all()

    # E3 batch 2: series card meta for the practices on this page (2 queries).
    page_practices = [p for p, _first, _last in rows]
    series_meta = await series_meta_for_practices(page_practices, session)
    # E12 + aggregate: attendance counts for the same page (2 queries). This is
    # the master's own list (get_current_master), so the counts are shown
    # unconditionally here -- the owner-only gate lives on the shared public
    # detail endpoint (get_practice_detail) instead.
    attendance = await attendance_counts_for_practices(page_practices, session)
    from app.modules.zoom.service import get_zoom_meeting_statuses, link_accesses
    # A4 V2 (PROMPT №572): batched Zoom meeting status for this page --
    # MasterDashboardView's "nearest practices" and MasterPracticesView both
    # read practicesUpcoming (this endpoint), and their Zoom button needs to
    # tell "готовится" apart from "не удалось создать встречу".
    zoom_meeting_statuses = await get_zoom_meeting_statuses(
        [p.id for p in page_practices], session,
    )
    # BE-400: the platform of each practice's meeting, one query a table.
    from app.modules.practices.meeting_platform import (
        meeting_fallbacks,
        meeting_platforms,
    )
    platforms = await meeting_platforms([p.id for p in page_practices], session)
    fallbacks = await meeting_fallbacks([p.id for p in page_practices], session)
    accesses = await link_accesses(page_practices, session)

    return PaginatedPracticesResponse(
        items=[
            practice_to_response(
                p,
                master_full_name(first, last),
                # Z-6: the master's OWN list (get_current_master) -- every row
                # is owned by the requester, so the owner-only fields are
                # exposed here by the same rule get_practice_detail applies.
                zoom_public_link_visible=True,
                link_access=accesses[p.id],
                zoom_meeting_status=zoom_meeting_statuses.get(p.id),
                meeting_platform=platforms.get(p.id),
                meeting_fallback=p.id in fallbacks,
                **series_meta_kwargs(series_meta.get(p.id)),
                **attendance_counts_kwargs(attendance.get(p.id)),
            )
            for p, first, last in rows
        ],
        total=total,
        limit=limit,
        offset=offset,
    )


SchoolPracticeStatus = Literal[
    "draft", "scheduled", "live", "completed", "cancelled",
]


async def list_school_practices_for_curator(
    session: AsyncSession,
    user: User,
    school_id: UUID,
    *,
    status: str | None = None,
    limit: int = 20,
    offset: int = 0,
) -> PaginatedPracticesResponse:
    """Every practice of a school, for its curator to manage (BE-63).

    NOT the school page (list_school_practices_endpoint): that one is the
    public feed narrowed to the school, for members, upcoming and published
    only, by the school's PRESENT masters. This is the curator's working
    list (owner ruling Q6): every non-deleted practice that BELONGS to the
    school (Practice.school_id), drafts included, whether or not its
    master is still in the school -- a draft of a master who left is still
    the curator's to fix or throw away. Ordered by scheduled_at ascending,
    id as the tie-break so a page boundary is stable.

    The school must be the caller's (404 otherwise, the same answer as for
    a school that does not exist). The owner-only Zoom fields stay the
    masters' (as on every curator-facing response): no host link, no
    public link -- unless the curator is the practice's own master.
    """
    from app.modules.schools.service import _get_school_or_404

    await _get_school_or_404(user.id, school_id, session)
    base_filter = (
        Practice.school_id == school_id,
        Practice.status != PracticeStatus.DELETED.value,
    )
    if status is not None:
        base_filter = (*base_filter, Practice.status == status)
    total = (
        await session.execute(select(func.count(Practice.id)).where(*base_filter))
    ).scalar_one()
    rows = (
        await session.execute(
            select(Practice, User.first_name, User.last_name)
            .join(User, Practice.master_id == User.id)
            .where(*base_filter)
            .order_by(Practice.scheduled_at.asc(), Practice.id.asc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    page_practices = [p for p, _first, _last in rows]
    series_meta = await series_meta_for_practices(page_practices, session)
    from app.modules.zoom.service import get_zoom_meeting_statuses, link_accesses
    zoom_meeting_statuses = await get_zoom_meeting_statuses(
        [p.id for p in page_practices], session,
    )
    # BE-400: the platform of each practice's meeting, one query a table.
    from app.modules.practices.meeting_platform import (
        meeting_fallbacks,
        meeting_platforms,
    )
    platforms = await meeting_platforms([p.id for p in page_practices], session)
    fallbacks = await meeting_fallbacks([p.id for p in page_practices], session)
    accesses = await link_accesses(page_practices, session)
    return PaginatedPracticesResponse(
        items=[
            practice_to_response(
                p,
                master_full_name(first, last),
                zoom_public_link_visible=p.master_id == user.id,
                link_access=accesses[p.id],
                zoom_meeting_status=zoom_meeting_statuses.get(p.id),
                meeting_platform=platforms.get(p.id),
                meeting_fallback=p.id in fallbacks,
                **series_meta_kwargs(series_meta.get(p.id)),
            )
            for p, first, last in rows
        ],
        total=total,
        limit=limit,
        offset=offset,
    )


def _local_hour(column_tz, column_ts):
    """Local hour (0-23) of a timestamp in a given timezone.

    `column_tz` may be a column (e.g. Practice.timezone) or a bound string
    (e.g. the viewer's timezone) -- func.timezone accepts both, and a string
    is emitted as a bound parameter, not an identifier.

    Postgres: EXTRACT(HOUR FROM (ts AT TIME ZONE tz_name)). Expressed via
    func.timezone(tz, ts) + extract() so it stays within the ORM (no raw
    SQL). func.timezone(text, timestamptz) returns the local wall-clock
    timestamp for that zone, from which we pull the hour.
    """
    return extract("hour", func.timezone(column_tz, column_ts))


def _time_of_day_filter(
    time_of_day: str, viewer_tz: str, instance: InstanceSettings,
):
    """Build a half-open local-hour range condition for a time_of_day bucket.

    F5: the local hour is computed in the VIEWER'S timezone (passed in), not
    the practice's own timezone. The profile decides in which timezone the
    viewer sees practice times, so the "morning/day/evening" facet must bucket
    by the same wall-clock the card shows -- otherwise the filter and the
    displayed time disagree.

    Buckets (boundaries: the instance's settings of this request, BE-360):
      night   [night_start,   morning_start)
      morning [morning_start, day_start)
      day     [day_start,     evening_start)
      evening [evening_start, 24)
    """
    night = instance.practice_time_night_start_hour
    morning = instance.practice_time_morning_start_hour
    day = instance.practice_time_day_start_hour
    evening = instance.practice_time_evening_start_hour

    ranges = {
        "night": (night, morning),
        "morning": (morning, day),
        "day": (day, evening),
        "evening": (evening, 24),
    }
    low, high = ranges[time_of_day]
    local_hour = _local_hour(viewer_tz, Practice.scheduled_at)
    return and_(local_hour >= low, local_hour < high)


async def list_public_practices(
    session: AsyncSession,
    *,
    user: User,
    limit: int = 20,
    offset: int = 0,
    master_id: UUID | None = None,
    master_ids: list[UUID] | None = None,
    school_id: UUID | None = None,
    practice_type: list[str] | None = None,
    direction: list[str] | None = None,
    difficulty: list[str] | None = None,
    style: list[str] | None = None,
    language: list[str] | None = None,
    duration_bucket: Literal["short", "long"] | None = None,
    time_of_day: Literal[
        "night", "morning", "day", "evening",
    ] | None = None,
    topic: list[UUID] | None = None,
    gender: Literal["female", "male"] | None = None,
    status: str | None = None,
    date_from: datetime | None = None,
    date_to: datetime | None = None,
    sort_by: Literal[
        "scheduled_at", "price_cents",
    ] = "scheduled_at",
    sort_order: Literal["asc", "desc"] = "asc",
    include_one_on_one: bool = True,
) -> PaginatedPracticesResponse:
    """List practices visible in the public feed (Calendar feed).

    Default feed shows only UPCOMING bookable practices: status in
    scheduled/live AND scheduled_at strictly in the future. Practices that
    already started (including live) or are past are excluded -- they can no
    longer be booked. Passing an explicit `status` bypasses the time gate and
    matches that status exactly (no future-only restriction). Supports
    filtering by master, type, date range, and the Calendar facets
    (direction / difficulty / style / duration_bucket / time_of_day /
    language / topic / gender).

    master_id filters to ONE master; master_ids to a SET of them (internal
    parameter, not exposed by the public route). An empty master_ids list
    means "nobody", not "everybody" -- it yields an empty page. Passing both
    ANDs them. school_id (internal too, BE-74) keeps only the
    practices that BELONG TO that school; ANDed with the rest like any
    other filter.

    Multi-value semantics (Calendar "Выбрать практики"):
      - Within one facet, values are OR-ed (.in_()).
      - Across facets, conditions are AND-ed (separate filter entries).

    topic (BE-314) and gender (BE-395) ask about the practice's MASTER, by
    his profile: topic -- he holds at least one of the named topics that is
    SHOWN (a hidden or unknown id finds nothing); gender -- his stored
    gender, and only where the instance shows genders (ruling 78: the facet
    tells no more than the public profile does -- off, it finds nobody). A
    master with no topics or no gender is in neither. Both AND with the rest.

    Per-user flags (is_booked / is_paid) are computed for `user` over the
    practices on the returned page via a single bookings query.
    """
    # FIX 5.3: Build filter list once, apply to both queries (DRY).
    filters: list = []

    # Audience + block (Master GROUPS P5, PROMPT №594): applies regardless of
    # the branch below (explicit status or the default time-gated feed) --
    # a blocked/out-of-audience viewer must not see the practice either way.
    # The owner always sees their OWN practice here too (same posture as
    # assert_practice_readable's draft/deleted owner-bypass) -- audience targeting is
    # a viewer-facing gate, not something that hides a practice from its
    # own creator.
    filters.append(
        or_(Practice.master_id == user.id, viewer_audience_clause(user.id))
    )
    # BE-368: include_one_on_one=False (internal, the MCP search): a
    # «Личная» is never shown to an agent, its own person's included --
    # the agent books nothing of it (mcp/server.py).
    if not include_one_on_one:
        filters.append(Practice.practice_type != PracticeType.ONE_ON_ONE.value)

    if status is not None:
        # Explicit status request (e.g. internal/master tooling): exact match,
        # no time gate -- the caller asked for a specific status on purpose.
        filters.append(Practice.status == status)
    else:
        # Default public feed: only practices a user can still BOOK.
        # "Bookable" = not yet started (scheduled_at strictly in the future).
        # This drops both past practices and ones that already started (incl.
        # live) -- you cannot sign up once a practice has begun. Bookings the
        # user already holds are surfaced elsewhere (dashboard / my bookings)
        # with a different, end-of-practice cutoff, so this gate does not hide
        # a practice the user is already attending.
        filters.append(Practice.status.in_(_FEED_STATUSES))
        filters.append(Practice.scheduled_at > datetime.now(UTC))

    if master_id is not None:
        filters.append(Practice.master_id == master_id)

    # master_ids (Curator GROUPS GT-2): the SET form of the filter above,
    # for callers that show one feed across several masters -- a
    # school's page is the first. NOT exposed by the public route: it is an
    # internal parameter, so no client can hand-pick an arbitrary master set.
    #
    # `is not None`, NOT truthiness. An EMPTY list is a real answer -- "this
    # school has no visible masters" -- and must yield an empty page. Written
    # as `if master_ids:` it would fall through and serve the entire
    # platform feed instead, which is the whole point of the distinction.
    # SQLAlchemy renders .in_([]) as a false predicate, so the empty case
    # needs no branch of its own.
    #
    # Both together AND, like any other pair of filters: master_id narrows
    # master_ids rather than replacing it. No caller does that today; the
    # behaviour is stated so nobody has to guess later.
    if master_ids is not None:
        filters.append(Practice.master_id.in_(master_ids))

    # school_id (BE-74): the school's page shows the practices that
    # belong to the school, not every practice of its masters -- a public
    # practice a master of the school made in the general section is not
    # the school's, and neither is one of another school. The caller also
    # passes master_ids, and the two answer different questions: this one
    # "is it the school's", that one "is its master still in the school".
    # Not exposed by the public route, for master_ids' reason.
    if school_id is not None:
        filters.append(Practice.school_id == school_id)

    # practice_type: multi-select (OR within facet).
    if practice_type:
        filters.append(Practice.practice_type.in_(practice_type))

    # -- Calendar taxonomy facets (JSONB data.taxonomy, schema-on-read) --
    # direction / difficulty / style: multi-select (OR within facet).
    # B-4 (2026-05-29): style switched to list[str] + .in_() — was a single
    # exact match. Frontend sends one or more selected style chips.
    if direction:
        filters.append(
            Practice.data["taxonomy"]["direction"].as_string().in_(direction)
        )
    if difficulty:
        filters.append(
            Practice.data["taxonomy"]["difficulty"].as_string().in_(difficulty)
        )
    if style:
        filters.append(
            Practice.data["taxonomy"]["style"].as_string().in_(style)
        )

    # language (BE-389): the practices of the psychologists who list at
    # least one of these in data.profile.languages (JSONB ?|), compared as
    # stored -- one dictionary of the frontend writes them. The question is
    # about the master, so it is a condition on Practice.master_id, not a
    # join: a psychologist with two of the languages still gives each of his
    # practices once, and the count below stays the page's. Not master_ids:
    # that one is set by callers (a school's page) and means "these masters";
    # mixing the two would make an empty answer of one look like the other.
    # A psychologist with no `profile`, no `languages` key, null or [] never
    # matches -- ?| gives NULL or false for them. (Every practice's master
    # has a MasterProfile: practices.master_id references it.)
    if language:
        filters.append(
            Practice.master_id.in_(
                select(MasterProfile.user_id).where(
                    MasterProfile.data["profile"]["languages"].has_any(
                        array(language)
                    )
                )
            )
        )

    # The catalog's bounds of THIS request (the instance's settings, BE-360),
    # and whether genders are shown (BE-395).
    instance = (
        await read_instance_settings(session)
        if (
            duration_bucket is not None
            or time_of_day is not None
            or gender is not None
        )
        else None
    )

    # topic (BE-314): masters holding any of the named SHOWN topics. The
    # shown ids are read first, so a hidden or unknown one cannot match a
    # master who still holds it; none shown -> nobody.
    if topic:
        shown = await shown_topic_ids(session, topic)
        filters.append(
            Practice.master_id.in_(
                select(MasterProfile.user_id).where(
                    MasterProfile.data["profile"]["topic_ids"].has_any(
                        array([str(topic_id) for topic_id in shown])
                    )
                )
            )
            if shown
            else false()
        )

    # gender (BE-395): masters of that gender, where genders are shown.
    if gender is not None:
        filters.append(
            Practice.master_id.in_(
                select(MasterProfile.user_id).where(
                    MasterProfile.data["profile"]["gender"].astext == gender
                )
            )
            if instance.master_gender_enabled
            else false()
        )

    # duration_bucket: short = < N minutes, long = >= N minutes.
    if duration_bucket is not None:
        threshold = instance.practice_duration_long_min_minutes
        if duration_bucket == "short":
            filters.append(Practice.duration_minutes < threshold)
        else:  # "long"
            filters.append(Practice.duration_minutes >= threshold)

    # time_of_day: local-hour bucket in the VIEWER'S timezone (F5). The
    # profile decides the display timezone, so the facet buckets by the same
    # wall-clock the card shows. `or "UTC"` guards an empty profile value with
    # the same neutral default the frontend format helpers use (never the
    # practice's own timezone, which would reintroduce the mismatch).
    if time_of_day is not None:
        filters.append(
            _time_of_day_filter(time_of_day, user.timezone or "UTC", instance),
        )

    if date_from is not None:
        filters.append(Practice.scheduled_at >= date_from)

    if date_to is not None:
        filters.append(Practice.scheduled_at <= date_to)

    # -- Sort --
    sort_column = (
        Practice.price_cents
        if sort_by == "price_cents"
        else Practice.scheduled_at
    )
    if sort_order == "desc":
        sort_column = sort_column.desc()
    else:
        sort_column = sort_column.asc()

    # -- Total count --
    count_query = select(func.count(Practice.id)).where(*filters)
    total_result = await session.execute(count_query)
    total = total_result.scalar_one()

    # -- Paginated items with master name --
    query = (
        select(Practice, User.first_name, User.last_name)
        .join(User, Practice.master_id == User.id)
        .where(*filters)
        .order_by(sort_column)
        .limit(limit)
        .offset(offset)
    )
    result = await session.execute(query)
    rows = result.all()

    # -- Per-user flags for the practices on this page (single query) --
    practice_ids = [p.id for p, _first, _last in rows]
    flags = await user_flags_for_practices(user.id, practice_ids, session)
    # BE-400: the platform of each practice's meeting, one query a table.
    from app.modules.practices.meeting_platform import (
        meeting_fallbacks,
        meeting_platforms,
    )
    platforms = await meeting_platforms(practice_ids, session)
    fallbacks = await meeting_fallbacks(practice_ids, session)

    return PaginatedPracticesResponse(
        items=[
            practice_to_response(
                p,
                master_full_name(first, last),
                is_booked=flags.get(p.id, (False, False))[0],
                is_paid=flags.get(p.id, (False, False))[1],
                meeting_platform=platforms.get(p.id),
                meeting_fallback=p.id in fallbacks,
            )
            for p, first, last in rows
        ],
        total=total,
        limit=limit,
        offset=offset,
    )
