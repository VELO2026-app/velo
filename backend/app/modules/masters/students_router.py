# =============================================================================
# VELO Backend -- Master Students Router (E5, tag/block P1 PROMPT №590,
# tag-palette + per-student groups P3 PROMPT №592)
# =============================================================================
#
# Master-facing "my students" CRM aggregate + the per-student tag/block
# annotation (groups feature P1) + two small P3 addenda.
#
# ENDPOINTS:
#   GET    /api/v1/masters/me/students                -- searchable, paginated list
#   GET    /api/v1/masters/me/students/{id}            -- per-student detail aggregate
#   PUT    /api/v1/masters/me/students/{id}/tag        -- upsert/clear the tag
#   POST   /api/v1/masters/me/students/{id}/block      -- block, cancel/refund future
#   DELETE /api/v1/masters/me/students/{id}/block      -- unblock
#   GET    /api/v1/masters/me/tags                     -- P3: distinct tag palette
#   GET    /api/v1/masters/me/students/{id}/groups     -- P3: this student's groups
#   POST   /api/v1/masters/me/students/invite          -- BE-370: the link into
#                                                         my students (get/create)
#   POST   /api/v1/masters/me/students/invite/reset    -- BE-370: a new link
#   POST   /api/v1/masters/students/join               -- BE-370: a person joins
#                                                         by a master's link
#
# Mounted as a SEPARATE router (like finance) so the dynamic /{user_id} route
# on the main masters router (single-segment) never shadows these two-segment
# /me/students* paths. The static /me/students is declared before the dynamic
# /me/students/{student_id}; the /tag, /block and /groups sub-paths never
# collide with the bare {student_id} route (different path shapes, matched by
# FastAPI on path+method). /me/tags is its own top-level static path, no
# collision with anything.
#
# The two /me/students/invite paths are static and declared before the
# dynamic /me/students/{student_id}; no route on {student_id} takes POST at
# one segment, and /invite/reset is not .../block (FastAPI matches the
# literal). /students/join is two segments under the prefix, no /me: the
# main masters router's dynamic route is GET /{user_id}, one segment.
#
# AUTH: get_current_master on all endpoints (verified master only), except
# POST /students/join -- get_current_user: any signed-in person may join.
# SESSION: get_db_reader for every GET (read-only), get_db_session for the
# tag/block mutations (P-01 -- router flushes, service never commits).
# =============================================================================

from uuid import UUID

import structlog
from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader, get_db_session
from app.modules.auth.dependencies import get_current_master, get_current_user
from app.modules.masters.groups_schemas import (
    BlockStudentResponse,
    DistinctTagsResponse,
    SetStudentTagRequest,
    StudentGroupItem,
    StudentGroupsResponse,
    StudentTagResponse,
)
from app.modules.masters.groups_service import (
    block_student,
    get_or_create_student_invite,
    join_student_invite,
    list_distinct_tags,
    list_student_custom_groups,
    reset_student_invite,
    set_student_tag,
    unblock_student,
)
from app.modules.masters.models import MasterProfile
from app.modules.masters.students_schemas import (
    JoinStudentInviteRequest,
    JoinStudentInviteResponse,
    PaginatedStudentsResponse,
    StudentDetailResponse,
    StudentInviteResponse,
    StudentListItem,
)
from app.modules.masters.students_service import (
    get_master_student_detail,
    list_master_students,
)
from app.modules.users.models import User

logger = structlog.get_logger()

router = APIRouter(prefix="/api/v1/masters", tags=["master-students"])


@router.get("/me/students", response_model=PaginatedStudentsResponse)
async def list_my_students_endpoint(
    search: str | None = Query(default=None, min_length=1, max_length=100),
    master_tuple: tuple[User, MasterProfile] = Depends(get_current_master),
    session: AsyncSession = Depends(get_db_reader),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> PaginatedStudentsResponse:
    """List my students: users with >= 1 attended booking on my practices,
    and those who joined by my link (BE-370, with 0 practices). Optional
    case-insensitive name search; most-attended first.
    """
    user, _profile = master_tuple
    items, total = await list_master_students(
        user.id, session, search=search, limit=limit, offset=offset,
    )
    return PaginatedStudentsResponse(
        items=[StudentListItem(**item) for item in items],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.post("/me/students/invite", response_model=StudentInviteResponse)
async def get_student_invite_endpoint(
    master_tuple: tuple[User, MasterProfile] = Depends(get_current_master),
    session: AsyncSession = Depends(get_db_session),
) -> StudentInviteResponse:
    """My one link into my students (BE-370): created on the first call,
    the same url on every later one. 503 bot_url_not_configured without
    telegram_bot_url.
    """
    user, _profile = master_tuple
    url = await get_or_create_student_invite(user.id, session)
    await session.flush()
    return StudentInviteResponse(invite_url=url)


@router.post("/me/students/invite/reset", response_model=StudentInviteResponse)
async def reset_student_invite_endpoint(
    master_tuple: tuple[User, MasterProfile] = Depends(get_current_master),
    session: AsyncSession = Depends(get_db_session),
) -> StudentInviteResponse:
    """A new link into my students (BE-370): the old one stops working,
    who already came by it stays. Made if there was none. 503
    bot_url_not_configured without telegram_bot_url.
    """
    user, _profile = master_tuple
    url = await reset_student_invite(user.id, session)
    await session.flush()
    return StudentInviteResponse(invite_url=url)


@router.post("/students/join", response_model=JoinStudentInviteResponse)
async def join_student_invite_endpoint(
    body: JoinStudentInviteRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> JoinStudentInviteResponse:
    """Join by a master's link into his students (BE-370): the person is
    now his student; the same answer on a repeat. 404 for a token no link
    has and for the link of someone no longer a verified master; 403 when
    the master has blocked the person; 409 own_invite for the master
    himself.
    """
    result = await join_student_invite(user.id, body.token, session)
    await session.flush()
    return JoinStudentInviteResponse(**result)


@router.get("/me/students/{student_id}", response_model=StudentDetailResponse)
async def get_my_student_endpoint(
    student_id: UUID,
    master_tuple: tuple[User, MasterProfile] = Depends(get_current_master),
    session: AsyncSession = Depends(get_db_reader),
) -> StudentDetailResponse:
    """Per-student detail: counts, hours, satisfaction, recent activity.

    404 for anyone with no link to this master (BE-46: a booking, a
    waitlist entry, his group, a conversation, or his own block made with
    a link) -- the same 404 as for an id with no user behind it. Opens for
    this master's own lawful block (T24-20, PROMPT №638) -- response.blocked
    tells the caller.
    """
    user, _profile = master_tuple
    data = await get_master_student_detail(user.id, student_id, session)
    return StudentDetailResponse(**data)


@router.put("/me/students/{student_id}/tag", response_model=StudentTagResponse)
async def set_student_tag_endpoint(
    student_id: UUID,
    body: SetStudentTagRequest,
    master_tuple: tuple[User, MasterProfile] = Depends(get_current_master),
    session: AsyncSession = Depends(get_db_session),
) -> StudentTagResponse:
    """Upsert the single tag for this student (null clears it).

    404 if student_id is not linked to this master (BE-46: a booking, a
    waitlist entry, his group, or an existing conversation) -- the same 404
    as for an id with no user behind it.
    """
    user, _profile = master_tuple
    tag = await set_student_tag(user.id, student_id, body.tag, session)
    await session.flush()
    return StudentTagResponse(student_user_id=student_id, tag=tag)


@router.post("/me/students/{student_id}/block", response_model=BlockStudentResponse)
async def block_student_endpoint(
    student_id: UUID,
    master_tuple: tuple[User, MasterProfile] = Depends(get_current_master),
    session: AsyncSession = Depends(get_db_session),
) -> BlockStudentResponse:
    """Block: sets blocked_at, drops the student from every custom group,
    and cancels+refunds their FUTURE confirmed bookings on this master's
    practices (refund via the existing refund_booking() path -- no new
    money movement). 404 if student_id is not linked to this master
    (BE-46: a booking, a waitlist entry, his group, or an existing
    conversation) -- the same 404 as for an id with no user behind it.
    """
    user, _profile = master_tuple
    result = await block_student(user.id, student_id, session)
    await session.flush()
    return BlockStudentResponse(
        student_user_id=student_id,
        blocked_at=result["blocked_at"],
        cancelled_bookings_count=result["cancelled_bookings_count"],
    )


@router.delete("/me/students/{student_id}/block", status_code=204)
async def unblock_student_endpoint(
    student_id: UUID,
    master_tuple: tuple[User, MasterProfile] = Depends(get_current_master),
    session: AsyncSession = Depends(get_db_session),
) -> None:
    """Unblock: clears blocked_at. The student returns to «Ученики»
    automatically (derived) -- custom-group memberships are NOT restored,
    the tag is kept. 404 if the student isn't currently blocked.
    """
    user, _profile = master_tuple
    await unblock_student(user.id, student_id, session)
    await session.flush()


@router.get("/me/tags", response_model=DistinctTagsResponse)
async def list_my_tags_endpoint(
    master_tuple: tuple[User, MasterProfile] = Depends(get_current_master),
    session: AsyncSession = Depends(get_db_reader),
) -> DistinctTagsResponse:
    """P3 addendum (PROMPT №592): every distinct tag this master has used,
    alphabetical. Closes the P2 tag-palette gap (AddTagSheet used to derive
    its palette from whatever page of members happened to be loaded)."""
    user, _profile = master_tuple
    tags = await list_distinct_tags(user.id, session)
    return DistinctTagsResponse(tags=tags)


@router.get("/me/students/{student_id}/groups", response_model=StudentGroupsResponse)
async def list_student_groups_endpoint(
    student_id: UUID,
    master_tuple: tuple[User, MasterProfile] = Depends(get_current_master),
    session: AsyncSession = Depends(get_db_reader),
) -> StudentGroupsResponse:
    """P3 addendum (PROMPT №592): the CUSTOM groups this student is in for
    this master (powers the profile's group chips). Never includes the two
    virtuals -- they aren't membership rows."""
    user, _profile = master_tuple
    groups = await list_student_custom_groups(user.id, student_id, session)
    return StudentGroupsResponse(
        groups=[StudentGroupItem(id=g.id, name=g.name) for g in groups],
    )
