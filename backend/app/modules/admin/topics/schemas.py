# =============================================================================
# VELO Backend -- Admin: the list of topics (BE-314)
# =============================================================================
#
# A label is cut at its edges and is 1..100 long after the cut; its
# uniqueness without regard to case is the database's (uq_topics_label_lower,
# topics/models.py) -- a twin is 409 topic_label_taken. display_order is
# 0..10000. Every value of a change is optional and none is nullable: a
# value not named stays as it is, a null is a 422 (the columns are NOT NULL).
# =============================================================================
from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

TopicLabel = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=100),
]
TopicOrder = Annotated[int, Field(ge=0, le=10_000)]


class AdminTopic(BaseModel):
    """One topic as the admin sees it, the hidden ones included."""

    id: UUID
    label: str
    display_order: int
    is_active: bool

    model_config = {"from_attributes": True}


class AdminTopicList(BaseModel):
    """GET /api/v1/admin/topics -- every topic, in the list's order."""

    topics: list[AdminTopic]


class CreateTopicRequest(BaseModel):
    """POST /api/v1/admin/topics -- a new topic, shown at once."""

    model_config = ConfigDict(extra="forbid")

    label: TopicLabel
    display_order: TopicOrder = 0


class UpdateTopicRequest(BaseModel):
    """PATCH /api/v1/admin/topics/{id} -- any of the three, by name.

    is_active=false hides the topic, true shows it again; there is no
    delete."""

    model_config = ConfigDict(extra="forbid")

    label: TopicLabel = Field(default=None)
    display_order: TopicOrder = Field(default=None)
    is_active: bool = Field(default=None)
