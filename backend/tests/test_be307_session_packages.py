# =============================================================================
# VELO -- BE-307: packages of sessions
# =============================================================================
# Band 80500-80539 (the line's plan, telegram_id_bands.py).
#
# A client buys from the wallet N sessions of a psychologist at the price of
# his practice (POST /api/v1/packages); a booking of a paid session of this
# psychologist at that price takes one of them instead of the wallet's money
# (payments/purchase.py WHO PAYS); the session is written off by its outcome,
# given back by an early cancel or a correction to not billable
# (payments/refund.py A, D); an admin returns what is left to the wallet.
# One test per state of the BE-307 gate (the report maps them).
#
# THE MONEY is checked by number after every step: the wallet, the package's
# counts, and the three ledgers of the band summing to 0 (_three_sum: the
# people's user and master ledgers, the company ledger's rows naming their
# purchases and packages; the world's top-ups, which come from outside, are
# left out).
#
# THE WORLD: practices are made through the API, a week ahead (an early
# cancel is before the instance's 24 hours), at PRICE; the platform's share
# PLATFORM; the band's catalog of promos BE307*.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from httpx import AsyncClient
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.packages.service as package_module
import app.modules.payments.purchase as purchase_module
from app.core.audit import AuditLog
from app.core.config import settings
from app.core.database import get_engine, get_session_factory
from app.core.instance_time import instance_day
from app.modules.admin.finance.report import month_report
from app.modules.admin.masters.service import revoke_master
from app.modules.bookings.models import Booking
from app.modules.bookings.outcome_models import SessionOutcomeRow
from app.modules.bookings.service import (
    auto_finalize_practice,
    cancel_booking,
    create_booking,
)
from app.modules.company_limits.service import used_sessions
from app.modules.finance.accruals import master_accruals
from app.modules.masters.groups_service import block_student
from app.modules.masters.models import MasterProfile
from app.modules.packages.models import SessionPackage
from app.modules.payments.models import (
    CompanyLedger,
    MasterLedger,
    Purchase,
    PurchaseStatus,
    UserLedger,
)
from app.modules.payments.refund import refund_all_bookings_for_practice
from app.modules.payments.service import record_user_ledger
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.promos.models import Promo, PromoType
from app.modules.schools.models import (
    School,
    SchoolMember,
    SchoolMemberKind,
    SessionLimitPeriod,
)
from app.modules.users.models import User, UserRole
from app.modules.waitlist.models import Waitlist
from app.modules.waitlist.service import confirm_waitlist
from tests.helpers import InstanceValues, auth_headers, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race
from tests.test_mcp_server import (  # noqa: F401 -- `mcp`: a fixture
    _call,
    _student,
    mcp,
)

BAND_MIN, BAND_MAX = 80500, 80539

_REVISION = (
    Path(__file__).resolve().parent.parent
    / "migrations/versions/2026_12_14_be307a1b2c3d_session_packages.py"
)

PACKAGES = "/api/v1/packages"
MINE = "/api/v1/packages/mine"
ADMIN = "/api/v1/admin/packages"
BOOKINGS = "/api/v1/bookings"
PRACTICES = "/api/v1/practices"
OUTCOME = "/api/v1/admin/bookings/{}/outcome"
PROMO_PREFIX = "BE307"
PLATFORM = 15
PRICE = 10_000
TOPUP = 100_000
TOPUP_REASON = "test:topup"
_PERIOD = SessionLimitPeriod.MONTH.value


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


async def _clean(session: AsyncSession) -> None:
    await session.execute(delete(Promo).where(Promo.code.like(f"{PROMO_PREFIX}%")))
    await session.commit()
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
    await session.commit()


@pytest.fixture(autouse=True)
async def _cleanup(
    db_session: AsyncSession,
    instance_values: InstanceValues,
) -> AsyncGenerator[None, None]:
    await instance_values(platform_share_percent=PLATFORM)
    await _clean(db_session)
    yield
    await _clean(db_session)


async def _person(
    client: AsyncClient,
    n: int,
    *,
    role: UserRole | None = None,
    name: str = "P",
    topup: int = TOPUP,
) -> dict:
    auth = await login_user(client, telegram_id=BAND_MIN + n, first_name=name)
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        if role is not None:
            (await s.get(User, uid)).role = role.value
        if role is UserRole.MASTER:
            s.add(
                MasterProfile(
                    user_id=uid,
                    data={
                        "account": {"status": "verified"},
                        "profile": {"bio": "m"},
                        "payout": {"method": "card", "card": "4111"},
                    },
                )
            )
        await s.commit()
    if topup:
        async with get_session_factory()() as s:
            await record_user_ledger(
                user_id=uid,
                amount_cents=topup,
                reason=TOPUP_REASON,
                session=s,
            )
            await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"]), "n": n}


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    """An admin; masters M and N; curator C, a master; buyers B and D."""
    return {
        "admin": await _person(client, 0, role=UserRole.ADMIN, name="Olena"),
        "m": await _person(client, 1, role=UserRole.MASTER, name="Iryna"),
        "n": await _person(client, 2, role=UserRole.MASTER, name="Bohdan"),
        "c": await _person(client, 3, role=UserRole.MASTER, name="Sofiia"),
        "b": await _person(client, 4, name="Pavlo"),
        "d": await _person(client, 5, name="Marta"),
    }


async def _school(curator: dict, *, closed: bool, share: int = 0) -> UUID:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=curator["id"],
            name=f"S{uuid4().hex[:8]}",
            is_closed=closed,
            share_percent=share,
        )
        s.add(school)
        await s.commit()
        return school.id


async def _member(school_id: UUID, person: dict) -> None:
    async with get_session_factory()() as s:
        s.add(
            SchoolMember(
                school_id=school_id,
                user_id=person["id"],
                kind=SchoolMemberKind.STUDENT.value,
            )
        )
        await s.commit()


async def _practice(
    client: AsyncClient,
    master: dict,
    *,
    price: int = PRICE,
    school_id: UUID | None = None,
    at: timedelta = timedelta(days=7),
    seats: int | None = None,
) -> UUID:
    body = {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": f"BE-307 {uuid4().hex[:8]}",
        "scheduled_at": (datetime.now(UTC) + at).isoformat(),
        "duration_minutes": 60,
        "timezone": "UTC",
        "is_free": price == 0,
        "price_cents": price,
    }
    if seats is not None:
        body["max_participants"] = seats
    resp = await client.post(PRACTICES, json=body, headers=master["h"])
    assert resp.status_code == 201, resp.text
    practice_id = UUID(resp.json()["id"])
    resp = await client.patch(
        f"{PRACTICES}/{practice_id}",
        json={"status": "scheduled"},
        headers=master["h"],
    )
    assert resp.status_code == 200, resp.text
    if school_id is not None:
        async with get_session_factory()() as s:
            await s.execute(
                update(Practice)
                .where(Practice.id == practice_id)
                .values(school_id=school_id)
            )
            await s.commit()
    return practice_id


def _key() -> str:
    return f"be307-{uuid4().hex}"


async def _buy(
    client: AsyncClient,
    person: dict,
    practice_id: UUID,
    sessions: object = 3,
    *,
    key: str | None = None,
):
    return await client.post(
        PACKAGES,
        json={"practice_id": str(practice_id), "sessions": sessions},
        headers={**person["h"], "Idempotency-Key": key or _key()},
    )


async def _package(client: AsyncClient, person: dict, practice_id: UUID, n: int = 3):
    resp = await _buy(client, person, practice_id, n)
    assert resp.status_code == 201, resp.text
    return UUID(resp.json()["id"])


async def _book(
    client: AsyncClient,
    person: dict,
    practice_id: UUID,
    promo: str | None = None,
) -> UUID:
    body: dict = {"practice_id": str(practice_id)}
    if promo is not None:
        body["promo_code"] = promo
    resp = await client.post(BOOKINGS, json=body, headers=person["h"])
    assert resp.status_code == 201, resp.text
    return UUID(resp.json()["id"])


async def _finalize(practice_id: UUID) -> None:
    async with get_session_factory()() as s:
        await auto_finalize_practice(practice_id, s)
        await s.commit()


async def _cancel(person: dict, booking_id: UUID) -> None:
    async with get_session_factory()() as s:
        await cancel_booking(booking_id, await s.get(User, person["id"]), s)
        await s.commit()


async def _correct(client: AsyncClient, world: dict, booking_id: UUID, outcome: str):
    return await client.patch(
        OUTCOME.format(booking_id),
        json={"outcome": outcome, "reason": "agreed with the psychologist"},
        headers=world["admin"]["h"],
    )


async def _purchase(booking_id: UUID) -> Purchase:
    async with get_session_factory()() as s:
        return (
            await s.execute(select(Purchase).where(Purchase.booking_id == booking_id))
        ).scalar_one()


async def _pkg(package_id: UUID) -> SessionPackage:
    async with get_session_factory()() as s:
        return await s.get(SessionPackage, package_id)


async def _available(package_id: UUID) -> int:
    return (await _pkg(package_id)).sessions_available


async def _balance(person: dict) -> int:
    async with get_session_factory()() as s:
        return (await s.get(User, person["id"])).balance_cents


async def _held(package_id: UUID) -> int:
    """The package's money at the platform: the sum of its PACKAGE rows."""
    async with get_session_factory()() as s:
        return await s.scalar(
            select(func.coalesce(func.sum(CompanyLedger.amount_cents), 0)).where(
                CompanyLedger.reference_id == package_id,
                CompanyLedger.type == "package",
            )
        )


async def _three_sum() -> int:
    """The three ledgers of the band, top-ups left out: 0 after every step."""
    band = select(User.id).where(User.telegram_id.between(BAND_MIN, BAND_MAX))
    async with get_session_factory()() as s:
        users = await s.scalar(
            select(func.coalesce(func.sum(UserLedger.amount_cents), 0)).where(
                UserLedger.user_id.in_(band),
                UserLedger.reason != TOPUP_REASON,
            )
        )
        masters = await s.scalar(
            select(func.coalesce(func.sum(MasterLedger.amount_cents), 0)).where(
                MasterLedger.user_id.in_(band)
            )
        )
        refs = (
            select(Purchase.id)
            .where(Purchase.user_id.in_(band))
            .union(select(SessionPackage.id).where(SessionPackage.user_id.in_(band)))
        )
        company = await s.scalar(
            select(func.coalesce(func.sum(CompanyLedger.amount_cents), 0)).where(
                CompanyLedger.reference_id.in_(refs)
            )
        )
    return users + masters + company


async def _audits(event: str, target: UUID) -> list[dict]:
    async with get_session_factory()() as s:
        rows = (
            await s.execute(
                select(AuditLog)
                .where(AuditLog.event == event, AuditLog.target_id == target)
                .order_by(AuditLog.created_at)
            )
        ).scalars()
        return [row.data for row in rows]


async def _detached(person: dict) -> User:
    """The person as the app hands him to a writer: loaded by the auth in
    a session of its own (auth/dependencies.py), not by the writer's."""
    async with get_session_factory()() as s:
        return await s.get(User, person["id"])


async def _set_status(practice_id: UUID, **values) -> None:
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice).where(Practice.id == practice_id).values(**values)
        )
        await s.commit()


# ---------------------------------------------------------------------------
# 1. The model: every CHECK refuses; the migration goes down and up
# ---------------------------------------------------------------------------


async def _insert_package(**values) -> None:
    async with get_session_factory()() as s:
        s.add(SessionPackage(**values))
        await s.commit()


@pytest.mark.parametrize(
    ("change", "check"),
    [
        ({"price_cents": 0}, "ck_session_packages_price"),
        ({"sessions_bought": 0, "sessions_available": 0}, "ck_session_packages_bought"),
        ({"sessions_available": 4}, "ck_session_packages_available"),
        ({"sessions_available": -1}, "ck_session_packages_available"),
        (
            {
                "status": "spent",
                "sessions_available": 0,
                "refunded_at": datetime(2026, 1, 1, tzinfo=UTC),
                "refunded_by": UUID(int=1),
            },
            "ck_session_packages_status",
        ),
        ({"status": "refunded"}, "ck_session_packages_refunded_is_empty"),
    ],
)
async def test_the_database_refuses_a_package_out_of_its_form(
    world: dict,
    change: dict,
    check: str,
) -> None:
    """Each CHECK of session_packages refuses. Pair: the row of the form
    goes in."""
    good = {
        "user_id": world["b"]["id"],
        "master_id": world["m"]["id"],
        "price_cents": PRICE,
        "sessions_bought": 3,
        "sessions_available": 3,
        "idempotency_key": _key(),
    }
    await _insert_package(**good)
    with pytest.raises(IntegrityError, match=check):
        await _insert_package(**(good | {"idempotency_key": _key()} | change))


async def test_one_key_of_one_person_is_one_package(world: dict) -> None:
    good = {
        "user_id": world["b"]["id"],
        "master_id": world["m"]["id"],
        "price_cents": PRICE,
        "sessions_bought": 1,
        "sessions_available": 1,
        "idempotency_key": "the-same",
    }
    await _insert_package(**good)
    with pytest.raises(IntegrityError, match="uq_session_packages_idempotency_key"):
        await _insert_package(**good)
    await _insert_package(**(good | {"user_id": world["d"]["id"]}))


@pytest.mark.parametrize(
    "change",
    [
        {"promo": True},
        {"company_school_id": uuid4(), "amount_cents": 0, "paid_cents": 0},
        {"discount_cents": 1},
        {"paid_cents": PRICE - 1},
    ],
    ids=["promo", "company", "discount", "paid-not-amount"],
)
async def test_a_purchase_of_a_package_is_its_whole_price(
    client: AsyncClient,
    world: dict,
    change: dict,
) -> None:
    """ck_purchases_package_pays_the_price, written past the code on a real
    purchase a package paid. Pair: as the code wrote it, it stands."""
    practice = await _practice(client, world["m"])
    await _package(client, world["b"], practice)
    booking = await _book(client, world["b"], practice)
    purchase = await _purchase(booking)
    assert purchase.package_id is not None and purchase.paid_cents == PRICE
    values = dict(change)
    if values.pop("promo", None):
        code = f"{PROMO_PREFIX}{uuid4().hex[:6]}".upper()
        async with get_session_factory()() as s:
            promo = Promo(
                code=code,
                type=PromoType.MASTER.value,
                discount_percent=5,
                master_id=world["m"]["id"],
                used_count=0,
                valid_from=datetime.now(UTC) - timedelta(hours=1),
                is_active=True,
            )
            s.add(promo)
            await s.commit()
            values["promo_id"] = promo.id
    with pytest.raises(IntegrityError, match="ck_purchases_package_pays_the_price"):
        async with get_session_factory()() as s:
            await s.execute(
                update(Purchase).where(Purchase.id == purchase.id).values(**values)
            )
            await s.commit()


async def test_the_migration_goes_down_and_up_on_a_filled_base(
    client: AsyncClient,
    world: dict,
) -> None:
    """Down drops the table, the column of purchases and the setting --
    with a package and its session in the base; up makes them again, the
    setting at its start 20. In one transaction rolled back: the suite's
    base is not touched."""
    practice = await _practice(client, world["m"])
    await _package(client, world["b"], practice)
    await _book(client, world["b"], practice)

    spec = spec_from_file_location("be307", _REVISION)
    rev = module_from_spec(spec)
    spec.loader.exec_module(rev)

    def steps(conn) -> list:
        with Operations.context(MigrationContext.configure(conn)):
            filled = conn.execute(
                text("SELECT count(*) FROM session_packages")
            ).scalar_one()
            rev.downgrade()
            gone = [
                conn.execute(
                    text("SELECT to_regclass('session_packages')")
                ).scalar_one(),
                conn.execute(
                    text(
                        "SELECT count(*) FROM information_schema.columns WHERE "
                        "(table_name, column_name) IN (('purchases', 'package_id'), "
                        "('instance_settings', 'package_max_sessions'))"
                    )
                ).scalar_one(),
            ]
            rev.upgrade()
            back = [
                conn.execute(
                    text("SELECT count(*) FROM session_packages")
                ).scalar_one(),
                conn.execute(
                    text("SELECT package_max_sessions FROM instance_settings")
                ).scalar_one(),
            ]
            return [filled, gone, back]

    async with get_engine().connect() as conn:
        tx = await conn.begin()
        try:
            filled, gone, back = await conn.run_sync(steps)
        finally:
            await tx.rollback()
    assert filled == 1
    assert gone == [None, 0]
    assert back == [0, 20]


# ---------------------------------------------------------------------------
# 2. Buying a package
# ---------------------------------------------------------------------------


async def test_a_package_is_bought_from_the_wallet(
    client: AsyncClient,
    world: dict,
) -> None:
    practice = await _practice(client, world["m"])
    resp = await _buy(client, world["b"], practice, 3)
    assert resp.status_code == 201, resp.text
    body = resp.json()
    package_id = UUID(body["id"])
    assert body == {
        "id": str(package_id),
        "user_id": str(world["b"]["id"]),
        "master_id": str(world["m"]["id"]),
        "practice_id": str(practice),
        "price_cents": PRICE,
        "currency": settings.currency,
        "sessions_bought": 3,
        "sessions_available": 3,
        "sessions_booked": 0,
        "sessions_left": 3,
        "status": "active",
        "created_at": body["created_at"],
        "refunded_at": None,
    }
    assert await _balance(world["b"]) == TOPUP - 3 * PRICE
    assert await _held(package_id) == 3 * PRICE
    assert await _three_sum() == 0
    [audit] = await _audits("package_purchased", package_id)
    assert audit["total_cents"] == 3 * PRICE and audit["sessions"] == 3


@pytest.mark.parametrize(
    ("topup", "status_code"),
    [(3 * PRICE, 201), (3 * PRICE - 1, 400), (3 * PRICE + 50_000, 201)],
    ids=["exactly", "a-cent-short", "plenty"],
)
async def test_the_wallet_must_hold_the_whole_package(
    client: AsyncClient,
    world: dict,
    topup: int,
    status_code: int,
) -> None:
    buyer = await _person(client, 6, topup=topup)
    practice = await _practice(client, world["m"])
    resp = await _buy(client, buyer, practice, 3)
    assert resp.status_code == status_code, resp.text
    if status_code == 400:
        assert resp.json()["error"] == "insufficient_balance"
        assert await _balance(buyer) == topup
        async with get_session_factory()() as s:
            assert (
                await s.scalar(
                    select(func.count())
                    .select_from(SessionPackage)
                    .where(SessionPackage.user_id == buyer["id"])
                )
                == 0
            )
    else:
        assert await _balance(buyer) == topup - 3 * PRICE
    assert await _three_sum() == 0


@pytest.mark.parametrize(
    ("make", "status_code", "code"),
    [
        ("free", 400, "practice_free"),
        ("draft", 400, "practice_not_available"),
        ("cancelled", 400, "practice_not_available"),
        ("completed", 400, "practice_not_available"),
        ("started", 400, "practice_not_available"),
        ("deleted", 400, "practice_not_available"),
        ("own", 400, "own_practice"),
        ("hidden", 404, "not_found"),
        ("none", 404, "not_found"),
    ],
)
async def test_a_package_is_refused_where_a_booking_would_be(
    client: AsyncClient,
    world: dict,
    make: str,
    status_code: int,
    code: str,
) -> None:
    """The guards of a booking but the seats, and a paid practice (gate,
    Р2). Pair: nothing is written -- the wallet as it was."""
    buyer = world["m"] if make == "own" else world["b"]
    if make == "none":
        practice = uuid4()
    elif make == "hidden":
        # A student of the master, blocked by him: the practice is hidden.
        await _book(client, buyer, await _practice(client, world["m"], price=0))
        practice = await _practice(client, world["m"])
        async with get_session_factory()() as s:
            await block_student(world["m"]["id"], buyer["id"], s)
            await s.commit()
    else:
        practice = await _practice(
            client, world["m"], price=0 if make == "free" else PRICE
        )
        if make in ("draft", "cancelled", "completed", "deleted"):
            await _set_status(practice, status=make)
        if make == "started":
            await _set_status(
                practice,
                scheduled_at=datetime.now(UTC) - timedelta(minutes=5),
            )
    before = await _balance(buyer)
    resp = await _buy(client, buyer, practice, 2)
    assert resp.status_code == status_code, resp.text
    assert resp.json()["error"] == code
    assert await _balance(buyer) == before


async def test_a_curator_of_the_practices_school_buys_as_a_client(
    client: AsyncClient,
    world: dict,
) -> None:
    school = await _school(world["c"], closed=False)
    practice = await _practice(client, world["m"], school_id=school)
    resp = await _buy(client, world["c"], practice, 2)
    assert resp.status_code == 201, resp.text


async def test_the_company_pays_so_no_package_and_over_its_limit_one(
    client: AsyncClient,
    world: dict,
) -> None:
    """Gate answer, В2: the company pays this employee's sessions of its
    practice -- 409 company_pays, nothing written; past the company's limit
    he pays himself, and buys."""
    company = await _school(world["c"], closed=True)
    employee = await _person(client, 6, name="Ivan")
    await _member(company, employee)
    practice = await _practice(client, world["m"], school_id=company)
    resp = await _buy(client, employee, practice, 2)
    assert (resp.status_code, resp.json()["error"]) == (409, "company_pays")
    assert await _balance(employee) == TOPUP
    async with get_session_factory()() as s:
        await s.execute(
            update(School)
            .where(School.id == company)
            .values(session_limit=0, session_limit_period=_PERIOD)
        )
        await s.commit()
    resp = await _buy(client, employee, practice, 2)
    assert resp.status_code == 201, resp.text


async def test_a_package_of_a_master_who_cannot_work_is_refused(
    client: AsyncClient,
    world: dict,
) -> None:
    """Gate answer, В3: revoked, his published practice stays bookable
    (revoke_master cancels none), but a package -- a prepayment of his
    future sessions -- is refused."""
    practice = await _practice(client, world["m"])
    async with get_session_factory()() as s:
        await revoke_master(
            world["m"]["id"], await s.get(User, world["admin"]["id"]), s
        )
        await s.commit()
    resp = await _buy(client, world["b"], practice, 2)
    assert (resp.status_code, resp.json()["error"]) == (409, "master_not_verified")
    assert await _balance(world["b"]) == TOPUP


async def test_the_number_of_sessions_and_the_admins_greatest(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    """N = 1 and N = the greatest are bought; one more is 400 with the
    greatest named; the admin changes the greatest and the next purchase
    follows it (ruling 35)."""
    practice = await _practice(client, world["m"], price=1_000)
    await instance_values(package_max_sessions=2)
    assert (await _buy(client, world["b"], practice, 1)).status_code == 201
    assert (await _buy(client, world["b"], practice, 2)).status_code == 201
    resp = await _buy(client, world["b"], practice, 3)
    assert resp.status_code == 400
    assert resp.json()["error"] == "package_sessions_over_limit"
    assert resp.json()["max_sessions"] == 2
    await instance_values(package_max_sessions=3)
    assert (await _buy(client, world["b"], practice, 3)).status_code == 201


@pytest.mark.parametrize("sessions", [0, -1, "a", 1.5, None])
async def test_a_number_out_of_form_is_422(
    client: AsyncClient,
    world: dict,
    sessions: object,
) -> None:
    practice = await _practice(client, world["m"])
    resp = await _buy(client, world["b"], practice, sessions)
    assert resp.status_code == 422, resp.text
    assert await _balance(world["b"]) == TOPUP


async def test_one_press_is_one_package(client: AsyncClient, world: dict) -> None:
    """The same key and body -- the first package, 200, one debit; the same
    key with another number or practice -- 409 idempotency_conflict; another
    key -- another package."""
    practice = await _practice(client, world["m"])
    other = await _practice(client, world["m"])
    key = _key()
    first = await _buy(client, world["b"], practice, 2, key=key)
    again = await _buy(client, world["b"], practice, 2, key=key)
    assert (first.status_code, again.status_code) == (201, 200)
    assert again.json()["id"] == first.json()["id"]
    assert await _balance(world["b"]) == TOPUP - 2 * PRICE
    for body in ((practice, 3), (other, 2)):
        resp = await _buy(client, world["b"], body[0], body[1], key=key)
        assert (resp.status_code, resp.json()["error"]) == (409, "idempotency_conflict")
    assert (await _buy(client, world["b"], practice, 2)).status_code == 201
    assert await _balance(world["b"]) == TOPUP - 4 * PRICE
    assert await _three_sum() == 0


@pytest.mark.parametrize("key", [None, "", "   ", "k" * 201])
async def test_a_key_out_of_form_is_422(
    client: AsyncClient,
    world: dict,
    key: str | None,
) -> None:
    practice = await _practice(client, world["m"])
    headers = dict(world["b"]["h"])
    if key is not None:
        headers["Idempotency-Key"] = key
    resp = await client.post(
        PACKAGES,
        json={"practice_id": str(practice), "sessions": 2},
        headers=headers,
    )
    assert (resp.status_code, resp.json()["error"]) == (422, "idempotency_key_invalid")


async def test_two_presses_at_once_buy_one_package(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The second press waits on the buyer's row and finds the first's
    package: one package, one debit."""
    practice = await _practice(client, world["m"])
    key = _key()

    buyer = await _detached(world["b"])

    async def press(session: AsyncSession):
        return await package_module.purchase_package(
            session,
            user=buyer,
            practice_id=practice,
            sessions=2,
            idempotency_key=key,
        )

    result = await race(
        monkeypatch,
        holder=press,
        pause_in=(package_module, "_buyable_practice"),
        rival=press,
        pause="after",
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.result[1] is True and result.rival.result[1] is False
    assert await _balance(world["b"]) == TOPUP - 2 * PRICE


async def test_packages_of_one_master_at_two_prices_live_side_by_side(
    client: AsyncClient,
    world: dict,
) -> None:
    cheap = await _practice(client, world["m"], price=5_000)
    dear = await _practice(client, world["m"])
    await _package(client, world["b"], dear, 1)
    await _package(client, world["b"], dear, 1)
    await _package(client, world["b"], cheap, 1)
    mine = (await client.get(MINE, headers=world["b"]["h"])).json()
    assert sorted(p["price_cents"] for p in mine) == [5_000, PRICE, PRICE]


# ---------------------------------------------------------------------------
# 3. A booking a package pays
# ---------------------------------------------------------------------------


async def test_a_booking_takes_a_session_of_the_package(
    client: AsyncClient,
    world: dict,
) -> None:
    """The whole price out of the package, the wallet untouched; the master
    credited as at any purchase; the preview said so first."""
    practice = await _practice(client, world["m"])
    package_id = await _package(client, world["b"], practice, 3)
    wallet = await _balance(world["b"])
    preview = await client.post(
        f"{PRACTICES}/{practice}/preview-purchase",
        headers=world["b"]["h"],
    )
    assert preview.status_code == 200, preview.text
    assert {
        k: preview.json()[k]
        for k in (
            "amount_cents",
            "discount_cents",
            "paid_cents",
            "package_id",
            "company_school_id",
        )
    } == {
        "amount_cents": PRICE,
        "discount_cents": 0,
        "paid_cents": PRICE,
        "package_id": str(package_id),
        "company_school_id": None,
    }
    booking = await _book(client, world["b"], practice)
    purchase = await _purchase(booking)
    assert purchase.package_id == package_id
    assert (purchase.amount_cents, purchase.paid_cents, purchase.discount_cents) == (
        PRICE,
        PRICE,
        0,
    )
    assert await _balance(world["b"]) == wallet
    assert await _available(package_id) == 2
    assert await _held(package_id) == 2 * PRICE
    async with get_session_factory()() as s:
        credit = await s.scalar(
            select(MasterLedger.amount_cents).where(
                MasterLedger.user_id == world["m"]["id"],
                MasterLedger.practice_id == practice,
                MasterLedger.title == "Оплата за практику",
            )
        )
    assert credit == PRICE
    assert await _three_sum() == 0
    view = (await client.get(MINE, headers=world["b"]["h"])).json()[0]
    assert (
        view["sessions_available"],
        view["sessions_booked"],
        view["sessions_left"],
    ) == (2, 1, 3)
    [audit] = await _audits("purchase_created", purchase.id)
    assert audit["package_id"] == str(package_id)


@pytest.mark.parametrize("which", ["other-price", "other-master", "free"])
async def test_a_session_the_package_does_not_cover_is_the_wallets(
    client: AsyncClient,
    world: dict,
    which: str,
) -> None:
    practice = await _practice(client, world["m"])
    package_id = await _package(client, world["b"], practice, 2)
    target = {
        "other-price": lambda: _practice(client, world["m"], price=PRICE + 1),
        "other-master": lambda: _practice(client, world["n"]),
        "free": lambda: _practice(client, world["m"], price=0),
    }[which]
    session_practice = await target()
    wallet = await _balance(world["b"])
    booking = await _book(client, world["b"], session_practice)
    purchase = await _purchase(booking)
    assert purchase.package_id is None
    assert await _available(package_id) == 2
    price = 0 if which == "free" else (PRICE + 1 if which == "other-price" else PRICE)
    assert await _balance(world["b"]) == wallet - price
    assert await _three_sum() == 0


async def test_an_empty_package_and_a_refunded_one_leave_it_to_the_wallet(
    client: AsyncClient,
    world: dict,
) -> None:
    practice = await _practice(client, world["m"])
    spent = await _package(client, world["b"], practice, 1)
    await _book(client, world["b"], practice)
    assert await _available(spent) == 0
    second = await _practice(client, world["m"])
    wallet = await _balance(world["b"])
    booking = await _book(client, world["b"], second)
    assert (await _purchase(booking)).package_id is None
    assert await _balance(world["b"]) == wallet - PRICE

    refunded = await _package(client, world["d"], practice, 2)
    resp = await client.post(
        f"{ADMIN}/{refunded}/refund-remainder",
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text
    wallet = await _balance(world["d"])
    booking = await _book(client, world["d"], second)
    assert (await _purchase(booking)).package_id is None
    assert await _balance(world["d"]) == wallet - PRICE
    assert await _three_sum() == 0


async def test_of_two_packages_the_oldest_pays(
    client: AsyncClient, world: dict
) -> None:
    practice = await _practice(client, world["m"])
    old = await _package(client, world["b"], practice, 1)
    new = await _package(client, world["b"], practice, 1)
    booking = await _book(client, world["b"], practice)
    assert (await _purchase(booking)).package_id == old
    second = await _practice(client, world["m"])
    booking = await _book(client, world["b"], second)
    assert (await _purchase(booking)).package_id == new


async def test_the_company_pays_before_a_live_package(
    client: AsyncClient,
    world: dict,
) -> None:
    """An employee with a package bought past his company's limit: the
    limit open again, the company pays and the package is untouched (ruling
    43.5)."""
    company = await _school(world["c"], closed=True)
    employee = await _person(client, 6, name="Ivan")
    await _member(company, employee)
    practice = await _practice(client, world["m"], school_id=company)
    async with get_session_factory()() as s:
        await s.execute(
            update(School)
            .where(School.id == company)
            .values(session_limit=0, session_limit_period=_PERIOD)
        )
        await s.commit()
    package_id = await _package(client, employee, practice, 2)
    async with get_session_factory()() as s:
        await s.execute(
            update(School)
            .where(School.id == company)
            .values(session_limit=None, session_limit_period=None)
        )
        await s.commit()
    booking = await _book(client, employee, practice)
    purchase = await _purchase(booking)
    assert (purchase.company_school_id, purchase.package_id) == (company, None)
    assert await _available(package_id) == 2


async def test_a_promo_is_not_applied_when_a_package_pays(
    client: AsyncClient,
    world: dict,
) -> None:
    practice = await _practice(client, world["m"])
    package_id = await _package(client, world["b"], practice, 1)
    code = f"{PROMO_PREFIX}{uuid4().hex[:6]}".upper()
    async with get_session_factory()() as s:
        s.add(
            Promo(
                code=code,
                type=PromoType.MASTER.value,
                discount_percent=50,
                master_id=world["m"]["id"],
                used_count=0,
                valid_from=datetime.now(UTC) - timedelta(hours=1),
                is_active=True,
            )
        )
        await s.commit()
    booking = await _book(client, world["b"], practice, promo=code)
    purchase = await _purchase(booking)
    assert (purchase.package_id, purchase.promo_id, purchase.paid_cents) == (
        package_id,
        None,
        PRICE,
    )
    async with get_session_factory()() as s:
        assert await s.scalar(select(Promo.used_count).where(Promo.code == code)) == 0


async def test_a_booking_from_the_waitlist_is_paid_by_the_package(
    client: AsyncClient,
    world: dict,
) -> None:
    practice = await _practice(client, world["m"], seats=1)
    package_id = await _package(client, world["b"], practice, 1)
    taken = await _book(client, world["d"], practice)
    resp = await client.post(
        f"{PRACTICES}/{practice}/waitlist", headers=world["b"]["h"]
    )
    assert resp.status_code in (200, 201), resp.text
    await _cancel(world["d"], taken)
    async with get_session_factory()() as s:
        entry = (
            await s.execute(
                select(Waitlist).where(
                    Waitlist.practice_id == practice,
                    Waitlist.user_id == world["b"]["id"],
                )
            )
        ).scalar_one()
        _, booking = await confirm_waitlist(
            entry.id, await s.get(User, world["b"]["id"]), s
        )
        await s.commit()
    assert booking is not None
    assert (await _purchase(booking.id)).package_id == package_id
    assert await _available(package_id) == 0


@pytest.mark.usefixtures("mcp")
async def test_an_ai_client_books_no_session_of_a_package(
    client: AsyncClient,
    world: dict,
) -> None:
    """BE-140: an agent does not spend the client's money -- a paid practice
    is refused (payment_required) before anything is written, a package's
    session included: the package, the wallet and the ledgers as they were.
    The class closed by create_purchase_for_booking is the app's three
    paths; MCP never reaches it with a paid practice."""
    practice = await _practice(client, world["m"])
    student_id, headers, token = await _student(client, BAND_MIN + 6)
    await _person(client, 6, topup=TOPUP)
    package_id = await _package(client, {"id": student_id, "h": headers}, practice, 2)
    wallet = await _balance({"id": student_id})
    is_error, result = await _call(
        client,
        token,
        "book_practice",
        {"practice_id": str(practice)},
    )
    assert is_error and "payment_required" in str(result)
    assert await _available(package_id) == 2
    assert await _balance({"id": student_id}) == wallet
    async with get_session_factory()() as s:
        assert (
            await s.scalar(
                select(func.count())
                .select_from(Booking)
                .where(Booking.practice_id == practice)
            )
            == 0
        )
    assert await _three_sum() == 0


async def test_the_preview_without_a_package_names_none(
    client: AsyncClient,
    world: dict,
) -> None:
    practice = await _practice(client, world["m"])
    resp = await client.post(
        f"{PRACTICES}/{practice}/preview-purchase",
        headers=world["b"]["h"],
    )
    assert resp.json()["package_id"] is None and resp.json()["paid_cents"] == PRICE


# ---------------------------------------------------------------------------
# 4. The outcome, the cancel and the correction of a session of a package
# ---------------------------------------------------------------------------


async def _session_of(client, world, n: int = 2, *, school: UUID | None = None):
    practice = await _practice(client, world["m"], school_id=school)
    package_id = await _package(client, world["b"], practice, n)
    booking = await _book(client, world["b"], practice)
    return practice, package_id, booking


async def _outcome(booking_id: UUID) -> str:
    async with get_session_factory()() as s:
        return await s.scalar(
            select(SessionOutcomeRow.outcome).where(
                SessionOutcomeRow.booking_id == booking_id
            )
        )


async def test_the_practices_end_writes_the_session_off(
    client: AsyncClient,
    world: dict,
) -> None:
    """The practice's end decides the outcome (without Zoom: no-show, the
    legacy proxy) -- billable: completed, unfrozen, the commission booked;
    the package's session spent."""
    practice, package_id, booking = await _session_of(client, world)
    await _finalize(practice)
    assert await _outcome(booking) == "no_show"
    purchase = await _purchase(booking)
    assert purchase.status == PurchaseStatus.COMPLETED.value
    assert purchase.commission_cents == PRICE * PLATFORM // 100
    assert await _available(package_id) == 1
    view = (await client.get(MINE, headers=world["b"]["h"])).json()[0]
    assert (view["sessions_booked"], view["sessions_left"]) == (0, 1)
    assert await _three_sum() == 0


async def test_a_late_cancel_writes_it_off(client: AsyncClient, world: dict) -> None:
    practice = await _practice(client, world["m"], at=timedelta(hours=3))
    package_id = await _package(client, world["b"], practice, 2)
    booking = await _book(client, world["b"], practice)
    await _cancel(world["b"], booking)
    assert (await _purchase(booking)).status == PurchaseStatus.COMPLETED.value
    assert await _available(package_id) == 1
    assert await _held(package_id) == PRICE
    assert await _three_sum() == 0


async def test_attended_writes_it_off_as_well(client: AsyncClient, world: dict) -> None:
    """No-show corrected to attended: billable to billable, the money and
    the package stay."""
    practice, package_id, booking = await _session_of(client, world)
    await _finalize(practice)
    resp = await _correct(client, world, booking, "attended")
    assert resp.status_code == 200, resp.text
    assert await _outcome(booking) == "attended"
    assert await _available(package_id) == 1
    assert (await _purchase(booking)).status == PurchaseStatus.COMPLETED.value
    assert await _three_sum() == 0


async def test_an_early_cancel_gives_the_session_back(
    client: AsyncClient,
    world: dict,
) -> None:
    """The master's frozen credit reversed, the curator's share back, the
    price into the package, a session available again; the wallet
    untouched."""
    school = await _school(world["c"], closed=False, share=10)
    _practice, package_id, booking = await _session_of(client, world, school=school)
    wallet = await _balance(world["b"])
    await _cancel(world["b"], booking)
    assert (await _purchase(booking)).status == PurchaseStatus.REFUNDED.value
    assert await _available(package_id) == 2
    assert await _held(package_id) == 2 * PRICE
    assert await _balance(world["b"]) == wallet
    assert await _three_sum() == 0
    [audit] = await _audits("purchase_refunded", (await _purchase(booking)).id)
    assert audit["to_package"] is True


async def test_an_early_cancel_of_an_empty_package_gives_one_back(
    client: AsyncClient,
    world: dict,
) -> None:
    _practice, package_id, booking = await _session_of(client, world, n=1)
    assert await _available(package_id) == 0
    await _cancel(world["b"], booking)
    assert await _available(package_id) == 1


async def test_the_master_cancelling_the_practice_gives_each_session_back(
    client: AsyncClient,
    world: dict,
) -> None:
    practice = await _practice(client, world["m"])
    for_b = await _package(client, world["b"], practice, 2)
    for_d = await _package(client, world["d"], practice, 2)
    await _book(client, world["b"], practice)
    await _book(client, world["d"], practice)
    async with get_session_factory()() as s:
        p = await s.get(Practice, practice, with_for_update=True)
        p.status = PracticeStatus.CANCELLED.value
        await refund_all_bookings_for_practice(practice=p, session=s)
        await s.commit()
    assert (await _available(for_b), await _available(for_d)) == (2, 2)
    assert await _three_sum() == 0


async def test_a_block_by_the_master_gives_the_session_back(
    client: AsyncClient,
    world: dict,
) -> None:
    _practice, package_id, booking = await _session_of(client, world)
    async with get_session_factory()() as s:
        await block_student(world["m"]["id"], world["b"]["id"], s)
        await s.commit()
    assert (await _purchase(booking)).status == PurchaseStatus.REFUNDED.value
    assert await _available(package_id) == 2
    assert await _three_sum() == 0


async def test_not_billable_after_the_end_gives_the_session_back_once(
    client: AsyncClient,
    world: dict,
) -> None:
    """BE-336 on a session of a package: the commission back, the master's
    credit back, the price into the package, a session available; billable
    again -- 409 outcome_money_refunded, the one rule."""
    practice, package_id, booking = await _session_of(client, world)
    await _finalize(practice)
    assert await _available(package_id) == 1
    resp = await _correct(client, world, booking, "not_billable")
    assert resp.status_code == 200, resp.text
    assert (await _purchase(booking)).status == PurchaseStatus.REFUNDED.value
    assert await _available(package_id) == 2
    assert await _held(package_id) == 2 * PRICE
    assert await _three_sum() == 0
    resp = await _correct(client, world, booking, "not_billable")
    assert resp.status_code == 200
    assert await _available(package_id) == 2
    resp = await _correct(client, world, booking, "attended")
    assert (resp.status_code, resp.json()["error"]) == (409, "outcome_money_refunded")
    assert await _available(package_id) == 2


async def test_an_admin_excluding_an_employee_gives_the_session_back(
    client: AsyncClient,
    world: dict,
) -> None:
    """BE-315: an employee past his company's limit pays himself -- here by
    his package; the admin excludes him: the booking cancelled, its session
    back into the package, the wallet untouched, the ledgers summing to 0.
    The exclusion is the school block's core (schools/service.py
    _block_member_core): a curator's block of a member goes the same way --
    lock_refund_owners, then refund_booking -- and is not tested apart."""
    company = await _school(world["c"], closed=True)
    employee = await _person(client, 6, name="Ivan")
    await _member(company, employee)
    async with get_session_factory()() as s:
        await s.execute(
            update(School)
            .where(School.id == company)
            .values(session_limit=0, session_limit_period=_PERIOD)
        )
        await s.commit()
    practice = await _practice(client, world["m"], school_id=company)
    package_id = await _package(client, employee, practice, 2)
    booking = await _book(client, employee, practice)
    assert (await _purchase(booking)).package_id == package_id
    assert await _available(package_id) == 1
    wallet = await _balance(employee)
    resp = await client.delete(
        f"/api/v1/admin/schools/{company}/employees/{employee['id']}",
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 204, resp.text
    async with get_session_factory()() as s:
        assert (await s.get(Booking, booking)).status == "cancelled"
    assert (await _purchase(booking)).status == PurchaseStatus.REFUNDED.value
    assert await _available(package_id) == 2
    assert await _held(package_id) == 2 * PRICE
    assert await _balance(employee) == wallet
    assert await _three_sum() == 0


@pytest.mark.parametrize("path", ["early-cancel", "not-billable"])
async def test_a_session_of_a_refunded_package_goes_back_to_the_wallet(
    client: AsyncClient,
    world: dict,
    path: str,
) -> None:
    """Gate answer, ставка 5: the admin closed the package -- a session
    given back after goes to the wallet; the package is not opened again."""
    practice, package_id, booking = await _session_of(client, world, n=2)
    if path == "not-billable":
        await _finalize(practice)
    resp = await client.post(
        f"{ADMIN}/{package_id}/refund-remainder",
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text
    wallet = await _balance(world["b"])
    if path == "early-cancel":
        await _cancel(world["b"], booking)
    else:
        assert (
            await _correct(client, world, booking, "not_billable")
        ).status_code == 200
    package = await _pkg(package_id)
    assert (package.status, package.sessions_available) == ("refunded", 0)
    assert await _balance(world["b"]) == wallet + PRICE
    assert await _held(package_id) == 0
    assert await _three_sum() == 0


# ---------------------------------------------------------------------------
# 5. The client's packages, the admin's refund of the rest
# ---------------------------------------------------------------------------


async def test_the_admin_returns_what_is_available(
    client: AsyncClient,
    world: dict,
) -> None:
    """Three bought, one booked: two to the wallet, the booked one stays
    with its booking; the package closed."""
    _practice, package_id, booking = await _session_of(client, world, n=3)
    wallet = await _balance(world["b"])
    resp = await client.post(
        f"{ADMIN}/{package_id}/refund-remainder",
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert (
        body["status"],
        body["sessions_available"],
        body["sessions_booked"],
        body["sessions_left"],
    ) == ("refunded", 0, 1, 1)
    assert body["refunded_at"] is not None
    assert await _balance(world["b"]) == wallet + 2 * PRICE
    # The booked session's price left the package at its booking.
    assert await _held(package_id) == 0
    assert (await _purchase(booking)).status == PurchaseStatus.PENDING.value
    assert await _three_sum() == 0
    [audit] = await _audits("package_refunded", package_id)
    assert audit["refunded_cents"] == 2 * PRICE


async def test_a_refund_of_nothing_or_again_is_refused(
    client: AsyncClient,
    world: dict,
) -> None:
    _, empty, _ = await _session_of(client, world, n=1)
    resp = await client.post(
        f"{ADMIN}/{empty}/refund-remainder", headers=world["admin"]["h"]
    )
    assert (resp.status_code, resp.json()["error"]) == (409, "package_empty")
    practice = await _practice(client, world["m"])
    package_id = await _package(client, world["d"], practice, 2)
    first = await client.post(
        f"{ADMIN}/{package_id}/refund-remainder", headers=world["admin"]["h"]
    )
    wallet = await _balance(world["d"])
    again = await client.post(
        f"{ADMIN}/{package_id}/refund-remainder", headers=world["admin"]["h"]
    )
    assert first.status_code == 200
    assert (again.status_code, again.json()["error"]) == (409, "package_refunded")
    assert await _balance(world["d"]) == wallet
    resp = await client.post(
        f"{ADMIN}/{uuid4()}/refund-remainder", headers=world["admin"]["h"]
    )
    assert (resp.status_code, resp.json()["error"]) == (404, "package_not_found")


async def test_the_admins_routes_are_the_admins(
    client: AsyncClient, world: dict
) -> None:
    practice = await _practice(client, world["m"])
    package_id = await _package(client, world["b"], practice, 2)
    resp = await client.post(
        f"{ADMIN}/{package_id}/refund-remainder", headers=world["b"]["h"]
    )
    assert resp.status_code == 403
    resp = await client.get(
        ADMIN, params={"user_id": str(world["b"]["id"])}, headers=world["b"]["h"]
    )
    assert resp.status_code == 403
    assert await _available(package_id) == 2
    resp = await client.get(
        ADMIN,
        params={"user_id": str(world["b"]["id"])},
        headers=world["admin"]["h"],
    )
    assert [p["id"] for p in resp.json()] == [str(package_id)]


async def test_mine_is_mine(client: AsyncClient, world: dict) -> None:
    assert (await client.get(MINE, headers=world["b"]["h"])).json() == []
    practice = await _practice(client, world["m"])
    first = await _package(client, world["b"], practice, 1)
    await _package(client, world["d"], practice, 1)
    second = await _package(client, world["b"], practice, 2)
    await client.post(f"{ADMIN}/{first}/refund-remainder", headers=world["admin"]["h"])
    mine = (await client.get(MINE, headers=world["b"]["h"])).json()
    assert [(p["id"], p["status"]) for p in mine] == [
        (str(second), "active"),
        (str(first), "refunded"),
    ]


async def test_without_payments_there_are_no_packages(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    practice = await _practice(client, world["m"])
    package_id = await _package(client, world["b"], practice, 2)
    monkeypatch.setattr(settings, "option_payments", False)
    assert (await client.get(MINE, headers=world["b"]["h"])).status_code == 404
    assert (await _buy(client, world["b"], practice, 2)).status_code == 404
    resp = await client.post(
        f"{ADMIN}/{package_id}/refund-remainder", headers=world["admin"]["h"]
    )
    assert resp.status_code == 404
    assert await _available(package_id) == 2


# ---------------------------------------------------------------------------
# 6. The reports on a session of a package
# ---------------------------------------------------------------------------


async def test_the_month_report_counts_the_session_not_the_package(
    client: AsyncClient,
    world: dict,
) -> None:
    """Revenue B2C is the session's paid_cents in its month (ruling 10,
    the gate's ставка 7); the package's purchase and its rest are no
    revenue."""
    practice, _package_id, _booking = await _session_of(client, world, n=3)
    async with get_session_factory()() as s:
        month = instance_day((await s.get(Practice, practice)).scheduled_at).strftime(
            "%Y-%m"
        )
        before = await month_report(s, month)
    await _finalize(practice)
    async with get_session_factory()() as s:
        after = await month_report(s, month)
    b2c = lambda r: next(x for x in r.segments if x.segment == "b2c")  # noqa: E731
    assert b2c(after).revenue_cents - b2c(before).revenue_cents == PRICE
    assert b2c(after).sessions - b2c(before).sessions == 1


async def test_the_accruals_and_the_limit_see_a_b2c_session(
    client: AsyncClient,
    world: dict,
) -> None:
    """The accruals count the session by its outcome (ruling 33), its
    segment B2C; the company's limit counts none of it."""
    company = await _school(world["c"], closed=True)
    employee = await _person(client, 6, name="Ivan")
    await _member(company, employee)
    async with get_session_factory()() as s:
        await s.execute(
            update(School)
            .where(School.id == company)
            .values(session_limit=0, session_limit_period=_PERIOD)
        )
        await s.commit()
    practice = await _practice(client, world["m"], school_id=company)
    package_id = await _package(client, employee, practice, 1)
    booking = await _book(client, employee, practice)
    assert (await _purchase(booking)).package_id == package_id
    await _finalize(practice)
    async with get_session_factory()() as s:
        day = instance_day((await s.get(Practice, practice)).scheduled_at)
        [accrual] = await master_accruals(s, day, day, master_id=world["m"]["id"])
        used = await used_sessions(s, company, day, day, [employee["id"]])
    assert accrual.payable_sessions == 1
    assert [x.segment for x in accrual.sessions] == ["b2c"]
    assert used == {}


# ---------------------------------------------------------------------------
# 7. The races
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("first", ["a", "b"])
async def test_two_bookings_at_once_take_the_last_session_once(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
    first: str,
) -> None:
    """Two practices of the master, one session left: the holder takes it,
    the rival waits on the buyer's row and pays from the wallet; available
    never below 0. Both orders of start."""
    a = await _practice(client, world["m"])
    b = await _practice(client, world["m"])
    package_id = await _package(client, world["b"], a, 1)
    order = {"a": (a, b), "b": (b, a)}[first]

    buyer = await _detached(world["b"])

    def booking(practice_id: UUID):
        async def call(session: AsyncSession):
            return (await create_booking(buyer, practice_id, session)).id

        return call

    wallet = await _balance(world["b"])
    result = await race(
        monkeypatch,
        holder=booking(order[0]),
        pause_in=(purchase_module, "take_session"),
        rival=booking(order[1]),
        pause="after",
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    held = await _purchase(result.holder.result)
    rival = await _purchase(result.rival.result)
    assert (held.package_id, rival.package_id) == (package_id, None)
    assert await _available(package_id) == 0
    assert await _balance(world["b"]) == wallet - PRICE
    assert await _three_sum() == 0


@pytest.mark.parametrize("holder", ["booking", "refund"])
async def test_a_booking_and_the_refund_of_the_rest(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
    holder: str,
) -> None:
    """The admin's refund of the rest against a booking of the package's
    last session: one of them gets it -- the booking a session and the
    refund nothing (409 package_empty), or the refund the session and the
    booking the wallet. Never both."""
    practice = await _practice(client, world["m"])
    package_id = await _package(client, world["b"], practice, 1)
    wallet = await _balance(world["b"])

    buyer = await _detached(world["b"])
    admin = await _detached(world["admin"])

    async def book(session: AsyncSession):
        return (await create_booking(buyer, practice, session)).id

    async def refund(session: AsyncSession):
        return await package_module.refund_remainder(
            session,
            admin=admin,
            package_id=package_id,
        )

    if holder == "booking":
        result = await race(
            monkeypatch,
            holder=book,
            pause_in=(purchase_module, "take_session"),
            rival=refund,
            pause="after",
        )
        assert result.holder.committed
        assert getattr(result.rival.error, "code", None) == "package_empty"
        assert (await _purchase(result.holder.result)).package_id == package_id
        assert await _balance(world["b"]) == wallet
    else:
        result = await race(
            monkeypatch,
            holder=refund,
            pause_in=(package_module, "record_user_ledger"),
            rival=book,
            pause="after",
        )
        assert result.holder.committed and result.rival.committed
        assert (await _purchase(result.rival.result)).package_id is None
        assert await _balance(world["b"]) == wallet + PRICE - PRICE
    assert_no_deadlock(result)
    assert result.rival_waited
    assert await _available(package_id) == 0
    assert await _three_sum() == 0
