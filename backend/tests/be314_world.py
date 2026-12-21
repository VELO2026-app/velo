# =============================================================================
# VELO -- Tests: the world of BE-314 / BE-393 / BE-395 / BE-341 / BE-391
# =============================================================================
#
# Helpers of the four test files of the delivery: an admin, a verified master
# made straight in the store (role + verified profile, the way the guest
# tests do), topics made through the admin's API, and the cleanup of this
# delivery's topics -- every label starts with TOPIC_PREFIX, so a run never
# touches a topic it did not make.
# =============================================================================
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from httpx import AsyncClient
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.masters.models import MasterProfile
from app.modules.topics.models import Topic
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, login_user

TOPIC_PREFIX = "T314 "
TOPICS_URL = "/api/v1/topics"
ADMIN_TOPICS_URL = "/api/v1/admin/topics"
ME_URL = "/api/v1/masters/me"
APPLY_URL = "/api/v1/masters/apply"
PRACTICES_URL = "/api/v1/practices"
ADMIN_SETTINGS_URL = "/api/v1/admin/settings"


def admin_profile_url(user_id: str | UUID) -> str:
    return f"/api/v1/admin/masters/{user_id}/profile"


def admin_detail_url(user_id: str | UUID) -> str:
    return f"/api/v1/admin/masters/{user_id}"


def public_url(user_id: str | UUID) -> str:
    return f"/api/v1/masters/{user_id}"


async def clean_topics(session: AsyncSession) -> None:
    await session.execute(delete(Topic).where(Topic.label.like(f"{TOPIC_PREFIX}%")))
    await session.commit()


async def person(client: AsyncClient, telegram_id: int, name: str = "Person") -> dict:
    """A signed-in person: {"id", "h"}."""
    auth = await login_user(client, telegram_id=telegram_id, first_name=name)
    return {"id": auth["user"]["id"], "h": auth_headers(auth["session_token"])}


async def admin(
    client: AsyncClient, db_session: AsyncSession, telegram_id: int
) -> dict:
    who = await person(client, telegram_id, "Admin")
    user = await db_session.get(User, UUID(who["id"]))
    user.role = UserRole.ADMIN.value
    await db_session.commit()
    return await person(client, telegram_id, "Admin")


async def master(
    client: AsyncClient,
    db_session: AsyncSession,
    telegram_id: int,
    **profile: object,
) -> dict:
    """A verified master whose data.profile holds `profile` as given."""
    who = await person(client, telegram_id, "Master")
    user = await db_session.get(User, UUID(who["id"]))
    user.role = UserRole.MASTER.value
    db_session.add(
        MasterProfile(
            user_id=user.id,
            data={
                "account": {"status": "verified"},
                "profile": {"display_name": f"M{telegram_id}", **profile},
            },
        )
    )
    await db_session.commit()
    return await person(client, telegram_id, "Master")


async def stored_profile(db_session: AsyncSession, user_id: str | UUID) -> dict:
    db_session.expire_all()
    profile = await db_session.get(MasterProfile, UUID(str(user_id)))
    return dict(profile.data.get("profile") or {})


async def topic(
    client: AsyncClient,
    admin_h: dict,
    name: str,
    *,
    order: int = 0,
) -> str:
    """A shown topic labelled TOPIC_PREFIX + name + a tail; its id."""
    resp = await client.post(
        ADMIN_TOPICS_URL,
        headers=admin_h,
        json={
            "label": f"{TOPIC_PREFIX}{name} {uuid4().hex[:6]}",
            "display_order": order,
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


async def hide(
    client: AsyncClient, admin_h: dict, topic_id: str, hidden: bool = True
) -> None:
    resp = await client.patch(
        f"{ADMIN_TOPICS_URL}/{topic_id}",
        headers=admin_h,
        json={"is_active": not hidden},
    )
    assert resp.status_code == 200, resp.text


async def published_practice(client: AsyncClient, master_h: dict, title: str) -> str:
    """A free public practice of the master, scheduled in two days."""
    resp = await client.post(
        PRACTICES_URL,
        headers=master_h,
        json={
            "practice_type": "live",
            "direction": "meditation",
            "difficulty": "beginner",
            "title": title,
            "scheduled_at": (datetime.now(UTC) + timedelta(hours=48)).isoformat(),
            "duration_minutes": 60,
            "timezone": "Europe/Moscow",
            "is_free": True,
            "price_cents": 0,
        },
    )
    assert resp.status_code == 201, resp.text
    practice_id = resp.json()["id"]
    publish = await client.patch(
        f"{PRACTICES_URL}/{practice_id}",
        headers=master_h,
        json={"status": "scheduled"},
    )
    assert publish.status_code == 200, publish.text
    return practice_id


def apply_body(**over: object) -> dict:
    """An application; `profile_*` / `experience_*` keys override."""
    profile: dict = {"display_name": "Applicant", "email": None, "phone": None}
    experience: dict = {
        "methods": ["Медитация"],
        "experience_years": 3,
        "certifications": [],
    }
    for key, value in over.items():
        part, _, name = key.partition("_")
        (profile if part == "profile" else experience)[name] = value
    return {"profile": profile, "experience": experience, "documents": []}
