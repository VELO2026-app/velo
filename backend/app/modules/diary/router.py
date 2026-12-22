# =============================================================================
# VELO Backend -- Diary Router (Phase 8.1-8.4)
# =============================================================================
#
# ENDPOINTS:
#   POST  /api/v1/practices/{id}/checkin    -- upsert check-in
#   GET   /api/v1/users/me/checkins         -- list my check-ins
#   POST  /api/v1/practices/{id}/feedback   -- upsert feedback
#   GET   /api/v1/users/me/feedbacks        -- list my feedbacks
#   POST  /api/v1/practices/{id}/reflection -- create no-show reflection
#   POST  /api/v1/diary                     -- create diary entry
#   GET   /api/v1/diary                     -- list my diary entries
#   GET   /api/v1/diary/{id}                -- get single entry
#   PATCH /api/v1/diary/{id}                -- update entry
#   DELETE /api/v1/diary/{id}               -- delete entry
#   GET   /api/v1/practices/{id}/insights   -- master: aggregated insights
#
# CRITICAL-6 fix: removed redundant flush() in upsert endpoints.
#   refresh() only on update path (to fetch server-side updated_at).
#
# AUTH: get_current_user on all endpoints, except the two master-only ones
#   (insights, reviews) which use get_current_master.
# SESSION: write endpoints use get_db_session, read use get_db_reader.
# =============================================================================

from datetime import datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.comms import IDEMPOTENCY_HEADER
from app.core.config import settings
from app.core.database import get_db_reader, get_db_session
from app.core.idempotency import optional_idempotency_key
from app.modules.auth.dependencies import get_current_master, get_current_user
from app.modules.diary.checkins_service import (
    get_checkin,
    list_user_checkins,
    upsert_checkin,
)
from app.modules.diary.external_activity_service import (
    create_external_activity,
    create_or_repeat_external_activity,
    list_custom_activity_names,
)
from app.modules.diary.feed_service import list_diary_feed
from app.modules.diary.insights_service import (
    get_practice_insights,
    list_practice_reviews,
)
from app.modules.diary.practice_analytics_service import (
    get_practice_analytics,
    list_practice_analytics_pairs,
    list_practice_analytics_reviews,
)
from app.modules.diary.schemas import (
    CheckinRequest,
    CheckinResponse,
    CreateDiaryEntryRequest,
    CreateExternalActivityRequest,
    CustomActivityNamesResponse,
    DiaryEntryResponse,
    DiaryFeedItem,
    DiaryFeedResponse,
    ExternalActivityResponse,
    FeedbackRequest,
    FeedbackResponse,
    PaginatedCheckinsResponse,
    PaginatedDiaryEntriesResponse,
    PaginatedFeedbacksResponse,
    PaginatedPracticeAnalyticsPairs,
    PaginatedPracticeAnalyticsReviews,
    PaginatedReviewsResponse,
    PracticeAnalyticsPair,
    PracticeAnalyticsResponse,
    PracticeAnalyticsReview,
    PracticeInsightsResponse,
    ReflectionRequest,
    ReflectionResponse,
    ReviewItem,
    UpdateDiaryEntryRequest,
)
from app.modules.diary.service import (
    create_diary_entry,
    create_or_repeat_diary_entry,
    create_reflection,
    delete_diary_entry,
    get_diary_entry,
    get_feedback,
    list_user_diary_entries,
    list_user_feedbacks,
    restore_diary_entry,
    update_diary_entry,
    upsert_feedback,
)
from app.modules.masters.models import MasterProfile
from app.modules.users.models import User

practices_checkin_router = APIRouter(
    prefix="/api/v1/practices", tags=["diary"],
)

checkins_router = APIRouter(
    prefix="/api/v1/users/me", tags=["diary"],
)

practices_feedback_router = APIRouter(
    prefix="/api/v1/practices", tags=["diary"],
)

feedbacks_router = APIRouter(
    prefix="/api/v1/users/me", tags=["diary"],
)

diary_router = APIRouter(
    prefix="/api/v1/diary", tags=["diary"],
)

# Separate router for the unified feed. Same prefix as diary_router, but it
# MUST be included before diary_router in main.py so the static "/feed" path
# is matched ahead of diary_router's dynamic "/{entry_id}" (otherwise "feed"
# would be parsed as an entry_id UUID and 422).
diary_feed_router = APIRouter(
    prefix="/api/v1/diary", tags=["diary"],
)

practices_insights_router = APIRouter(
    prefix="/api/v1/practices", tags=["diary"],
)


# ===================================================================
# Check-in endpoints (Phase 8.1)
# ===================================================================


@practices_checkin_router.post(
    "/{practice_id}/checkin",
    response_model=CheckinResponse,
    status_code=status.HTTP_200_OK,
)
async def upsert_checkin_endpoint(
    practice_id: UUID,
    body: CheckinRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> CheckinResponse:
    """Create a pre-practice check-in (immutable, once only).

    A check-in cannot be changed once submitted; a repeat submission returns
    409 Conflict. Returns 200 on successful create.
    """
    checkin, _is_new = await upsert_checkin(
        user,
        practice_id,
        mood=body.mood,
        session=session,
        comment=body.comment,
    )
    return CheckinResponse.model_validate(checkin)


@checkins_router.get(
    "/checkins",
    response_model=PaginatedCheckinsResponse,
)
async def list_my_checkins_endpoint(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    practice_id: UUID | None = Query(default=None),
    date_from: datetime | None = Query(default=None),
    date_to: datetime | None = Query(default=None),
) -> PaginatedCheckinsResponse:
    """List the current user's check-ins with optional filters."""
    items, total = await list_user_checkins(
        user,
        session,
        limit=limit,
        offset=offset,
        practice_id=practice_id,
        date_from=date_from,
        date_to=date_to,
    )

    return PaginatedCheckinsResponse(
        items=[
            CheckinResponse.model_validate(c) for c in items
        ],
        total=total,
        limit=limit,
        offset=offset,
    )


@checkins_router.get(
    "/checkins/{checkin_id}",
    response_model=CheckinResponse,
)
async def get_checkin_endpoint(
    checkin_id: UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> CheckinResponse:
    """Get a single check-in owned by the current user (read-only detail)."""
    checkin = await get_checkin(user, checkin_id, session)
    return CheckinResponse.model_validate(checkin)


# ===================================================================
# Feedback endpoints (Phase 8.2)
# ===================================================================


@practices_feedback_router.post(
    "/{practice_id}/feedback",
    response_model=FeedbackResponse,
    status_code=status.HTTP_200_OK,
)
async def upsert_feedback_endpoint(
    practice_id: UUID,
    body: FeedbackRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> FeedbackResponse:
    """Create a post-practice feedback (immutable, once only).

    Feedback cannot be changed once submitted; a repeat submission returns
    409 Conflict. Returns 200 on successful create.
    """
    feedback, _is_new = await upsert_feedback(
        user,
        practice_id,
        rating=body.rating,
        session=session,
        comment=body.comment,
    )
    return FeedbackResponse.model_validate(feedback)


@practices_feedback_router.post(
    "/{practice_id}/reflection",
    response_model=ReflectionResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_reflection_endpoint(
    practice_id: UUID,
    body: ReflectionRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> ReflectionResponse:
    """Record a no-show reflection (BE-108, immutable, once only).

    404 reflection_not_available without a no_show booking for this
    practice; 409 reflection_already_submitted on a repeat.
    """
    reflection = await create_reflection(
        user,
        practice_id,
        session,
        comment=body.comment,
    )
    return ReflectionResponse.model_validate(reflection)


@feedbacks_router.get(
    "/feedbacks",
    response_model=PaginatedFeedbacksResponse,
)
async def list_my_feedbacks_endpoint(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    practice_id: UUID | None = Query(default=None),
    rating: int | None = Query(default=None, ge=1, le=10),
    date_from: datetime | None = Query(default=None),
    date_to: datetime | None = Query(default=None),
) -> PaginatedFeedbacksResponse:
    """List the current user's feedbacks with optional filters."""
    items, total = await list_user_feedbacks(
        user,
        session,
        limit=limit,
        offset=offset,
        practice_id=practice_id,
        rating=rating,
        date_from=date_from,
        date_to=date_to,
    )

    return PaginatedFeedbacksResponse(
        items=[
            FeedbackResponse.model_validate(f) for f in items
        ],
        total=total,
        limit=limit,
        offset=offset,
    )


@feedbacks_router.get(
    "/feedbacks/{feedback_id}",
    response_model=FeedbackResponse,
)
async def get_feedback_endpoint(
    feedback_id: UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> FeedbackResponse:
    """Get a single feedback owned by the current user (read-only detail)."""
    feedback = await get_feedback(user, feedback_id, session)
    return FeedbackResponse.model_validate(feedback)


# ===================================================================
# Diary entry endpoints (Phase 8.3)
# ===================================================================


@diary_router.post(
    "",
    response_model=DiaryEntryResponse,
    status_code=status.HTTP_201_CREATED,
    responses={
        status.HTTP_200_OK: {
            "model": DiaryEntryResponse,
            "description": "The same press again: the entry it made",
        },
    },
)
async def create_diary_entry_endpoint(
    body: CreateDiaryEntryRequest,
    response: Response,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    idempotency_key: str | None = Header(default=None, alias=IDEMPOTENCY_HEADER),
) -> DiaryEntryResponse:
    """Create a new personal diary entry.

    An optional Idempotency-Key names one press (BE-243): the same key and
    body again -- 200 and the first entry; another body, or an entry changed
    since -- 409 idempotency_conflict; blank or over 200 characters -- 422
    idempotency_key_invalid.
    """
    key = optional_idempotency_key(idempotency_key)
    fields = {
        "content": body.content,
        "title": body.title,
        "mood": body.mood,
        "practice_id": body.practice_id,
        "entry_type": body.entry_type,
        "practice_phase": body.practice_phase,
    }
    if key is None:
        entry = await create_diary_entry(user, session=session, **fields)
        return DiaryEntryResponse.model_validate(entry)
    entry, created = await create_or_repeat_diary_entry(
        user, session, idempotency_key=key, **fields,
    )
    if not created:
        response.status_code = status.HTTP_200_OK
    return DiaryEntryResponse.model_validate(entry)


@diary_router.post(
    "/external-activities",
    response_model=ExternalActivityResponse,
    status_code=status.HTTP_201_CREATED,
    responses={
        status.HTTP_200_OK: {
            "model": ExternalActivityResponse,
            "description": "The same press again: the activity it recorded",
        },
    },
)
async def create_external_activity_endpoint(
    body: CreateExternalActivityRequest,
    response: Response,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
    idempotency_key: str | None = Header(default=None, alias=IDEMPOTENCY_HEADER),
) -> ExternalActivityResponse:
    """Record something the person did outside velo.

    DECLARED BEFORE /{entry_id} in this module's diary_router: FastAPI
    matches in declaration order, and a static path losing to a dynamic
    sibling is how "external-activities" would be parsed as an entry id and
    answered with a 422. The GET/PATCH/DELETE on /{entry_id} are further
    down for that reason.

    The activity and its diary event are written in one transaction, so the
    row exists exactly when the timeline entry does; the next
    GET /api/v1/diary/feed already returns it.

    An optional Idempotency-Key names one press (BE-243), as POST /diary's.
    """
    key = optional_idempotency_key(idempotency_key)
    fields = {
        "occurred_at": body.occurred_at,
        "activity_type": body.activity_type.value,
        "mood": body.mood,
        "custom_activity_name": body.custom_activity_name,
        "thoughts": body.thoughts,
    }
    if key is None:
        activity = await create_external_activity(user, session, **fields)
        return ExternalActivityResponse.model_validate(activity)
    activity, created = await create_or_repeat_external_activity(
        user, session, idempotency_key=key, **fields,
    )
    if not created:
        response.status_code = status.HTTP_200_OK
    return ExternalActivityResponse.model_validate(activity)


@diary_router.get(
    "/external-activities/custom-names",
    response_model=CustomActivityNamesResponse,
)
async def list_custom_activity_names_endpoint(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> CustomActivityNamesResponse:
    """The person's own custom activity names, for the composer to offer.

    Declared beside its sibling POST rather than at the end of the module:
    two segments, so it cannot be swallowed by /{entry_id} at any position,
    but a reader looking for the external-activity routes should find them
    together.

    No parameters at all -- not even a limit. The scope is the caller and
    the count is a product decision (owner, 16 September), and neither is
    something a query string should be able to move.
    """
    items = await list_custom_activity_names(user, session)
    return CustomActivityNamesResponse(items=items)


@diary_router.get(
    "",
    response_model=PaginatedDiaryEntriesResponse,
)
async def list_my_diary_entries_endpoint(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    practice_id: UUID | None = Query(default=None),
    mood: int | None = Query(default=None, ge=1, le=10),
    entry_type: Literal["note", "dream"] | None = Query(default=None),
    date_from: datetime | None = Query(default=None),
    date_to: datetime | None = Query(default=None),
) -> PaginatedDiaryEntriesResponse:
    """List the current user's diary entries with optional filters."""
    items, total = await list_user_diary_entries(
        user,
        session,
        limit=limit,
        offset=offset,
        practice_id=practice_id,
        mood=mood,
        entry_type=entry_type,
        date_from=date_from,
        date_to=date_to,
    )

    return PaginatedDiaryEntriesResponse(
        items=[
            DiaryEntryResponse.model_validate(e) for e in items
        ],
        total=total,
        limit=limit,
        offset=offset,
    )


@diary_router.get(
    "/{entry_id}",
    response_model=DiaryEntryResponse,
)
async def get_diary_entry_endpoint(
    entry_id: UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> DiaryEntryResponse:
    """Get a single diary entry owned by the current user."""
    entry = await get_diary_entry(user, entry_id, session)
    return DiaryEntryResponse.model_validate(entry)


@diary_router.patch(
    "/{entry_id}",
    response_model=DiaryEntryResponse,
)
async def update_diary_entry_endpoint(
    entry_id: UUID,
    body: UpdateDiaryEntryRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> DiaryEntryResponse:
    """Update a diary entry owned by the current user.

    Only provided fields are updated. Use clear_* flags to set
    nullable fields (mood, title, practice_id) to null.
    """
    entry = await update_diary_entry(
        user,
        entry_id,
        session,
        content=body.content,
        title=body.title,
        mood=body.mood,
        practice_id=body.practice_id,
        entry_type=body.entry_type,
        practice_phase=body.practice_phase,
        clear_mood=body.clear_mood,
        clear_title=body.clear_title,
        clear_practice=body.clear_practice,
        clear_practice_phase=body.clear_practice_phase,
    )
    await session.refresh(entry)

    return DiaryEntryResponse.model_validate(entry)


@diary_router.delete(
    "/{entry_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_diary_entry_endpoint(
    entry_id: UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> None:
    """Delete a diary entry owned by the current user.

    Soft delete -- the entry is hidden (is_deleted=True) and its timeline
    event drops out of the feed, but the row is retained.
    """
    await delete_diary_entry(user, entry_id, session)


@diary_router.post(
    "/{entry_id}/restore",
    response_model=DiaryEntryResponse,
)
async def restore_diary_entry_endpoint(
    entry_id: UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> DiaryEntryResponse:
    """Restore a soft-deleted diary entry owned by the current user.

    Undo for DELETE: clears is_deleted and brings the timeline event back
    into the feed. 404 if the entry is missing, not owned, or not deleted.
    """
    entry = await restore_diary_entry(user, entry_id, session)
    await session.refresh(entry)
    return DiaryEntryResponse.model_validate(entry)


# ===================================================================
# Diary feed endpoint (Diary redesign iteration -- unified timeline)
# ===================================================================


@diary_feed_router.get(
    "/feed",
    response_model=DiaryFeedResponse,
)
async def list_diary_feed_endpoint(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
    limit: int = Query(
        default=settings.diary_feed_page_size,
        ge=1,
        le=settings.diary_feed_max_page_size,
    ),
    cursor: str | None = Query(
        default=None,
        description=(
            "Opaque cursor from the previous page's next_cursor; "
            "returns events strictly before it, in total order. "
            "Echo it back verbatim -- do not construct or parse it."
        ),
    ),
    category: list[
        Literal["entries", "dreams", "feedbacks", "checkins", "practices"]
    ]
    | None = Query(
        default=None,
        description=(
            "Filter chips. Omit for all. Repeat the param to union "
            "categories, e.g. ?category=checkins&category=feedbacks."
        ),
    ),
    date_from: datetime | None = Query(default=None),
    date_to: datetime | None = Query(default=None),
    search: str | None = Query(default=None, min_length=1),
) -> DiaryFeedResponse:
    """List the current user's unified diary timeline (cursor-paginated).

    Aggregates every projected activity (bookings, practice outcomes,
    check-ins, feedbacks, notes) newest-first. Filter chips map to event
    kinds; search is a case-insensitive match over the denormalized text.
    """
    items, next_cursor = await list_diary_feed(
        user,
        session,
        limit=limit,
        cursor=cursor,
        categories=category,
        date_from=date_from,
        date_to=date_to,
        search=search,
    )

    return DiaryFeedResponse(
        items=[DiaryFeedItem.model_validate(e) for e in items],
        next_cursor=next_cursor,
    )


# ===================================================================
# Practice insights endpoint (Phase 8.4, master-facing)
# ===================================================================


@practices_insights_router.get(
    "/{practice_id}/insights",
    response_model=PracticeInsightsResponse,
)
async def get_practice_insights_endpoint(
    practice_id: UUID,
    master_tuple: tuple[User, MasterProfile] = Depends(
        get_current_master,
    ),
    session: AsyncSession = Depends(get_db_reader),
) -> PracticeInsightsResponse:
    """Get aggregated anonymous insights for a completed practice.

    Master-only: returns mood distribution, rating distribution,
    participant count, and feedback comments count.
    No individual user data is exposed.

    get_current_master gates role (non-master -> 403); the ownership check
    in get_practice_insights (practice.master_id != user.id -> 404) stays
    as the layer that hides which practices exist to a DIFFERENT master.
    """
    user, _profile = master_tuple
    data = await get_practice_insights(user, practice_id, session)
    return PracticeInsightsResponse(**data)


# ===================================================================
# Practice reviews endpoint (E1, master-facing, NON-anonymous)
# ===================================================================


@practices_insights_router.get(
    "/{practice_id}/reviews",
    response_model=PaginatedReviewsResponse,
)
async def list_practice_reviews_endpoint(
    practice_id: UUID,
    master_tuple: tuple[User, MasterProfile] = Depends(
        get_current_master,
    ),
    session: AsyncSession = Depends(get_db_reader),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    attention: bool = Query(
        default=False,
        description=(
            "When true, return only reviews that need attention (rating "
            "1-4, zones 'bad' and 'low') -- the dashboard 'needs "
            "attention' feed."
        ),
    ),
) -> PaginatedReviewsResponse:
    """Master-only: named reviews for a completed practice.

    The de-anonymised counterpart to /insights: same role gate
    (get_current_master -> 403 to a non-master) and ownership check (404 to
    a master who doesn't own this practice), but exposes who left each
    review and what they wrote (name + avatar + comment). Serves both the full
    per-practice list and, with attention=true, the dashboard
    "needs attention" feed.
    """
    user, _profile = master_tuple
    items, total = await list_practice_reviews(
        user,
        practice_id,
        session,
        limit=limit,
        offset=offset,
        attention=attention,
    )

    return PaginatedReviewsResponse(
        items=[ReviewItem(**row) for row in items],
        total=total,
        limit=limit,
        offset=offset,
    )


# ===================================================================
# Practice analytics (BE-78): the «Аналитика по практике» screen
# ===================================================================
#
# get_current_user, not get_current_master: a school's curator may hold
# role='user'. So a reader who is not entitled gets the masked 404 (P-08),
# never the 403 /insights gives a non-master. Who is entitled, the one
# population and the zones-only rule: practice_analytics_service.py header.


@practices_insights_router.get(
    "/{practice_id}/analytics",
    response_model=PracticeAnalyticsResponse,
)
async def get_practice_analytics_endpoint(
    practice_id: UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> PracticeAnalyticsResponse:
    """Header + PRE / review zone distributions over the ATTENDED bookings.

    Readers: the leading master; for a school's practice also its curator and
    its verified masters. Anyone else -> 404; entitled but not completed ->
    400.
    """
    return PracticeAnalyticsResponse(
        **await get_practice_analytics(user, practice_id, session)
    )


@practices_insights_router.get(
    "/{practice_id}/analytics/pairs",
    response_model=PaginatedPracticeAnalyticsPairs,
)
async def list_practice_analytics_pairs_endpoint(
    practice_id: UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> PaginatedPracticeAnalyticsPairs:
    """«Пришёл -> ушёл»: attendees with a PRE check-in AND a review, as zones."""
    items, total = await list_practice_analytics_pairs(
        user, practice_id, session, limit=limit, offset=offset,
    )
    return PaginatedPracticeAnalyticsPairs(
        items=[PracticeAnalyticsPair(**row) for row in items],
        total=total,
        limit=limit,
        offset=offset,
    )


@practices_insights_router.get(
    "/{practice_id}/analytics/reviews",
    response_model=PaginatedPracticeAnalyticsReviews,
)
async def list_practice_analytics_reviews_endpoint(
    practice_id: UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> PaginatedPracticeAnalyticsReviews:
    """Reviews with text from attendees, newest first."""
    items, total = await list_practice_analytics_reviews(
        user, practice_id, session, limit=limit, offset=offset,
    )
    return PaginatedPracticeAnalyticsReviews(
        items=[PracticeAnalyticsReview(**row) for row in items],
        total=total,
        limit=limit,
        offset=offset,
    )
