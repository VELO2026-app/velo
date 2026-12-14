# =============================================================================
# VELO Backend -- Tests: BE-329 -- the price answers say the instance's day
# =============================================================================
#
# telegram_id band: 80580-80619 (the plan's band for BE-329).
#
# admin/finance/schemas.py PricedResponse.today: the instance's day the
# answer was counted on -- the day `current` holds on, the day the "from" of
# the price form starts on (FE-356). Not the viewer's day and not UTC's.
#
# THE CLOCK. core/instance_time.py reads the moment with datetime.now(UTC);
# the tests put their own class in its place (_clock). The year is 2031, so
# the server's own date (date.today()) never matches the day a test expects:
# a field taken from it is red on any day the suite runs.
#
# Coverage (the states of the gate):
#   - the zone and the moment: the instance ahead of UTC and behind it, UTC
#     itself, the instance's midnight, a summer-time switch, a clock that
#     crosses midnight between two reads of one answer;
#   - every route answering a PricedResponse (GET /prices with its two, the
#     master's rate and the company's price GET and POST, the two defaults'
#     POST): `today` is the day `current` was chosen by, and a value written
#     from that day is the answer's `current`, not a coming one;
#   - the history: empty, past only, starting today, coming only, all three;
#   - the writes: today, tomorrow, yesterday, the same day replaced, the
#     same value again;
#   - the refusals carry no price body.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import instance_time
from app.core.audit import AuditLog
from app.core.config import settings
from app.core.database import get_session_factory
from app.modules.admin.finance.service import finance_prices, priced
from app.modules.finance.models import FinancePrice, InvoiceMark, PriceKind
from app.modules.finance.prices import set_price
from app.modules.masters.models import MasterProfile
from app.modules.schools.models import School
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, login_user

BAND_MIN, BAND_MAX = 80580, 80619
FINANCE = "/api/v1/admin/finance"

# The instance ahead of UTC: 08:00 on the 16th in Auckland, 20:00 on the
# 15th in UTC.
AHEAD = (
    "Pacific/Auckland",
    datetime(2031, 6, 15, 20, 0, tzinfo=UTC),
    date(2031, 6, 16),
)
# Behind UTC: 20:00 on the 15th in Los Angeles, 03:00 on the 16th in UTC.
BEHIND = (
    "America/Los_Angeles",
    datetime(2031, 6, 16, 3, 0, tzinfo=UTC),
    date(2031, 6, 15),
)
# The instance on UTC: one day for both.
ON_UTC = ("UTC", datetime(2031, 6, 15, 12, 0, tzinfo=UTC), date(2031, 6, 15))


def _clock(monkeypatch: pytest.MonkeyPatch, *moments: datetime) -> list[datetime]:
    """core/instance_time.py's clock: each read takes the next moment, the
    last one stays. Returns the list of moments read, in order."""
    queue = list(moments)
    read: list[datetime] = []

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            moment = queue.pop(0) if len(queue) > 1 else queue[0]
            read.append(moment)
            return moment.astimezone(tz) if tz is not None else moment

    monkeypatch.setattr(instance_time, "datetime", Clock)
    return read


def _zone(monkeypatch: pytest.MonkeyPatch, case: tuple) -> date:
    zone, moment, day = case
    monkeypatch.setattr(settings, "timezone", zone)
    _clock(monkeypatch, moment)
    return day


# ---------------------------------------------------------------------------
# Fixtures and helpers
# ---------------------------------------------------------------------------


async def _clean(session: AsyncSession) -> None:
    band_users = select(User.id).where(User.telegram_id.between(BAND_MIN, BAND_MAX))
    band_schools = select(School.id).where(School.curator_user_id.in_(band_users))
    await session.execute(
        delete(InvoiceMark).where(InvoiceMark.company_id.in_(band_schools))
    )
    await session.execute(
        delete(FinancePrice).where(
            or_(
                FinancePrice.target_id.is_(None),
                FinancePrice.target_id.in_(band_users),
                FinancePrice.target_id.in_(band_schools),
            )
        )
    )
    await session.commit()
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
    await session.commit()


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await _clean(db_session)
    yield
    await _clean(db_session)


async def _person(client: AsyncClient, n: int, *, admin: bool = False) -> dict:
    auth = await login_user(client, telegram_id=BAND_MIN + n, first_name="Olena")
    uid = UUID(auth["user"]["id"])
    if admin:
        async with get_session_factory()() as s:
            (await s.get(User, uid)).role = UserRole.ADMIN.value
            await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


@pytest.fixture
async def admin(client: AsyncClient) -> dict:
    return await _person(client, 0, admin=True)


async def _master(client: AsyncClient, n: int) -> UUID:
    person = await _person(client, n)
    async with get_session_factory()() as s:
        s.add(
            MasterProfile(
                user_id=person["id"], data={"account": {"status": "verified"}}
            )
        )
        await s.commit()
    return person["id"]


async def _school(curator: UUID, *, closed: bool = True) -> UUID:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=curator, name=f"C{uuid4().hex[:8]}", is_closed=closed
        )
        s.add(school)
        await s.commit()
        return school.id


async def _set(
    admin_id: UUID, kind: PriceKind, target: UUID | None, day: date, amount: int
) -> None:
    async with get_session_factory()() as s:
        await set_price(
            s,
            admin=await s.get(User, admin_id),
            kind=kind,
            target_id=target,
            effective_from=day,
            amount_cents=amount,
        )
        await s.commit()


def _change(amount: int, day: date) -> dict:
    return {"amount_cents": amount, "effective_from": day.isoformat()}


def _held_on(body: dict) -> str | None:
    """The first day of the answer's current, or None."""
    return body["current"]["effective_from"] if body["current"] else None


# ---------------------------------------------------------------------------
# Every route, the instance's day, a value written from it
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "case", [AHEAD, BEHIND, ON_UTC], ids=["ahead", "behind", "utc"]
)
async def test_every_price_answer_says_the_instance_day_and_a_value_from_it_holds(
    client: AsyncClient,
    admin: dict,
    monkeypatch: pytest.MonkeyPatch,
    case: tuple,
) -> None:
    day = _zone(monkeypatch, case)
    master = await _master(client, 1)
    company = await _school(master)
    h = admin["h"]
    if case is not ON_UTC:
        assert day != case[1].date()  # the instance's day is not UTC's here

    # The writes: a value from the answer's day is its current, not a coming one.
    writes = {
        "default practice price": (f"{FINANCE}/prices/default-practice-price", 2400),
        "default master rate": (f"{FINANCE}/prices/default-master-rate", 900),
        "master rate": (f"{FINANCE}/masters/{master}/rate", 1100),
        "company price": (f"{FINANCE}/companies/{company}/price", 160000),
    }
    for name, (url, amount) in writes.items():
        resp = await client.post(url, json=_change(amount, day), headers=h)
        assert resp.status_code == 200, (name, resp.text)
        body = resp.json()
        assert body["today"] == day.isoformat(), name
        assert _held_on(body) == day.isoformat(), name
        assert body["current"]["amount_cents"] == amount, name

    # The reads of one target.
    for url in (writes["master rate"][0], writes["company price"][0]):
        body = (await client.get(url, headers=h)).json()
        assert (body["today"], _held_on(body)) == (day.isoformat(), day.isoformat())

    # The screen: both of its PricedResponse, and the companies' current, on
    # the same day.
    screen = (await client.get(f"{FINANCE}/prices", headers=h)).json()
    assert "today" not in screen
    for nested in ("default_practice_price", "default_master_rate"):
        assert screen[nested]["today"] == day.isoformat()
        assert _held_on(screen[nested]) == day.isoformat()
    [row] = [c for c in screen["companies"] if c["company_id"] == str(company)]
    assert row["current"]["effective_from"] == day.isoformat()


@pytest.mark.parametrize(
    ("moment", "day"),
    [
        (
            datetime(2031, 6, 15, 21, 0, 0, tzinfo=UTC),
            date(2031, 6, 16),
        ),  # 00:00:00 local
        (
            datetime(2031, 6, 15, 20, 59, 59, tzinfo=UTC),
            date(2031, 6, 15),
        ),  # 23:59:59 local
        # The spring switch of 2031-03-30: 02:30 EET before it, 04:30 EEST after.
        (datetime(2031, 3, 29, 22, 30, tzinfo=UTC), date(2031, 3, 30)),
        (datetime(2031, 3, 30, 0, 30, tzinfo=UTC), date(2031, 3, 30)),
        (datetime(2031, 3, 30, 1, 30, tzinfo=UTC), date(2031, 3, 30)),
    ],
    ids=[
        "midnight",
        "a-second-before",
        "switch-day-start",
        "before-switch",
        "after-switch",
    ],
)
async def test_the_instance_midnight_and_the_summer_time_switch(
    client: AsyncClient,
    admin: dict,
    monkeypatch: pytest.MonkeyPatch,
    moment: datetime,
    day: date,
) -> None:
    monkeypatch.setattr(settings, "timezone", "Europe/Kyiv")
    _clock(monkeypatch, moment)
    master = await _master(client, 1)
    body = (
        await client.get(f"{FINANCE}/masters/{master}/rate", headers=admin["h"])
    ).json()
    assert body["today"] == day.isoformat()


async def test_one_answer_reads_the_day_once_even_across_midnight(
    client: AsyncClient,
    admin: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A clock that moves past the instance's midnight at every read: one
    read per answer keeps the whole answer on the first day -- both
    PricedResponse of the screen and every company's current."""
    monkeypatch.setattr(settings, "timezone", "Europe/Kyiv")
    before = datetime(2031, 6, 15, 20, 59, 59, tzinfo=UTC)  # 23:59:59 on the 15th
    after = datetime(2031, 6, 15, 21, 0, 1, tzinfo=UTC)  # 00:00:01 on the 16th
    d15, d16 = date(2031, 6, 15), date(2031, 6, 16)
    master = await _master(client, 1)
    company = await _school(master)
    await _set(admin["id"], PriceKind.COMPANY_PRICE, company, d15, 100)
    await _set(admin["id"], PriceKind.COMPANY_PRICE, company, d16, 200)

    read = _clock(monkeypatch, before, after, after, after)
    async with get_session_factory()() as s:
        screen = await finance_prices(s)
    assert len(read) == 1
    assert screen.default_practice_price.today == d15
    assert screen.default_master_rate.today == d15
    [row] = [c for c in screen.companies if c.company_id == company]
    assert row.current.amount_cents == 100

    read = _clock(monkeypatch, before, after, after)
    async with get_session_factory()() as s:
        one = await priced(s, PriceKind.COMPANY_PRICE, company)
    assert len(read) == 1
    assert (one.today, one.current.amount_cents) == (d15, 100)


# ---------------------------------------------------------------------------
# The history
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("offsets", "current"),
    [
        ([], None),  # empty
        ([-10], -10),  # past only
        ([-10, 0], 0),  # starting today
        ([1], None),  # coming only
        ([-10, -2, 3], -2),  # past, holding, coming
    ],
    ids=["empty", "past-only", "starts-today", "coming-only", "all-three"],
)
async def test_the_history_states(
    client: AsyncClient,
    admin: dict,
    monkeypatch: pytest.MonkeyPatch,
    offsets: list[int],
    current: int | None,
) -> None:
    day = _zone(monkeypatch, AHEAD)
    master = await _master(client, 1)
    for i, offset in enumerate(offsets):
        await _set(
            admin["id"],
            PriceKind.MASTER_RATE,
            master,
            day + timedelta(days=offset),
            100 + i,
        )
    body = (
        await client.get(f"{FINANCE}/masters/{master}/rate", headers=admin["h"])
    ).json()
    assert body["today"] == day.isoformat()
    expected = None if current is None else (day + timedelta(days=current)).isoformat()
    assert _held_on(body) == expected
    assert len(body["history"]) == len(offsets)


# ---------------------------------------------------------------------------
# The writes
# ---------------------------------------------------------------------------


async def _audits(client_kind: PriceKind, target: UUID) -> int:
    async with get_session_factory()() as s:
        ids = select(FinancePrice.id).where(
            FinancePrice.kind == client_kind.value, FinancePrice.target_id == target
        )
        return await s.scalar(
            select(func.count())
            .select_from(AuditLog)
            .where(AuditLog.target_id.in_(ids))
        )


async def test_the_writes_tomorrow_yesterday_replaced_and_the_same_again(
    client: AsyncClient,
    admin: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    day = _zone(monkeypatch, AHEAD)
    master = await _master(client, 1)
    url = f"{FINANCE}/masters/{master}/rate"
    h = admin["h"]

    tomorrow = (
        await client.post(url, json=_change(500, day + timedelta(days=1)), headers=h)
    ).json()
    assert (tomorrow["today"], tomorrow["current"]) == (day.isoformat(), None)
    assert [p["effective_from"] for p in tomorrow["history"]] == [
        (day + timedelta(days=1)).isoformat()
    ]

    yesterday = (
        await client.post(url, json=_change(400, day - timedelta(days=1)), headers=h)
    ).json()
    assert _held_on(yesterday) == (day - timedelta(days=1)).isoformat()

    first = (await client.post(url, json=_change(300, day), headers=h)).json()
    replaced = (await client.post(url, json=_change(350, day), headers=h)).json()
    assert (_held_on(first), first["current"]["amount_cents"]) == (day.isoformat(), 300)
    assert (_held_on(replaced), replaced["current"]["amount_cents"]) == (
        day.isoformat(),
        350,
    )

    audits = await _audits(PriceKind.MASTER_RATE, master)
    assert audits == 4  # four writes so far, each audited
    again = await client.post(url, json=_change(350, day), headers=h)
    assert again.status_code == 200
    assert again.json() == replaced  # nothing written, the same answer and day
    assert await _audits(PriceKind.MASTER_RATE, master) == audits


# ---------------------------------------------------------------------------
# The refusals
# ---------------------------------------------------------------------------


async def test_the_refusals_carry_no_price_body(
    client: AsyncClient,
    admin: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    day = _zone(monkeypatch, AHEAD)
    h = admin["h"]
    master = await _master(client, 1)
    open_school = await _school(master, closed=False)
    company = await _school(master)
    async with get_session_factory()() as s:
        s.add(
            InvoiceMark(
                company_id=company,
                period_start=date(2031, 6, 1),
                period_end=date(2031, 6, 15),
                issued_at=datetime(2031, 6, 16, tzinfo=UTC),
                issued_by_user_id=admin["id"],
                sessions=1,
                amount_cents=1,
            )
        )
        await s.commit()

    cases = [
        ("GET", f"{FINANCE}/companies/{uuid4()}/price", None, 404, "company_not_found"),
        (
            "POST",
            f"{FINANCE}/companies/{uuid4()}/price",
            _change(1, day),
            404,
            "company_not_found",
        ),
        ("GET", f"{FINANCE}/masters/{uuid4()}/rate", None, 404, "master_not_found"),
        (
            "POST",
            f"{FINANCE}/masters/{uuid4()}/rate",
            _change(1, day),
            404,
            "master_not_found",
        ),
        (
            "POST",
            f"{FINANCE}/companies/{open_school}/price",
            _change(1, day),
            422,
            "not_a_company",
        ),
        (
            "POST",
            f"{FINANCE}/companies/{company}/price",
            _change(1, date(2031, 6, 10)),
            409,
            "price_period_closed",
        ),
    ]
    for method, url, body, status, code in cases:
        resp = await client.request(method, url, json=body, headers=h)
        assert (resp.status_code, resp.json()["error"]) == (status, code), url
        assert not {"today", "current", "history"} & set(resp.json()), url
