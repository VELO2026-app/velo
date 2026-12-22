# =============================================================================
# VELO -- Tests: a company, its curator, its people and an admin
# =============================================================================
# Shared by the files of one delivery: the company's link (BE-375) and the note
# about an employee (BE-392). People come from tests/be254_world.py.
# =============================================================================
from dataclasses import dataclass
from uuid import UUID, uuid4

from httpx import AsyncClient
from sqlalchemy import select

from app.core.audit import AuditLog
from app.core.database import get_session_factory
from app.modules.schools.models import School, SchoolEvent, SchoolMember
from app.modules.users.models import User, UserRole
from tests.be254_world import admin, person

ADMIN_SCHOOLS = "/api/v1/admin/schools"


@dataclass
class World:
    boss: dict
    curator: dict
    master: dict
    ihor: dict
    marta: dict
    company: UUID


async def new_school(curator: dict, *, closed: bool = True) -> UUID:
    async with get_session_factory()() as s:
        row = School(
            curator_user_id=curator["id"],
            name=f"Company {uuid4().hex[:8]}",
            is_closed=closed,
        )
        s.add(row)
        await s.commit()
        return row.id


async def add_member(school_id: UUID, who: dict, kind: str = "student") -> None:
    async with get_session_factory()() as s:
        s.add(SchoolMember(school_id=school_id, user_id=who["id"], kind=kind))
        await s.commit()


async def give_email(who: dict, address: str) -> None:
    async with get_session_factory()() as s:
        user = await s.get(User, who["id"])
        user.email = address
        user.email_verified_at = user.created_at
        await s.commit()


async def build(client: AsyncClient, first_tid: int) -> World:
    """Six telegram ids from first_tid on."""
    boss = await admin(client, first_tid)
    curator = await person(
        client, first_tid + 1, "Kurator", role=UserRole.MASTER, profile={},
    )
    master = await person(
        client, first_tid + 2, "Iryna", role=UserRole.MASTER, profile={},
    )
    ihor = await person(client, first_tid + 3, "Ihor", "Bondar")
    marta = await person(client, first_tid + 4, "Marta", "Lysenko")
    company = await new_school(curator)
    await add_member(company, master, "master")
    await add_member(company, ihor)
    await add_member(company, marta)
    return World(boss, curator, master, ihor, marta, company)


async def audits(who: dict) -> list[AuditLog]:
    """What this admin did, the first first."""
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(AuditLog)
                    .where(AuditLog.actor_id == who["id"])
                    .order_by(AuditLog.created_at)
                )
            ).scalars()
        )


async def journal(school_id: UUID) -> list[SchoolEvent]:
    """The school's journal, the first line first."""
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(SchoolEvent)
                    .where(SchoolEvent.school_id == school_id)
                    .order_by(SchoolEvent.seq)
                )
            ).scalars()
        )


async def as_user(session, who: dict) -> User:
    return await session.get(User, who["id"])
