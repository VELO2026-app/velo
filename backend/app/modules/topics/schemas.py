# =============================================================================
# VELO Backend -- Topics: what the app reads (BE-314)
# =============================================================================
from uuid import UUID

from pydantic import BaseModel


class TopicRef(BaseModel):
    """One shown topic: its id and its label, nothing of the admin's."""

    id: UUID
    label: str

    model_config = {"from_attributes": True}


class TopicListResponse(BaseModel):
    """GET /api/v1/topics -- the shown topics, in the admin's order."""

    topics: list[TopicRef]
