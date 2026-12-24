# =============================================================================
# VELO Backend -- Practice Router (Phase 4.2 + 4.3/4.4, updated Phase 6.5,
#                                  updated Frontend F3 prep)
# =============================================================================
#
# ENDPOINTS:
#   GET    /api/v1/practices                     -- public feed (4.3)
#   POST   /api/v1/practices                     -- create (master only)
#   POST   /api/v1/practices/{id}/meeting/retry   -- ask for a meeting again
#                                                    (A4 V2, 572)
#   GET    /api/v1/practices/{id}/entry           -- how THIS user enters (T-35)
#   POST   /api/v1/practices/{id}/meeting/entry   -- an entry for THIS user
#   POST   /api/v1/practices/{id}/meeting/move    -- the psychologist moves his
#                                                    session to the next stream
#                                                    service (BE-407, BE-422)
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
#   GET /{id}/entry and POST /{id}/meeting/entry use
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
#   path is reachable. No literal multi-segment route is left:
#   GET ""/POST "" (0 segments) vs
#   GET/PATCH/DELETE "/{practice_id}" (1 segment) differ in segment count,
#   and every "/{practice_id}/..." route (cancel, entry,
#   meeting/retry, meeting/entry, meeting/move) starts with the same
#   parameter, so their literal tails alone tell them apart.
# =============================================================================

import html
from datetime import datetime
from typing import Annotated, Literal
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
    PRACTICE_MEETING,
    invitation_page,
    start_param,
    telegram_url,
)
from app.core.config import settings
from app.core.database import get_db_reader, get_db_session, get_session_factory
from app.core.exceptions import (
    BadRequestError,
    NotFoundError,
    TooManyRequestsError,
    VeloError,
)
from app.core.middleware import client_ip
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
from app.modules.practices.models import Practice, PracticeStatus, PracticeType
from app.modules.practices.schemas import (
    AudiencePreviewRequest,
    AudiencePreviewResponse,
    MasterCancelPracticeRequest,
    CreatePracticeRequest,
    EntryResolveResponse,
    GuestMeetingEntryRequest,
    GuestMeetingEntryResponse,
    MeetingEntryResponse,
    MoveMeetingRequest,
    PaginatedPracticesResponse,
    PracticeResponse,
    UpdatePracticeRequest,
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
from app.modules.stream import entry as meeting_entry
from app.modules.stream import guests
from app.modules.stream.links import (
    LinkAccess,
    decode_practice_code,
    is_publicly_resolvable,
    link_access,
)
from app.modules.stream.meetings import ask_again
from app.modules.stream.models import MeetingGuestName, PracticeMeeting
from app.modules.stream.move import master_moves
from app.modules.users.models import User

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
    # public link, whose name, created_practice_response says.
    return await created_practice_response(
        practice, user, deduplicated, session,
    )


# ------------------------------------------------------------------
# A4 V2 (PROMPT №572), BE-422: the master asks for the meeting again, past
# the worker's own cap of attempts. The service is not called here: the row
# waits and the worker is woken by this commit.
# ------------------------------------------------------------------
@router.post(
    "/{practice_id}/meeting/retry",
    response_model=PracticeResponse,
)
async def retry_meeting_endpoint(
    practice_id: UUID,
    master_tuple: tuple[User, MasterProfile] = Depends(
        get_current_master,
    ),
    session: AsyncSession = Depends(get_db_session),
) -> PracticeResponse:
    """The "Повторить" button: no service had a place, the meeting could not
    be made, or the practice was published while no service was connected.

    The meeting waits anew, from the first service of the list on and with
    its attempts forgotten; the worker takes it right after this commit, and
    the answer says `pending`.

    404 for a practice that is not the caller's (P-08, as update / delete /
    cancel). 400 meeting_not_failed when there is nothing to retry: the
    meeting is made or on its way, the practice does not run, or no service
    is connected.
    """
    user, _profile = master_tuple
    practice = await session.scalar(
        select(Practice).where(Practice.id == practice_id).with_for_update()
    )
    if not practice or practice.master_id != user.id:
        raise NotFoundError("Practice not found")
    if (
        practice.status
        not in (PracticeStatus.SCHEDULED.value, PracticeStatus.LIVE.value)
        or await ask_again(practice, session) is None
    ):
        raise BadRequestError(
            "The practice has no failed meeting", code="meeting_not_failed"
        )
    await session.flush()
    return practice_to_response(
        practice, user.first_name,
        public_link_visible=True,
        link_access=await link_access(practice, session),
        meeting=await meeting_entry.meeting_facts_of(practice.id, session),
        # BE-404: whoever runs the practice sees who a «Личная» is for.
        addressee_name=await addressee_name_of(practice, session),
    )


async def _practice_to_enter(
    practice_id: UUID, user: User, session: AsyncSession,
) -> Practice:
    """The practice for the three routes below: 404 for one that does not
    exist or is draft / deleted, and for a «Личная» of others (BE-368)."""
    practice = await session.get(Practice, practice_id)
    if practice is None or not is_publicly_resolvable(practice):
        raise NotFoundError("Practice not found")
    await one_on_one_service.assert_one_on_one_reader(practice, user.id, session)
    return practice


async def _entry_response(
    practice: Practice, user: User, session: AsyncSession,
) -> EntryResolveResponse:
    entry = await meeting_entry.resolve_entry(practice, user, session)
    return EntryResolveResponse(
        kind=entry.kind.value,
        connector=entry.facts.row.connector if entry.enters else None,
        meeting_fallback=entry.facts.moved,
        meeting_generation=entry.facts.generation,
        meeting_can_move=entry.facts.can_move,
    )


# ------------------------------------------------------------------
# T-35: the authenticated half of the link wrapper.
#
# Keyed by practice_id, NOT by the public code, and that is deliberate:
# practice-live is opened both by the deep link (which carries a code) and by
# an ordinary tap from a dashboard (which does not). Keying this by the code
# would force that screen to ENCODE a uuid it already holds, just so this
# endpoint could immediately decode it back.
#
# The LADDER lives in stream/entry.py's resolve_entry, not here and not on
# the client.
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
    """How does THIS caller enter THIS practice right now.

    404 (not a `kind`) for a practice that does not exist or is draft/
    deleted -- the same P-08 shape every other endpoint in this router uses.
    A deep link built from a well-formed code naming a deleted practice lands
    here: the client cannot tell that case apart locally.
    """
    practice = await _practice_to_enter(practice_id, user, session)
    return await _entry_response(practice, user, session)


# ------------------------------------------------------------------
# BE-407, BE-422: the psychologist moves his session to the next stream
# service -- before it or during it, forward only. The act is
# stream/move.py's, through its socket master_moves; the people are told, the
# old meeting is closed a little later. The answer is the caller's own entry:
# the psychologist goes straight in.
# ------------------------------------------------------------------
@router.post(
    "/{practice_id}/meeting/move",
    response_model=EntryResolveResponse,
)
async def move_meeting_endpoint(
    practice_id: UUID,
    body: MoveMeetingRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> EntryResolveResponse:
    """Move THIS practice of the caller's to the next service of the list.

    404 for a practice that does not exist or is deleted; 403 when the caller
    is not its master; 409 practice_cancelled / practice_over / no_meeting /
    no_next_service / move_in_progress / service_busy (the next service holds
    another session -- the admins are told); 503 service_unreachable (it did
    not answer: nothing moved, try again). A practice moved since the button
    was shown answers 200 and moves nothing."""
    await _practice_to_enter(practice_id, user, session)
    await master_moves(practice_id, user, session, seen=body.meeting_generation)
    # The reader's snapshot predates the move's commits: a fresh one.
    async with get_session_factory()() as fresh:
        practice = await _practice_to_enter(practice_id, user, fresh)
        return await _entry_response(practice, user, fresh)


# ------------------------------------------------------------------
# BE-400, BE-422: entering. The practice screen asks this at the moment
# somebody presses «Войти» / «Начать» and on every reconnect -- a new entry
# each time, never stored -- and hands the answer to the connector's own
# screen whole.
#
# IT CARRIES CREDENTIALS, the host's among them where a service has such: a
# call runs in the page's own JavaScript, so there is no redirect to hide
# them in. What stands in its place: only the practice's owner gets the
# host's (the ladder's HOST rung); they are made on every press and never
# stored; Cache-Control: no-store; never in a log; a per-person limit bounds
# how often anyone can ask.
# ------------------------------------------------------------------
@router.post(
    "/{practice_id}/meeting/entry",
    response_model=MeetingEntryResponse,
)
async def enter_meeting_endpoint(
    practice_id: UUID,
    response: Response,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> MeetingEntryResponse:
    """An entry for THIS caller into THIS practice.

    429 over the per-person limit (checked first: it bounds the calls to the
    services). 404 for a practice that does not exist or is draft/deleted.
    409 entry_not_joinable when the ladder gives anything but host/personal;
    409 meeting_closed / meeting_too_early / meeting_full -- the service's
    refusal with its facts (closed_at, closed_by / opens_at /
    max_participants); 502 meeting_host_unavailable -- it did not give the
    host's key; 503 meeting_unavailable -- it gave no entry the frontend can
    use.

    The session is a reader and the ladder reads only; a meeting its service
    lost is made again in short transactions of its own (stream/entry.py), no
    lock held across a call.
    """
    await meeting_entry.check_entry_rate_limit(user)
    practice = await _practice_to_enter(practice_id, user, session)
    connector, data = await meeting_entry.enter(practice, user, session)
    # A credential-bearing body: no cache anywhere between here and the
    # screen -- not the browser's, not the service worker's, not a proxy's.
    response.headers["Cache-Control"] = "no-store"
    return MeetingEntryResponse(connector=connector, data=data)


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
    practice's school may call them. The owner-only field (the public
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
    # F1 (№263) / BE-63: the owner-only field goes to the practice's master
    # only (_owner_view).
    is_owner, master_first_name = await _owner_view(practice, user, session)
    audience_group_names = await group_names_for_practice(practice, session)
    school_name = await school_name_for_practice(
        practice, session,
    )
    audience_unavailable = await school_audience_is_dark(
        practice, session,
    )
    return practice_to_response(
        practice, master_first_name,
        public_link_visible=is_owner,
        link_access=await link_access(practice, session),
        meeting=await meeting_entry.meeting_facts_of(practice.id, session),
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
    # F1 (№263) / BE-63: the owner-only field to the master only (_owner_view).
    is_owner, master_first_name = await _owner_view(practice, user, session)
    return practice_to_response(
        practice, master_first_name,
        public_link_visible=is_owner,
        link_access=await link_access(practice, session),
        meeting=await meeting_entry.meeting_facts_of(practice.id, session),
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
    # BE-21: this endpoint STOPPED being owner-only, and the owner-only
    # fields below have to stop being unconditional with it. Before BE-21 the
    # master guard plus the ownership check made "the caller" and "the owner"
    # the same person, so F1 (№263) could hand the response the caller's OWN
    # fields. A curator is now a legitimate caller who is NOT the owner, and
    # these are the master's:
    #   public_link (public_link_visible) -- owner-only, see the schema field.
    #   master_name is the practice's OWNER's name. Passing the caller's
    #     first_name was correct while they were the same person; for a
    #     curator it would name the wrong human as the practice's master.
    is_owner = practice.master_id == user.id
    if is_owner:
        master_first_name = user.first_name
    else:
        master_user = await session.get(User, practice.master_id)
        master_first_name = master_user.first_name if master_user else None
    return practice_to_response(
        practice, master_first_name,
        public_link_visible=is_owner,
        link_access=await link_access(practice, session),
        meeting=await meeting_entry.meeting_facts_of(practice.id, session),
        # BE-404: the master or the curator runs it.
        addressee_name=await addressee_name_of(practice, session),
    )


# ==================================================================
# T-35: PUBLIC ROUTER -- the one link a practice is given out by.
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
    meeting__<code>, the Mini App). No browser button (FE-412, app_links)."""
    return [(telegram_url(start_param(PRACTICE_MEETING, code)), LABEL_TELEGRAM)]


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
    (stream/links.py LinkAccess)."""
    if await link_access(practice, session) is not LinkAccess.OWN:
        return None
    return invitation_page(start_param(PRACTICE_MEETING, code))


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
    enforced by resolve_entry receiving user=None, not by a rule.

    Status codes (T-35): 404 means "no such link"; 200 means "the link is
    real, here is its state". Telegram only renders a preview card for 200,
    which is why an honest state page still returns 200.
    """
    practice = await _load_public_practice(code, session)
    if practice is None:
        return not_a_link_page(_NOT_A_LINK)
    neutral = await _own_people_page(practice, code, session)
    if neutral is not None:
        return neutral

    entry = await meeting_entry.resolve_entry(practice, None, session)
    when = _format_practice_when(practice)
    # BE-405: words that fit every instance -- no "master", no "practice"
    # (GooDo has psychologists and sessions). A master who gave no name is
    # not named at all: the fallback of the notifications is such a word.
    master_name = await find_master_display_name(practice.master_id, session)
    led_by = f" Ведёт {master_name}." if master_name else ""
    app_buttons = _app_buttons(code)

    if entry.kind is meeting_entry.EntryKind.CANCELLED:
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

    # The guest button is shown exactly when /z/{code}/guest has an entry to
    # give: both ask stream/guests.py's guest_way(), the ONE copy of that rule
    # (BE-66). It also decides which practices let a guest in at all -- a free
    # public one or a company event (owner decision 72, BE-396); for every
    # other one there is no button and the page offers the app, with the same
    # sentence as a practice whose guest entry is missing for any other
    # reason.
    way = await guests.guest_way(practice, entry, session)
    if way.door is guests.GuestDoor.NONE:
        buttons, hint = app_buttons, _NO_GUEST_ENTRY_HINT
    elif way.door is guests.GuestDoor.APP:
        buttons, hint = app_buttons, "Войдите через приложение."
    else:
        buttons = [*app_buttons, (f"/z/{code}/guest", "Войти гостем")]
        hint = _GUEST_ENTRY_HINT
    return public_page(
        title=practice.title,
        message=f"{practice.title}\n{when}",
        status_code=status.HTTP_200_OK,
        og_title=practice.title,
        og_description=og_description,
        buttons=buttons,
        hint=hint,
    )


_NO_GUEST_ENTRY_HINT = (
    "Гостевой вход сейчас недоступен — откройте встречу в приложении."
)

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


def _to_service(url: str, status_code: int) -> RedirectResponse:
    """The one hop into the service. Referrer-Policy: it is not handed our
    route."""
    return RedirectResponse(
        url=url,
        status_code=status_code,
        headers={"Referrer-Policy": "no-referrer"},
    )


def _guest_name_form(
    code: str, guest_name: MeetingGuestName | None, second_word: str | None,
) -> str:
    """Markup for the guest name page, every value escaped here.

    Two forms, no script. "Другое" is a plain GET of this same page: every
    view claims a fresh name, so asking for another IS reloading. "Войти"
    POSTs the shown name's row id in a hidden field -- carried by the form,
    not a cookie (cookies are ruled out) -- and a typed name, which wins.
    """
    action = html.escape(f"/z/{code}/guest")
    note = (
        "<p class='field-note'>Если введёте одно слово, к нему "
        f"добавится «{html.escape(second_word)}».</p>"
        if second_word
        else ""
    )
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
        f"maxlength='{guests.NAME_MAX_LENGTH}' autocomplete='name' "
        f"placeholder='{html.escape(placeholder)}'>"
        f"{note}"
        "<button class='btn btn--primary' type='submit'>Войти</button>"
        "</form>"
        f"<form method='get' action='{action}'>"
        "<button class='btn btn--secondary' type='submit'>Другое</button>"
        "</form>"
    )


async def _guest_way(
    practice: Practice, code: str, session: AsyncSession,
) -> tuple[guests.GuestWay, PracticeMeeting | None, HTMLResponse | None]:
    """(way, meeting, page) for the two guest endpoints.

    way is stream/guests.py's guest_way() -- the same answer the landing uses
    for its button, so the two cannot disagree; a practice that lets no guest
    in (owner decision 72, BE-396) has none before any name is claimed, any
    registration made or any limiter counted. page is set exactly when there
    is none; meeting exactly when the guest comes in by name. resolve_entry
    with user=None stays the gate -- anonymity is structural there. A practice
    for its master's own people is answered first, by the landing's own
    neutral page (BE-402): the unavailable page names the practice and its
    time.
    """
    neutral = await _own_people_page(practice, code, session)
    if neutral is not None:
        return guests.GuestWay(guests.GuestDoor.NONE), None, neutral
    entry = await meeting_entry.resolve_entry(practice, None, session)
    way = await guests.guest_way(practice, entry, session)
    if way.door is guests.GuestDoor.NAMED:
        return way, entry.facts.row, None
    if way.door is guests.GuestDoor.SHARED:
        return way, None, None
    return way, None, _guest_unavailable_page(practice, code)


async def _guest_over_limit(which: str, practice: Practice) -> bool:
    """Per-source limit on one of the two guest endpoints (BE-66).

    which is "view" (GET) or "enter" (POST). Over the limit the caller
    DEGRADES rather than refuses -- a public address may be a whole NAT --
    and this logs every such event, so a limit biting real people shows up
    in the logs before anyone complains.

    FAILS OPEN when Redis is unreachable: the request is served unlimited
    and a warning is logged. Safe here and only here: the growth this
    limiter slows is also bounded by guest_names_max_per_practice, a
    ceiling in the database that does not depend on Redis, and a burned
    quota of the service degrades to the shared address, the normal path.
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

    Every view claims a generated name (a MeetingGuestName row) and shows it
    with a field for the guest's own name, "Войти" and "Другое". The name is
    claimed on DISPLAY so the one shown is the one he gets; the
    guest is registered only on "Войти" -- see the POST twin below.

    get_db_session, not get_db_reader: the reader always rolls back, and the
    claimed row would vanish with it.

    A practice past the naming window (not scheduled/live) keeps the
    pre-step-B behaviour: 307 to the shared address, nothing written.
    Both apply only to a practice that lets a guest in at all (guest_way,
    owner decision 72); any other gets the unavailable page, in every
    status.

    Anonymous, like the landing: resolve_entry is called with user=None,
    so this endpoint cannot return a personal link even by mistake.
    """
    practice = await _load_public_practice(code, session)
    if practice is None:
        return not_a_link_page(_NOT_A_LINK)

    way, meeting, page = await _guest_way(practice, code, session)
    if page is not None:
        return page
    if meeting is None:
        return _to_service(way.shared_url, status.HTTP_307_TEMPORARY_REDIRECT)

    guest_name = None
    if not await _guest_over_limit("view", practice):
        guest_name = await guests.claim_guest_name(practice, meeting, session)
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
        form_html=_guest_name_form(code, guest_name, way.second_word),
        # To itself, and where the service takes its guests.
        form_action=" ".join(("'self'", *way.form_sources)),
        no_store=True,
    )


@public_router.post("/z/{code}/guest")
async def public_practice_guest_enter_endpoint(
    code: str,
    name: Annotated[str | None, Form()] = None,
    guest_name_id: Annotated[str | None, Form()] = None,
    session: AsyncSession = Depends(get_db_session),
) -> Response:
    """"Войти": register the guest, 303 into the service.

    303, not 307: a 307 keeps the method and body, and the browser would
    POST this form to the service's address.

    That address exists ONLY as the Location header of one response -- in no
    page body and in no JSON anywhere in this system. The page's CSP lets the
    form lead there; that permits the browser to follow this redirect and
    puts no address into any markup.

    Precedence and fallbacks are stream/guests.py's guest_comes_in: a typed
    name wins and is written nowhere; otherwise the shown name's row; a
    refusal from the service hands out the shared address.
    """
    practice = await _load_public_practice(code, session)
    if practice is None:
        return not_a_link_page(_NOT_A_LINK)

    way, meeting, page = await _guest_way(practice, code, session)
    if page is not None:
        return page
    if meeting is None:
        return _to_service(way.shared_url, status.HTTP_303_SEE_OTHER)
    if await _guest_over_limit("enter", practice):
        # Degrade, do not refuse: the shared address, no call -- a typed name is
        # lost on this path, the entry is not.
        if way.shared_url is None:
            return _guest_unavailable_page(practice, code)
        return _to_service(way.shared_url, status.HTTP_303_SEE_OTHER)

    try:
        shown_id = UUID(guest_name_id) if guest_name_id else None
    except ValueError:
        shown_id = None
    url = await guests.guest_comes_in(
        practice,
        meeting,
        session,
        typed=guests.typed_name(name),
        name_id=shown_id,
        shared_url=way.shared_url,
    )
    if url is None:
        return _guest_unavailable_page(practice, code)
    return _to_service(url, status.HTTP_303_SEE_OTHER)


# ------------------------------------------------------------------
# BE-410: a guest enters a practice's meeting inside the app -- anonymous
# JSON for the frontend's guest screen, for a service whose call is shown by
# a screen of ours. The rule and the entry are stream/entry.py enter_as_guest:
# the same circle of guests as the page's, as a participant, under the typed
# name, the guest's own id kept across reconnects. Limited per source like
# /z/{code}/guest's POST -- over the limit there is no entry to degrade to.
# ------------------------------------------------------------------
@guest_router.post(
    "/{code}/meeting/entry",
    response_model=GuestMeetingEntryResponse,
)
async def guest_meeting_entry_endpoint(
    code: str,
    body: GuestMeetingEntryRequest,
    response: Response,
    session: AsyncSession = Depends(get_db_reader),
) -> GuestMeetingEntryResponse:
    """An entry for a guest of the practice whose public code is `code`.

    404 -- not a link (a malformed code, no such practice, a draft, a
    «Личная»); 429 -- over the per-source limit; 422 guest_name_required --
    no name; 409 guest_entry_unavailable -- the practice lets no guest in,
    is over, has no meeting made yet, or its service takes guests from the
    page alone; the service's refusals and 503 meeting_unavailable -- as
    POST /practices/{id}/meeting/entry. guest_id: send it back on every
    reconnect."""
    practice = await _load_public_practice(code, session)
    if practice is None:
        raise NotFoundError("Practice not found")
    if await _guest_over_limit("enter", practice):
        raise TooManyRequestsError("Too many entry requests. Please try again later.")
    name = guests.typed_name(body.name)
    if name is None:
        raise VeloError(
            "The guest's name is required",
            code="guest_name_required",
            status_code=422,
        )
    connector, entered = await meeting_entry.enter_as_guest(
        practice, name=name, guest_id=body.guest_id, session=session
    )
    response.headers["Cache-Control"] = "no-store"
    return GuestMeetingEntryResponse(
        connector=connector, data=dict(entered.data), guest_id=entered.guest_id
    )
