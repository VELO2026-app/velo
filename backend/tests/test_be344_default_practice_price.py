# =============================================================================
# VELO -- BE-344: the instance's second price kind becomes a practice's
# default price
# =============================================================================
# Band 79900-79939 (the line's plan, telegram_id_bands.py).
#
# One test per state of the BE-344 gate (the report maps them): the kind
# under its new name in the database, the admin's route and screen; the
# master's read of the value holding on the instance's today -- a value,
# none, a coming one, 0, a history -- and who may read it; the option
# `payments` closing it; a practice already made keeping its price.
#
# THE KIND IS THE INSTANCE'S: rows without a target. The cleanup removes
# the rows this band's admin set and nothing else.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.masters.finance_router as finance_router_module
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.instance_time import instance_today
from app.modules.finance.models import FinancePrice, PriceKind
from app.modules.finance.prices import set_price
from app.modules.masters.models import MasterProfile
from app.modules.practices.models import Practice
from app.modules.schools.models import School
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, login_user

BAND_MIN, BAND_MAX = 79900, 79939

READ = "/api/v1/masters/me/default-practice-price"
SET = "/api/v1/admin/finance/prices/default-practice-price"
SCREEN = "/api/v1/admin/finance/prices"
KIND = PriceKind.DEFAULT_PRACTICE_PRICE


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


async def _clean(session: AsyncSession) -> None:
    band_users = select(User.id).where(User.telegram_id.between(BAND_MIN, BAND_MAX))
    await session.execute(
        delete(FinancePrice).where(FinancePrice.set_by_user_id.in_(band_users))
    )
    # Committed before the helper: full_cleanup_range opens with a rollback.
    await session.commit()
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
    await session.commit()


@pytest.fixture(autouse=True)
async def _cleanup(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> AsyncGenerator[None, None]:
    monkeypatch.setattr(settings, "option_payments", True)
    await _clean(db_session)
    # No value of the kind from another file may stand in for "none".
    async with get_session_factory()() as s:
        left = (
            await s.execute(
                select(FinancePrice.id).where(FinancePrice.kind == KIND.value)
            )
        ).first()
    assert left is None, "a default price of a practice left by another file"
    yield
    await _clean(db_session)


async def _person(
    client: AsyncClient, n: int, *, role: UserRole | None = None,
    status: str | None = None,
) -> dict:
    auth = await login_user(client, telegram_id=BAND_MIN + n, first_name=f"P{n}")
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        if role is not None:
            (await s.get(User, uid)).role = role.value
        if status is not None:
            s.add(
                MasterProfile(
                    user_id=uid,
                    data={"account": {"status": status}, "profile": {"bio": "m"}},
                )
            )
        await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    return {
        "admin": await _person(client, 0, role=UserRole.ADMIN),
        "master": await _person(client, 1, role=UserRole.MASTER, status="verified"),
        "user": await _person(client, 2),
    }


async def _set(world: dict, day: date, amount: int) -> None:
    async with get_session_factory()() as s:
        await set_price(
            s,
            admin=await s.get(User, world["admin"]["id"]),
            kind=KIND,
            target_id=None,
            effective_from=day,
            amount_cents=amount,
        )
        await s.commit()


async def _read(client: AsyncClient, person: dict) -> dict:
    resp = await client.get(READ, headers=person["h"])
    assert resp.status_code == 200, resp.text
    return resp.json()


# ---------------------------------------------------------------------------
# The master's read
# ---------------------------------------------------------------------------


async def test_no_price_is_null(client: AsyncClient, world: dict) -> None:
    assert await _read(client, world["master"]) == {
        "currency": settings.currency,
        "amount_cents": None,
    }


async def test_a_price_from_today_is_read(client: AsyncClient, world: dict) -> None:
    await _set(world, instance_today(), 2400)
    assert (await _read(client, world["master"]))["amount_cents"] == 2400


async def test_a_price_from_tomorrow_alone_is_null_today(
    client: AsyncClient, world: dict,
) -> None:
    await _set(world, instance_today() + timedelta(days=1), 2400)
    assert (await _read(client, world["master"]))["amount_cents"] is None


async def test_a_history_answers_the_period_holding_today(
    client: AsyncClient, world: dict,
) -> None:
    today = instance_today()
    await _set(world, today - timedelta(days=30), 2000)
    await _set(world, today - timedelta(days=3), 2200)
    await _set(world, today + timedelta(days=5), 2600)
    assert (await _read(client, world["master"]))["amount_cents"] == 2200


async def test_today_is_the_instances_day(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The route asks the value of instance_today() (core/instance_time.py):
    on a day the instance has reached and UTC has not, the new value."""
    day = date(2030, 3, 10)
    await _set(world, day - timedelta(days=1), 1000)
    await _set(world, day, 1500)
    monkeypatch.setattr(finance_router_module, "instance_today", lambda: day)
    assert (await _read(client, world["master"]))["amount_cents"] == 1500
    monkeypatch.setattr(
        finance_router_module, "instance_today", lambda: day - timedelta(days=1),
    )
    assert (await _read(client, world["master"]))["amount_cents"] == 1000


async def test_zero_is_read_as_zero(client: AsyncClient, world: dict) -> None:
    """0 is a value -- the admin's way to stop the starting price -- not
    the absence of one."""
    await _set(world, instance_today() - timedelta(days=10), 2400)
    await _set(world, instance_today(), 0)
    assert (await _read(client, world["master"]))["amount_cents"] == 0


async def test_two_reads_are_one_answer(client: AsyncClient, world: dict) -> None:
    await _set(world, instance_today(), 2400)
    assert await _read(client, world["master"]) == await _read(
        client, world["master"],
    )


async def test_a_curator_reads_it(client: AsyncClient, world: dict) -> None:
    """A curator creates practices for the masters of his school -- and is
    a verified master himself."""
    curator = await _person(client, 3, role=UserRole.MASTER, status="verified")
    async with get_session_factory()() as s:
        s.add(School(curator_user_id=curator["id"], name=f"S{uuid4().hex[:8]}"))
        await s.commit()
    await _set(world, instance_today(), 2400)
    assert (await _read(client, curator))["amount_cents"] == 2400


@pytest.mark.parametrize("status", ["pending", "suspended"])
async def test_a_master_not_verified_is_refused(
    client: AsyncClient, world: dict, status: str,
) -> None:
    person = await _person(client, 4, role=UserRole.MASTER, status=status)
    assert (await client.get(READ, headers=person["h"])).status_code == 403


@pytest.mark.parametrize("who", ["user", "admin"])
async def test_who_is_no_master_is_refused(
    client: AsyncClient, world: dict, who: str,
) -> None:
    """A person, and an admin without a master's profile."""
    assert (await client.get(READ, headers=world[who]["h"])).status_code == 403


async def test_the_read_asks_a_login(client: AsyncClient, world: dict) -> None:
    assert (await client.get(READ)).status_code == 401


async def test_without_payments_there_is_no_read(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """No practice becomes paid then: the route does not exist -- for the
    master and, the option's dependency running first, without a login."""
    await _set(world, instance_today(), 2400)
    monkeypatch.setattr(settings, "option_payments", False)
    for headers in (world["master"]["h"], {}):
        resp = await client.get(READ, headers=headers)
        assert resp.status_code == 404
        assert resp.json()["error"] == "not_found"


# ---------------------------------------------------------------------------
# The admin's side, under the new name
# ---------------------------------------------------------------------------


async def test_the_admin_sets_it_by_the_new_route(
    client: AsyncClient, world: dict,
) -> None:
    today = instance_today()
    resp = await client.post(
        SET,
        json={"amount_cents": 2500, "effective_from": today.isoformat()},
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["current"]["amount_cents"] == 2500
    async with get_session_factory()() as s:
        kinds = (
            await s.execute(
                select(FinancePrice.kind).where(
                    FinancePrice.set_by_user_id == world["admin"]["id"]
                )
            )
        ).scalars().all()
    assert kinds == [KIND.value]
    assert (await _read(client, world["master"]))["amount_cents"] == 2500


async def test_the_old_route_is_gone(client: AsyncClient, world: dict) -> None:
    resp = await client.post(
        "/api/v1/admin/finance/prices/b2c-consultation",
        json={"amount_cents": 2500, "effective_from": "2026-01-01"},
        headers=world["admin"]["h"],
    )
    assert resp.status_code in (404, 405)


async def test_the_screen_names_the_new_field(
    client: AsyncClient, world: dict,
) -> None:
    await _set(world, instance_today(), 2400)
    resp = await client.get(SCREEN, headers=world["admin"]["h"])
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert "b2c_consultation" not in body
    assert body["default_practice_price"]["current"]["amount_cents"] == 2400


async def test_the_database_takes_the_new_kind_and_not_the_old(
    world: dict,
) -> None:
    """ck_finance_price_kind after be344a1b2c3d: the old name is refused,
    the new one passes."""
    async with get_session_factory()() as s:
        with pytest.raises(IntegrityError, match="ck_finance_price_kind"):
            await s.execute(
                text(
                    "INSERT INTO finance_prices (id, kind, target_id, "
                    "effective_from, amount_cents, set_by_user_id, created_at) "
                    "VALUES (gen_random_uuid(), 'b2c_consultation', NULL, "
                    "'2026-01-01', 100, :admin, now())"
                ).bindparams(admin=world["admin"]["id"])
            )
    async with get_session_factory()() as s:
        await s.execute(
            text(
                "INSERT INTO finance_prices (id, kind, target_id, "
                "effective_from, amount_cents, set_by_user_id, created_at) "
                "VALUES (gen_random_uuid(), 'default_practice_price', NULL, "
                "'2026-01-01', 100, :admin, now())"
            ).bindparams(admin=world["admin"]["id"])
        )
        await s.commit()


async def test_a_practice_made_keeps_its_price(
    client: AsyncClient, world: dict,
) -> None:
    """A starting value, not a price anyone pays by itself: setting it
    reaches no practice."""
    async with get_session_factory()() as s:
        practice = Practice(
            master_id=world["master"]["id"],
            practice_type="live",
            status="scheduled",
            title=f"P {uuid4().hex[:8]}",
            scheduled_at=datetime(2030, 1, 1, tzinfo=UTC),
            duration_minutes=60,
            timezone="UTC",
            is_free=False,
            price_cents=1800,
            audience_kind="public",
            data={},
        )
        s.add(practice)
        await s.commit()
        practice_id = practice.id
    resp = await client.post(
        SET,
        json={"amount_cents": 2500, "effective_from": instance_today().isoformat()},
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 200
    async with get_session_factory()() as s:
        assert (await s.get(Practice, practice_id)).price_cents == 1800
