# =============================================================================
# VELO -- BE-420: who may read a practice by its id -- the detail and the
# price's preview, one rule (practices/service.py assert_practice_readable)
# =============================================================================
# telegram_id band: 83200-83239.
#
# The grid is the gate's: every person against every shape of a practice,
# the answer written down and asked of BOTH reads. The preview answered an
# outsider the price of an open draft and of a deleted practice until BE-420,
# and hid from a curator and from who holds a booking what the detail shows.
# =============================================================================
from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session_factory
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.masters.groups_models import MasterStudent
from app.modules.payments.models import Purchase
from app.modules.practices.models import Practice
from app.modules.promos.models import Promo
from app.modules.schools.models import School
from app.modules.users.models import UserRole
from tests.be254_world import admin, person
from tests.helpers import InstanceValues, full_cleanup_range

BAND_MIN, BAND_MAX = 83200, 83239
MASTER, CURATOR, STRANGER, HOLDER, BLOCKED, BLOCKED_HOLDER, PENDING, ADMIN = range(
    83200, 83208
)

PRACTICES = "/api/v1/practices"
PRICE = 150_000
CODE = "BE420TEN"

PEOPLE = (
    "master", "curator", "stranger", "holder", "blocked", "blocked_holder",
    "pending", "admin",
)
PUBLISHED = ("scheduled", "live", "completed", "cancelled")
MANAGERS = {"master", "curator"}


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    """The people of the grid and the curator's school."""
    people = {
        "master": await person(
            client, MASTER, "Анна", "Смирнова", role=UserRole.MASTER, profile={},
        ),
        "curator": await person(
            client, CURATOR, "Куратор", role=UserRole.MASTER, profile={},
        ),
        "stranger": await person(client, STRANGER, "Чужой"),
        "holder": await person(client, HOLDER, "Записан"),
        "blocked": await person(client, BLOCKED, "Закрыт"),
        "blocked_holder": await person(client, BLOCKED_HOLDER, "Закрыт с записью"),
        "pending": await person(client, PENDING, "Ждёт"),
        "admin": await admin(client, ADMIN),
    }
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=people["curator"]["id"], name=f"S{uuid4().hex[:8]}",
        )
        s.add(school)
        for who in ("blocked", "blocked_holder"):
            s.add(
                MasterStudent(
                    master_id=people["master"]["id"],
                    student_user_id=people[who]["id"],
                    blocked_at=datetime.now(UTC),
                )
            )
        await s.commit()
        return {**people, "school": school.id}


async def _practice(
    world: dict, *, status: str, audience: str = "public", **shape: object,
) -> UUID:
    """A paid practice of the master in the curator's school, booked by the
    two holders and, not paid through, by the pending one."""
    async with get_session_factory()() as s:
        row = Practice(
            **{
                "master_id": world["master"]["id"],
                "title": "Дыхание",
                "practice_type": "live",
                "status": status,
                "scheduled_at": datetime(2030, 12, 24, 17, 0, tzinfo=UTC),
                "duration_minutes": 60,
                "timezone": "Europe/Kyiv",
                "is_free": False,
                "price_cents": PRICE,
                "audience_kind": audience,
                "school_id": world["school"],
                **shape,
            }
        )
        s.add(row)
        await s.flush()
        for who, booked in (
            ("holder", BookingStatus.CONFIRMED),
            ("blocked_holder", BookingStatus.CONFIRMED),
            ("pending", BookingStatus.PENDING),
        ):
            s.add(
                Booking(
                    practice_id=row.id,
                    user_id=world[who]["id"],
                    status=booked.value,
                )
            )
        await s.commit()
        return row.id


async def _reads(client: AsyncClient, who: dict, practice_id: UUID) -> list:
    """The detail and the price's preview."""
    return [
        await client.get(f"{PRACTICES}/{practice_id}", headers=who["h"]),
        await client.post(
            f"{PRACTICES}/{practice_id}/preview-purchase", headers=who["h"],
        ),
    ]


async def _assert_read_by(
    client: AsyncClient, world: dict, practice_id: UUID, readers: set[str],
) -> None:
    """Both reads answer `readers` with the price, everybody else 404."""
    for name in PEOPLE:
        detail, price = await _reads(client, world[name], practice_id)
        if name in readers:
            assert detail.status_code == price.status_code == 200, (name, price.text)
            assert detail.json()["price_cents"] == PRICE, name
            assert price.json()["paid_cents"] == PRICE, name
            continue
        for resp in (detail, price):
            assert resp.status_code == 404, (name, resp.text)
            assert resp.json() == {
                "error": "not_found", "message": "Practice not found",
            }


# -- the grid -----------------------------------------------------------------


@pytest.mark.parametrize("audience", ["public", "students", "groups", "schools"])
async def test_a_draft_is_read_by_its_managers_alone(
    client: AsyncClient, world: dict, audience: str,
) -> None:
    """An open draft answered everybody its price until BE-420."""
    draft = await _practice(world, status="draft", audience=audience)
    await _assert_read_by(client, world, draft, MANAGERS)


@pytest.mark.parametrize("audience", ["public", "students"])
async def test_a_deleted_practice_is_read_by_its_master_alone(
    client: AsyncClient, world: dict, audience: str,
) -> None:
    deleted = await _practice(world, status="deleted", audience=audience)
    await _assert_read_by(client, world, deleted, {"master"})


@pytest.mark.parametrize("status", PUBLISHED)
async def test_an_open_practice_is_read_by_all_but_the_blocked(
    client: AsyncClient, world: dict, status: str,
) -> None:
    practice = await _practice(world, status=status)
    await _assert_read_by(client, world, practice, set(PEOPLE) - {"blocked"})


@pytest.mark.parametrize("status", PUBLISHED)
@pytest.mark.parametrize("audience", ["students", "groups", "schools"])
async def test_a_closed_practice_is_read_by_managers_and_who_is_booked(
    client: AsyncClient, world: dict, audience: str, status: str,
) -> None:
    """A confirmed booking is asked before the block and the audience; a
    pending one is an intent and opens nothing."""
    practice = await _practice(world, status=status, audience=audience)
    await _assert_read_by(
        client, world, practice, MANAGERS | {"holder", "blocked_holder"},
    )


async def test_where_the_instance_tells_whose_it_is(
    client: AsyncClient, world: dict, instance_values: InstanceValues,
) -> None:
    """BE-374, on: only who is outside the audience of a PUBLISHED practice
    is told, by both reads alike; a draft stays hidden."""
    await instance_values(closed_practice_reveals_master=True)
    draft = await _practice(world, status="draft", audience="students")
    await _assert_read_by(client, world, draft, MANAGERS)

    practice = await _practice(
        world,
        status="scheduled",
        audience="students",
        scheduled_at=datetime(2030, 12, 25, 17, 0, tzinfo=UTC),
    )
    for name in ("stranger", "pending", "admin"):
        for resp in await _reads(client, world[name], practice):
            assert resp.status_code == 403, (name, resp.text)
            assert resp.json()["error"] == "not_a_student"
    for resp in await _reads(client, world["blocked"], practice):
        assert resp.status_code == 404, resp.text


async def test_a_personal_session_is_read_by_its_own(
    client: AsyncClient, world: dict,
) -> None:
    """A «Личная»: published -- its addressee and the managers; a draft --
    the managers alone, the addressee does not know of it yet."""
    shape = {
        "practice_type": "one_on_one",
        "max_participants": 1,
        "addressee_user_id": world["stranger"]["id"],
    }
    async def _personal(status: str, day: int) -> UUID:
        async with get_session_factory()() as s:
            row = Practice(
                master_id=world["master"]["id"],
                title="Личная",
                status=status,
                scheduled_at=datetime(2030, 12, day, 17, 0, tzinfo=UTC),
                duration_minutes=60,
                timezone="Europe/Kyiv",
                is_free=False,
                price_cents=PRICE,
                audience_kind="addressee",
                school_id=world["school"],
                **shape,
            )
            s.add(row)
            await s.commit()
            return row.id

    await _assert_read_by(
        client, world, await _personal("scheduled", 26), MANAGERS | {"stranger"},
    )
    await _assert_read_by(client, world, await _personal("draft", 27), MANAGERS)


async def test_no_practice_is_nobodys(client: AsyncClient, world: dict) -> None:
    await _assert_read_by(client, world, uuid4(), set())


# -- the promo code, and that a read writes nothing ---------------------------


async def test_a_code_is_not_judged_on_a_practice_one_cannot_see(
    client: AsyncClient, world: dict,
) -> None:
    """A good code and a wrong one: the 404 of the draft, not the promo's
    answer. The pair: on the published practice both are judged."""
    async with get_session_factory()() as s:
        s.add(
            Promo(
                code=CODE,
                type="master",
                master_id=world["master"]["id"],
                discount_percent=10,
                valid_from=datetime(2026, 1, 1, tzinfo=UTC),
            )
        )
        await s.commit()
    draft = await _practice(world, status="draft")
    open_one = await _practice(
        world, status="scheduled", scheduled_at=datetime(2030, 12, 28, tzinfo=UTC),
    )

    async def _ask(practice: UUID, code: str):
        return await client.post(
            f"{PRACTICES}/{practice}/preview-purchase",
            headers=world["stranger"]["h"],
            json={"promo_code": code},
        )

    for code in (CODE, "NOSUCHCODE"):
        assert (await _ask(draft, code)).status_code == 404
    good = await _ask(open_one, CODE)
    assert good.status_code == 200, good.text
    assert good.json()["paid_cents"] == PRICE * 9 // 10
    assert (await _ask(open_one, "NOSUCHCODE")).status_code == 400


async def test_a_preview_repeated_is_the_same_and_writes_nothing(
    client: AsyncClient, world: dict,
) -> None:
    practice = await _practice(world, status="scheduled", audience="students")

    async def _rows() -> tuple[int, int]:
        async with get_session_factory()() as s:
            return (
                await s.scalar(
                    select(func.count(Booking.id)).where(
                        Booking.practice_id == practice
                    )
                ),
                await s.scalar(
                    select(func.count(Purchase.id)).where(
                        Purchase.practice_id == practice
                    )
                ),
            )

    before = await _rows()
    for name in ("curator", "holder"):
        [_, first] = await _reads(client, world[name], practice)
        [_, again] = await _reads(client, world[name], practice)
        assert first.status_code == 200 and first.json() == again.json(), name
    assert await _rows() == before == (3, 0)
