# =============================================================================
# VELO -- BE-306: a master's accruals in his cabinet
# =============================================================================
# Band 80260-80299 (the line's plan, telegram_id_bands.py).
#
# GET /api/v1/masters/me/accruals?month= -- the tiles of the master's month,
# the same tiles the admin sees on his card: one function
# (finance/accruals.py master_month_accrual), one form. One test per state of
# the BE-306 gate (the report maps them): who calls, the month, every state of
# the count by one master, the options. Wherever the count is asked, the
# master's answer is compared whole with the admin's for the same master and
# month (_both).
#
# THE WORLD: outcomes are written as the system writes them, practices as
# rows (as BE-249's file does); the month is September 2024 in Europe/Kyiv
# (UTC+3 then). Every read is of one master, so another file's rows of the
# same month never reach these. The catalog rows are named be306_* and the
# rates this file set -- the instance's default included -- are removed
# around every test.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime
from itertools import count
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.core.instance_time import instance_today
from app.modules.admin.masters.service import revoke_master
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import SessionOutcome, SessionOutcomeRow
from app.modules.finance.events import set_event_terms
from app.modules.finance.models import FinancePrice, PriceKind
from app.modules.finance.prices import set_price
from app.modules.masters import accruals_router
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import MasterLedger
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.practices.service_kind_models import PracticeServiceKind
from app.modules.schools.models import School
from app.modules.users.models import User, UserRole
from tests.helpers import (
    auth_headers,
    full_cleanup_range,
    login_user,
    switch_self_to_master,
)

BAND_MIN, BAND_MAX = 80260, 80299
# Participants, made as rows, take the band's top.
_ROWS_FROM = BAND_MIN + 20
_row_numbers = count()

MINE = "/api/v1/masters/me/accruals"
CARD = "/api/v1/admin/finance/accruals"
INCOME = "/api/v1/masters/me/income"
MONTH = "2024-09"
SEPT_5 = datetime(2024, 9, 5, 10, 0, tzinfo=UTC)
SEPT_20 = datetime(2024, 9, 20, 10, 0, tzinfo=UTC)
AUG_10 = datetime(2024, 8, 10, 10, 0, tzinfo=UTC)
# 21:30 UTC is 00:30 the next day in Kyiv (UTC+3 in summer).
AUG_31_LATE = datetime(2024, 8, 31, 21, 30, tzinfo=UTC)  # 1 September in Kyiv
SEPT_30_LATE = datetime(2024, 9, 30, 21, 30, tzinfo=UTC)  # 1 October in Kyiv

WEBINAR = "be306_webinar"
CONSULTATION = "be306_consultation"

A, L, N = (
    SessionOutcome.ATTENDED,
    SessionOutcome.LATE_CANCEL,
    SessionOutcome.NO_SHOW,
)


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


async def _clean(session: AsyncSession) -> None:
    band_users = select(User.id).where(User.telegram_id.between(BAND_MIN, BAND_MAX))
    await session.execute(
        delete(FinancePrice).where(
            or_(
                FinancePrice.set_by_user_id.in_(band_users),
                FinancePrice.target_id.in_(band_users),
            )
        )
    )
    await session.execute(
        delete(MasterLedger).where(MasterLedger.user_id.in_(band_users))
    )
    # Committed before the helper: full_cleanup_range opens with a rollback.
    await session.commit()
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
    await session.execute(
        delete(PracticeServiceKind).where(PracticeServiceKind.value.like("be306_%"))
    )
    await session.commit()


@pytest.fixture(autouse=True)
async def _cleanup(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncGenerator[None, None]:
    monkeypatch.setattr(settings, "timezone", "Europe/Kyiv")
    await _clean(db_session)
    yield
    await _clean(db_session)


async def _person(
    client: AsyncClient,
    n: int,
    *,
    role: UserRole | None = None,
    profile: str | None = None,
    name: str = "P",
) -> dict:
    """A person who logs in; `profile` -- the status of a master profile."""
    auth = await login_user(client, telegram_id=BAND_MIN + n, first_name=name)
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        if role is not None:
            (await s.get(User, uid)).role = role.value
        if profile is not None:
            s.add(
                MasterProfile(
                    user_id=uid,
                    data={
                        "account": {"status": profile},
                        "profile": {"bio": "m", "methods": []},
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
async def world(client: AsyncClient) -> dict:
    """An admin, two verified masters in the master's mode, a person, and
    the catalog's webinar (billed per event) and consultation."""
    async with get_session_factory()() as s:
        s.add_all(
            [
                PracticeServiceKind(
                    value=WEBINAR, label="Вебінар", billed_per_event=True,
                ),
                PracticeServiceKind(
                    value=CONSULTATION, label="Консультація",
                    billed_per_event=False,
                ),
            ]
        )
        await s.commit()
    return {
        "admin": await _person(client, 0, role=UserRole.ADMIN, name="Olena"),
        "m1": await _person(
            client, 1, role=UserRole.MASTER, profile="verified", name="Iryna",
        ),
        "m2": await _person(
            client, 2, role=UserRole.MASTER, profile="verified", name="Bohdan",
        ),
        "u": await _person(client, 3, name="Pavlo"),
    }


async def _row_user(name: str = "E") -> UUID:
    """A person made as a row of the band -- no login needed."""
    async with get_session_factory()() as s:
        user = User(telegram_id=_ROWS_FROM + next(_row_numbers) % 20, first_name=name)
        s.add(user)
        await s.commit()
        return user.id


async def _school(curator: dict, *, closed: bool) -> UUID:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=curator["id"], name=f"S{uuid4().hex[:8]}", is_closed=closed,
        )
        s.add(school)
        await s.commit()
        return school.id


async def _practice(
    master: dict,
    at: datetime = SEPT_5,
    *,
    school: UUID | None = None,
    kind: str | None = CONSULTATION,
) -> UUID:
    async with get_session_factory()() as s:
        practice = Practice(
            master_id=master["id"],
            practice_type="live",
            status=PracticeStatus.COMPLETED.value,
            title=f"P {uuid4().hex[:8]}",
            scheduled_at=at,
            duration_minutes=60,
            timezone="UTC",
            is_free=True,
            price_cents=0,
            audience_kind="public",
            school_id=school,
            service_kind=kind,
            data={},
        )
        s.add(practice)
        await s.commit()
        return practice.id


async def _outcome(
    practice: UUID,
    master_id: UUID,
    outcome: SessionOutcome = A,
    at: datetime = SEPT_5,
    *,
    school: UUID | None = None,
) -> UUID:
    """A booking of a new person and its outcome, as the system writes them:
    B2B when the school (a company) is given, else B2C."""
    who = await _row_user()
    async with get_session_factory()() as s:
        booking = Booking(
            practice_id=practice, user_id=who, status=BookingStatus.ATTENDED.value,
        )
        s.add(booking)
        await s.flush()
        s.add(
            SessionOutcomeRow(
                booking_id=booking.id,
                practice_id=practice,
                user_id=who,
                master_id=master_id,
                school_id=school,
                segment="b2b" if school is not None else "b2c",
                direction=None,
                service_kind=None,
                session_at=at,
                outcome=SessionOutcome(outcome).value,
                decided_by="system",
            )
        )
        await s.commit()
        return booking.id


async def _sessions(
    master: dict, outcomes: list[SessionOutcome], at: datetime = SEPT_5, **kw,
) -> UUID:
    practice = await _practice(master, at, **kw)
    for outcome in outcomes:
        await _outcome(practice, master["id"], outcome, at, school=kw.get("school"))
    return practice


async def _rate(world: dict, master: dict | None, day: date, amount: int) -> None:
    async with get_session_factory()() as s:
        await set_price(
            s,
            admin=await s.get(User, world["admin"]["id"]),
            kind=PriceKind.MASTER_RATE if master else PriceKind.DEFAULT_MASTER_RATE,
            target_id=master["id"] if master else None,
            effective_from=day,
            amount_cents=amount,
        )
        await s.commit()


async def _event_rate(world: dict, practice: UUID, rate: int | None) -> None:
    async with get_session_factory()() as s:
        await set_event_terms(
            s,
            admin=await s.get(User, world["admin"]["id"]),
            practice_id=practice,
            changes={"rate_cents": rate},
        )
        await s.commit()


async def _mine(client: AsyncClient, master: dict, month: str | None = MONTH) -> dict:
    params = {"month": month} if month is not None else {}
    resp = await client.get(MINE, params=params, headers=master["h"])
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _both(
    client: AsyncClient, world: dict, master: dict, month: str = MONTH,
) -> dict:
    """The master's answer -- asserted equal, whole, to the admin's card of
    the same master and month."""
    mine = await _mine(client, master, month)
    resp = await client.get(
        f"{CARD}/{master['id']}", params={"month": month},
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text
    assert mine == resp.json()
    return mine


def _tiles(body: dict) -> tuple:
    return (
        body["sessions"],
        body["sessions_change"],
        body["attended"],
        body["late_cancel_and_no_show"],
        body["events"],
        body["rate_state"],
        body["rate_cents"],
        body["accrued_cents"],
    )


# ---------------------------------------------------------------------------
# Who calls
# ---------------------------------------------------------------------------


async def test_a_verified_master_reads_his_month(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    await _sessions(m1, [A, A])
    body = await _both(client, world, m1)
    assert body == {
        "master_id": str(m1["id"]),
        "month": MONTH,
        "currency": settings.currency,
        "sessions": 2,
        "sessions_change": 2,
        "attended": 2,
        "late_cancel_and_no_show": 0,
        "events": 0,
        "rate_state": "single",
        "rate_cents": 50000,
        "accrued_cents": 100000,
    }


async def test_without_a_login_is_401(client: AsyncClient, world: dict) -> None:
    resp = await client.get(MINE, params={"month": MONTH})
    assert resp.status_code == 401


async def test_a_master_in_the_students_mode_is_refused(
    client: AsyncClient, world: dict,
) -> None:
    """The same person, switched to the user's mode: 403 by the role, as on
    every master's route; switched back, 200."""
    m1 = world["m1"]
    resp = await client.post(
        "/api/v1/users/me/role", headers=m1["h"], json={"role": "user"},
    )
    assert resp.status_code == 200, resp.text
    resp = await client.get(MINE, params={"month": MONTH}, headers=m1["h"])
    assert (resp.status_code, resp.json()["error"]) == (403, "forbidden")
    await switch_self_to_master(client, m1["token"])
    assert (await _mine(client, m1))["rate_state"] == "empty"


async def test_a_person_without_a_master_profile_is_refused(
    client: AsyncClient, world: dict,
) -> None:
    resp = await client.get(MINE, params={"month": MONTH}, headers=world["u"]["h"])
    assert (resp.status_code, resp.json()["error"]) == (403, "forbidden")


async def test_a_revoked_master_is_refused_and_the_admin_still_sees_him(
    client: AsyncClient, world: dict,
) -> None:
    """Revoking makes him a user again (revoke_master): refused like any
    user -- 403 forbidden, not master_profile_not_verified -- while the
    admin's card still has what he was owed (BE-249)."""
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    await _sessions(m1, [A, L])
    async with get_session_factory()() as s:
        await revoke_master(m1["id"], await s.get(User, world["admin"]["id"]), s)
        await s.commit()
    resp = await client.get(MINE, params={"month": MONTH}, headers=m1["h"])
    assert (resp.status_code, resp.json()["error"]) == (403, "forbidden")
    resp = await client.get(
        f"{CARD}/{m1['id']}", params={"month": MONTH}, headers=world["admin"]["h"],
    )
    assert resp.status_code == 200
    assert resp.json()["accrued_cents"] == 100000


@pytest.mark.parametrize(
    ("profile", "code"),
    [
        (None, "master_profile_not_found"),
        ("pending", "master_profile_not_verified"),
        ("suspended", "master_profile_not_verified"),
    ],
)
async def test_an_admin_in_the_masters_mode_needs_a_verified_profile(
    client: AsyncClient, world: dict, profile: str | None, code: str,
) -> None:
    """An admin may take the master's mode with no profile or one not
    verified (users/service.py switch_user_role, №254 Q4=A): the only
    callers who reach these two codes."""
    admin = await _person(client, 4, role=UserRole.ADMIN, profile=profile)
    await switch_self_to_master(client, admin["token"])
    resp = await client.get(MINE, params={"month": MONTH}, headers=admin["h"])
    assert (resp.status_code, resp.json()["error"]) == (403, code)


# ---------------------------------------------------------------------------
# The month
# ---------------------------------------------------------------------------


async def test_a_month_not_sent_is_the_month_of_the_instances_today(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """At 21:30 UTC of 31 August it is 1 September in Kyiv: the month not
    sent is September, by the instance's zone -- not August, by UTC."""
    monkeypatch.setattr(
        accruals_router, "instance_today", lambda: instance_today(AUG_31_LATE),
    )
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    await _sessions(m1, [A])
    default = await _mine(client, m1, None)
    assert default["month"] == MONTH
    assert default == await _both(client, world, m1, MONTH)


async def test_a_past_month_is_read_on_the_first_of_the_next(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """On 1 October the month not sent is October, still empty; September,
    asked, has its total (owner's ruling 34)."""
    monkeypatch.setattr(
        accruals_router, "instance_today", lambda: instance_today(SEPT_30_LATE),
    )
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    await _sessions(m1, [A, N])
    october = await _mine(client, m1, None)
    assert (october["month"], october["sessions"], october["sessions_change"]) == (
        "2024-10", 0, -2,
    )
    assert (await _both(client, world, m1))["accrued_cents"] == 100000


async def test_january_is_against_the_december_before(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    await _sessions(m1, [A, A, A], datetime(2024, 12, 10, 10, 0, tzinfo=UTC))
    await _sessions(m1, [A], datetime(2025, 1, 10, 10, 0, tzinfo=UTC))
    body = await _both(client, world, m1, "2025-01")
    assert (body["sessions"], body["sessions_change"]) == (1, -2)


async def test_a_future_month_and_the_ends_of_the_range_are_empty(
    client: AsyncClient, world: dict,
) -> None:
    for month in ("2099-12", "2000-01", "2100-12"):
        body = await _both(client, world, world["m1"], month)
        assert _tiles(body) == (0, 0, 0, 0, 0, "empty", None, 0), month


@pytest.mark.parametrize(
    "month",
    ["1999-12", "2101-01", "2024-7", "2024", "2024-13", "2024-00", "2024-09-01", ""],
)
async def test_a_month_out_of_form_or_range_is_422(
    client: AsyncClient, world: dict, month: str,
) -> None:
    resp = await client.get(MINE, params={"month": month}, headers=world["m1"]["h"])
    assert resp.status_code == 422


async def test_a_month_sent_twice_is_the_last(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    await _sessions(m1, [A, A])
    resp = await client.get(
        f"{MINE}?month=2024-08&month={MONTH}", headers=m1["h"],
    )
    assert resp.status_code == 200
    assert (resp.json()["month"], resp.json()["sessions"]) == (MONTH, 2)


# ---------------------------------------------------------------------------
# The count -- every state of master_accruals, by one master
# ---------------------------------------------------------------------------


async def test_a_master_with_nothing_is_an_empty_month(
    client: AsyncClient, world: dict,
) -> None:
    body = await _both(client, world, world["m1"])
    assert _tiles(body) == (0, 0, 0, 0, 0, "empty", None, 0)


async def test_the_paid_outcomes_b2b_and_b2c_and_their_parts(
    client: AsyncClient, world: dict,
) -> None:
    """Attended, a late cancel, a no-show -- all paid, B2B and B2C; the
    tiles show how many of the paid ones the client missed (ruling 33)."""
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    company = await _school(world["m2"], closed=True)
    await _sessions(m1, [A, A], AUG_10)
    await _sessions(m1, [A, L], school=company)
    await _sessions(m1, [A, N, A])
    body = await _both(client, world, m1)
    assert _tiles(body) == (5, 3, 3, 2, 0, "single", 50000, 250000)


async def test_the_instances_default_rate_when_no_own_one(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    await _rate(world, None, date(2024, 1, 1), 40000)
    await _sessions(m1, [A, L])
    body = await _both(client, world, m1)
    assert _tiles(body) == (2, 2, 1, 1, 0, "single", 40000, 80000)


async def test_no_rate_leaves_the_sum_unknown(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    await _sessions(m1, [A])
    body = await _both(client, world, m1)
    assert _tiles(body) == (1, 1, 1, 0, 0, "missing", None, None)


async def test_an_own_rate_of_zero_is_a_rate(
    client: AsyncClient, world: dict,
) -> None:
    """Zero is not none: single at 0, the sum 0 -- the default rate behind it
    is not taken."""
    m1 = world["m1"]
    await _rate(world, None, date(2024, 1, 1), 40000)
    await _rate(world, m1, date(2024, 1, 1), 0)
    await _sessions(m1, [A, A])
    body = await _both(client, world, m1)
    assert _tiles(body) == (2, 2, 2, 0, 0, "single", 0, 0)


async def test_a_rate_changed_in_the_month_is_mixed(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    await _rate(world, m1, date(2024, 9, 10), 60000)
    await _sessions(m1, [A])
    await _sessions(m1, [A], SEPT_20)
    body = await _both(client, world, m1)
    assert _tiles(body) == (2, 2, 2, 0, 0, "mixed", None, 110000)


async def test_a_session_at_half_past_midnight_in_kyiv_is_of_the_instances_month(
    client: AsyncClient, world: dict,
) -> None:
    """21:30 UTC of 31 August is 1 September in Kyiv: a September session,
    none in August."""
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    await _sessions(m1, [A], AUG_31_LATE)
    september = await _both(client, world, m1)
    august = await _both(client, world, m1, "2024-08")
    assert (september["sessions"], august["sessions"]) == (1, 0)


async def test_a_company_event_is_its_own_tile(
    client: AsyncClient, world: dict,
) -> None:
    """A webinar for a company: one event at its agreed rate, its bookings
    no session (BE-323)."""
    m1 = world["m1"]
    company = await _school(world["m2"], closed=True)
    event = await _sessions(m1, [A, N], kind=WEBINAR, school=company)
    await _event_rate(world, event, 200000)
    body = await _both(client, world, m1)
    assert _tiles(body) == (0, 0, 0, 0, 1, "events", None, 200000)


async def test_an_event_without_an_agreed_rate_leaves_the_sum_unknown(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    company = await _school(world["m2"], closed=True)
    await _sessions(m1, [A])
    await _sessions(m1, [A], kind=WEBINAR, school=company)
    body = await _both(client, world, m1)
    assert _tiles(body) == (1, 1, 1, 0, 1, "missing", None, None)


async def test_sessions_in_a_company_and_outside_any_school_both_count(
    client: AsyncClient, world: dict,
) -> None:
    """Owner's ruling 33: the rate is due for every paid session -- in a
    company's school, and outside any school, where the client's money
    already went to the psychologist (his sale in the wallet). The wallet
    changes nothing."""
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    company = await _school(world["m2"], closed=True)
    await _sessions(m1, [A], school=company)
    outside = await _sessions(m1, [A])
    async with get_session_factory()() as s:
        s.add(
            MasterLedger(
                user_id=m1["id"], amount_cents=90000, is_frozen=False,
                reason=f"sale:practice={outside}", practice_id=outside,
                title="Оплата за практику",
            )
        )
        await s.commit()
    body = await _both(client, world, m1)
    assert _tiles(body) == (2, 2, 2, 0, 0, "single", 50000, 100000)


async def test_an_outcome_corrected_is_read_as_it_is_now(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    practice = await _practice(m1)
    first = await _outcome(practice, m1["id"], A)
    second = await _outcome(practice, m1["id"], A)
    before = await _both(client, world, m1)
    assert _tiles(before) == (2, 2, 2, 0, 0, "single", 50000, 100000)
    async with get_session_factory()() as s:
        await s.execute(
            update(SessionOutcomeRow)
            .where(SessionOutcomeRow.booking_id == first)
            .values(outcome=SessionOutcome.NOT_BILLABLE.value, decided_by="admin")
        )
        await s.execute(
            update(SessionOutcomeRow)
            .where(SessionOutcomeRow.booking_id == second)
            .values(outcome=SessionOutcome.NO_SHOW.value, decided_by="admin")
        )
        await s.commit()
    after = await _both(client, world, m1)
    assert _tiles(after) == (1, 1, 0, 1, 0, "single", 50000, 50000)


async def test_another_masters_sessions_are_not_mine(
    client: AsyncClient, world: dict,
) -> None:
    m1, m2 = world["m1"], world["m2"]
    await _rate(world, None, date(2024, 1, 1), 40000)
    await _sessions(m1, [A])
    await _sessions(m2, [A, A, A])
    assert (await _both(client, world, m1))["sessions"] == 1
    assert (await _both(client, world, m2))["sessions"] == 3


async def test_the_same_month_twice_is_the_same_answer(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    await _sessions(m1, [A, L])
    assert await _mine(client, m1) == await _mine(client, m1)


# ---------------------------------------------------------------------------
# The options
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("option", ["payments", "schools"])
async def test_no_option_closes_the_accruals(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch, option: str,
) -> None:
    """The same answer with the option off as on. The pair: payments off
    does close the master's income, the wallet's route."""
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    company = await _school(world["m2"], closed=True)
    await _sessions(m1, [A, N], school=company)
    monkeypatch.setattr(settings, f"option_{option}", True)
    on = await _both(client, world, m1)
    monkeypatch.setattr(settings, f"option_{option}", False)
    assert await _both(client, world, m1) == on
    assert _tiles(on) == (2, 2, 1, 1, 0, "single", 50000, 100000)
    if option == "payments":
        resp = await client.get(INCOME, headers=m1["h"])
        assert resp.status_code == 404
