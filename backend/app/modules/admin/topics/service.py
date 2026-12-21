# =============================================================================
# VELO Backend -- Admin: keeping the list of topics (BE-314)
# =============================================================================
#
# Add, rename, reorder, hide and show again; no delete (topics/models.py).
# Every change is audited with what it changed.
# =============================================================================
from typing import Any
from uuid import UUID

import structlog
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import record_audit
from app.core.exceptions import ConflictError, NotFoundError
from app.modules.topics.models import Topic
from app.modules.users.models import User

logger = structlog.get_logger()


async def _flush_or_twin(session: AsyncSession, label: str) -> None:
    """Flush; a label taken by another topic, whatever its case -> 409."""
    try:
        async with session.begin_nested():
            await session.flush()
    except IntegrityError:
        raise ConflictError(
            f"A topic labelled '{label}' already exists",
            code="topic_label_taken",
        ) from None


async def create_topic(
    *,
    label: str,
    display_order: int,
    admin: User,
    session: AsyncSession,
) -> Topic:
    """A new shown topic."""
    topic = Topic(label=label, display_order=display_order, is_active=True)
    session.add(topic)
    await _flush_or_twin(session, label)
    await record_audit(
        event="topic_created",
        actor_id=admin.id,
        actor_type="admin",
        target_type="topic",
        target_id=topic.id,
        data={"label": label, "display_order": display_order},
        session=session,
    )
    logger.info("topic_created", topic_id=str(topic.id), admin_id=str(admin.id))
    return topic


async def update_topic(
    topic_id: UUID,
    change: dict[str, Any],
    *,
    admin: User,
    session: AsyncSession,
) -> Topic:
    """Apply the named values; nothing changed -> nothing audited."""
    topic = await session.get(Topic, topic_id, with_for_update=True)
    if topic is None:
        raise NotFoundError("Topic not found", code="topic_not_found")
    changed = {
        name: {"from": getattr(topic, name), "to": value}
        for name, value in change.items()
        if getattr(topic, name) != value
    }
    for name, value in change.items():
        setattr(topic, name, value)
    if not changed:
        return topic
    await _flush_or_twin(session, topic.label)
    await record_audit(
        event="topic_updated",
        actor_id=admin.id,
        actor_type="admin",
        target_type="topic",
        target_id=topic.id,
        data=changed,
        session=session,
    )
    logger.info(
        "topic_updated",
        topic_id=str(topic.id),
        admin_id=str(admin.id),
        fields=sorted(changed),
    )
    return topic
