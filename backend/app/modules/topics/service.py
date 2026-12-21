# =============================================================================
# VELO Backend -- Topics: reading the list and THE rule of a master's topics
# =============================================================================
#
# resolve_topic_ids is the one rule every writer of data.profile.topic_ids
# goes through -- the application, the master himself, the admin (BE-314
# gate, B-2):
#   - the sent list is the SHOWN part: every id must be a shown topic, else
#     422 topic_unavailable naming the bad ids;
#   - a repeated id counts once;
#   - the hidden topics the master already holds are carried over -- he can
#     neither see them in the choice nor send them back, and they must come
#     back when the topic is shown again;
#   - with master_topics_enabled at least one shown topic, else 422
#     topics_required (so the last one cannot be removed).
#
# Readers never trust a held id to be shown: every reader joins the list
# (shown_topic_ids, shown_topic_refs, the catalog's facet in
# practices/listing_service.py), so a hidden topic simply drops out.
# =============================================================================
from collections.abc import Iterable, Sequence
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import VeloError
from app.modules.topics.models import Topic
from app.modules.topics.schemas import TopicRef

# The order of every list of topics: the admin's, then the label. No third
# key: labels are unique (topics/models.py), so no two rows tie on both.
TOPIC_ORDER = (Topic.display_order, Topic.label)


async def list_topics(
    session: AsyncSession,
    *,
    shown_only: bool,
) -> list[Topic]:
    """The list in its order; the hidden rows too unless shown_only."""
    stmt = select(Topic).order_by(*TOPIC_ORDER)
    if shown_only:
        stmt = stmt.where(Topic.is_active.is_(True))
    return list((await session.execute(stmt)).scalars().all())


def _ids(values: Iterable[UUID | str]) -> list[UUID]:
    """Distinct ids, first occurrence first."""
    seen: dict[UUID, None] = {}
    for value in values:
        seen.setdefault(value if isinstance(value, UUID) else UUID(value))
    return list(seen)


async def shown_topic_refs(
    session: AsyncSession,
    held: Sequence[UUID | str],
) -> list[TopicRef]:
    """The shown topics among `held`, {id, label} in the list's order."""
    ids = _ids(held)
    if not ids:
        return []
    rows = await session.execute(
        select(Topic.id, Topic.label)
        .where(Topic.id.in_(ids), Topic.is_active.is_(True))
        .order_by(*TOPIC_ORDER)
    )
    return [TopicRef(id=row.id, label=row.label) for row in rows]


async def shown_topic_ids(
    session: AsyncSession,
    held: Sequence[UUID | str],
) -> list[UUID]:
    """The shown topics among `held`, in the list's order."""
    return [ref.id for ref in await shown_topic_refs(session, held)]


async def resolve_topic_ids(
    session: AsyncSession,
    *,
    sent: Sequence[UUID],
    held: Sequence[UUID | str],
    required: bool,
) -> list[str]:
    """What a writer stores as data.profile.topic_ids (module header)."""
    wanted = _ids(sent)
    if wanted:
        shown = set(
            (
                await session.execute(
                    select(Topic.id).where(
                        Topic.id.in_(wanted),
                        Topic.is_active.is_(True),
                    )
                )
            ).scalars()
        )
        bad = [topic_id for topic_id in wanted if topic_id not in shown]
        if bad:
            raise VeloError(
                "Only shown topics can be chosen",
                code="topic_unavailable",
                status_code=422,
                extra={"topic_ids": [str(topic_id) for topic_id in bad]},
            )
    elif required:
        raise VeloError(
            "At least one topic is required",
            code="topics_required",
            status_code=422,
        )

    kept = _ids(held)
    hidden: list[UUID] = []
    if kept:
        hidden = list(
            (
                await session.execute(
                    select(Topic.id)
                    .where(Topic.id.in_(kept), Topic.is_active.is_(False))
                    .order_by(*TOPIC_ORDER)
                )
            ).scalars()
        )
    return [str(topic_id) for topic_id in _ids([*wanted, *hidden])]
