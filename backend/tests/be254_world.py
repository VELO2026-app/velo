# =============================================================================
# VELO -- Tests: the world of BE-254 and the cards delivered with it
# =============================================================================
#
# People, schools, directions and practices written straight into the store:
# the files that import this one test what the admin READS, and two of the
# states they need (a private direction, a nameless person) have no short way
# through the API. The tables are shared by the whole suite, so every name
# here carries MARK -- a word no other test writes -- and an exact count is
# always asked under a filter that holds it.
# =============================================================================
from datetime import UTC, datetime, timedelta
from uuid import UUID

from httpx import AsyncClient
from sqlalchemy import delete, select

from app.core.database import get_session_factory
from app.modules.masters.models import MasterProfile
from app.modules.practices.models import Practice
from app.modules.practices.taxonomy_models import TaxonomyDirection, TaxonomyStyle
from app.modules.schools.models import School, SchoolMember
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, login_user

MARK = "Quillon"
DIRECTION_PREFIX = "t254_"


async def person(
    client: AsyncClient,
    telegram_id: int,
    first: str | None = "Person",
    last: str | None = None,
    *,
    role: UserRole = UserRole.USER,
    username: str | None = None,
    phone: str | None = None,
    profile: dict | None = None,
    status: str = "verified",
    created_days_ago: float | None = None,
    is_active: bool = True,
) -> dict:
    """A signed-in person {"id", "h"}; `profile` makes him a master of
    `status` with that data.profile, under the name "Test Master" unless it
    has one: no master is without a name (BE-127)."""
    auth = await login_user(client, telegram_id=telegram_id)
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        user = await s.get(User, uid)
        user.role = role.value
        user.first_name, user.last_name = first, last
        user.is_active = is_active
        user.set_jsonb(
            "credentials",
            {
                **(user.credentials or {}),
                "telegram_username": username,
                **({} if phone is None else {"phone": phone}),
            },
        )
        if created_days_ago is not None:
            user.created_at = datetime.now(UTC) - timedelta(days=created_days_ago)
        if profile is not None:
            s.add(
                MasterProfile(
                    user_id=uid,
                    data={
                        "account": {"status": status},
                        "profile": {"display_name": "Test Master", **profile},
                    },
                )
            )
        await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


async def admin(client: AsyncClient, telegram_id: int) -> dict:
    return await person(client, telegram_id, "Console", role=UserRole.ADMIN)


async def school(curator: dict, name: str, *, masters=(), students=()) -> UUID:
    async with get_session_factory()() as s:
        row = School(curator_user_id=curator["id"], name=name)
        s.add(row)
        await s.flush()
        for kind, people in (("master", masters), ("student", students)):
            for who in people:
                s.add(SchoolMember(school_id=row.id, user_id=who["id"], kind=kind))
        await s.commit()
        return row.id


async def direction(
    value: str,
    label: str,
    *,
    styles: dict[str, str] | None = None,
    owner: dict | None = None,
    is_active: bool = True,
) -> UUID:
    async with get_session_factory()() as s:
        row = TaxonomyDirection(
            value=DIRECTION_PREFIX + value,
            label=label,
            is_active=is_active,
            master_id=None if owner is None else owner["id"],
        )
        s.add(row)
        await s.flush()
        for style, style_label in (styles or {}).items():
            s.add(TaxonomyStyle(direction_id=row.id, value=style, label=style_label))
        await s.commit()
        return row.id


async def clean_directions() -> None:
    async with get_session_factory()() as s:
        ours = TaxonomyDirection.value.startswith(DIRECTION_PREFIX, autoescape=True)
        await s.execute(
            delete(TaxonomyStyle).where(
                TaxonomyStyle.direction_id.in_(
                    select(TaxonomyDirection.id).where(ours)
                )
            )
        )
        await s.execute(delete(TaxonomyDirection).where(ours))
        await s.commit()


async def practice(
    master: dict,
    title: str,
    scheduled_at: datetime,
    *,
    status: str = "scheduled",
    practice_type: str = "live",
    of: str | None = None,
    style: str | None = None,
    price_cents: int = 0,
) -> UUID:
    taxonomy = {}
    if of is not None:
        taxonomy["direction"] = DIRECTION_PREFIX + of
    if style is not None:
        taxonomy["style"] = style
    async with get_session_factory()() as s:
        row = Practice(
            master_id=master["id"],
            practice_type=practice_type,
            status=status,
            title=title,
            scheduled_at=scheduled_at,
            duration_minutes=60,
            timezone="Europe/Kyiv",
            max_participants=10,
            is_free=price_cents == 0,
            price_cents=price_cents,
            data={"taxonomy": taxonomy},
        )
        s.add(row)
        await s.commit()
        return row.id
