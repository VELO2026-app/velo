# =============================================================================
# VELO -- BE-246: company prices, psychologists' rates, the default price of
# a practice (BE-344 renamed the instance's second kind)
# =============================================================================
# Band 79440-79479 (free window 79440-86999, telegram_id_bands.py).
#
# WHAT IS PINNED:
#   - the value on a day at every edge of a history: before the first day,
#     on a first day, between two, on a last day, on the next first day,
#     after the last, a coming value, a value backdated into the middle;
#   - a master's rate: own, else the default ON THAT DAY, else None; an own
#     rate of 0 is not replaced by the default; 0 is never None;
#   - the write: a new first day, the same day again (replaced, audited, a
#     history of one period per day), the same value again (nothing
#     written), two admins on one new day (one row, the later value, two
#     audit rows);
#   - the routes: who may touch whose price, the body's refusals, the
#     screen's aggregate;
#   - the instance's day (TIMEZONE) and its refusals in Settings.
#
# THE TABLE IS GLOBAL FOR THE INSTANCE'S OWN KINDS: the default rate and the
# default price of a practice have no target, so the cleanup deletes those
# rows too -- and the rows of this band's masters and companies (no FKs,
# finance/models.py: deleting the users does not take them).
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.finance.prices as prices_module
from app.core.audit import AuditLog
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.instance_time import instance_day, instance_today
from app.modules.finance.models import FinancePrice, PriceKind
from app.modules.finance.prices import (
    MasterRate,
    history,
    master_rate_on,
    master_rates_on,
    price_on,
    prices_on,
    set_price,
)
from app.modules.masters.models import MasterProfile
from app.modules.schools.models import School
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race
from tests.settings_instance import MISSING, build_settings

BAND_MIN, BAND_MAX = 79440, 79479

FINANCE = "/api/v1/admin/finance"

D1 = date(2026, 3, 1)
D2 = date(2026, 3, 16)


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


async def _clean(session: AsyncSession) -> None:
    band_users = select(User.id).where(User.telegram_id.between(BAND_MIN, BAND_MAX))
    band_schools = select(School.id).where(School.curator_user_id.in_(band_users))
    await session.execute(
        delete(FinancePrice).where(
            or_(
                FinancePrice.target_id.is_(None),
                FinancePrice.target_id.in_(band_users),
                FinancePrice.target_id.in_(band_schools),
            )
        )
    )
    # Committed before the helper: full_cleanup_range opens with a
    # defensive rollback, which would discard this delete.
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
    first_name: str = "P",
) -> dict:
    auth = await login_user(client, telegram_id=BAND_MIN + n, first_name=first_name)
    uid = UUID(auth["user"]["id"])
    if role is not None:
        async with get_session_factory()() as s:
            user = await s.get(User, uid)
            user.role = role.value
            await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


async def _master(client: AsyncClient, n: int, status: str = "verified") -> UUID:
    person = await _person(client, n)
    async with get_session_factory()() as s:
        s.add(MasterProfile(user_id=person["id"], data={"account": {"status": status}}))
        await s.commit()
    return person["id"]


async def _school(curator: UUID, *, closed: bool) -> UUID:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=curator, name=f"C{uuid4().hex[:8]}", is_closed=closed,
        )
        s.add(school)
        await s.commit()
        return school.id


async def _set(
    admin_id: UUID, kind: PriceKind, target: UUID | None, day: date, amount: int,
) -> None:
    async with get_session_factory()() as s:
        admin = await s.get(User, admin_id)
        await set_price(
            s, admin=admin, kind=kind, target_id=target,
            effective_from=day, amount_cents=amount,
        )
        await s.commit()


async def _rows(kind: PriceKind, target: UUID | None) -> list[FinancePrice]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(FinancePrice)
                    .where(
                        FinancePrice.kind == kind.value,
                        FinancePrice.target_id.is_(None)
                        if target is None
                        else FinancePrice.target_id == target,
                    )
                    .order_by(FinancePrice.effective_from)
                )
            ).scalars()
        )


async def _audits(row_id: UUID) -> list[AuditLog]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(AuditLog)
                    .where(
                        AuditLog.event == "finance_price_set",
                        AuditLog.target_id == row_id,
                    )
                    .order_by(AuditLog.created_at)
                )
            ).scalars()
        )


@pytest.fixture
async def admin(client: AsyncClient) -> dict:
    return await _person(client, 0, role=UserRole.ADMIN, first_name="Olena")


@pytest.fixture
async def company(admin: dict) -> UUID:
    """A closed school: a company (BE-247), curated by the admin."""
    return await _school(admin["id"], closed=True)


# ---------------------------------------------------------------------------
# The value on a day
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("day", "expected"),
    [
        pytest.param(D1 - timedelta(days=1), None, id="before-the-first"),
        pytest.param(D1, 100, id="on-a-first-day"),
        pytest.param(D1 + timedelta(days=5), 100, id="between-two"),
        pytest.param(D2 - timedelta(days=1), 100, id="on-a-last-day"),
        pytest.param(D2, 200, id="on-the-next-first-day"),
        pytest.param(date(2027, 1, 1), 200, id="after-the-last"),
    ],
)
async def test_the_price_on_a_day_at_every_edge(
    admin: dict, company: UUID, day: date, expected: int | None,
) -> None:
    await _set(admin["id"], PriceKind.COMPANY_PRICE, company, D2, 200)
    await _set(admin["id"], PriceKind.COMPANY_PRICE, company, D1, 100)
    async with get_session_factory()() as s:
        assert await price_on(s, PriceKind.COMPANY_PRICE, company, day) == expected


async def test_a_company_never_priced_has_none_and_a_price_of_0_is_0(
    admin: dict, company: UUID,
) -> None:
    """PUSTOTA: no history -- None on any day. A price of 0 is an admin's
    value and answers 0, not None."""
    other = await _school(admin["id"], closed=True)
    await _set(admin["id"], PriceKind.COMPANY_PRICE, other, D1, 0)
    async with get_session_factory()() as s:
        answer = await prices_on(
            s, PriceKind.COMPANY_PRICE, [(company, D2), (other, D2)],
        )
    assert answer == {(company, D2): None, (other, D2): 0}


async def test_a_backdated_value_splits_the_period_it_falls_into(
    admin: dict, company: UUID,
) -> None:
    await _set(admin["id"], PriceKind.COMPANY_PRICE, company, D1, 100)
    middle = D1 + timedelta(days=7)
    await _set(admin["id"], PriceKind.COMPANY_PRICE, company, middle, 150)
    async with get_session_factory()() as s:
        got = await prices_on(
            s, PriceKind.COMPANY_PRICE,
            [(company, middle - timedelta(days=1)), (company, middle)],
        )
        periods = await history(s, PriceKind.COMPANY_PRICE, company)
    assert got == {
        (company, middle - timedelta(days=1)): 100, (company, middle): 150,
    }
    assert [(p.effective_from, p.effective_to, p.amount_cents) for p in periods] == [
        (middle, None, 150),
        (D1, middle - timedelta(days=1), 100),
    ]


async def test_a_pair_asked_twice_is_one_answer_and_many_pairs_are_one_query(
    admin: dict, company: UUID, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """POVTOR: the same (target, day) twice -- one key. Many companies on
    many days -- one statement, not one per pair."""
    second = await _school(admin["id"], closed=True)
    await _set(admin["id"], PriceKind.COMPANY_PRICE, company, D1, 100)
    await _set(admin["id"], PriceKind.COMPANY_PRICE, second, D1, 300)
    wanted = [
        (target, D1 + timedelta(days=offset))
        for target in (company, second)
        for offset in range(20)
    ]
    async with get_session_factory()() as s:
        calls = 0
        real = s.execute

        async def _counting(*args, **kwargs):
            nonlocal calls
            calls += 1
            return await real(*args, **kwargs)

        monkeypatch.setattr(s, "execute", _counting)
        answer = await prices_on(
            s, PriceKind.COMPANY_PRICE, [*wanted, (company, D1)],
        )
    assert calls == 1
    assert len(answer) == len(wanted)
    assert {answer[(company, d)] for c, d in wanted if c == company} == {100}
    assert {answer[(second, d)] for c, d in wanted if c == second} == {300}


async def test_nothing_asked_reads_nothing() -> None:
    """PUSTOTA: no pairs -- an empty answer before any statement (the
    session given is not one, so any statement would fail)."""
    assert await prices_on(object(), PriceKind.COMPANY_PRICE, []) == {}
    assert await master_rates_on(object(), []) == {}


def test_a_target_that_does_not_fit_the_kind_is_a_caller_error() -> None:
    with pytest.raises(ValueError, match="does not fit"):
        prices_module._check_target(PriceKind.COMPANY_PRICE, None)
    with pytest.raises(ValueError, match="does not fit"):
        prices_module._check_target(PriceKind.DEFAULT_MASTER_RATE, uuid4())


# ---------------------------------------------------------------------------
# A master's rate: own, else the default on that day, else None
# ---------------------------------------------------------------------------


async def test_a_masters_rate_on_a_day_in_every_state(
    client: AsyncClient, admin: dict,
) -> None:
    own_later = await _master(client, 1)
    never_own = await _master(client, 2)
    own_zero = await _master(client, 3)
    await _set(admin["id"], PriceKind.DEFAULT_MASTER_RATE, None, D1, 900)
    await _set(admin["id"], PriceKind.MASTER_RATE, own_later, D2, 1200)
    await _set(admin["id"], PriceKind.MASTER_RATE, own_zero, D1, 0)
    before_default = D1 - timedelta(days=1)

    async with get_session_factory()() as s:
        rates = await master_rates_on(
            s,
            [
                (own_later, D2),               # own holds
                (own_later, D2 - timedelta(days=1)),  # own starts later
                (never_own, D2),               # default
                (never_own, before_default),   # neither
                (own_zero, D2),                # own 0, not the default
            ],
        )
        single = await master_rate_on(s, own_later, D2)
    assert rates == {
        (own_later, D2): MasterRate(1200, own=True),
        (own_later, D2 - timedelta(days=1)): MasterRate(900, own=False),
        (never_own, D2): MasterRate(900, own=False),
        (never_own, before_default): None,
        (own_zero, D2): MasterRate(0, own=True),
    }
    assert single == MasterRate(1200, own=True)


async def test_the_default_is_taken_on_the_sessions_day_not_today(
    client: AsyncClient, admin: dict,
) -> None:
    """A default changed later does not re-price a day before the change."""
    master = await _master(client, 4)
    await _set(admin["id"], PriceKind.DEFAULT_MASTER_RATE, None, D1, 900)
    await _set(admin["id"], PriceKind.DEFAULT_MASTER_RATE, None, D2, 950)
    async with get_session_factory()() as s:
        assert await master_rate_on(s, master, D1) == MasterRate(900, own=False)
        assert await master_rate_on(s, master, D2) == MasterRate(950, own=False)


# ---------------------------------------------------------------------------
# The write
# ---------------------------------------------------------------------------


async def test_the_same_day_again_replaces_and_audits_what_it_replaced(
    admin: dict, company: UUID,
) -> None:
    await _set(admin["id"], PriceKind.COMPANY_PRICE, company, D1, 100)
    await _set(admin["id"], PriceKind.COMPANY_PRICE, company, D1, 120)
    [row] = await _rows(PriceKind.COMPANY_PRICE, company)
    assert (row.effective_from, row.amount_cents) == (D1, 120)
    audits = await _audits(row.id)
    assert [
        (a.data["amount_cents"], a.data["previous_amount_cents"]) for a in audits
    ] == [(100, None), (120, 100)]
    assert audits[-1].actor_id == admin["id"]
    assert audits[-1].data["kind"] == "company_price"
    assert audits[-1].data["target_id"] == str(company)
    assert audits[-1].data["effective_from"] == D1.isoformat()


async def test_the_same_value_again_writes_nothing(admin: dict, company: UUID) -> None:
    """POVTOR: no audit row, no change of the row."""
    await _set(admin["id"], PriceKind.COMPANY_PRICE, company, D1, 100)
    [before] = await _rows(PriceKind.COMPANY_PRICE, company)
    await _set(admin["id"], PriceKind.COMPANY_PRICE, company, D1, 100)
    [after] = await _rows(PriceKind.COMPANY_PRICE, company)
    assert (after.id, after.amount_cents) == (before.id, 100)
    assert after.updated_at is None  # never UPDATEd
    assert len(await _audits(after.id)) == 1


async def test_the_instance_kinds_keep_one_row_per_day_without_a_target(
    admin: dict,
) -> None:
    """NULLS NOT DISTINCT: the default rate's same day twice is one row."""
    await _set(admin["id"], PriceKind.DEFAULT_MASTER_RATE, None, D1, 900)
    await _set(admin["id"], PriceKind.DEFAULT_MASTER_RATE, None, D1, 910)
    await _set(admin["id"], PriceKind.DEFAULT_PRACTICE_PRICE, None, D1, 2400)
    default = await _rows(PriceKind.DEFAULT_MASTER_RATE, None)
    practice_price = await _rows(PriceKind.DEFAULT_PRACTICE_PRICE, None)
    assert [r.amount_cents for r in default] == [910]
    assert [r.amount_cents for r in practice_price] == [2400]


async def test_two_admins_on_one_new_day_leave_one_row_and_the_later_value(
    client: AsyncClient, admin: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The holder inserts the day and is paused before its audit; the rival
    finds no row (uncommitted), inserts into the same key and waits on it.
    Released, the holder commits; the rival's insert does nothing, takes the
    holder's row and replaces it. One row, the rival's value, two audits.

    On the default rate since BE-248: a company's price now takes the
    company's finance lock first (finance/locks.py), so two writers of one
    company wait there and never reach this ON CONFLICT path -- BE-248's
    tests race that lock. The kinds without a company still meet here."""
    other = await _person(client, 5, role=UserRole.ADMIN, first_name="Taras")

    def _as(admin_id: UUID, amount: int):
        async def call(s: AsyncSession) -> None:
            await set_price(
                s, admin=await s.get(User, admin_id),
                kind=PriceKind.DEFAULT_MASTER_RATE,
                target_id=None, effective_from=D1, amount_cents=amount,
            )
        return call

    result = await race(
        monkeypatch,
        holder=_as(admin["id"], 100),
        pause_in=(prices_module, "_audit"),
        rival=_as(other["id"], 130),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    [row] = await _rows(PriceKind.DEFAULT_MASTER_RATE, None)
    assert (row.amount_cents, row.set_by_user_id) == (130, other["id"])
    assert [
        (a.data["amount_cents"], a.data["previous_amount_cents"])
        for a in await _audits(row.id)
    ] == [(100, None), (130, 100)]


# ---------------------------------------------------------------------------
# The routes
# ---------------------------------------------------------------------------


def _change(amount: object = 100, day: object = "2026-03-01", **extra) -> dict:
    return {"amount_cents": amount, "effective_from": day, **extra}


async def test_a_company_price_through_the_route_with_its_history(
    client: AsyncClient, admin: dict, company: UUID,
) -> None:
    today = instance_today()
    coming = today + timedelta(days=10)
    url = f"{FINANCE}/companies/{company}/price"
    for day, amount in ((D1, 100), (coming, 300), (today, 200)):
        resp = await client.post(
            url, json=_change(amount, day.isoformat()), headers=admin["h"],
        )
        assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["currency"] == settings.currency
    assert body["current"] == {
        "amount_cents": 200,
        "effective_from": today.isoformat(),
        "effective_to": (coming - timedelta(days=1)).isoformat(),
        "changed_by_name": "Olena",
    }
    assert [
        (p["effective_from"], p["effective_to"], p["amount_cents"])
        for p in body["history"]
    ] == [
        (coming.isoformat(), None, 300),
        (today.isoformat(), (coming - timedelta(days=1)).isoformat(), 200),
        (D1.isoformat(), (today - timedelta(days=1)).isoformat(), 100),
    ]
    got = await client.get(url, headers=admin["h"])
    assert got.status_code == 200
    assert got.json() == body


async def test_only_coming_values_mean_no_current(
    client: AsyncClient, admin: dict, company: UUID,
) -> None:
    coming = instance_today() + timedelta(days=3)
    resp = await client.post(
        f"{FINANCE}/companies/{company}/price",
        json=_change(500, coming.isoformat()), headers=admin["h"],
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["current"] is None
    assert [p["effective_from"] for p in resp.json()["history"]] == [coming.isoformat()]


async def test_an_open_school_is_read_but_not_priced(
    client: AsyncClient, admin: dict,
) -> None:
    """Pair: the refusal (422 not_a_company) wrote nothing, and the same
    school answers a read with an empty history."""
    school = await _school(admin["id"], closed=False)
    url = f"{FINANCE}/companies/{school}/price"
    resp = await client.post(url, json=_change(), headers=admin["h"])
    assert resp.status_code == 422
    assert resp.json()["error"] == "not_a_company"
    assert await _rows(PriceKind.COMPANY_PRICE, school) == []
    got = await client.get(url, headers=admin["h"])
    assert got.status_code == 200
    assert (got.json()["current"], got.json()["history"]) == (None, [])


async def test_a_company_reopened_keeps_its_history_in_sight(
    client: AsyncClient, admin: dict, company: UUID,
) -> None:
    await _set(admin["id"], PriceKind.COMPANY_PRICE, company, D1, 100)
    async with get_session_factory()() as s:
        (await s.get(School, company)).is_closed = False
        await s.commit()
    got = await client.get(f"{FINANCE}/companies/{company}/price", headers=admin["h"])
    assert got.status_code == 200
    assert [p["amount_cents"] for p in got.json()["history"]] == [100]


async def test_unknown_targets_are_404(client: AsyncClient, admin: dict) -> None:
    """NEKHVATKA: a school that does not exist, a user without a master
    profile -- 404 on read and on write, nothing written."""
    plain = await _person(client, 6)
    cases = [
        (f"{FINANCE}/companies/{uuid4()}/price", "company_not_found"),
        (f"{FINANCE}/masters/{plain['id']}/rate", "master_not_found"),
        (f"{FINANCE}/masters/{uuid4()}/rate", "master_not_found"),
    ]
    for url, code in cases:
        for resp in (
            await client.get(url, headers=admin["h"]),
            await client.post(url, json=_change(), headers=admin["h"]),
        ):
            assert resp.status_code == 404, url
            assert resp.json()["error"] == code
    assert await _rows(PriceKind.MASTER_RATE, plain["id"]) == []


async def test_a_suspended_master_still_has_a_rate(
    client: AsyncClient, admin: dict,
) -> None:
    master = await _master(client, 7, status="suspended")
    url = f"{FINANCE}/masters/{master}/rate"
    resp = await client.post(url, json=_change(1100), headers=admin["h"])
    assert resp.status_code == 200, resp.text
    assert [p["amount_cents"] for p in resp.json()["history"]] == [1100]


@pytest.mark.parametrize(
    "body",
    [
        pytest.param({"effective_from": "2026-03-01"}, id="no-amount"),
        pytest.param({"amount_cents": 100}, id="no-day"),
        pytest.param({}, id="empty"),
        pytest.param(_change(-1), id="negative"),
        pytest.param(_change(1_000_000_001), id="above-the-bound"),
        pytest.param(_change(100.0), id="a-float"),
        pytest.param(_change(100.5), id="a-fraction"),
        pytest.param(_change("100"), id="a-string-amount"),
        pytest.param(_change(True), id="a-bool"),
        pytest.param(_change(None), id="a-null-amount"),
        pytest.param(_change(day="2026-02-30"), id="no-such-day"),
        pytest.param(_change(day="01.03.2026"), id="another-form"),
        pytest.param(_change(day="2026-03-01T00:00:00"), id="a-moment"),
        pytest.param(_change(day=None), id="a-null-day"),
        pytest.param(_change(currency="eur"), id="an-extra-field"),
    ],
)
async def test_a_malformed_change_is_422_and_writes_nothing(
    client: AsyncClient, admin: dict, company: UUID, body: dict,
) -> None:
    resp = await client.post(
        f"{FINANCE}/companies/{company}/price", json=body, headers=admin["h"],
    )
    assert resp.status_code == 422, resp.text
    assert await _rows(PriceKind.COMPANY_PRICE, company) == []


@pytest.mark.parametrize("amount", [0, 1_000_000_000])
async def test_the_bounds_of_an_amount_are_accepted(
    client: AsyncClient, admin: dict, amount: int,
) -> None:
    resp = await client.post(
        f"{FINANCE}/prices/default-practice-price",
        json=_change(amount),
        headers=admin["h"],
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["history"][0]["amount_cents"] == amount


async def test_the_same_day_through_the_route_replaces_and_names_who(
    client: AsyncClient, admin: dict,
) -> None:
    other = await _person(client, 8, role=UserRole.ADMIN, first_name="Taras")
    url = f"{FINANCE}/prices/default-master-rate"
    await client.post(url, json=_change(900), headers=admin["h"])
    resp = await client.post(url, json=_change(950), headers=other["h"])
    assert resp.status_code == 200
    assert [
        (p["amount_cents"], p["changed_by_name"]) for p in resp.json()["history"]
    ] == [(950, "Taras")]


async def test_a_non_admin_is_refused_everywhere(
    client: AsyncClient, admin: dict, company: UUID,
) -> None:
    """Pair: the same requests an admin makes answer 200."""
    student = await _person(client, 9)
    master = await _master(client, 10)
    gets = [
        f"{FINANCE}/prices",
        f"{FINANCE}/masters/{master}/rate",
        f"{FINANCE}/companies/{company}/price",
    ]
    posts = [
        f"{FINANCE}/prices/default-practice-price",
        f"{FINANCE}/prices/default-master-rate",
        f"{FINANCE}/masters/{master}/rate",
        f"{FINANCE}/companies/{company}/price",
    ]
    for url in gets:
        assert (await client.get(url, headers=student["h"])).status_code == 403
        assert (await client.get(url, headers=admin["h"])).status_code == 200
    for url in posts:
        assert (
            await client.post(url, json=_change(), headers=student["h"])
        ).status_code == 403
        assert (
            await client.post(url, json=_change(), headers=admin["h"])
        ).status_code == 200


async def test_the_screen_shows_companies_and_masters_by_todays_rate(
    client: AsyncClient, admin: dict, company: UUID,
) -> None:
    today = instance_today()
    open_school = await _school(admin["id"], closed=False)
    own = await _master(client, 11)
    by_default = await _master(client, 12)
    pending = await _master(client, 13, status="pending")
    await _set(admin["id"], PriceKind.COMPANY_PRICE, company, D1, 100)
    await _set(admin["id"], PriceKind.DEFAULT_MASTER_RATE, None, D1, 900)
    await _set(admin["id"], PriceKind.MASTER_RATE, own, D1, 1_000_017)
    await _set(admin["id"], PriceKind.MASTER_RATE, pending, D1, 1_000_019)
    await _set(admin["id"], PriceKind.DEFAULT_PRACTICE_PRICE, None, today, 2400)

    resp = await client.get(f"{FINANCE}/prices", headers=admin["h"])
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["currency"] == settings.currency
    assert body["default_practice_price"]["current"]["amount_cents"] == 2400
    assert body["default_master_rate"]["current"]["amount_cents"] == 900

    companies = {row["company_id"]: row for row in body["companies"]}
    assert companies[str(company)]["current"]["amount_cents"] == 100
    assert str(open_school) not in companies

    # Every verified master is in one bucket or in masters_without_rate --
    # the masters of other files too, so the sums are checked against the
    # database, and this file's masters by their unmistakable rates.
    buckets = {b["rate_cents"]: b["masters"] for b in body["rate_distribution"]}
    async with get_session_factory()() as s:
        verified = (
            await s.execute(
                select(func.count()).select_from(MasterProfile).where(
                    MasterProfile.data["account"]["status"].astext == "verified"
                )
            )
        ).scalar_one()
    assert sum(buckets.values()) + body["masters_without_rate"] == verified
    assert buckets.get(1_000_017) == 1          # own rate
    assert 1_000_019 not in buckets             # not verified: not counted
    assert buckets.get(900, 0) >= 1             # by_default, at the default
    assert list(buckets) == sorted(buckets, reverse=True)
    async with get_session_factory()() as s:
        assert await master_rate_on(s, by_default, today) == MasterRate(900, own=False)


async def test_the_screen_with_nothing_set(client: AsyncClient, admin: dict) -> None:
    """PUSTOTA: no default price, no default rate -- current null, history empty; a
    verified master of this file then has no rate at all."""
    await _master(client, 14)
    resp = await client.get(f"{FINANCE}/prices", headers=admin["h"])
    assert resp.status_code == 200
    body = resp.json()
    for kind in ("default_practice_price", "default_master_rate"):
        assert (body[kind]["current"], body[kind]["history"]) == (None, [])
    assert body["masters_without_rate"] >= 1


# ---------------------------------------------------------------------------
# The instance's day and TIMEZONE
# ---------------------------------------------------------------------------


def test_the_instance_day_is_kyivs_not_utcs(monkeypatch: pytest.MonkeyPatch) -> None:
    """Kyiv is UTC+2 in March, before the switch to summer time. The zone is
    set here, not read from the environment: the machine's passport names
    its own."""
    monkeypatch.setattr(settings, "timezone", "Europe/Kyiv")
    late = datetime(2026, 3, 15, 22, 30, tzinfo=UTC)
    assert instance_day(late) == date(2026, 3, 16)
    assert instance_day(late - timedelta(hours=1)) == date(2026, 3, 15)
    assert instance_today(late) == date(2026, 3, 16)


def test_the_day_follows_the_passports_zone(monkeypatch: pytest.MonkeyPatch) -> None:
    """The same moment is another day in another zone: the day is read
    from settings.timezone, not fixed anywhere."""
    moment = datetime(2026, 3, 15, 22, 30, tzinfo=UTC)
    monkeypatch.setattr(settings, "timezone", "UTC")
    assert instance_day(moment) == date(2026, 3, 15)
    monkeypatch.setattr(settings, "timezone", "Asia/Tokyo")
    assert instance_day(moment) == date(2026, 3, 16)


def test_a_naive_moment_is_refused() -> None:
    with pytest.raises(ValueError, match="aware"):
        instance_day(datetime(2026, 3, 15, 22, 30))


def test_the_passports_timezone_is_taken_as_given(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for name in ("Europe/Kyiv", "UTC", "America/Chicago"):
        assert build_settings(monkeypatch, timezone=name).timezone == name


@pytest.mark.parametrize(
    ("value", "match"),
    [
        pytest.param(MISSING, "timezone", id="absent"),
        pytest.param("", "not an IANA", id="empty"),
        pytest.param("Mars/Olympus", "not an IANA", id="unknown"),
        pytest.param("europe/kyiv", "not an IANA", id="another-case"),
        pytest.param(" Europe/Kyiv", "not an IANA", id="padded"),
        pytest.param("Europe/Kiev", "give 'Europe/Kyiv'", id="an-old-name"),
        pytest.param("CST6CDT", "give 'America/Chicago'", id="a-system-v-name"),
    ],
)
def test_a_timezone_velo_does_not_store_refuses_the_start(
    monkeypatch: pytest.MonkeyPatch, value: object, match: str,
) -> None:
    with pytest.raises(ValueError, match=match):
        build_settings(monkeypatch, timezone=value)
