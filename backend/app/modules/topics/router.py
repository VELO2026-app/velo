# =============================================================================
# VELO Backend -- Topics: GET /api/v1/topics (BE-314)
# =============================================================================
#
# The shown topics, in the admin's order, to any signed-in person: a master
# picks from them in the application and in his profile, a client filters
# the catalog by them. The hidden ones -- only the admin's list
# (GET /api/v1/admin/topics).
# =============================================================================
from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader
from app.modules.auth.dependencies import get_current_user
from app.modules.topics.schemas import TopicListResponse, TopicRef
from app.modules.topics.service import list_topics
from app.modules.users.models import User

router = APIRouter(prefix="/api/v1/topics", tags=["topics"])


@router.get("", response_model=TopicListResponse)
async def list_shown_topics_endpoint(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> TopicListResponse:
    """The shown topics, in the admin's order."""
    topics = await list_topics(session, shown_only=True)
    return TopicListResponse(
        topics=[TopicRef.model_validate(topic) for topic in topics],
    )
