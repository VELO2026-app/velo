# =============================================================================
# VELO -- BE-360: the instance's settings, changed by an admin on the fly
# =============================================================================
# Band 80300-80339 (free window after test_be357, telegram_id_bands.py).
#
# One section per item of the BE-360 table of works and per row of the
# gate's states:
#   1. the store: its starting values, its bounds in the database against
#      the code's BOUNDS (pg_constraint), the one row, the migration up,
#      down and up again;
#   2. the admin's API: who may read and change, every state of a change
#      (one, several, none, the same again, an unknown name, another type,
#      null, out of bounds, the discounts, the support language, the pairs),
#      the audit, and ruling 36.1 -- a platform's share over 100 with a
#      school's is refused naming the schools;
#   3. the races of ruling 36.1 on the harness, both orders: the platform's
#      share against a school's, the platform's share against a purchase;
#   4. the app's API, GET /api/v1/settings;
#   5. "the admin changed it -> the next request behaves anew", for each of
#      the 27 values;
#   6. what is already made keeps its own (gate, V6).
#
# Every value this file changes is registered with the instance_values
# fixture first (_patch below), so the store is put back as it was found.
# =============================================================================

import importlib.util
import re
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from httpx import AsyncClient
from sqlalchemy import delete, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.core.app_links import MASTER_INVITE
from app.core.audit import AuditLog
from app.core.config import settings
from app.core.database import get_engine, get_session_factory
from app.core.events.models import OutboxEvent
from app.core.events.reminders import schedule_feedback_prompt
from app.core.i18n import SUPPORTED_LANGUAGES
from app.core.instance_settings import InstanceSettings, read_instance_settings
from app.core.redis import get_redis
from app.modules.admin.masters.invites_service import issue_master_invite
from app.modules.admin.schools import service as schools_service
from app.modules.admin.schools.service import set_school_share
from app.modules.admin.settings import service as settings_service
from app.modules.admin.settings.schemas import (
    BOUNDS,
    DISCOUNT_BOUNDS,
    DISCOUNTS_LENGTH,
    NAMES,
    PAIRS,
)
from app.modules.admin.settings.service import change_settings
from app.modules.ai.quota import (
    TranscriptionQuotaExceededError,
    consume_transcription_quota,
    quota_key,
)
from app.modules.bookings import autofinalize
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.service import create_booking, list_upcoming_bookings
from app.modules.diary.checkins_service import upsert_checkin
from app.modules.diary.service import upsert_feedback
from app.modules.masters.invite_models import MasterInvite
from app.modules.masters.models import MasterProfile
from app.modules.masters.service import invite_token_hash
from app.modules.mcp import server as mcp_server
from app.modules.payments import purchase as purchase_module
from app.modules.payments.models import Purchase, PurchaseStatus
from app.modules.payments.service import record_master_ledger, record_user_ledger
from app.modules.practices.listing_service import list_public_practices
from app.modules.practices.models import (
    Practice,
    PracticeStatus,
    PracticeType,
)
from app.modules.promos.models import Promo
from app.modules.schools.models import School
from app.modules.support.models import SupportThread
from app.modules.support.service import get_admin_support_messages
from app.modules.users.models import User, UserRole
from app.modules.withdrawals.models import Withdrawal
from app.modules.withdrawals.service import create_withdrawal
from tests.helpers import (
    InstanceValues,
    auth_headers,
    full_cleanup_range,
    instance_value,
    login_user,
)
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 80300, 80339

ADMIN_SETTINGS = "/api/v1/admin/settings"
APP_SETTINGS = "/api/v1/settings"
PRACTICES = "/api/v1/practices"
BOOKINGS = "/api/v1/bookings"
PROMOS = "/api/v1/admin/promos"
MCP_TOKENS = "/api/v1/users/me/mcp-tokens"
PROMO_PREFIX = "BE360"

_REVISION = (
    Path(__file__).resolve().parent.parent
    / "migrations/versions/2026_12_12_be360a1b2c3d_instance_settings.py"
)

# The starting values of the migration (the owner's 0 and 24, the rest the
# code's values until BE-360). The support language starts at the
# environment's DEFAULT_LANGUAGE: test_the_migration_*.
STARTS: dict[str, object] = {
    "platform_share_percent": 0,
    "cancellation_deadline_hours": 24,
    "min_withdrawal_cents": 5000,
    "withdrawal_fee_cents": 200,
    "practice_min_duration_minutes": 5,
    "practice_max_duration_minutes": 480,
    "practice_max_participants_limit": 10000,
    "practice_series_max_occurrences": 40,
    "practice_duration_long_min_minutes": 60,
    "practice_time_night_start_hour": 0,
    "practice_time_morning_start_hour": 5,
    "practice_time_day_start_hour": 12,
    "practice_time_evening_start_hour": 17,
    "practice_autofinalize_buffer_minutes": 0,
    "checkin_window_hours": 24,
    "feedback_window_hours": 72,
    "prompt_feedback_delay_seconds": 3600,
    "prompt_feedback_expiry_seconds": 259200,
    "session_ttl_days": 30,
    "master_invite_ttl_seconds": 604800,
    "mcp_tokens_max_active_per_user": 10,
    "mcp_read_calls_per_minute": 60,
    "mcp_action_calls_per_hour": 10,
    "mcp_diary_writes_per_hour": 30,
    "transcription_daily_limit": 60,
    "promo_allowed_discounts": [5, 25, 50, 75, 100],
}
# The values later migrations added to the row, at their starts -- not the
# be360a1b2c3d revision's, whose row STARTS is: package_max_sessions
# (be307a1b2c3d, BE-307), master_sees_client_email (be397a1b2c3d, BE-397),
# master_topics_enabled and master_gender_enabled (be314a1b2c3d, BE-314,
# BE-393), master_sees_client_request (be390a1b2c3d, BE-390),
# support_translation_daily_limit and bio_translation_daily_versions
# (be409a1b2c3d, BE-409), education_document_required and
# education_documents_public (be137a1b2c3d, BE-338),
# late_master_change_requires_reason and closed_practice_reveals_master
# (be319a1b2c3d, BE-319, BE-374).
LATER_STARTS: dict[str, object] = {
    "package_max_sessions": 20,
    "master_sees_client_email": False,
    "master_topics_enabled": False,
    "master_gender_enabled": False,
    "master_sees_client_request": False,
    "support_translation_daily_limit": 50,
    "bio_translation_daily_versions": 5,
    "education_document_required": False,
    "education_documents_public": False,
    "meeting_platform_start": "meet",
    "late_master_change_requires_reason": False,
    "closed_practice_reveals_master": False,
}

APP_NAMES = {
    "checkin_window_hours",
    "feedback_window_hours",
    "promo_allowed_discounts",
    "practice_min_duration_minutes",
    "practice_max_duration_minutes",
    "practice_max_participants_limit",
    "practice_series_max_occurrences",
    "practice_duration_long_min_minutes",
    # BE-397: whether a master sees his clients' email and companies.
    "master_sees_client_email",
    # BE-314, BE-393: the application's topics and gender, the gender shown.
    "master_topics_enabled",
    "master_gender_enabled",
    # BE-390: whether a master sees his clients' request.
    "master_sees_client_request",
    # BE-338: whether the application needs a document of education.
    "education_document_required",
    # BE-319: a late change of a booked practice needs a reason, and how
    # close to the start "late" is -- the client's deadline.
    "late_master_change_requires_reason",
    "cancellation_deadline_hours",
}


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


async def _clean(session: AsyncSession) -> None:
    await session.execute(delete(Promo).where(Promo.code.like(f"{PROMO_PREFIX}%")))
    await session.commit()
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
    await session.commit()


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await _clean(db_session)
    yield
    await _clean(db_session)


async def _person(
    client: AsyncClient, n: int, *, role: UserRole | None = None,
) -> dict:
    auth = await login_user(client, telegram_id=BAND_MIN + n, first_name=f"P{n}")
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
                        "payout": {"method": "bank_transfer", "details": "x"},
                    },
                )
            )
        await s.commit()
    return {
        "id": uid,
        "token": auth["session_token"],
        "h": auth_headers(auth["session_token"]),
    }


@pytest.fixture
async def admin(client: AsyncClient) -> dict:
    return await _person(client, 0, role=UserRole.ADMIN)


async def _patch(
    client: AsyncClient,
    admin: dict,
    instance_values: InstanceValues,
    body: dict,
):
    """PATCH /admin/settings, the store registered for its restore first:
    every known name of the body is put as it stands, so the fixture puts
    it back at teardown whatever the PATCH does."""
    known = {name: await instance_value(name) for name in body if name in NAMES}
    if known:
        await instance_values(**known)
    return await client.patch(ADMIN_SETTINGS, json=body, headers=admin["h"])


async def _row() -> InstanceSettings:
    async with get_session_factory()() as s:
        return await read_instance_settings(s)


async def _audits() -> list[dict]:
    row = await _row()
    async with get_session_factory()() as s:
        rows = (
            await s.execute(
                select(AuditLog)
                .where(
                    AuditLog.event == "instance_setting_set",
                    AuditLog.target_id == row.id,
                    AuditLog.actor_id.in_(
                        select(User.id).where(
                            User.telegram_id.between(BAND_MIN, BAND_MAX)
                        )
                    ),
                )
                .order_by(AuditLog.created_at, AuditLog.id)
            )
        ).scalars().all()
    return [
        {"target_type": r.target_type, **r.data} for r in rows
    ]


async def _school(curator: dict, share: int) -> UUID:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=curator["id"],
            name=f"S{uuid4().hex[:8]}",
            share_percent=share,
        )
        s.add(school)
        await s.commit()
        return school.id


async def _share_of(school_id: UUID) -> int:
    async with get_session_factory()() as s:
        return (await s.get(School, school_id)).share_percent


def _practice_body(**overrides: object) -> dict:
    body: dict = {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": f"BE-360 {uuid4().hex[:8]}",
        "scheduled_at": (datetime.now(UTC) + timedelta(days=8)).isoformat(),
        "duration_minutes": 60,
        "timezone": "UTC",
        "max_participants": 20,
        "is_free": True,
        "price_cents": 0,
    }
    body.update(overrides)
    return body


async def _paid_practice(
    client: AsyncClient,
    master: dict,
    *,
    school_id: UUID | None = None,
    hours_ahead: int = 168,
) -> UUID:
    """A scheduled paid practice (10000) of the master; the school is put
    on the row afterwards."""
    resp = await client.post(
        PRACTICES,
        json=_practice_body(
            is_free=False,
            price_cents=10000,
            scheduled_at=(
                datetime.now(UTC) + timedelta(hours=hours_ahead)
            ).isoformat(),
        ),
        headers=master["h"],
    )
    assert resp.status_code == 201, resp.text
    practice_id = UUID(resp.json()["id"])
    resp = await client.patch(
        f"{PRACTICES}/{practice_id}", json={"status": "scheduled"}, headers=master["h"],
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


def _row_practice(master_id: UUID, **values: object) -> Practice:
    fields: dict = {
        "master_id": master_id,
        "title": f"BE-360 {uuid4().hex[:8]}",
        "description": "x",
        "practice_type": PracticeType.LIVE.value,
        "status": PracticeStatus.SCHEDULED.value,
        "scheduled_at": datetime.now(UTC) + timedelta(days=2),
        "duration_minutes": 60,
        "timezone": "UTC",
        "max_participants": 20,
        "current_participants": 0,
        "is_free": True,
        "price_cents": 0,
    }
    fields.update(values)
    return Practice(**fields)


async def _topup(person: dict, amount: int = 100_000) -> None:
    async with get_session_factory()() as s:
        await record_user_ledger(
            user_id=person["id"], amount_cents=amount, reason="test:topup", session=s,
        )
        await s.commit()


async def _book(client: AsyncClient, person: dict, practice_id: UUID) -> UUID:
    resp = await client.post(
        BOOKINGS, json={"practice_id": str(practice_id)}, headers=person["h"],
    )
    assert resp.status_code == 201, resp.text
    return UUID(resp.json()["id"])


async def _purchase(booking_id: UUID) -> Purchase:
    async with get_session_factory()() as s:
        return (
            await s.execute(select(Purchase).where(Purchase.booking_id == booking_id))
        ).scalar_one()


# ===========================================================================
# 1. The store
# ===========================================================================


async def test_the_store_holds_the_starting_values(
    client: AsyncClient, admin: dict,
) -> None:
    """Item 1: every value of the inventory's section 1 reads, equal to its
    starting value (the owner's 0 and 24, the code's values before). The
    support language is one of the product's: it starts at the
    environment's DEFAULT_LANGUAGE (test_the_migration_starts_the_support_
    language_at_the_default). Pair: GET answers every name, no other.

    BE-307 added package_max_sessions (its migration be307a1b2c3d, start
    20): the inventory's 27 values of BE-360 are right as they were, and
    the row now holds 28 -- the count and the starts name it
    (LATER_STARTS) instead of leaving it unchecked.

    28 was right until BE-397 added master_sees_client_email (its
    migration be397a1b2c3d, start false, ruling 76): the row held 29, and
    LATER_STARTS names its start the same way. 29 was right until BE-314
    and BE-393 added master_topics_enabled and master_gender_enabled
    (be314a1b2c3d, both starting false, rulings 77, 78): 31. 31 was right
    until BE-390 added master_sees_client_request (be390a1b2c3d, start
    false, ruling 77): 32. 32 was right until BE-409 added
    support_translation_daily_limit and bio_translation_daily_versions
    (be409a1b2c3d, starting 50 and 5): 34. 34 was right until BE-338
    added education_document_required and education_documents_public
    (be137a1b2c3d, both starting false, ruling 92): 36. 36 was right until BE-372 added
    meeting_platform_start (be372a1b2c3d, start 'meet'; shown here, changed
    only by its own route): 37. 37 was right until BE-319 and BE-374 added
    late_master_change_requires_reason and closed_practice_reveals_master
    (be319a1b2c3d, both starting false, rulings 92, 98): 39."""
    resp = await client.get(ADMIN_SETTINGS, headers=admin["h"])
    assert resp.status_code == 200, resp.text
    got = resp.json()
    assert set(got) == set(NAMES)
    assert len(NAMES) == 39
    assert {k: v for k, v in got.items() if k != "support_language"} == (
        STARTS | LATER_STARTS
    )
    assert got["support_language"] in SUPPORTED_LANGUAGES


async def _constraints() -> dict[str, str]:
    async with get_session_factory()() as s:
        rows = (
            await s.execute(
                text(
                    "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint"
                    " WHERE conrelid = 'instance_settings'::regclass"
                    " AND contype = 'c'"
                )
            )
        ).all()
    return dict(rows)


_RANGE = re.compile(
    r"^CHECK \(\(\((?P<a>\w+) >= (?P<low>-?\d+)\) AND "
    r"\((?P<b>\w+) <= (?P<high>-?\d+)\)\)\)$"
)


async def test_the_databases_bounds_are_the_codes_bounds() -> None:
    """Gate, V3: the bounds live in ONE table of the code (BOUNDS); the
    migration wrote its own snapshot as CHECKs. Read back from pg_constraint,
    the CHECKs say exactly what BOUNDS says -- a drift of either is red.
    Pair: there is a CHECK for every name, and the discounts' and the pairs'
    are there too.

    The count of CHECKs was BOUNDS, the discounts' and the four pairs' --
    right until BE-372 added the CHECK of meeting_platform_start (its two
    values, not bounds): one more, asserted by its text."""
    checks = await _constraints()
    found: dict[str, tuple[int, int]] = {}
    for name in BOUNDS:
        definition = checks[f"ck_instance_settings_{name}"]
        m = _RANGE.match(definition)
        assert m is not None, definition
        assert m["a"] == m["b"] == name
        found[name] = (int(m["low"]), int(m["high"]))
    assert found == BOUNDS

    discounts = checks["ck_instance_settings_promo_allowed_discounts"]
    low, high = DISCOUNT_BOUNDS
    short, long = DISCOUNTS_LENGTH
    assert f">= {short}" in discounts and f"<= {long}" in discounts
    assert f"{low} <= ALL" in discounts and f"{high} >= ALL" in discounts

    pairs = " ".join(v for k, v in checks.items() if "_pair_" in k)
    for lower, higher, or_equal in PAIRS:
        sign = "<=" if or_equal else "<"
        assert f"{lower} {sign} {higher}" in pairs, (lower, higher)
    start = checks["ck_instance_settings_meeting_platform_start"]
    assert "'meet'" in start and "'zoom'" in start
    assert len(checks) == len(BOUNDS) + 1 + 4 + 1


@pytest.mark.parametrize("name", sorted(BOUNDS))
async def test_the_database_refuses_a_value_out_of_its_bounds(
    name: str, instance_values: InstanceValues,
) -> None:
    """Below its least and above its greatest, written past the API: a
    CHECK refuses. For a value of a pair the pair's CHECK may be the one
    Postgres names first; that the bound's CHECK says the bound of BOUNDS is
    test_the_databases_bounds_are_the_codes_bounds. Pair: the row is as it
    was."""
    before = await instance_value(name)
    low, high = BOUNDS[name]
    paired = any(name in pair[:2] for pair in PAIRS)
    refused_by = (
        rf"ck_instance_settings_({name}|pair_\w+)" if paired
        else f"ck_instance_settings_{name}"
    )
    for value in (low - 1, high + 1):
        with pytest.raises(IntegrityError, match=refused_by):
            await instance_values(**{name: value})
    assert await instance_value(name) == before


async def test_a_second_row_is_refused() -> None:
    """One row: the unique index on a constant. Pair: the one row reads."""
    row = await _row()
    values = {name: getattr(row, name) for name in NAMES}
    async with get_session_factory()() as s:
        s.add(InstanceSettings(id=uuid4(), **values))
        with pytest.raises(IntegrityError, match="uq_instance_settings_one_row"):
            await s.flush()
        await s.rollback()
    assert (await _row()).id == row.id


def _revision_module():
    spec = importlib.util.spec_from_file_location("rev_be360", _REVISION)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


async def _migrate(steps) -> list:
    """Run the revision's steps in one transaction that is rolled back: the
    suite's row is not touched."""
    rev = _revision_module()

    def run(conn) -> list:
        with Operations.context(MigrationContext.configure(conn)):
            return steps(rev, conn)

    async with get_engine().connect() as conn:
        tx = await conn.begin()
        try:
            return await conn.run_sync(run)
        finally:
            await tx.rollback()


async def test_the_migration_goes_up_down_and_up_again(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Item 1: down drops the table, up creates it again with one row of
    the starting values; the support language is the environment's
    DEFAULT_LANGUAGE at migrate time (ruling 37) -- uk here, set for the
    case."""
    monkeypatch.setattr(settings, "default_language", "uk")

    def steps(rev, conn) -> list:
        rev.downgrade()
        gone = conn.execute(
            text("SELECT to_regclass('instance_settings')")
        ).scalar_one()
        rev.upgrade()
        rows = conn.execute(text("SELECT * FROM instance_settings")).mappings().all()
        rev.downgrade()
        rev.upgrade()
        again = conn.execute(
            text("SELECT count(*) FROM instance_settings")
        ).scalar_one()
        return [gone, [dict(r) for r in rows], again]

    gone, rows, again = await _migrate(steps)
    assert gone is None
    (row,) = rows
    assert {k: row[k] for k in STARTS} == STARTS
    assert row["support_language"] == "uk"
    assert again == 1


# ===========================================================================
# 2. The admin's API
# ===========================================================================


@pytest.mark.parametrize("method", ["get", "patch"])
async def test_the_settings_are_the_admins_alone(
    client: AsyncClient, method: str,
) -> None:
    """No token: 401; a person, a master: 403. Pair: the admin -- 200
    (every other test)."""
    user = await _person(client, 1)
    master = await _person(client, 2, role=UserRole.MASTER)
    call = getattr(client, method)
    kwargs = {"json": {"checkin_window_hours": 5}} if method == "patch" else {}
    assert (await call(ADMIN_SETTINGS, **kwargs)).status_code == 401
    for who in (user, master):
        resp = await call(ADMIN_SETTINGS, headers=who["h"], **kwargs)
        assert resp.status_code == 403, resp.text
    assert await instance_value("checkin_window_hours") == 24


async def test_one_value_changes_and_is_audited(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """The answer is every value after the change; one audit row, from ->
    to, on the store's row. Pair: the other values stay."""
    resp = await _patch(client, admin, instance_values, {"checkin_window_hours": 48})
    assert resp.status_code == 200, resp.text
    assert resp.json()["checkin_window_hours"] == 48
    assert resp.json()["feedback_window_hours"] == STARTS["feedback_window_hours"]
    assert await instance_value("checkin_window_hours") == 48
    assert await _audits() == [
        {
            "target_type": "instance_settings",
            "name": "checkin_window_hours",
            "from": 24,
            "to": 48,
        },
    ]


async def test_several_values_change_at_once(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """Two names in one body: both written, an audit row each."""
    resp = await _patch(
        client, admin, instance_values,
        {"checkin_window_hours": 12, "session_ttl_days": 7},
    )
    assert resp.status_code == 200, resp.text
    assert await instance_value("checkin_window_hours") == 12
    assert await instance_value("session_ttl_days") == 7
    assert sorted(a["name"] for a in await _audits()) == [
        "checkin_window_hours", "session_ttl_days",
    ]


async def test_an_empty_body_is_refused(client: AsyncClient, admin: dict) -> None:
    """Gate 2.5: naming nothing is the client's mistake -- 422, no audit."""
    resp = await client.patch(ADMIN_SETTINGS, json={}, headers=admin["h"])
    assert resp.status_code == 422, resp.text
    assert await _audits() == []


async def test_the_same_value_again_writes_nothing(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """Gate 2.5: 200, no audit, the row's time of change unchanged. With a
    second name that does change: one audit row, for that one."""
    before = (await _row()).updated_at
    resp = await _patch(client, admin, instance_values, {"checkin_window_hours": 24})
    assert resp.status_code == 200, resp.text
    assert await _audits() == []
    assert (await _row()).updated_at == before

    resp = await _patch(
        client, admin, instance_values,
        {"checkin_window_hours": 24, "feedback_window_hours": 48},
    )
    assert resp.status_code == 200, resp.text
    assert [a["name"] for a in await _audits()] == ["feedback_window_hours"]


@pytest.mark.parametrize(
    "body",
    [
        pytest.param({"no_such_setting": 1}, id="unknown"),
        pytest.param({"checkin_window_hours": 12, "currency": "usd"}, id="passport"),
        pytest.param({"checkin_window_hours": "12"}, id="a-string"),
        pytest.param({"checkin_window_hours": 12.0}, id="a-float"),
        pytest.param({"checkin_window_hours": True}, id="a-bool"),
        pytest.param({"checkin_window_hours": None}, id="null"),
        pytest.param({"promo_allowed_discounts": None}, id="null-list"),
        pytest.param({"support_language": None}, id="null-language"),
        pytest.param({"promo_allowed_discounts": "5,25"}, id="discounts-a-string"),
        pytest.param({"promo_allowed_discounts": [5, "25"]}, id="discount-a-string"),
        pytest.param({"support_language": 1}, id="language-a-number"),
    ],
)
async def test_a_body_that_is_not_a_change_is_refused(
    client: AsyncClient, admin: dict, instance_values: InstanceValues, body: dict,
) -> None:
    """An unknown name (a passport's too) is refused, not skipped -- and the
    valid names beside it are not written; another type, null: 422."""
    resp = await _patch(client, admin, instance_values, body)
    assert resp.status_code == 422, resp.text
    assert await instance_value("checkin_window_hours") == 24
    assert await _audits() == []


@pytest.mark.parametrize("name", sorted(BOUNDS))
async def test_a_value_out_of_its_bounds_is_refused(
    client: AsyncClient, admin: dict, instance_values: InstanceValues, name: str,
) -> None:
    """Below the least and above the greatest of BOUNDS: 422 naming it, the
    store unchanged."""
    before = await instance_value(name)
    low, high = BOUNDS[name]
    for value in (low - 1, high + 1):
        resp = await _patch(client, admin, instance_values, {name: value})
        assert resp.status_code == 422, resp.text
        assert name in resp.text
    assert await instance_value(name) == before


@pytest.mark.parametrize(
    ("name", "value"),
    [
        # Ruling 38: 0 is allowed and closes the action.
        ("mcp_read_calls_per_minute", 0),
        ("mcp_action_calls_per_hour", 0),
        ("mcp_diary_writes_per_hour", 0),
        ("transcription_daily_limit", 0),
        # BE-409: 0 turns the translation off.
        ("support_translation_daily_limit", 0),
        ("bio_translation_daily_versions", 0),
        ("cancellation_deadline_hours", 0),
        ("cancellation_deadline_hours", 720),
        ("platform_share_percent", 0),
        ("practice_autofinalize_buffer_minutes", 1440),
    ],
)
async def test_the_edges_the_owner_named_are_taken(
    client: AsyncClient,
    admin: dict,
    instance_values: InstanceValues,
    name: str,
    value: int,
) -> None:
    """Ruling 38 (12.12): 0 for the three limits of the AI clients and for
    transcription, 0..720 for the free cancellation."""
    resp = await _patch(client, admin, instance_values, {name: value})
    assert resp.status_code == 200, resp.text
    assert await instance_value(name) == value


@pytest.mark.parametrize(
    "discounts",
    [
        pytest.param([], id="empty"),
        pytest.param([5, 5], id="repeat"),
        pytest.param([0], id="zero"),
        pytest.param([101], id="over-100"),
        pytest.param(list(range(1, 12)), id="eleven"),
    ],
)
async def test_discounts_the_promo_cannot_take_are_refused(
    client: AsyncClient,
    admin: dict,
    instance_values: InstanceValues,
    discounts: list,
) -> None:
    """The three axes of the list: empty, a value twice, a value out of
    1..100, too many. Pair: the set as it was."""
    resp = await _patch(
        client, admin, instance_values, {"promo_allowed_discounts": discounts},
    )
    assert resp.status_code == 422, resp.text
    assert await instance_value("promo_allowed_discounts") == STARTS[
        "promo_allowed_discounts"
    ]


async def test_discounts_are_kept_in_order_and_the_same_set_writes_nothing(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """Out of order in: in order stored. The same set in another order is
    the same value -- no audit."""
    resp = await _patch(
        client, admin, instance_values,
        {"promo_allowed_discounts": [100, 5, 25, 50, 75]},
    )
    assert resp.status_code == 200, resp.text
    assert await _audits() == []
    resp = await _patch(
        client, admin, instance_values, {"promo_allowed_discounts": [30, 10]},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["promo_allowed_discounts"] == [10, 30]
    assert await instance_value("promo_allowed_discounts") == [10, 30]


@pytest.mark.parametrize("value", ["xx", "", "EN", "pt", "ru-RU", "e"])
async def test_a_support_language_velo_has_not_is_refused(
    client: AsyncClient, admin: dict, instance_values: InstanceValues, value: str,
) -> None:
    """Ruling 37: one of the product's languages. Pair: every product
    language is taken -- test_support_translation.py, on an instance with
    en alone."""
    resp = await _patch(client, admin, instance_values, {"support_language": value})
    assert resp.status_code == 422, resp.text
    assert await instance_value("support_language") in SUPPORTED_LANGUAGES


@pytest.mark.parametrize(
    ("body", "names"),
    [
        pytest.param(
            {"practice_min_duration_minutes": 100, "practice_max_duration_minutes": 90},
            ["practice_min_duration_minutes", "practice_max_duration_minutes"],
            id="min-over-max",
        ),
        pytest.param(
            {"practice_min_duration_minutes": 500},
            ["practice_min_duration_minutes", "practice_max_duration_minutes"],
            id="min-over-the-max-as-it-stands",
        ),
        pytest.param(
            {"withdrawal_fee_cents": 5000},
            ["withdrawal_fee_cents", "min_withdrawal_cents"],
            id="fee-equal-to-the-minimum",
        ),
        pytest.param(
            {"min_withdrawal_cents": 100},
            ["withdrawal_fee_cents", "min_withdrawal_cents"],
            id="minimum-under-the-fee-as-it-stands",
        ),
        pytest.param(
            {"prompt_feedback_delay_seconds": 259200},
            ["prompt_feedback_delay_seconds", "prompt_feedback_expiry_seconds"],
            id="delay-equal-to-the-life",
        ),
        pytest.param(
            {"practice_time_morning_start_hour": 12},
            ["practice_time_morning_start_hour", "practice_time_day_start_hour"],
            id="morning-at-day",
        ),
        pytest.param(
            {"practice_time_night_start_hour": 5},
            ["practice_time_night_start_hour", "practice_time_morning_start_hour"],
            id="night-at-morning",
        ),
        pytest.param(
            {"practice_time_evening_start_hour": 11},
            ["practice_time_day_start_hour", "practice_time_evening_start_hour"],
            id="evening-before-day",
        ),
    ],
)
async def test_a_pair_out_of_order_is_refused_naming_both(
    client: AsyncClient,
    admin: dict,
    instance_values: InstanceValues,
    body: dict,
    names: list[str],
) -> None:
    """Gate, ставка 8: the one side changed counts against the other as it
    stands; the refusal names both, nothing is written."""
    resp = await _patch(client, admin, instance_values, body)
    assert resp.status_code == 422, resp.text
    assert resp.json()["error"] == "validation_error"
    assert resp.json()["names"] == names
    for name in body:
        assert await instance_value(name) == STARTS[name]


async def test_a_pair_in_order_is_taken(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """The pairs' allowed edges: min == max duration, fee one below the
    minimum, the delay one below the life, four parts of the day apart by
    one hour."""
    resp = await _patch(
        client, admin, instance_values,
        {
            "practice_min_duration_minutes": 90,
            "practice_max_duration_minutes": 90,
            "withdrawal_fee_cents": 4999,
            "prompt_feedback_delay_seconds": 259199,
            "practice_time_night_start_hour": 20,
            "practice_time_morning_start_hour": 21,
            "practice_time_day_start_hour": 22,
            "practice_time_evening_start_hour": 23,
        },
    )
    assert resp.status_code == 200, resp.text
    assert await instance_value("practice_min_duration_minutes") == 90


async def test_a_platforms_share_over_100_with_a_schools_is_refused_naming_it(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """Ruling 36.1: 422 share_over_100, the schools listed (the largest
    share first), the store unchanged, no audit. Pair: the share that fits
    every school is taken."""
    curator = await _person(client, 3, role=UserRole.MASTER)
    big = await _school(curator, 95)
    small = await _school(curator, 93)
    await instance_values(platform_share_percent=0)

    resp = await _patch(client, admin, instance_values, {"platform_share_percent": 8})
    assert resp.status_code == 422, resp.text
    assert resp.json()["error"] == "share_over_100"
    ours = {str(big), str(small)}
    mine = [s for s in resp.json()["schools"] if s["school_id"] in ours]
    assert [(s["school_id"], s["share_percent"]) for s in mine] == [
        (str(big), 95), (str(small), 93),
    ]
    assert all(s["name"] for s in mine)
    assert await instance_value("platform_share_percent") == 0
    assert await _audits() == []

    resp = await _patch(client, admin, instance_values, {"platform_share_percent": 5})
    assert resp.status_code == 200, resp.text
    assert await instance_value("platform_share_percent") == 5


# ===========================================================================
# 3. The races of ruling 36.1 (tests/school_race_harness.py)
# ===========================================================================


def _change(admin_id: UUID, change: dict):
    async def call(session: AsyncSession) -> object:
        who = await session.get(User, admin_id)
        return await change_settings(dict(change), who, session)

    return call


def _share(admin_id: UUID, school_id: UUID, share: int):
    async def call(session: AsyncSession) -> object:
        who = await session.get(User, admin_id)
        return await set_school_share(school_id, share, who, session)

    return call


def _buy(person: dict, practice_id: UUID):
    async def call(session: AsyncSession) -> object:
        buyer = await session.get(User, person["id"])
        return await create_booking(buyer, practice_id, session)

    return call


async def test_the_platforms_share_first_then_a_schools(
    client: AsyncClient,
    admin: dict,
    instance_values: InstanceValues,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The admin raises the platform's share to 80 (a school holds 10: 90,
    fits) and stands after reading the schools, the settings FOR UPDATE.
    Another admin sets the school 30 -- fitting the 15 it reads without a
    lock. With the lock it waits, then reads 80: refused. Without it both
    would commit: 110. Invariant: platform + every school <= 100."""
    await instance_values(platform_share_percent=15)
    curator = await _person(client, 3, role=UserRole.MASTER)
    school = await _school(curator, 10)

    result = await race(
        monkeypatch,
        holder=_change(admin["id"], {"platform_share_percent": 80}),
        pause_in=(settings_service, "_schools_over"),
        pause="after",
        rival=_share(admin["id"], school, 30),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed
    assert getattr(result.rival.error, "code", None) == "share_over_100"
    assert await instance_value("platform_share_percent") == 80
    assert await _share_of(school) == 10


async def test_a_schools_share_first_then_the_platforms(
    client: AsyncClient,
    admin: dict,
    instance_values: InstanceValues,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The other order: the school's 30 is written under the settings FOR
    SHARE; the platform's 80, waiting for it, then reads the school at 30:
    refused naming it."""
    await instance_values(platform_share_percent=15)
    curator = await _person(client, 3, role=UserRole.MASTER)
    school = await _school(curator, 10)

    result = await race(
        monkeypatch,
        holder=_share(admin["id"], school, 30),
        pause_in=(schools_service, "read_instance_settings"),
        pause="after",
        rival=_change(admin["id"], {"platform_share_percent": 80}),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed
    error = result.rival.error
    assert getattr(error, "code", None) == "share_over_100"
    assert str(school) in [s["school_id"] for s in error.extra["schools"]]
    assert await instance_value("platform_share_percent") == 15
    assert await _share_of(school) == 30


async def test_the_platforms_share_against_a_purchase_while_it_changes(
    client: AsyncClient,
    admin: dict,
    instance_values: InstanceValues,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Gate 2.1: the purchase takes no lock on the settings. The admin's 90
    stands uncommitted; the purchase reads the 15 that is committed and
    takes it with the school's 10 -- it does not wait. Invariant: the
    purchase's two shares <= 100; the next purchase takes 90."""
    await instance_values(platform_share_percent=15)
    master = await _person(client, 1, role=UserRole.MASTER)
    curator = await _person(client, 3, role=UserRole.MASTER)
    buyer = await _person(client, 4)
    school = await _school(curator, 10)
    practice = await _paid_practice(client, master, school_id=school)
    await _topup(buyer)

    result = await race(
        monkeypatch,
        holder=_change(admin["id"], {"platform_share_percent": 90}),
        pause_in=(settings_service, "_schools_over"),
        pause="after",
        rival=_buy(buyer, practice),
    )
    assert_no_deadlock(result)
    assert not result.rival_waited
    assert result.holder.committed and result.rival.committed
    booking = result.rival.result.id
    p = await _purchase(booking)
    assert (p.platform_share_percent, p.school_share_percent) == (15, 10)
    assert await instance_value("platform_share_percent") == 90


async def test_a_purchase_reading_the_old_platforms_share_with_a_new_schools(
    client: AsyncClient,
    admin: dict,
    instance_values: InstanceValues,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The other order, and the price named in the gate (2.1): the purchase
    reads the platform's 80 and stands; an admin lowers it to 10 and raises
    the school's to 85 (fits 10) and commits. The purchase reads 85 with
    its 80: over 100 -- the share is cut to 20, an error is logged, nothing
    is broken. Invariant: the purchase's two shares <= 100."""
    await instance_values(platform_share_percent=80)
    master = await _person(client, 1, role=UserRole.MASTER)
    curator = await _person(client, 3, role=UserRole.MASTER)
    buyer = await _person(client, 4)
    school = await _school(curator, 20)
    practice = await _paid_practice(client, master, school_id=school)
    await _topup(buyer)

    async def lower_then_raise(session: AsyncSession) -> None:
        who = await session.get(User, admin["id"])
        await change_settings({"platform_share_percent": 10}, who, session)
        await set_school_share(school, 85, who, session)

    with capture_logs() as logs:
        result = await race(
            monkeypatch,
            holder=_buy(buyer, practice),
            pause_in=(purchase_module, "read_instance_settings"),
            pause="after",
            rival=lower_then_raise,
        )
    assert_no_deadlock(result)
    assert result.holder.committed and result.rival.committed
    p = await _purchase(result.holder.result.id)
    assert (p.platform_share_percent, p.school_share_percent) == (80, 20)
    cuts = [e for e in logs if e["event"] == "school_share_cut_at_purchase"]
    assert len(cuts) == 1 and cuts[0]["log_level"] == "error"
    assert (cuts[0]["school_share_percent"], cuts[0]["cut_to"]) == (85, 20)


# ===========================================================================
# 4. The app's API
# ===========================================================================


async def test_the_app_reads_its_values_and_the_next_request_sees_a_change(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """Gate 2.6: any signed-in person, exactly the values of APP_NAMES;
    without a token 401. Item 3: a value the admin changed is in the next
    answer.

    The eight values of BE-360 were exactly the answer until BE-397 added
    master_sees_client_email to it (ruling 76, the gate's B8: the app
    decides by it whether to show the client's email) -- APP_NAMES held
    nine, and nine was right until BE-314 and BE-393 gave the app
    master_topics_enabled and master_gender_enabled (the application form
    and the catalog's filter read them): eleven, and eleven was right until
    BE-390 added master_sees_client_request (the request's own switch,
    ruling 77): twelve, and twelve was right until BE-338 gave the app
    education_document_required (the application form reads it; what clients
    see is no form's question, so education_documents_public is not here):
    thirteen, and the exact comparison stays."""
    user = await _person(client, 1)
    assert (await client.get(APP_SETTINGS)).status_code == 401
    resp = await client.get(APP_SETTINGS, headers=user["h"])
    assert resp.status_code == 200, resp.text
    assert set(resp.json()) == APP_NAMES
    assert resp.json()["checkin_window_hours"] == 24

    await _patch(
        client, admin, instance_values,
        {"checkin_window_hours": 6, "promo_allowed_discounts": [10, 20]},
    )
    resp = await client.get(APP_SETTINGS, headers=user["h"])
    assert resp.json()["checkin_window_hours"] == 6
    assert resp.json()["promo_allowed_discounts"] == [10, 20]


# ===========================================================================
# 5. The admin changed it -> the next request behaves anew (item 4)
# ===========================================================================


async def test_platform_share_percent(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    await instance_values(platform_share_percent=15)
    master = await _person(client, 1, role=UserRole.MASTER)
    buyer = await _person(client, 4)
    practice = await _paid_practice(client, master)
    await _topup(buyer)
    first = await _book(client, buyer, practice)
    await _patch(client, admin, instance_values, {"platform_share_percent": 40})
    other = await _person(client, 5)
    await _topup(other)
    second = await _book(client, other, practice)
    assert (await _purchase(first)).platform_share_percent == 15
    assert (await _purchase(second)).platform_share_percent == 40


async def test_cancellation_deadline_hours(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """A practice 10 hours ahead: under 24 a cancel is late (the purchase
    completes); under 5 the next cancel is free (refunded). The booking
    made under 24 is judged by 5 -- the deadline of the cancel."""
    master = await _person(client, 1, role=UserRole.MASTER)
    practice = await _paid_practice(client, master, hours_ahead=10)
    late, free = await _person(client, 4), await _person(client, 5)
    for who in (late, free):
        await _topup(who)
    late_booking = await _book(client, late, practice)
    free_booking = await _book(client, free, practice)

    resp = await client.delete(f"{BOOKINGS}/{late_booking}", headers=late["h"])
    assert resp.status_code == 200, resp.text
    await _patch(client, admin, instance_values, {"cancellation_deadline_hours": 5})
    resp = await client.delete(f"{BOOKINGS}/{free_booking}", headers=free["h"])
    assert resp.status_code == 200, resp.text

    assert (await _purchase(late_booking)).status == PurchaseStatus.COMPLETED.value
    assert (await _purchase(free_booking)).status == PurchaseStatus.REFUNDED.value


async def test_promo_allowed_discounts(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    body = {"code": f"{PROMO_PREFIX}TEN", "discount_percent": 10}
    resp = await client.post(PROMOS, json=body, headers=admin["h"])
    assert resp.status_code == 400, resp.text
    await _patch(
        client, admin, instance_values, {"promo_allowed_discounts": [10, 100]},
    )
    resp = await client.post(PROMOS, json=body, headers=admin["h"])
    assert resp.status_code == 201, resp.text


async def _master_with_balance(client: AsyncClient, n: int, cents: int) -> dict:
    master = await _person(client, n, role=UserRole.MASTER)
    async with get_session_factory()() as s:
        await record_master_ledger(
            user_id=master["id"],
            amount_cents=cents,
            reason="test_credit",
            is_frozen=False,
            session=s,
        )
        await s.commit()
    return master


async def _withdraw(master: dict, amount: int):
    async with get_session_factory()() as s:
        user = await s.get(User, master["id"])
        withdrawal, _created = await create_withdrawal(user, amount, s)
        await s.commit()
        return withdrawal


async def test_min_withdrawal_cents(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    master = await _master_with_balance(client, 1, 10000)
    with pytest.raises(Exception, match="Minimum withdrawal amount is 5000"):
        await _withdraw(master, 1000)
    await _patch(client, admin, instance_values, {"min_withdrawal_cents": 1000})
    assert (await _withdraw(master, 1000)).amount_cents == 1000


async def test_withdrawal_fee_cents(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    master = await _master_with_balance(client, 1, 20000)
    assert (await _withdraw(master, 5000)).fee_cents == 200
    await _patch(client, admin, instance_values, {"withdrawal_fee_cents": 700})
    assert (await _withdraw(master, 5000)).fee_cents == 700


async def _create(client: AsyncClient, master: dict, **overrides: object):
    return await client.post(
        PRACTICES, json=_practice_body(**overrides), headers=master["h"],
    )


async def test_practice_min_duration_minutes(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """Gate 2.3: refused by the service, validation_error with the schema's
    words, by the bounds of this request."""
    master = await _person(client, 1, role=UserRole.MASTER)
    assert (await _create(client, master, duration_minutes=20)).status_code == 201
    await _patch(client, admin, instance_values, {"practice_min_duration_minutes": 30})
    resp = await _create(client, master, duration_minutes=20)
    assert resp.status_code == 422, resp.text
    assert resp.json() == {
        "error": "validation_error",
        "message": "duration_minutes must be between 30 and 480",
    }
    assert (await _create(client, master, duration_minutes=30)).status_code == 201


async def test_practice_max_duration_minutes(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    master = await _person(client, 1, role=UserRole.MASTER)
    assert (await _create(client, master, duration_minutes=120)).status_code == 201
    await _patch(client, admin, instance_values, {"practice_max_duration_minutes": 90})
    resp = await _create(client, master, duration_minutes=120)
    assert resp.status_code == 422, resp.text
    assert resp.json()["message"] == "duration_minutes must be between 5 and 90"
    assert (await _create(client, master, duration_minutes=90)).status_code == 201


async def test_practice_max_participants_limit(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    master = await _person(client, 1, role=UserRole.MASTER)
    assert (await _create(client, master, max_participants=11)).status_code == 201
    await _patch(
        client, admin, instance_values, {"practice_max_participants_limit": 10},
    )
    resp = await _create(client, master, max_participants=11)
    assert resp.status_code == 422, resp.text
    assert resp.json()["message"] == "max_participants must be <= 10"
    assert (await _create(client, master, max_participants=10)).status_code == 201
    # The edit of a practice names its places too.
    created = await _create(client, master, max_participants=5)
    resp = await client.patch(
        f"{PRACTICES}/{created.json()['id']}",
        json={"max_participants": 11},
        headers=master["h"],
    )
    assert resp.status_code == 422, resp.text


def _series(count: int) -> dict:
    return {
        "practice_type": "series",
        "recurrence": {"period": "daily", "end": "after_count", "count": count},
    }


async def test_practice_series_max_occurrences(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    master = await _person(client, 1, role=UserRole.MASTER)
    assert (await _create(client, master, **_series(4))).status_code == 201
    await _patch(
        client, admin, instance_values, {"practice_series_max_occurrences": 3},
    )
    resp = await _create(client, master, **_series(4))
    assert resp.status_code == 422, resp.text
    assert resp.json()["message"] == (
        "count must be <= 3 (series occurrence cap), got 4"
    )
    assert (await _create(client, master, **_series(3))).status_code == 201


async def test_practice_duration_long_min_minutes(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """The catalog's "long" bucket by the threshold of this request."""
    master = await _person(client, 1, role=UserRole.MASTER)
    viewer = await _person(client, 4)
    async with get_session_factory()() as s:
        s.add(_row_practice(master["id"], duration_minutes=60))
        await s.commit()

    async def long_ones() -> int:
        async with get_session_factory()() as s:
            user = await s.get(User, viewer["id"])
            page = await list_public_practices(
                s, user=user, master_id=master["id"], duration_bucket="long",
            )
            return page.total

    assert await long_ones() == 1
    await _patch(
        client, admin, instance_values, {"practice_duration_long_min_minutes": 61},
    )
    assert await long_ones() == 0


@pytest.mark.parametrize(
    ("change", "bucket"),
    [
        ({"practice_time_morning_start_hour": 11}, "night"),
        ({"practice_time_night_start_hour": 10, "practice_time_morning_start_hour": 11},
         "night"),
        ({"practice_time_day_start_hour": 10}, "day"),
        ({"practice_time_evening_start_hour": 10, "practice_time_day_start_hour": 9},
         "evening"),
    ],
)
async def test_the_parts_of_the_day(
    client: AsyncClient,
    admin: dict,
    instance_values: InstanceValues,
    change: dict,
    bucket: str,
) -> None:
    """A practice at 10:00 for a viewer in UTC is in the morning by the
    starting hours; each start hour moved past it puts it elsewhere on the
    next request -- the four values of the time_of_day filter."""
    master = await _person(client, 1, role=UserRole.MASTER)
    viewer = await _person(client, 4)
    at = (datetime.now(UTC) + timedelta(days=2)).replace(
        hour=10, minute=0, second=0, microsecond=0,
    )
    async with get_session_factory()() as s:
        (await s.get(User, viewer["id"])).timezone = "UTC"
        s.add(_row_practice(master["id"], scheduled_at=at))
        await s.commit()

    async def in_bucket(name: str) -> int:
        async with get_session_factory()() as s:
            user = await s.get(User, viewer["id"])
            page = await list_public_practices(
                s, user=user, master_id=master["id"], time_of_day=name,
            )
            return page.total

    assert await in_bucket("morning") == 1
    await _patch(client, admin, instance_values, change)
    assert await in_bucket("morning") == 0
    assert await in_bucket(bucket) == 1


async def test_practice_autofinalize_buffer_minutes(
    client: AsyncClient,
    admin: dict,
    instance_values: InstanceValues,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The worker's pass reads the buffer anew: a practice that ended 22
    hours ago is due under 0 and not under 1440."""
    monkeypatch.setattr(settings, "practice_autofinalize_batch_size", 100_000)
    master = await _person(client, 1, role=UserRole.MASTER)
    practice = _row_practice(
        master["id"], scheduled_at=datetime.now(UTC) - timedelta(hours=23),
    )
    async with get_session_factory()() as s:
        s.add(practice)
        await s.commit()
    assert practice.id in await autofinalize._claim_overdue_ids()
    await _patch(
        client, admin, instance_values, {"practice_autofinalize_buffer_minutes": 1440},
    )
    assert practice.id not in await autofinalize._claim_overdue_ids()


async def _booked(
    client: AsyncClient, practice: Practice, status: str, n: int = 4,
) -> User:
    person = await _person(client, n)
    async with get_session_factory()() as s:
        s.add(practice)
        await s.flush()
        s.add(Booking(practice_id=practice.id, user_id=person["id"], status=status))
        await s.commit()
        return await s.get(User, person["id"])


async def test_checkin_window_hours(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    master = await _person(client, 1, role=UserRole.MASTER)
    practice = _row_practice(
        master["id"], scheduled_at=datetime.now(UTC) + timedelta(hours=30),
    )
    user = await _booked(client, practice, BookingStatus.CONFIRMED.value)
    async with get_session_factory()() as s:
        with pytest.raises(Exception, match="opens 24h before"):
            await upsert_checkin(user, practice.id, 5, s)
    await _patch(client, admin, instance_values, {"checkin_window_hours": 48})
    async with get_session_factory()() as s:
        _checkin, is_new = await upsert_checkin(user, practice.id, 5, s)
        await s.rollback()
    assert is_new


async def test_feedback_window_hours(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    master = await _person(client, 1, role=UserRole.MASTER)
    practice = _row_practice(
        master["id"],
        status=PracticeStatus.COMPLETED.value,
        scheduled_at=datetime.now(UTC) - timedelta(hours=80),
    )
    user = await _booked(client, practice, BookingStatus.ATTENDED.value)
    async with get_session_factory()() as s:
        with pytest.raises(Exception, match="Feedback window has closed"):
            await upsert_feedback(user, practice.id, 5, s)
    await _patch(client, admin, instance_values, {"feedback_window_hours": 100})
    async with get_session_factory()() as s:
        _feedback, is_new = await upsert_feedback(user, practice.id, 5, s)
        await s.rollback()
    assert is_new


async def test_the_feedback_prompts_delay_and_life(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """prompt_feedback_delay_seconds and prompt_feedback_expiry_seconds: the
    prompt queued after the change carries them."""
    await _patch(
        client, admin, instance_values,
        {"prompt_feedback_delay_seconds": 60, "prompt_feedback_expiry_seconds": 600},
    )
    user_id, practice_id = str(uuid4()), str(uuid4())
    async with get_session_factory()() as s:
        before = datetime.now(UTC)
        await schedule_feedback_prompt(
            s, user_id=user_id, practice_id=practice_id, practice_title="Yoga",
        )
        await s.flush()
        (payload,) = (
            await s.execute(
                select(OutboxEvent.payload).where(
                    OutboxEvent.payload["idempotency_key"].astext
                    == f"feedback-prompt:{practice_id}:{user_id}"
                )
            )
        ).scalars().all()
        await s.rollback()
    sent_at = datetime.fromisoformat(payload["scheduled_at"])
    expiry = datetime.fromisoformat(payload["expiry_at"])
    assert before + timedelta(seconds=60) <= sent_at
    assert sent_at <= before + timedelta(seconds=120)
    assert expiry - sent_at == timedelta(seconds=540)


async def test_session_ttl_days(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """The next sign-in's session lives the new TTL."""
    first = await _person(client, 4)
    assert await get_redis().ttl(f"session:{first['token']}") > 29 * 86400
    await _patch(client, admin, instance_values, {"session_ttl_days": 2})
    second = await _person(client, 5)
    ttl = await get_redis().ttl(f"session:{second['token']}")
    assert 2 * 86400 - 60 < ttl <= 2 * 86400


async def _invite_lifetime(link: str) -> timedelta:
    token_hash = invite_token_hash(link.split(MASTER_INVITE, 1)[1])
    async with get_session_factory()() as s:
        invite = (
            await s.execute(
                select(MasterInvite).where(MasterInvite.token_hash == token_hash)
            )
        ).scalar_one()
    return invite.expires_at - invite.issued_at


async def test_master_invite_ttl_seconds(
    client: AsyncClient,
    admin: dict,
    instance_values: InstanceValues,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The next invite lives the new TTL; the one issued before keeps its
    own (gate, V6). BE-298: the lifetime was read as the TTL of a Redis key;
    the invite is a row of master_invites now, and its expires_at is the
    fact -- the same promise, read where it is kept."""
    monkeypatch.setattr(settings, "telegram_bot_url", "https://t.me/velo_testbot")

    async def issue() -> str:
        async with get_session_factory()() as s:
            who = await s.get(User, admin["id"])
            link = (await issue_master_invite(who, s)).invite_link
            await s.commit()
        return link

    old_link = await issue()
    await _patch(client, admin, instance_values, {"master_invite_ttl_seconds": 600})
    new_link = await issue()

    assert await _invite_lifetime(new_link) == timedelta(seconds=600)
    assert await _invite_lifetime(old_link) == timedelta(days=7)


async def test_support_language(
    client: AsyncClient,
    admin: dict,
    instance_values: InstanceValues,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The admin's feed of a support thread is read in the support language
    of THIS request: en (the client's own -- one read), then ru (two reads:
    ru, and the client's en)."""
    await instance_values(support_language="en")
    person = await _person(client, 4)
    thread_id = uuid4()
    async with get_session_factory()() as s:
        (await s.get(User, person["id"])).language = "en"
        s.add(SupportThread(comms_thread_id=thread_id, client_user_id=person["id"]))
        await s.commit()
    fake = AsyncMock(return_value={"items": [], "next_cursor": None})
    monkeypatch.setattr("app.modules.support.service.comms_request", fake)

    async def locales() -> list[str]:
        fake.reset_mock()
        async with get_session_factory()() as s:
            await get_admin_support_messages(
                s, thread_id=thread_id, limit=20, cursor=None,
            )
        return [c.kwargs["params"]["locale"] for c in fake.await_args_list]

    assert await locales() == ["en"]
    await _patch(client, admin, instance_values, {"support_language": "ru"})
    assert await locales() == ["ru", "en"]


async def test_mcp_tokens_max_active_per_user(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    person = await _person(client, 4)
    resp = await client.post(MCP_TOKENS, json={"name": "one"}, headers=person["h"])
    assert resp.status_code == 201, resp.text
    await _patch(
        client, admin, instance_values, {"mcp_tokens_max_active_per_user": 1},
    )
    resp = await client.post(MCP_TOKENS, json={"name": "two"}, headers=person["h"])
    assert resp.status_code == 409, resp.text
    assert resp.json()["error"] == "mcp_token_limit_reached"


@pytest.mark.parametrize(
    "budget",
    [mcp_server.READ_BUDGET, mcp_server.ACTION_BUDGET, mcp_server.DIARY_BUDGET],
    ids=lambda b: b.limit_setting,
)
async def test_the_ai_clients_budgets(
    client: AsyncClient,
    admin: dict,
    instance_values: InstanceValues,
    budget,
) -> None:
    """Each of the three limits, read at each call: 1 lets one call in and
    refuses the next with a retry hint; 0 closes the action -- no hint, and
    nothing is counted (ruling 38)."""
    budget_id = f"be360-{uuid4()}"
    key = f"mcp:{budget.prefix}:{budget_id}"
    redis = get_redis()
    try:
        await _patch(client, admin, instance_values, {budget.limit_setting: 1})
        assert await mcp_server._limit(budget_id, budget) is None
        refused = await mcp_server._limit(budget_id, budget)
        assert refused.is_error
        assert refused.structured_content["error"] == "rate_limited"
        assert "retry_after_seconds" in refused.structured_content

        await redis.delete(key)
        await _patch(client, admin, instance_values, {budget.limit_setting: 0})
        closed = await mcp_server._limit(budget_id, budget)
        assert closed.is_error
        assert closed.structured_content["error"] == "rate_limited"
        assert "retry_after_seconds" not in closed.structured_content
        assert await redis.exists(key) == 0
    finally:
        await redis.delete(key)


async def test_transcription_daily_limit(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """A change mid-day reaches the next take, today's count included
    (gate, V6): one spent; the limit 1 refuses the next, 3 lets it in; 0
    refuses every take and counts none."""
    user_id = uuid4()
    key = quota_key(user_id, datetime.now(UTC).date())
    redis = get_redis()
    try:
        await consume_transcription_quota(user_id)
        await _patch(client, admin, instance_values, {"transcription_daily_limit": 1})
        with pytest.raises(TranscriptionQuotaExceededError):
            await consume_transcription_quota(user_id)
        await _patch(client, admin, instance_values, {"transcription_daily_limit": 3})
        await consume_transcription_quota(user_id)
        assert await redis.get(key) == "3"
        await _patch(client, admin, instance_values, {"transcription_daily_limit": 0})
        with pytest.raises(TranscriptionQuotaExceededError):
            await consume_transcription_quota(user_id)
        assert await redis.get(key) == "3"
    finally:
        await redis.delete(key)


# ===========================================================================
# 6. What is already made keeps its own (gate, V6)
# ===========================================================================


async def test_a_session_keeps_its_ttl_and_logout_all_still_finds_it(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """A session issued under 30 days keeps them when the TTL is lowered to
    1; the person's index outlives the shorter one (EXPIRE GT), so
    logout-all closes both. Under the index's old TTL -- set to the TTL of
    each sign-in -- the index would end with the new session and the old
    one would be left out of logout-all."""
    first = await _person(client, 4)
    await _patch(client, admin, instance_values, {"session_ttl_days": 1})
    second = await _person(client, 4)
    redis = get_redis()
    index = f"user_sessions:{first['id']}"
    assert await redis.ttl(f"session:{first['token']}") > 29 * 86400
    assert await redis.ttl(f"session:{second['token']}") <= 86400
    assert await redis.ttl(index) > 29 * 86400
    assert set(await redis.zrange(index, 0, -1)) >= {first["token"], second["token"]}

    resp = await client.post("/api/v1/auth/logout-all", headers=second["h"])
    assert resp.status_code == 204, resp.text
    assert await redis.exists(f"session:{first['token']}") == 0
    assert await redis.exists(f"session:{second['token']}") == 0


async def test_a_session_given_a_longer_ttl_lengthens_the_index(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """The other way: the index made under 1 day is lengthened to 30 by the
    next sign-in (EXPIRE GT), so it lives as long as its longest token."""
    await instance_values(session_ttl_days=1)
    first = await _person(client, 4)
    index = f"user_sessions:{first['id']}"
    assert await get_redis().ttl(index) <= 86400
    await _patch(client, admin, instance_values, {"session_ttl_days": 30})
    await _person(client, 4)
    assert await get_redis().ttl(index) > 29 * 86400


async def test_a_series_born_after_its_cap_was_lowered_is_refused(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """Gate 2.3: the check is called at the series' birth too. A draft
    asking for 5 under 40 is refused at its publication under 3 -- the
    master named the number, it is not cut -- and stays a draft with no
    child. Pair: under 5 it is born whole."""
    master = await _person(client, 1, role=UserRole.MASTER)
    created = await _create(client, master, **_series(5))
    assert created.status_code == 201, created.text
    root = created.json()["id"]
    await _patch(
        client, admin, instance_values, {"practice_series_max_occurrences": 3},
    )
    resp = await client.patch(
        f"{PRACTICES}/{root}", json={"status": "scheduled"}, headers=master["h"],
    )
    assert resp.status_code == 422, resp.text
    assert resp.json()["error"] == "validation_error"

    async def children() -> int:
        async with get_session_factory()() as s:
            return len(
                (
                    await s.execute(
                        select(Practice.id).where(
                            Practice.parent_practice_id == UUID(root)
                        )
                    )
                ).all()
            )

    async with get_session_factory()() as s:
        assert (await s.get(Practice, UUID(root))).status == "draft"
    assert await children() == 0

    await _patch(
        client, admin, instance_values, {"practice_series_max_occurrences": 5},
    )
    resp = await client.patch(
        f"{PRACTICES}/{root}", json={"status": "scheduled"}, headers=master["h"],
    )
    assert resp.status_code == 200, resp.text
    assert await children() == 4


async def test_a_practice_outside_the_new_bounds_is_edited_in_its_other_fields(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """A practice of 120 minutes, the maximum lowered to 90: its title
    edits; its duration sent again is checked -- the body names it."""
    master = await _person(client, 1, role=UserRole.MASTER)
    created = await _create(client, master, duration_minutes=120)
    practice = created.json()["id"]
    await _patch(client, admin, instance_values, {"practice_max_duration_minutes": 90})
    resp = await client.patch(
        f"{PRACTICES}/{practice}", json={"title": "Renamed"}, headers=master["h"],
    )
    assert resp.status_code == 200, resp.text
    resp = await client.patch(
        f"{PRACTICES}/{practice}",
        json={"title": "Again", "duration_minutes": 120},
        headers=master["h"],
    )
    assert resp.status_code == 422, resp.text


async def test_the_nearest_bookings_end_by_each_practices_own_duration(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """Gate 2.4: a practice of 60 minutes that began 30 minutes ago is on;
    with the longest duration lowered to 10 it still is (the old cut-off,
    now - the longest duration, dropped it). Pair: one of 20 minutes that
    began 30 ago is over."""
    master = await _person(client, 1, role=UserRole.MASTER)
    started = datetime.now(UTC) - timedelta(minutes=30)
    on = _row_practice(master["id"], scheduled_at=started, duration_minutes=60)
    user = await _booked(client, on, BookingStatus.CONFIRMED.value)
    over = _row_practice(master["id"], scheduled_at=started, duration_minutes=20)
    async with get_session_factory()() as s:
        s.add(over)
        await s.flush()
        s.add(Booking(
            practice_id=over.id, user_id=user.id,
            status=BookingStatus.CONFIRMED.value,
        ))
        await s.commit()
    await _patch(
        client, admin, instance_values,
        {"practice_min_duration_minutes": 5, "practice_max_duration_minutes": 10},
    )
    async with get_session_factory()() as s:
        rows = await list_upcoming_bookings(await s.get(User, user.id), s)
    assert [practice.id for _b, practice, *_ in rows] == [on.id]


async def test_a_withdrawal_made_under_the_old_minimum_stays(
    client: AsyncClient, admin: dict, instance_values: InstanceValues,
) -> None:
    """A request of 5000 under 5000; the minimum raised to 8000: the request
    is not checked again -- it stands, pending."""
    master = await _master_with_balance(client, 1, 10000)
    withdrawal = await _withdraw(master, 5000)
    await _patch(client, admin, instance_values, {"min_withdrawal_cents": 8000})
    async with get_session_factory()() as s:
        row = await s.get(Withdrawal, withdrawal.id)
        assert (row.amount_cents, row.status) == (5000, "pending")
