# =============================================================================
# VELO Backend -- Tests: the old admin "Выручка" is gone (BE-355)
# =============================================================================
#
# The month report (BE-250) replaced the old revenue of the admin console;
# the console dropped its calls (FE-390). BE-355 removed the server side
# whole, no legacy:
#   - GET /api/v1/admin/revenue -- the module admin/revenue/* is deleted, the
#     path answers 404 to anyone, with any query and any method;
#   - the overview (GET /api/v1/admin/stats/overview) lost revenue_cents,
#     revenue_delta_pct and commission_cents -- it answers exactly its other
#     keys, whatever money the period holds.
#
# Doubles: REPEAT (two calls, both periods), EMPTINESS (no token), SHORTAGE
# (not an admin, another method); the overview over a period WITH the paid
# purchase and the commission the three keys were counted from.
# =============================================================================
from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.main import app
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import (
    CompanyLedger,
    CompanyLedgerType,
    Purchase,
    PurchaseStatus,
)
from app.modules.practices.models import Practice, PracticeStatus, PracticeType
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, instance_value, login_user
from tests.test_admin_stats_overview import (
    OVERVIEW_DELTAS,
    OVERVIEW_VALUES,
    assert_overview_shape,
)

BAND_MIN, BAND_MAX = 80060, 80099
_ADMIN = BAND_MIN
_MASTER = BAND_MIN + 1
_OTHER = BAND_MIN + 2
_BUYER = BAND_MIN + 10

REVENUE_URL = "/api/v1/admin/revenue"
OVERVIEW_URL = "/api/v1/admin/stats/overview"


@pytest.fixture(autouse=True)
async def _band(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()
    yield
    await db_session.rollback()
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()


async def _admin(client: AsyncClient, db: AsyncSession) -> dict:
    await login_user(client, telegram_id=_ADMIN, first_name="Admin")
    await db.execute(
        update(User).where(User.telegram_id == _ADMIN).values(
            role=UserRole.ADMIN.value,
        )
    )
    await db.commit()
    auth = await login_user(client, telegram_id=_ADMIN, first_name="Admin")
    return auth_headers(auth["session_token"])


async def _paid_purchase_with_commission(
    client: AsyncClient, db: AsyncSession,
) -> None:
    """What the old revenue counted: a purchase completed now and its
    commission in the company ledger -- both in the current period."""
    auth = await login_user(client, telegram_id=_MASTER, first_name="Master")
    master_id = UUID(auth["user"]["id"])
    db.add(
        MasterProfile(
            user_id=master_id,
            data={"account": {"status": "verified"}, "profile": {"bio": "m"}},
        )
    )
    await db.flush()
    practice = Practice(
        master_id=master_id,
        title="Paid practice",
        description="x",
        practice_type=PracticeType.LIVE.value,
        status=PracticeStatus.SCHEDULED.value,
        scheduled_at=datetime.now(UTC),
        duration_minutes=60,
        timezone="UTC",
        max_participants=10,
        current_participants=1,
        is_free=False,
        price_cents=10000,
        data={"taxonomy": {"direction": "meditation", "difficulty": "beginner"}},
    )
    db.add(practice)
    await db.flush()
    buyer = await login_user(client, telegram_id=_BUYER, first_name="Buyer")
    buyer_id = UUID(buyer["user"]["id"])
    booking = Booking(
        practice_id=practice.id,
        user_id=buyer_id,
        status=BookingStatus.CONFIRMED.value,
    )
    db.add(booking)
    await db.flush()
    purchase = Purchase(
        user_id=buyer_id,
        practice_id=practice.id,
        booking_id=booking.id,
        amount_cents=10000,
        discount_cents=0,
        paid_cents=10000,
        commission_cents=1500,
        currency=settings.currency,
        platform_share_percent=await instance_value("platform_share_percent"),
        school_share_percent=0,
        status=PurchaseStatus.COMPLETED.value,
        completed_at=datetime.now(UTC),
    )
    db.add(purchase)
    await db.flush()
    db.add(
        CompanyLedger(
            amount_cents=1500,
            type=CompanyLedgerType.COMMISSION.value,
            reason="commission:be355",
            reference_id=purchase.id,
        )
    )
    await db.commit()


# =============================================================================
# GET /api/v1/admin/revenue -- no such path
# =============================================================================


@pytest.mark.parametrize(
    "query",
    ["", "?period=week", "?period=month", "?period=year", "?period=week&offset=-1"],
    ids=["no-query", "week", "month", "bad-period", "offset"],
)
async def test_the_admin_gets_404(
    client: AsyncClient, db_session: AsyncSession, query: str,
) -> None:
    """Was 200 (week, month, any offset) and 422 (a bad period). The path
    is gone: 404 whatever the query -- and again on a second call."""
    admin = await _admin(client, db_session)
    for _ in range(2):
        resp = await client.get(REVENUE_URL + query, headers=admin)
        assert resp.status_code == 404, resp.text


async def test_no_token_and_no_admin_get_404_not_401_or_403(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """Was 401 without a token and 403 for a non-admin: nothing answers
    the path now to check either."""
    assert (await client.get(REVENUE_URL)).status_code == 404
    other = await login_user(client, telegram_id=_OTHER, first_name="Other")
    resp = await client.get(REVENUE_URL, headers=auth_headers(other["session_token"]))
    assert resp.status_code == 404


async def test_another_method_is_404_not_405(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """Was 405 for a method the path did not take. No route under
    /api/v1/admin catches `revenue` as a parameter, so it is 404."""
    admin = await _admin(client, db_session)
    resp = await client.post(REVENUE_URL, json={}, headers=admin)
    assert resp.status_code == 404


def test_the_openapi_has_no_revenue() -> None:
    """The path and its two schemas left the contract generated.ts is made
    from (scripts/generate_ts_types.py reads app.openapi()); the overview's
    schema is exactly its other keys."""
    spec = app.openapi()
    assert [path for path in spec["paths"] if "revenue" in path] == []
    assert "/api/v1/admin/stats/overview" in spec["paths"]
    schemas = spec["components"]["schemas"]
    assert "AdminRevenueResponse" not in schemas
    assert "AdminRevenuePerMaster" not in schemas
    overview = set(schemas["AdminStatsOverviewResponse"]["properties"])
    assert overview == {*OVERVIEW_VALUES, *OVERVIEW_DELTAS}


# =============================================================================
# The overview -- its keys whatever money the period holds
# =============================================================================


@pytest.mark.parametrize("period", ["week", "month"])
async def test_the_overview_over_a_period_with_money_has_its_keys_only(
    client: AsyncClient, db_session: AsyncSession, period: str,
) -> None:
    """The period holds what the three keys were counted from -- a paid
    purchase and its commission -- and the overview answers exactly its
    other keys, each of its type."""
    admin = await _admin(client, db_session)
    await _paid_purchase_with_commission(client, db_session)
    resp = await client.get(f"{OVERVIEW_URL}?period={period}", headers=admin)
    assert resp.status_code == 200, resp.text
    assert_overview_shape(resp.json())
