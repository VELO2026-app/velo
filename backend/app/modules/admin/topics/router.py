# =============================================================================
# VELO Backend -- Admin: the list of topics (BE-314)
# =============================================================================
#
#   GET   /api/v1/admin/topics       -- every topic, the hidden ones too
#   POST  /api/v1/admin/topics       -- a new topic
#   PATCH /api/v1/admin/topics/{id}  -- label / display_order / is_active
# =============================================================================
from uuid import UUID

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader, get_db_session
from app.modules.admin.topics.schemas import (
    AdminTopic,
    AdminTopicList,
    CreateTopicRequest,
    UpdateTopicRequest,
)
from app.modules.admin.topics.service import create_topic, update_topic
from app.modules.auth.dependencies import get_current_admin
from app.modules.topics.service import list_topics
from app.modules.users.models import User

router = APIRouter(prefix="/topics")


@router.get("", response_model=AdminTopicList)
async def list_topics_endpoint(
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> AdminTopicList:
    """Every topic, the hidden ones too, in the list's order."""
    topics = await list_topics(session, shown_only=False)
    return AdminTopicList(
        topics=[AdminTopic.model_validate(topic) for topic in topics],
    )


@router.post(
    "",
    response_model=AdminTopic,
    status_code=status.HTTP_201_CREATED,
)
async def create_topic_endpoint(
    body: CreateTopicRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> AdminTopic:
    """Add a topic; a label taken whatever its case -> 409."""
    topic = await create_topic(
        label=body.label,
        display_order=body.display_order,
        admin=admin,
        session=session,
    )
    return AdminTopic.model_validate(topic)


@router.patch("/{topic_id}", response_model=AdminTopic)
async def update_topic_endpoint(
    topic_id: UUID,
    body: UpdateTopicRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> AdminTopic:
    """Rename, reorder, hide or show again -- only the values named."""
    topic = await update_topic(
        topic_id,
        body.model_dump(exclude_unset=True),
        admin=admin,
        session=session,
    )
    return AdminTopic.model_validate(topic)
