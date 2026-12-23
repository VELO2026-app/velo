# =============================================================================
# VELO Backend -- Practice Router (Phase 4.2 + 4.3/4.4, updated Phase 6.5,
#                                  updated Frontend F3 prep)
# =============================================================================
#
# ENDPOINTS:
#   GET    /api/v1/practices                     -- public feed (4.3)
#   POST   /api/v1/practices                     -- create (master only)
#   POST   /api/v1/practices/{id}/zoom/retry      -- retry a failed Zoom meeting
#                                                    (A4 V2, 572)
#   GET    /api/v1/practices/{id}/entry           -- how THIS user enters, on
#                                                    which platform (T-35, BE-400)
#   POST   /api/v1/practices/{id}/zoom/sdk-join   -- Meeting SDK join parameters
#                                                    (Standalone F4)
#   POST   /api/v1/practices/{id}/meet/entry      -- an entry of meet (BE-400)
#   POST   /api/v1/practices/{id}/meeting/move-to-zoom -- the psychologist moves
#                                                    his session to Zoom (BE-407)
#   GET    /api/v1/practices/{id}                 -- get by id (any auth user)
#   PATCH  /api/v1/practices/{id}                 -- update (master or school curator)
#   DELETE /api/v1/practices/{id}                 -- soft delete draft (master|curator)
#   POST   /api/v1/practices/{id}/cancel          -- cancel + refund all (6.5)
#
# MASTER_NAME (Frontend F3 prep):
#   - list/get endpoints: service returns master_name via JOIN.
#   - create/update/delete/cancel: the caller's first_name when the caller
#     is the practice's master, else the master's (a school curator may call
#     all four -- BE-21, BE-102, BE-63).
#
# AUTH:
#   GET list uses get_current_user (any authenticated user).
#   POST/PATCH/DELETE/CANCEL use get_current_master (verified master).
#   GET by id uses get_current_user (any authenticated user).
#   GET /{id}/entry, POST /{id}/zoom/sdk-join and POST /{id}/meet/entry use
#     get_current_user: they are the AUTHENTICATED half of the T-35 wrapper,
#     and knowing who is asking is the entire reason they can answer with a
#     personal entry at all.
#
# PUBLIC ROUTER (T-35): this file also declares `public_router`, mounted at
#   the ROOT (no /api/v1 prefix) -- see its own block at the bottom.
#
# SESSION:
#   Read endpoints use get_db_reader.
#   Mutating endpoints use get_db_session (write).
#
# ROUTE ORDER (PROMPT №557): every LITERAL-segment route in this router must
#   be declared before any PARAMETERISED route it shares a path prefix with,
#   even when the two don't actually collide -- a reader should never have
#   to reason about Starlette's per-segment match order to know a literal
#   path is reachable. Since Standalone F4 removed GET "/zoom/start" no
#   literal multi-segment route is left: GET ""/POST "" (0 segments) vs
#   GET/PATCH/DELETE "/{practice_id}" (1 segment) differ in segment count,
#   and every "/{practice_id}/..." route (cancel, zoom/retry, entry,
#   zoom/sdk-join, meet/entry, meeting/move-to-zoom) starts with the same
#   parameter, so their literal tails
#   alone tell them apart.
# =============================================================================

import html
from datetime import datetime
from typing import TYPE_CHECKING, Annotated, Literal
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import structlog
from fastapi import APIRouter, Depends, Form, Query, Response, status
from fastapi.responses import HTMLResponse, RedirectResponse
from pydantic import AfterValidator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.app_links import (
    LABEL_TELEGRAM,
    PRACTICE_ZOOM,
    invitation_page,
    start_param,
    telegram_url,
)
from app.core.config import settings
from app.core.database import get_db_reader, get_db_session, get_session_factory
from app.core.exceptions import BadRequestError, NotFoundError
from app.core.middleware import client_ip
from app.core.options import option_dependency
from app.core.public_page import not_a_link_page, public_page
from app.modules.auth.dependencies import (
    get_current_master,
    get_current_user,
)
from app.modules.masters.models import MasterProfile
from app.modules.masters.schemas import ShortStr
from app.modules.masters.service import find_master_display_name
from app.modules.practices import one_on_one_service
from app.modules.practices.audience_service import (
    school_audience_is_dark,
)
from app.modules.practices.cancel_service import cancel_practice
from app.modules.practices.listing_service import list_public_practices
from app.modules.practices.models import Practice, PracticeType
from app.modules.practices.schemas import (
    AudiencePreviewRequest,
    AudiencePreviewResponse,
    MasterCancelPracticeRequest,
    CreatePracticeRequest,
    EntryResolveResponse,
    GuestMeetEntryRequest,
    GuestMeetEntryResponse,
    MeetEntryResponse,
    PaginatedPracticesResponse,
    PracticeResponse,
    UpdatePracticeRequest,
    ZoomSdkJoinResponse,
)
from app.modules.practices.service import (
    addressee_name_of,
    create_practice,
    created_practice_response,
    delete_practice,
    get_practice_detail,
    group_names_for_practice,
    practice_to_response,
    preview_audience_change,
    school_name_for_practice,
    update_practice,
)
from app.modules.users.models import User
from app.modules.zoom.models import ZoomGuestName, ZoomMeeting, ZoomMeetingStatus

if TYPE_CHECKING:
    # Annotation only: the zoom service is imported lazily in this router.
    from app.modules.zoom.service import GuestEntry

logger = structlog.get_logger()

router = APIRouter(
    prefix="/api/v1/practices", tags=["practices"],
)

# BE-410: the JSON a guest's screen of the frontend asks, anonymous. Apart
# from `router` (whose every route knows who is asking) and from
# `public_router` (HTML at the root, the /z/ pages).
guest_router = APIRouter(
    prefix="/api/v1/guest/practices", tags=["guest"],
)


# ------------------------------------------------------------------
# Query-parameter validators (NO-LITERALS policy)
# ------------------------------------------------------------------
# The list-feed endpoint historically hardcoded Literal[...] inline for
# practice_type / direction / difficulty. That duplicated the source of
# truth and went out of sync the moment those lists were extended (422 on
# new values). practice_type / difficulty have no catalog table (out of
# T2's scope) and stay membership-validated below against
# settings.practice_allowed_* -- unchanged.
#
# direction / style are NOT membership-validated here (T2 stage 1 follow-up,
# 2026-07-15). This is a sync AfterValidator on a query param -- it cannot
# query the async DB catalog, the exact wall that moved CREATE/UPDATE
# validation into practices/service.py (_validate_taxonomy()). Teaching this
# validator the same trick (query the catalog on a config miss) would add a
# DB round-trip to every feed request that filters by direction/style, for
# no behavioral gain: a filter is a query, not a security boundary. Passing
# a direction/style that matches no stored practice is not an error -- it is
# correctly an EMPTY result, because list_public_practices() filters with a
# plain `.in_()` against Practice.data["taxonomy"] (JSONB) that naturally
# returns zero rows for a value nothing has. Dropping the check here also
# removes a class of bug permanently: it can never again drift out of sync
# with the create/update union (there is nothing left to keep in sync).
# duration_bucket / time_of_day / status_filter / sort_by / sort_order
# stay as inline Literal -- those are closed, by-design vocabularies that
# are not config-driven.


# language (BE-389): the psychologist's languages, the same shape a psychologist
# stores them in (masters/schemas.py: each a ShortStr, at most ten) -- a value
# outside it is a 422, not a query. No membership check: the dictionary lives
# in the frontend (utils/languages.ts), the backend has none, the way
# direction / style have none (above). A value nobody has is an empty page.
LANGUAGES_MAX = 10


def _validate_practice_types(v: list[str] | None) -> list[str] | None:
    if not v:
        return v
    allowed = settings.practice_allowed_types
    bad = [x for x in v if x not in allowed]
    if bad:
        raise ValueError(
            f"practice_type must be one of {allowed}, got {bad}"
        )
    return v


def _validate_difficulties(v: list[str] | None) -> list[str] | None:
    if not v:
        return v
    allowed = settings.practice_allowed_difficulties
    bad = [x for x in v if x not in allowed]
    if bad:
        raise ValueError(
            f"difficulty must be one of {allowed}, got {bad}"
        )
    return v


# ------------------------------------------------------------------
# GET /api/v1/practices -- public feed (Phase 4.3)
# ------------------------------------------------------------------
@router.get("", response_model=PaginatedPracticesResponse)
async def list_practices_endpoint(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    master_id: UUID | None = Query(default=None),
    practice_type: Annotated[
        list[str] | None, AfterValidator(_validate_practice_types),
    ] = Query(default=None),
    # direction / style: no membership AfterValidator (T2 follow-up,
    # 2026-07-15) -- see the comment block above. Type/shape only.
    direction: list[str] | None = Query(default=None),
    difficulty: Annotated[
        list[str] | None, AfterValidator(_validate_difficulties),
    ] = Query(default=None),
    style: list[str] | None = Query(default=None),
    # BE-389: the psychologist's languages, OR within the facet (above).
    language: Annotated[
        list[ShortStr] | None, Query(max_length=LANGUAGES_MAX),
    ] = None,
    duration_bucket: Literal["short", "long"] | None = Query(default=None),
    time_of_day: Literal[
        "night", "morning", "day", "evening",
    ] | None = Query(default=None),
    # BE-314 / BE-395: by the master's topics (any of them) and gender.
    topic: list[UUID] | None = Query(default=None, max_length=20),
    gender: Literal["female", "male"] | None = Query(default=None),
    status_filter: Literal[
        "scheduled", "live",
    ] | None = Query(default=None, alias="status"),
    date_from: datetime | None = Query(default=None),
    date_to: datetime | None = Query(default=None),
    sort_by: Literal[
        "scheduled_at", "price_cents",
    ] = Query(default="scheduled_at"),
    sort_order: Literal["asc", "desc"] = Query(
        default="asc",
    ),
) -> PaginatedPracticesResponse:
    """List practices in the public feed.

    Default feed shows only upcoming bookable practices (scheduled/live with
    scheduled_at in the future); started and past practices are excluded.
    Passing an explicit ?status= bypasses the future-only gate.
    Supports Calendar filters (direction / difficulty / style /
    duration_bucket / time_of_day / language / topic / gender),
    multi-select type/direction/difficulty/language/topic,
    sorting, and pagination. Per-user is_booked/is_paid flags are included.
    """
    return await list_public_practices(
        session,
        user=user,
        limit=limit,
        offset=offset,
        master_id=master_id,
        practice_type=practice_type,
        direction=direction,
        difficulty=difficulty,
        style=style,
        language=language,
        duration_bucket=duration_bucket,
        time_of_day=time_of_day,
        topic=topic,
        gender=gender,
        status=status_filter,
        date_from=date_from,
        date_to=date_to,
        sort_by=sort_by,
        sort_order=sort_order,
    )


# ------------------------------------------------------------------
# POST /api/v1/practices -- create (Phase 4.2)
# ------------------------------------------------------------------
@router.post(
    "",
    response_model=PracticeResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_practice_endpoint(
    body: CreatePracticeRequest,
    master_tuple: tuple[User, MasterProfile] = Depends(
        get_current_master,
    ),
    session: AsyncSession = Depends(get_db_session),
) -> PracticeResponse:
    """Create a new practice (verified master only).

    BE-102: a school curator may create it for a master of the school
    (body.master_id) -- see create_practice.
    """
    user, _profile = master_tuple
    # A4 V6 (PROMPT №572): deduplicated is True when create_practice returned
    # an EXISTING practice (the window-scoped dedup check, or the TOCTOU
    # race-lost path, A4 V7) instead of creating a new one -- see that
    # function's own docstring.
    practice, deduplicated = await create_practice(user, body, session)
    # The answer -- one body with the admin's create (BE-373): who sees the
    # Zoom link, whose name, created_practice_response says.
    return await created_practice_response(
        practice, user, deduplicated, session,
    )


# ------------------------------------------------------------------
# A4 V2 (PROMPT №572): master-triggered retry for a permanently-failed
# meeting creation. RECON (before this endpoint existed): the background
# retry poller (zoom/retry_poller.py) already re-attempts create_failed
# rows automatically, so re-enqueueing was cheap -- attempt_zoom_meeting_
# create (renamed from the poller's own private _attempt_create) is
# reused DIRECTLY here, called synchronously instead of waiting for the
# poller's next cycle (which can be zoom_retry_max_backoff_seconds -- up
# to 10 minutes -- away if the poller has backed off from idling). No new
# locking was needed: this endpoint takes the SAME row-level FOR UPDATE
# the poller's own claim query relies on, so the two can never double-
# process the same row (Postgres serializes them; the poller's SKIP
# LOCKED just skips a row this endpoint is mid-handling that cycle).
# ------------------------------------------------------------------
@router.post(
    "/{practice_id}/zoom/retry",
    response_model=PracticeResponse,
    # BE-182: with the option `zoom` off no meeting is made or asked for.
    dependencies=[option_dependency("zoom")],
)
async def retry_zoom_meeting_endpoint(
    practice_id: UUID,
    master_tuple: tuple[User, MasterProfile] = Depends(
        get_current_master,
    ),
    session: AsyncSession = Depends(get_db_session),
) -> PracticeResponse:
    """The "Повторить" button on a create_failed Zoom meeting.

    Ownership check is the SAME P-08 pattern (404, not 403) as
    update/delete/cancel_practice above.

    404 if there is no ZoomMeeting row at all for this practice (nothing to
    retry -- publish never ran, or this is pre-E21 data). 400
    zoom_meeting_not_failed if a row exists but is not currently
    create_failed: pending_creation is already queued for the poller
    (nothing for a manual retry to add), and active has nothing to retry.

    retry_count is still incremented by attempt_zoom_meeting_create (so
    last_sync_error keeps an honest attempt count), but this action is NOT
    gated by settings.zoom_meeting_create_max_retries -- that cap only
    stops the POLLER's own automatic re-claiming
    (_claim_retryable_ids), not this explicit, one-at-a-time action a
    master chose to take. A master can therefore retry again even after
    the poller has visibly given up.
    """
    user, _profile = master_tuple
    practice = (
        await session.execute(select(Practice).where(Practice.id == practice_id))
    ).scalar_one_or_none()
    if not practice or practice.master_id != user.id:
        raise NotFoundError("Practice not found")

    meeting = (
        await session.execute(
            select(ZoomMeeting)
            .where(ZoomMeeting.practice_id == practice_id)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if meeting is None:
        raise NotFoundError("No Zoom meeting for this practice")
    if meeting.status != ZoomMeetingStatus.CREATE_FAILED.value:
        raise BadRequestError(
            "Zoom meeting is not in a failed state",
            code="zoom_meeting_not_failed",
        )

    from app.modules.zoom.retry_poller import attempt_zoom_meeting_create

    await attempt_zoom_meeting_create(meeting, practice, session)
    await session.flush()
    await session.refresh(meeting)
    # BE-372: a practice born on Zoom and moved to meet by an admin keeps
    # its row of Zoom -- its platform is read from the rows, not assumed.
    from app.modules.practices.meeting_platform import (
        meeting_fallback,
        meeting_platform,
    )

    from app.modules.zoom.service import link_access
    return practice_to_response(
        practice, user.first_name,
        zoom_public_link_visible=True,
        link_access=await link_access(practice, session),
        zoom_meeting_status=meeting.status,
        meeting_platform=await meeting_platform(practice.id, session),
        meeting_fallback=await meeting_fallback(practice.id, session),
        # BE-404: whoever runs the practice sees who a «Личная» is for.
        addressee_name=await addressee_name_of(practice, session),
    )


# ------------------------------------------------------------------
# T-35: the authenticated half of the link wrapper.
#
# Keyed by practice_id, NOT by the public code, and that is deliberate:
# practice-live is opened both by the deep link (which carries a code) and by
# an ordinary tap from a dashboard (which does not). Keying this by the code
# would force that screen to ENCODE a uuid it already holds, just so this
# endpoint could immediately decode it back -- a third home for the codec, and
# the first one with no reason to exist.
#
# The LADDER lives in meet/entry.py's resolve_entry (Zoom's own beneath it,
# zoom/service.py resolve_zoom_entry), not here and not on the client. It
# used to live in frontend/src/utils/zoomLink.ts, where it was a rule each of
# four entry points had to remember -- and a rule cannot be enforced by
# construction, which is the second defect this feature closes. BE-400: one
# route for both platforms (it was GET .../zoom/resolve).
# ------------------------------------------------------------------
@router.get(
    "/{practice_id}/entry",
    response_model=EntryResolveResponse,
)
async def resolve_entry_endpoint(
    practice_id: UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> EntryResolveResponse:
    """How does THIS caller enter THIS practice right now, and on which
    platform.

    404 (not a `kind`) for a practice that does not exist or is draft/
    deleted -- the same P-08 shape every other endpoint in this router uses,
    so a client that mistypes a code gets the module's normal answer rather
    than a special one. A deep link built from a well-formed code naming a
    deleted practice lands here: the client cannot tell that case apart
    locally (it has no database), so this 404 is what it renders an honest
    error from.
    """
    from app.modules.meet.entry import resolve_entry
    from app.modules.zoom.service import is_publicly_resolvable

    practice = (
        await session.execute(select(Practice).where(Practice.id == practice_id))
    ).scalar_one_or_none()
    if practice is None or not is_publicly_resolvable(practice):
        raise NotFoundError("Practice not found")
    # BE-368: a «Личная» does not exist for whoever is not among its few.
    await one_on_one_service.assert_one_on_one_reader(practice, user.id, session)

    resolution = await resolve_entry(practice, user, session)
    return EntryResolveResponse(
        kind=resolution.kind.value,
        platform=resolution.platform,
        meeting_fallback=resolution.fallback,
    )


# ------------------------------------------------------------------
# BE-407: the psychologist moves his session from meet to Zoom -- before it
# or during it, for good (no way back, a repeat makes no second meeting).
# The whole act is practices/meeting_handover.py move_to_zoom: the licence
# checked at Zoom first, Zoom's meeting made with no lock held, then one
# short transaction; the people are told, the meeting of meet is closed
# meet_move_close_delay_seconds later. The answer is the caller's own
# entry, as GET /entry gives it: the psychologist goes straight to Zoom.
# ------------------------------------------------------------------
@router.post(
    "/{practice_id}/meeting/move-to-zoom",
    response_model=EntryResolveResponse,
)
async def move_to_zoom_endpoint(
    practice_id: UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> EntryResolveResponse:
    """Move THIS practice of the caller's to Zoom.

    404 for a practice that does not exist or is draft/deleted; 403 when
    the caller is not its master; 409 practice_cancelled / practice_over /
    zoom_unavailable (the option `zoom` off) / move_in_progress / zoom_busy
    (the licence is taken by another session -- the admins are told); 503
    zoom_unreachable (Zoom did not answer: nothing moved, try again). A
    practice on Zoom already answers 200 and moves nothing."""
    from app.modules.meet.entry import resolve_entry
    from app.modules.practices.meeting_handover import move_to_zoom
    from app.modules.zoom.service import is_publicly_resolvable

    practice = (
        await session.execute(select(Practice).where(Practice.id == practice_id))
    ).scalar_one_or_none()
    if practice is None or not is_publicly_resolvable(practice):
        raise NotFoundError("Practice not found")
    await move_to_zoom(practice_id, user, session)
    # The reader's snapshot predates the move's commits: a fresh one.
    async with get_session_factory()() as fresh:
        practice = await fresh.get(Practice, practice_id)
        resolution = await resolve_entry(practice, user, fresh)
        await fresh.rollback()
    return EntryResolveResponse(
        kind=resolution.kind.value,
        platform=resolution.platform,
        meeting_fallback=resolution.fallback,
    )


# ------------------------------------------------------------------
# BE-400: entering a meeting of meet. The practice screen asks this at the
# moment somebody presses «Войти» / «Начать» and on every reconnect -- a
# new entry each time, never stored (owner decision 8) -- and hands meet's
# answer to the frontend's call library (FE-197) whole. Who may enter is
# resolve_entry's ladder;
# meet/entry.py's enter_meet refuses everything but HOST and PERSONAL. The
# entry carries meet's token: Cache-Control: no-store, a per-person limit
# checked first, the token never logged.
# ------------------------------------------------------------------
@router.post(
    "/{practice_id}/meet/entry",
    response_model=MeetEntryResponse,
    dependencies=[option_dependency("meet")],
)
async def meet_entry_endpoint(
    practice_id: UUID,
    response: Response,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> MeetEntryResponse:
    """meet's entry for THIS caller into THIS practice.

    429 over the per-person limit (checked first: it bounds the calls to
    meet). 404 for a practice that does not exist or is draft/deleted.
    409 entry_not_joinable when the ladder gives anything but host/personal
    on meet; 409 meet_closed / meet_too_early / meet_full -- meet's refusal
    with its facts (closed_at, closed_by / opens_at / max_participants);
    503 meeting_unavailable when meet does not give an entry the frontend
    can use.

    The session is a reader and the ladder reads only; a meeting gone from
    meet is made again in short transactions of its own (meet/entry.py), no
    lock held across a call to meet.
    """
    from app.modules.meet.entry import check_entry_rate_limit, enter_meet
    from app.modules.zoom.service import is_publicly_resolvable

    await check_entry_rate_limit(user)
    practice = (
        await session.execute(select(Practice).where(Practice.id == practice_id))
    ).scalar_one_or_none()
    if practice is None or not is_publicly_resolvable(practice):
        raise NotFoundError("Practice not found")
    # BE-368: as resolve above.
    await one_on_one_service.assert_one_on_one_reader(practice, user.id, session)

    entry = await enter_meet(practice, user, session)
    # A credential-bearing body: no cache anywhere between here and the
    # frontend -- not the browser's, not the service worker's, not a proxy's.
    response.headers["Cache-Control"] = "no-store"
    return MeetEntryResponse(**entry)


# ------------------------------------------------------------------
# Standalone F4: Zoom inside the app. The practice screen asks this at the
# moment somebody presses «Войти» / «Начать» and hands the answer to the
# Meeting SDK's join(). Who may enter is still resolve_zoom_entry's ladder;
# zoom/sdk.py turns its two entering answers into SDK parameters and
# refuses everything else.
#
# OWNER RULING №556 IS LIFTED HERE, out loud. It said: start_url is a bearer
# credential that makes its holder the host, so it is never stored and never
# put in a JSON body -- only in a 302 Location header. The Meeting SDK takes
# the host's credential (a ZAK) as an argument of join() in the page's own
# JavaScript; there is no redirect path into an SDK, so owner decision 9
# ("the master leads the practice inside the app") cannot be met without
# the ZAK reaching the browser. What stands in place of the redirect:
#   - only the practice's owner ever gets a ZAK (the ladder's HOST rung);
#   - the ZAK is fetched from Zoom on every press and never stored;
#   - it lives ZAK_TTL_SECONDS (zoom/sdk.py), the least the SDK needs;
#   - the response is Cache-Control: no-store;
#   - neither the ZAK nor the SDK secret is written to any log;
#   - a per-user rate limit bounds how often anyone can ask.
# What it does NOT narrow (said plainly, not hidden): every meeting is
# created under ONE Zoom user (zoom_client.create_meeting -> /users/me), so a
# ZAK is that user's key, and while it lives it makes its holder host of ALL
# of that user's meetings -- not only this practice's. That was equally true
# of the ZAK inside start_url before; the fix is a Zoom user per master, and
# it is out of this delivery.
# ------------------------------------------------------------------
@router.post(
    "/{practice_id}/zoom/sdk-join",
    response_model=ZoomSdkJoinResponse,
    # BE-182: with the option `zoom` off there is no Zoom to enter.
    dependencies=[option_dependency("zoom")],
)
async def zoom_sdk_join_endpoint(
    practice_id: UUID,
    response: Response,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> ZoomSdkJoinResponse:
    """Meeting SDK join parameters for THIS caller entering THIS practice.

    429 over the per-user limit (checked first: it is what bounds the Zoom
    calls below). 404 for a practice that does not exist or is draft/
    deleted -- the same P-08 shape as resolve. 409 zoom_entry_not_joinable
    when the ladder gives anything but personal/host (the screen re-resolves
    and shows the new state); 409 zoom_sdk_not_configured on a server
    without SDK keys or on the Zoom stub; 502 zoom_unavailable /
    zoom_host_token_unavailable when Zoom does not give what entering needs.

    Reader session, no locks, no writes: the Zoom calls inside are therefore
    not "HTTP inside a locking transaction" (par0 sec 8).
    """
    from app.modules.zoom.sdk import build_sdk_join, check_sdk_join_rate_limit
    from app.modules.zoom.service import is_publicly_resolvable

    await check_sdk_join_rate_limit(user)
    practice = (
        await session.execute(select(Practice).where(Practice.id == practice_id))
    ).scalar_one_or_none()
    if practice is None or not is_publicly_resolvable(practice):
        raise NotFoundError("Practice not found")
    # BE-368: as GET .../entry above.
    await one_on_one_service.assert_one_on_one_reader(practice, user.id, session)

    join = await build_sdk_join(practice, user, session)
    # A credential-bearing body: no cache anywhere between here and the
    # SDK -- not the browser's, not the service worker's, not a proxy's.
    response.headers["Cache-Control"] = "no-store"
    return ZoomSdkJoinResponse(
        sdk_key=join.sdk_key,
        signature=join.signature,
        meeting_number=join.meeting_number,
        password=join.password,
        user_name=join.user_name,
        role=int(join.role),
        tk=join.tk,
        user_email=join.user_email,
        zak=join.zak,
    )


# ------------------------------------------------------------------
# GET /api/v1/practices/{id} -- get by id (Phase 4.2)
# ------------------------------------------------------------------
@router.get(
    "/{practice_id}",
    response_model=PracticeResponse,
)
async def get_practice_endpoint(
    practice_id: UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> PracticeResponse:
    """Get a practice by id.

    Draft/deleted practices are visible only to the owner master.
    """
    return await get_practice_detail(practice_id, user, session)


async def _owner_view(
    practice: Practice, user: User, session: AsyncSession,
) -> tuple[bool, str | None]:
    """(is_owner, master_first_name) for a response (BE-63).

    PATCH and DELETE stopped being owner-only: the curator of the
    practice's school may call them. The owner-only Zoom field (the public
    link) is the MASTER's, so a curator gets what a non-owner gets (as on
    cancel, BE-21), and master_name names the practice's master, not the
    caller. The master's row exists: practices.master_id is a FK.
    """
    is_owner = practice.master_id == user.id
    if is_owner:
        return True, user.first_name
    master = await session.get(User, practice.master_id)
    return False, master.first_name


# ------------------------------------------------------------------
# PATCH /api/v1/practices/{id} -- update (Phase 4.2)
# ------------------------------------------------------------------
@router.patch(
    "/{practice_id}",
    response_model=PracticeResponse,
)
async def update_practice_endpoint(
    practice_id: UUID,
    body: UpdatePracticeRequest,
    master_tuple: tuple[User, MasterProfile] = Depends(
        get_current_master,
    ),
    session: AsyncSession = Depends(get_db_session),
) -> PracticeResponse:
    """Update a practice (its master, or the curator of its school, BE-63).

    BE-319: where the instance asks for it, a move of a booked practice
    whose old or new start is closer than the client's deadline needs
    `late_change` -- 409 late_change_needs_reason with `deadline_hours`
    without it, nothing written (practices/late_changes.py)."""
    user, _profile = master_tuple
    practice = await update_practice(
        practice_id, user, body, session,
    )
    await session.flush()
    await session.refresh(practice)
    # F1 (№263) / BE-63: the owner-only Zoom field goes to the practice's
    # master only (_owner_view).
    from app.modules.zoom.service import get_zoom_meeting_status, link_access
    is_owner, master_first_name = await _owner_view(practice, user, session)
    # A4 V2 (PROMPT №572): so a master publishing a draft (creating the Zoom
    # meeting) sees "готовится" immediately instead of a stale None.
    zoom_meeting_status = await get_zoom_meeting_status(practice.id, session)
    from app.modules.practices.meeting_platform import (
        meeting_fallback,
        meeting_platform,
    )
    platform = await meeting_platform(practice.id, session)
    fallback = await meeting_fallback(practice.id, session)
    audience_group_names = await group_names_for_practice(practice, session)
    school_name = await school_name_for_practice(
        practice, session,
    )
    audience_unavailable = await school_audience_is_dark(
        practice, session,
    )
    return practice_to_response(
        practice, master_first_name,
        zoom_public_link_visible=is_owner,
        link_access=await link_access(practice, session),
        zoom_meeting_status=zoom_meeting_status,
        meeting_platform=platform,
        meeting_fallback=fallback,
        audience_group_names=audience_group_names,
        school_name=school_name,
        audience_unavailable=audience_unavailable,
        # BE-404: the master or the curator runs it -- the addressee's name
        # stays on the edit screen after a save (EditPracticeView keeps
        # this answer as the record).
        addressee_name=await addressee_name_of(practice, session),
    )


# ------------------------------------------------------------------
# POST /api/v1/practices/{id}/audience-preview -- dry-run (owner Q15, PROMPT №613)
# ------------------------------------------------------------------
@router.post(
    "/{practice_id}/audience-preview",
    response_model=AudiencePreviewResponse,
)
async def preview_audience_change_endpoint(
    practice_id: UUID,
    body: AudiencePreviewRequest,
    master_tuple: tuple[User, MasterProfile] = Depends(
        get_current_master,
    ),
    session: AsyncSession = Depends(get_db_reader),
) -> AudiencePreviewResponse:
    """How many of this practice's ACTIVE bookers would fall outside a
    PROPOSED audience -- read-only, never saves anything. Called by
    EditPracticeView before an audience-narrowing save, so the master can
    be warned with a real count instead of finding out from upset students
    at check-in time (owner-ruled)."""
    user, _profile = master_tuple
    stranded_count = await preview_audience_change(
        practice_id,
        user,
        body.audience_kind.value,
        body.group_ids,
        session,
    )
    return AudiencePreviewResponse(stranded_count=stranded_count)


# ------------------------------------------------------------------
# DELETE /api/v1/practices/{id} -- soft delete (Phase 4.2)
# ------------------------------------------------------------------
@router.delete(
    "/{practice_id}",
    response_model=PracticeResponse,
)
async def delete_practice_endpoint(
    practice_id: UUID,
    master_tuple: tuple[User, MasterProfile] = Depends(
        get_current_master,
    ),
    session: AsyncSession = Depends(get_db_session),
) -> PracticeResponse:
    """Soft-delete a draft practice (its master or school curator, BE-64).

    Sets status=deleted. Only works on drafts. Published practices
    must be cancelled via POST /{id}/cancel (Phase 6.5).
    """
    user, _profile = master_tuple
    practice = await delete_practice(practice_id, user, session)
    await session.flush()
    await session.refresh(practice)
    # F1 (№263) / BE-63: the owner-only Zoom field to the master only
    # (_owner_view).
    from app.modules.zoom.service import get_zoom_meeting_status, link_access
    is_owner, master_first_name = await _owner_view(practice, user, session)
    # T24-38 (PROMPT №642): soft-deleted drafts never had a meeting created
    # (E21 fires on publish only) -- always None here, fetched anyway for
    # consistency.
    zoom_meeting_status = await get_zoom_meeting_status(practice.id, session)
    from app.modules.practices.meeting_platform import (
        meeting_fallback,
        meeting_platform,
    )
    platform = await meeting_platform(practice.id, session)
    fallback = await meeting_fallback(practice.id, session)
    return practice_to_response(
        practice, master_first_name,
        zoom_public_link_visible=is_owner,
        link_access=await link_access(practice, session),
        zoom_meeting_status=zoom_meeting_status,
        meeting_platform=platform,
        meeting_fallback=fallback,
        # BE-404: the master or the curator runs it.
        addressee_name=await addressee_name_of(practice, session),
    )


# ------------------------------------------------------------------
# POST /api/v1/practices/{id}/cancel -- cancel + refund (Phase 6.5)
# ------------------------------------------------------------------
@router.post(
    "/{practice_id}/cancel",
    response_model=PracticeResponse,
)
async def cancel_practice_endpoint(
    practice_id: UUID,
    body: MasterCancelPracticeRequest | None = None,
    master_tuple: tuple[User, MasterProfile] = Depends(
        get_current_master,
    ),
    session: AsyncSession = Depends(get_db_session),
) -> PracticeResponse:
    """Cancel a practice and refund all participants.

    100% refund to every active booking. Waitlist entries cleared. Only works
    on scheduled/live practices. This is the only way to reach cancelled status.

    Two actors (BE-21): the practice's MASTER, and the CURATOR of the school
    the practice belongs to (any practice of the school, public included,
    BE-64). Everyone else -- including a master who is neither -- gets 404
    with the code `not_found`, the same answer a nonexistent practice gives
    (P-08).

    Optional body {scope}: "this" (the default, or no body) cancels only this
    occurrence; "this_and_future" also cancels every later occurrence of the
    same series (a non-series practice behaves like "this"), for either actor
    (BE-64).

    BE-319: where the instance asks for it, a booked practice closer to its
    start than the client's deadline needs `late_change` -- 409
    late_change_needs_reason with `deadline_hours` without it, nothing
    written (practices/late_changes.py).
    """
    user, _profile = master_tuple
    body = body or MasterCancelPracticeRequest()
    practice = await cancel_practice(
        practice_id, user, session, scope=body.scope, late_change=body.late_change,
    )
    await session.flush()
    await session.refresh(practice)
    # BE-21: this endpoint STOPPED being owner-only, and the owner-only Zoom
    # fields below have to stop being unconditional with it. Before BE-21 the
    # master guard plus the ownership check made "the caller" and "the owner"
    # the same person, so F1 (№263) could hand the response the caller's OWN
    # fields. A curator is now a legitimate caller who is NOT the owner, and
    # these are the master's:
    #   zoom_public_link (zoom_public_link_visible) -- owner-only, see the
    #     schema field.
    #   master_name is the practice's OWNER's name. Passing the caller's
    #     first_name was correct while they were the same person; for a
    #     curator it would name the wrong human as the practice's master.
    is_owner = practice.master_id == user.id
    from app.modules.zoom.service import get_zoom_meeting_status, link_access
    # A4 V2 (PROMPT №572): will read 'deleted' after the cancel above --
    # correctly distinct from create_failed/pending_creation.
    zoom_meeting_status = await get_zoom_meeting_status(practice.id, session)
    from app.modules.practices.meeting_platform import (
        meeting_fallback,
        meeting_platform,
    )
    platform = await meeting_platform(practice.id, session)
    fallback = await meeting_fallback(practice.id, session)
    if is_owner:
        master_first_name = user.first_name
    else:
        master_user = await session.get(User, practice.master_id)
        master_first_name = master_user.first_name if master_user else None
    return practice_to_response(
        practice, master_first_name,
        zoom_public_link_visible=is_owner,
        link_access=await link_access(practice, session),
        zoom_meeting_status=zoom_meeting_status,
        meeting_platform=platform,
        meeting_fallback=fallback,
        # BE-404: the master or the curator runs it.
        addressee_name=await addressee_name_of(practice, session),
    )


# ==================================================================
# T-35: PUBLIC ROUTER -- the wrapper every Zoom link now goes through.
# ==================================================================
#
# Mounted at the ROOT, outside /api/v1 (main.py). That is not a style choice:
# nginx proxies `location /` on the public host straight to this backend, so a
# root route publishes itself, and the whole point of the exercise is a SHORT
# link a master can paste into a Telegram channel -- ~49 characters, of which
# 22 are the code.
#
# WHY A SERVER-RENDERED PAGE AND NOT A REDIRECT INTO THE SPA: OpenGraph.
# Telegram draws its card from og:title / og:description in the HTML it
# fetches, and an SPA returns an empty shell -- there would be no preview at
# all. A card carrying the practice title and its time beats any amount of
# further URL shortening. The page is also instant, with no bundle to load,
# which matters for someone clicking a minute before the practice starts.
#
# The page itself -- markup, CSP, the 404 -- is app/core/public_page.py
# (BE-267: shared with the /i/ invite page of core/app_links.py).

public_router = APIRouter(tags=["public"])

_NOT_A_LINK = (
    "Эта ссылка не работает. Возможно, встречу удалили "
    "или ссылка скопирована не полностью."
)


def _app_buttons(code: str) -> list[tuple[str, str]]:
    """BE-267: the practice in the app -- through Telegram (startapp
    zoom__<code>, the Mini App). No browser button (FE-412, app_links)."""
    return [(telegram_url(start_param(PRACTICE_ZOOM, code)), LABEL_TELEGRAM)]


async def _own_people_page(
    practice: Practice, code: str, session: AsyncSession,
) -> HTMLResponse | None:
    """BE-402 (owner, 21 December, variant 3): the page of a practice for its
    master's own people, or None for one the page may show.

    The same page in EVERY state, the cancelled one too, and on every path
    of /z/{code}: neither the title, nor the time, nor the master -- not on
    the page, not in the messenger's preview. The link is forwarded, and the
    topic of a closed group is its people's. Asked before anything of the
    practice is read for the answer, by the one rule of the link
    (zoom/service.py LinkAccess)."""
    from app.modules.zoom.service import LinkAccess, link_access

    if await link_access(practice, session) is not LinkAccess.OWN:
        return None
    return invitation_page(start_param(PRACTICE_ZOOM, code))


_RU_MONTHS_GENITIVE = (
    "января", "февраля", "марта", "апреля", "мая", "июня",
    "июля", "августа", "сентября", "октября", "ноября", "декабря",
)


def _format_practice_when(practice: Practice) -> str:
    """"14 августа в 19:30" in the PRACTICE's own timezone -- the one the
    master scheduled it in, which is the time everyone in the channel is
    talking about. Falls back to UTC if the stored zone is unknown, rather
    than failing to render a page over a formatting detail."""
    try:
        zone = ZoneInfo(practice.timezone)
    except (ZoneInfoNotFoundError, ValueError):
        zone = ZoneInfo("UTC")
    local = practice.scheduled_at.astimezone(zone)
    return (
        f"{local.day} {_RU_MONTHS_GENITIVE[local.month - 1]} "
        f"в {local:%H:%M}"
    )


async def _load_public_practice(
    code: str, session: AsyncSession,
) -> Practice | None:
    """code -> practice, or None for every "no such link" case.

    decode_practice_code rejects wrong length and wrong charset WITHOUT
    touching the database -- a scan of malformed codes never reaches
    Postgres. A well-formed code naming no row is a normal miss.
    """
    from app.modules.zoom.service import decode_practice_code, is_publicly_resolvable

    practice_id = decode_practice_code(code)
    if practice_id is None:
        return None
    practice = (
        await session.execute(select(Practice).where(Practice.id == practice_id))
    ).scalar_one_or_none()
    if practice is None or not is_publicly_resolvable(practice):
        return None
    # BE-368: a «Личная» has no public page -- the page is anonymous, and
    # the practice is nobody's to see but its few: "not a link", the
    # answer of a code naming nothing (the landing and the guest page).
    if practice.practice_type == PracticeType.ONE_ON_ONE.value:
        return None
    return practice


@public_router.get("/z/{code}")
async def public_practice_landing_endpoint(
    code: str,
    session: AsyncSession = Depends(get_db_reader),
) -> Response:
    """The page behind every link that leaves this system.

    ANONYMOUS BY CONSTRUCTION. A plain browser navigation carries no
    initData, so this route has no idea who is asking -- and therefore
    CANNOT hand out a personal link, no matter how it is reached. That is
    the entire security property of the wrapper: a URL forwarded out of a
    channel is not a skeleton key to somebody else's attendance. It is
    enforced by resolve_zoom_entry receiving user=None, not by a rule.

    Status codes (T-35): 404 means "no such link"; 200 means "the link is
    real, here is its state". Telegram only renders a preview card for 200,
    which is why an honest state page still returns 200.
    """
    from app.modules.zoom.service import (
        GuestEntryKind,
        ZoomEntryKind,
        guest_entry,
        resolve_zoom_entry,
    )

    practice = await _load_public_practice(code, session)
    if practice is None:
        return not_a_link_page(_NOT_A_LINK)
    neutral = await _own_people_page(practice, code, session)
    if neutral is not None:
        return neutral

    resolution = await resolve_zoom_entry(practice, None, session)
    when = _format_practice_when(practice)
    # BE-405: words that fit every instance -- no "master", no "practice"
    # (GooDo has psychologists and sessions). A master who gave no name is
    # not named at all: the fallback of the notifications is such a word.
    master_name = await find_master_display_name(practice.master_id, session)
    led_by = f" Ведёт {master_name}." if master_name else ""
    app_buttons = _app_buttons(code)

    if resolution.kind == ZoomEntryKind.CANCELLED:
        # og:description carries the CANCELLATION, not the schedule: a
        # crawler arriving after the cancellation would otherwise paint a
        # card for a live practice over an honest page.
        return public_page(
            title=practice.title,
            message="Встреча отменена.",
            status_code=status.HTTP_200_OK,
            og_title=practice.title,
            og_description=f"Встреча отменена.{led_by}",
            buttons=app_buttons,
            hint="Расписание — в приложении.",
        )

    og_description = f"{when}.{led_by}"

    # BE-400 (owner decision 17), BE-410: a practice on meet lets no guest in
    # from this page -- a guest of a meet call enters through the frontend's
    # screen (POST /api/v1/guest/practices/{code}/meet/entry); the button
    # here waits for that screen's path (FE-197; gate В-б). The page offers
    # the app and no guest button; /z/{code}/guest answers its
    # "unavailable" page (_guest_meeting). By the platform, not by a row
    # of meet: a practice handed to Zoom (BE-372, BE-407) is Zoom's here.
    from app.modules.practices.meeting_platform import meeting_platform

    if await meeting_platform(practice.id, session) == "meet":
        return public_page(
            title=practice.title,
            message=f"{practice.title}\n{when}",
            status_code=status.HTTP_200_OK,
            og_title=practice.title,
            og_description=og_description,
            buttons=app_buttons,
            hint="Войдите через приложение.",
        )

    # The guest button is shown exactly when /z/{code}/guest has an entry to
    # give: both ask zoom/service.py's guest_entry(), the ONE copy of that
    # rule (BE-66). It also decides which practices let a guest in at all --
    # a free public one or a company event (owner decision 72, BE-396); for
    # every other one there is no button and the page offers the app, with
    # the same sentence as a practice whose guest entry is missing for any
    # other reason. Inside the naming window the guest page mints a PERSONAL
    # registrant and needs no shared one (GT-21 step B). Outside it the page
    # falls back to the shared registrant, and there a missing one is still
    # the minting miss (ensure_shared_registrant is best-effort): no seat,
    # so no button -- the honest sentence below, and the app button still
    # works.
    guest_available = (
        await guest_entry(practice, resolution, session)
    ).kind != GuestEntryKind.NONE
    if guest_available:
        return public_page(
            title=practice.title,
            message=f"{practice.title}\n{when}",
            status_code=status.HTTP_200_OK,
            og_title=practice.title,
            og_description=og_description,
            buttons=[*app_buttons, (f"/z/{code}/guest", "Войти гостем")],
            hint=_GUEST_ENTRY_HINT,
        )

    return public_page(
        title=practice.title,
        message=f"{practice.title}\n{when}",
        status_code=status.HTTP_200_OK,
        og_title=practice.title,
        og_description=og_description,
        buttons=app_buttons,
        hint="Гостевой вход сейчас недоступен — откройте встречу "
             "в приложении.",
    )


# GT-21 step B: the guest name page may submit to itself and to Zoom. Both
# zoom.us and *.zoom.us: the wildcard does not cover the bare host, and a
# guest join_url lives on a subdomain (us06web.zoom.us observed).
_GUEST_FORM_ACTION = "'self' https://zoom.us https://*.zoom.us"

_GUEST_ENTRY_HINT = (
    "Если вы записаны, откройте встречу в приложении — "
    "так посещение будет засчитано."
)


def _guest_unavailable_page(practice: Practice, code: str) -> HTMLResponse:
    """The honest answer when no guest entry exists in this state. The
    landing would not have shown its guest button here; a hand-typed or
    stale URL can still arrive."""
    return public_page(
        title=practice.title,
        message="Гостевой вход сейчас недоступен.",
        status_code=status.HTTP_200_OK,
        og_title=practice.title,
        og_description=f"{_format_practice_when(practice)}.",
        buttons=_app_buttons(code),
    )


def _to_zoom(url: str, status_code: int) -> RedirectResponse:
    """The one hop into Zoom. Referrer-Policy mirrors
    zoom_start_redirect_endpoint so zoom.us is not handed our route."""
    return RedirectResponse(
        url=url,
        status_code=status_code,
        headers={"Referrer-Policy": "no-referrer"},
    )


def _guest_name_form(code: str, guest_name: ZoomGuestName | None) -> str:
    """Markup for the guest name page, every value escaped here.

    Two forms, no script. "Другое" is a plain GET of this same page: every
    view claims a fresh name, so asking for another IS reloading. "Войти"
    POSTs the shown name's row id in a hidden field -- carried by the form,
    not a cookie (cookies are ruled out) -- and a typed name, which wins.
    """
    from app.modules.zoom.service import (
        GUEST_LAST_NAME_STUB,
        GUEST_NAME_MAX_LENGTH,
    )

    action = html.escape(f"/z/{code}/guest")
    if guest_name is not None:
        shown = (
            "<p class='guest-name'>Вы войдёте как "
            f"<b>{html.escape(guest_name.display_name)}</b></p>"
        )
        hidden = (
            "<input type='hidden' name='guest_name_id' "
            f"value='{html.escape(str(guest_name.id))}'>"
        )
        placeholder = "Или введите своё имя"
    else:
        shown = (
            "<p class='guest-name'>Не получилось предложить имя — "
            "введите своё.</p>"
        )
        hidden = ""
        placeholder = "Ваше имя"
    return (
        f"{shown}"
        f"<form method='post' action='{action}'>{hidden}"
        "<input class='field' type='text' name='name' "
        f"maxlength='{GUEST_NAME_MAX_LENGTH}' autocomplete='name' "
        f"placeholder='{html.escape(placeholder)}'>"
        "<p class='field-note'>Если введёте одно слово, в Zoom к нему "
        f"добавится «{html.escape(GUEST_LAST_NAME_STUB)}».</p>"
        "<button class='btn btn--primary' type='submit'>Войти</button>"
        "</form>"
        f"<form method='get' action='{action}'>"
        "<button class='btn btn--secondary' type='submit'>Другое</button>"
        "</form>"
    )


async def _guest_meeting(
    practice: Practice, code: str, session: AsyncSession,
) -> tuple["GuestEntry", ZoomMeeting | None, HTMLResponse | None]:
    """(entry, meeting, page) for the two guest endpoints.

    entry is zoom/service.py's guest_entry() -- the same answer the landing
    uses for its button, so the two cannot disagree; a practice that lets
    no guest in (owner decision 72, BE-396) is NONE here before any name is
    claimed, any registrant minted or any limiter counted. page is set
    exactly when entry is NONE; meeting exactly when entry is NAMED.
    resolve_zoom_entry with user=None stays the gate -- anonymity is
    structural there. A practice for its master's own people is answered
    first, by the landing's own neutral page (BE-402): the unavailable page
    names the practice and its time.
    """
    from app.modules.practices.meeting_platform import meeting_platform
    from app.modules.zoom.service import (
        GuestEntry,
        GuestEntryKind,
        guest_entry,
        resolve_zoom_entry,
    )

    neutral = await _own_people_page(practice, code, session)
    if neutral is not None:
        return GuestEntry(kind=GuestEntryKind.NONE), None, neutral

    # BE-372: a practice on meet may hold a row of Zoom from its birth (born
    # on Zoom, moved to meet by an admin -- meeting_platform.py header): no
    # guest is sent to that sleeping meeting.
    if await meeting_platform(practice.id, session) == "meet":
        return (
            GuestEntry(kind=GuestEntryKind.NONE),
            None,
            _guest_unavailable_page(practice, code),
        )
    resolution = await resolve_zoom_entry(practice, None, session)
    entry = await guest_entry(practice, resolution, session)
    if entry.kind == GuestEntryKind.NONE:
        return entry, None, _guest_unavailable_page(practice, code)
    if entry.kind == GuestEntryKind.SHARED:
        return entry, None, None
    # NAMED implies GUEST, and GUEST an ACTIVE meeting row
    # (resolve_zoom_entry step 3).
    meeting = (
        await session.execute(
            select(ZoomMeeting).where(ZoomMeeting.practice_id == practice.id)
        )
    ).scalar_one()
    return entry, meeting, None


async def _guest_over_limit(which: str, practice: Practice) -> bool:
    """Per-source limit on one of the two guest endpoints (BE-66).

    which is "view" (GET) or "enter" (POST). Over the limit the caller
    DEGRADES rather than refuses -- a public address may be a whole NAT --
    and this logs every such event, so a limit biting real people shows up
    in the logs before anyone complains.

    FAILS OPEN when Redis is unreachable: the request is served unlimited
    and a warning is logged. Safe here and only here: the growth this
    limiter slows is also bounded by zoom_guest_names_max_per_practice, a
    ceiling in the database that does not depend on Redis, and a burned
    Zoom quota degrades to the shared registrant, which is the normal path.
    Failing closed would make every guest nameless, or entry-less, for the
    length of a Redis outage. Auth decides the other way (see
    check_source_rate_limit). RuntimeError from get_redis() -- the client
    was never initialized -- is a programming error, not an outage, and is
    not caught.

    The source is the one core/middleware.py resolved: X-Real-IP from our
    own proxy, never X-Forwarded-For (BE-40), so a caller cannot escape
    this limit by varying a header. See core/ratelimit.py.
    """
    from redis.exceptions import RedisError

    from app.core.ratelimit import over_source_limit

    source = client_ip()
    limit = (
        settings.guest_view_rate_limit
        if which == "view"
        else settings.guest_enter_rate_limit
    )
    try:
        over, count = await over_source_limit(
            f"guest_{which}_src",
            source,
            limit=limit,
            window_seconds=settings.guest_rate_limit_window_seconds,
        )
    except (RedisError, OSError) as exc:
        logger.warning(
            "guest_rate_limit_unavailable",
            limit=which,
            practice_id=str(practice.id),
            error=type(exc).__name__,
        )
        return False
    if over:
        logger.warning(
            "guest_rate_limited",
            limit=which,
            practice_id=str(practice.id),
            count=count,
        )
    return over


@public_router.get("/z/{code}/guest")
async def public_practice_guest_endpoint(
    code: str,
    session: AsyncSession = Depends(get_db_session),
) -> Response:
    """The guest button's target: the page that names the guest (GT-21 B).

    Every view claims a generated name (a ZoomGuestName row) and shows it
    with a field for the guest's own name, "Войти" and "Другое". The name is
    claimed on DISPLAY so the one shown is the one he gets; the Zoom
    registrant is minted only on "Войти" -- see the POST twin below.

    get_db_session, not get_db_reader: the reader always rolls back, and the
    claimed row would vanish with it.

    A practice past the naming window (not scheduled/live) keeps the
    pre-step-B behaviour: 307 to the shared registrant, nothing written.
    Both apply only to a practice that lets a guest in at all (guest_entry,
    owner decision 72); any other gets the unavailable page, in every
    status.

    Anonymous, like the landing: resolve_zoom_entry is called with user=None,
    so this endpoint cannot return a personal link even by mistake.
    """
    practice = await _load_public_practice(code, session)
    if practice is None:
        return not_a_link_page(_NOT_A_LINK)

    entry, meeting, page = await _guest_meeting(practice, code, session)
    if page is not None:
        return page
    if meeting is None:
        return _to_zoom(entry.shared_url, status.HTTP_307_TEMPORARY_REDIRECT)

    from app.modules.zoom.service import claim_guest_name

    guest_name = None
    if not await _guest_over_limit("view", practice):
        guest_name = await claim_guest_name(practice, meeting, session)
    # Commit BEFORE the page is drawn (BE-66): get_db_session commits when
    # the endpoint returns (BE-83), i.e. after public_page below has already
    # drawn the name. Without this, a failed commit would turn into a 500, but
    # the drawn page would still have held a name the commit never reserved,
    # and the request would keep its connection through the drawing.
    await session.commit()
    return public_page(
        title=practice.title,
        message=f"{practice.title}\n{_format_practice_when(practice)}",
        status_code=status.HTTP_200_OK,
        og_title=practice.title,
        og_description=f"{_format_practice_when(practice)}.",
        buttons=_app_buttons(code),
        hint=_GUEST_ENTRY_HINT,
        form_html=_guest_name_form(code, guest_name),
        form_action=_GUEST_FORM_ACTION,
        no_store=True,
    )


@public_router.post("/z/{code}/guest")
async def public_practice_guest_enter_endpoint(
    code: str,
    name: Annotated[str | None, Form()] = None,
    guest_name_id: Annotated[str | None, Form()] = None,
    session: AsyncSession = Depends(get_db_session),
) -> Response:
    """"Войти": mint the guest's registrant, 303 into Zoom.

    303, not 307: a 307 keeps the method and body, and the browser would
    POST this form to the join_url.

    The raw Zoom URL still exists ONLY as the Location header of one
    response -- in no page body and in no JSON anywhere in this system. The
    page's CSP now lets a form submit towards zoom.us, but that permits the
    browser to follow this redirect; it puts no Zoom URL into any markup.

    Precedence and fallbacks are enter_as_guest's (zoom/service.py): a
    typed name wins and is written nowhere; otherwise the shown name's row;
    a refusal from Zoom hands out the shared registrant.
    """
    practice = await _load_public_practice(code, session)
    if practice is None:
        return not_a_link_page(_NOT_A_LINK)

    entry, meeting, page = await _guest_meeting(practice, code, session)
    if page is not None:
        return page
    if meeting is None:
        return _to_zoom(entry.shared_url, status.HTTP_303_SEE_OTHER)
    if await _guest_over_limit("enter", practice):
        # Degrade, do not refuse: the shared registrant, no Zoom call -- a
        # typed name is lost on this path, the entry is not.
        if entry.shared_url is None:
            return _guest_unavailable_page(practice, code)
        return _to_zoom(entry.shared_url, status.HTTP_303_SEE_OTHER)

    from app.modules.zoom.service import enter_as_guest, normalize_typed_guest_name

    try:
        shown_id = UUID(guest_name_id) if guest_name_id else None
    except ValueError:
        shown_id = None
    url = await enter_as_guest(
        practice,
        meeting,
        session,
        typed_name=normalize_typed_guest_name(name),
        guest_name_id=shown_id,
    )
    if url is None:
        return _guest_unavailable_page(practice, code)
    return _to_zoom(url, status.HTTP_303_SEE_OTHER)


# ------------------------------------------------------------------
# BE-410: a guest enters a practice's meeting of meet -- anonymous JSON for
# the frontend's guest screen (the call needs the frontend's call library,
# FE-197, so it is no page of /z/). The rule and the entry are meet/entry.py
# enter_meet_as_guest: Zoom's circle of guests, as `participant`, the typed
# name, the guest's own id kept across reconnects. Limited per source like
# /z/{code}/guest's POST -- over the limit there is no entry to degrade to.
# ------------------------------------------------------------------
@guest_router.post(
    "/{code}/meet/entry",
    response_model=GuestMeetEntryResponse,
    dependencies=[option_dependency("meet")],
)
async def guest_meet_entry_endpoint(
    code: str,
    body: GuestMeetEntryRequest,
    response: Response,
    session: AsyncSession = Depends(get_db_reader),
) -> GuestMeetEntryResponse:
    """meet's entry for a guest of the practice whose public code is `code`.

    404 -- not a link (a malformed code, no such practice, a draft, a
    «Личная»); 429 -- over the per-source limit; 422 guest_name_required --
    no name; 409 guest_entry_unavailable -- the practice lets no guest in,
    is over, is not on meet, or its meeting is not made yet; 409
    meet_closed / meet_too_early / meet_full and 503 meeting_unavailable --
    as POST /practices/{id}/meet/entry. guest_id: send it back on every
    reconnect."""
    from app.core.exceptions import TooManyRequestsError
    from app.modules.meet.entry import enter_meet_as_guest

    practice = await _load_public_practice(code, session)
    if practice is None:
        raise NotFoundError("Practice not found")
    if await _guest_over_limit("enter", practice):
        raise TooManyRequestsError("Too many entry requests. Please try again later.")
    entry, guest_id = await enter_meet_as_guest(
        practice,
        typed_name=body.name,
        guest_id=body.guest_id,
        session=session,
    )
    response.headers["Cache-Control"] = "no-store"
    return GuestMeetEntryResponse(**entry, guest_id=guest_id)
