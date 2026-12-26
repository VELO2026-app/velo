# =============================================================================
# VELO -- BE-317: the consultations a company pays per employee
# =============================================================================
# Band 79820-79859 (the BE-317 handoff, telegram_id_bands.py).
#
# A company is a closed school (BE-247); its employees are its students. The
# company pays an employee's consultations up to its limit per calendar
# period -- or all of them without one -- and its events always; past the
# limit the employee pays the practice's price himself (company_limits/
# service.py). One test per row of the BE-317 gate's tables of states, the
# three axes of every input, the race of two bookings of one employee on
# the last seat (both roads, both orders), and the three ledgers summed to
# 0 after every chain.
#
# THE PLATFORM'S SHARE IS SET HERE, 15, as in test_be302: the sums below
# are written for it. THE INSTANCE'S TIME ZONE is the passport's: the
# periods are asserted through instance_day, never by a hard-coded zone --
# except the borders, which set Europe/Kyiv themselves.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.payments.purchase as purchase_module
from app.core.audit import AuditLog
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.instance_time import instance_day
from app.modules.admin.finance.invoices import company_invoice, half_of
from app.modules.bookings.models import Booking
from app.modules.bookings.outcome_models import SessionOutcome, SessionOutcomeRow
from app.modules.bookings.outcome_service import correct_session_outcome
from app.modules.bookings.service import (
    auto_finalize_practice,
    cancel_booking,
    create_booking,
)
from app.modules.company_limits.service import (
    decide_payer,
    period_days,
    used_sessions,
)
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import (
    CompanyLedger,
    MasterLedger,
    Purchase,
    UserLedger,
)
from app.modules.payments.service import record_user_ledger
from app.modules.practices.cancel_service import cancel_practice
from app.modules.practices.models import Practice
from app.modules.practices.service_kind_models import PracticeServiceKind
from app.modules.promos.models import Promo, PromoType
from app.modules.schools.models import School, SchoolMember, SchoolMemberKind
from app.modules.schools.service import block_school_member
from app.modules.users.models import User, UserRole
from app.modules.waitlist.models import Waitlist, WaitlistStatus
from app.modules.waitlist.service import confirm_waitlist
from tests.helpers import InstanceValues, auth_headers, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 79820, 79859

BOOKINGS = "/api/v1/bookings"
PRACTICES = "/api/v1/practices"
LIMIT = "/api/v1/admin/schools/{}/session-limit"
SCHOOLS = "/api/v1/admin/schools/{}"
MINE = "/api/v1/company-sessions/me"
PROMO_PREFIX = "BE317"
KIND_PREFIX = "be317_"
EVENT_KIND = f"{KIND_PREFIX}webinar"
CONSULTATION_KIND = f"{KIND_PREFIX}consultation"

PLATFORM = 15
PRICE = 10_000


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


async def _clean(session: AsyncSession) -> None:
    await session.execute(delete(Promo).where(Promo.code.like(f"{PROMO_PREFIX}%")))
    await session.commit()
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
    await session.commit()
    await session.execute(
        delete(PracticeServiceKind).where(
            PracticeServiceKind.value.like(f"{KIND_PREFIX}%")
        )
    )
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
                    data={"account": {"status": "verified"}, "profile": {
                        "display_name": "Test Master",
                        "bio": "m",
                    }},
                )
            )
        await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    """An admin; master A, the company's curator; master C; employees E and
    F; an outsider O."""
    return {
        "admin": await _person(client, 0, role=UserRole.ADMIN, name="Olena"),
        "a": await _person(client, 1, role=UserRole.MASTER, name="Iryna"),
        "c": await _person(client, 2, role=UserRole.MASTER, name="Sofiia"),
        "e": await _person(client, 3, name="Pavlo"),
        "f": await _person(client, 4, name="Marta"),
        "o": await _person(client, 5, name="Taras"),
    }


async def _company(
    curator: dict,
    employees: list[dict],
    *,
    limit: int | None = None,
    period: str | None = None,
    closed: bool = True,
) -> UUID:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=curator["id"],
            name=f"Co{uuid4().hex[:8]}",
            is_closed=closed,
            session_limit=limit,
            session_limit_period=period,
        )
        s.add(school)
        await s.flush()
        for person in employees:
            s.add(
                SchoolMember(
                    school_id=school.id,
                    user_id=person["id"],
                    kind=SchoolMemberKind.STUDENT.value,
                )
            )
        await s.commit()
        return school.id


async def _practice(
    client: AsyncClient,
    master: dict,
    *,
    school_id: UUID | None = None,
    price: int = PRICE,
    at: datetime | None = None,
    kind: str | None = None,
    capacity: int | None = None,
) -> UUID:
    """A scheduled practice of the master, created as he creates one; the
    school and the moment are put on the row afterwards."""
    body = {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": f"BE-317 {uuid4().hex[:8]}",
        "scheduled_at": (datetime.now(UTC) + timedelta(days=7)).isoformat(),
        "duration_minutes": 60,
        "timezone": "UTC",
        "is_free": price == 0,
        "price_cents": price,
    }
    if capacity is not None:
        body["max_participants"] = capacity
    if kind is not None:
        # With an active kind in the catalog a practice names one (BE-318).
        body["service_kind"] = kind
    resp = await client.post(PRACTICES, json=body, headers=master["h"])
    assert resp.status_code == 201, resp.text
    practice_id = UUID(resp.json()["id"])
    resp = await client.patch(
        f"{PRACTICES}/{practice_id}",
        json={"status": "scheduled"},
        headers=master["h"],
    )
    assert resp.status_code == 200, resp.text
    values: dict = {}
    if school_id is not None:
        values["school_id"] = school_id
    if at is not None:
        values["scheduled_at"] = at
    if values:
        async with get_session_factory()() as s:
            await s.execute(
                update(Practice).where(Practice.id == practice_id).values(**values)
            )
            await s.commit()
    return practice_id


async def _kinds() -> None:
    async with get_session_factory()() as s:
        s.add_all(
            [
                PracticeServiceKind(
                    value=EVENT_KIND,
                    label="Вебінар",
                    billed_per_event=True,
                ),
                PracticeServiceKind(
                    value=CONSULTATION_KIND,
                    label="Консультація",
                    billed_per_event=False,
                ),
            ]
        )
        await s.commit()


async def _topup(person: dict, amount: int = 100_000) -> None:
    async with get_session_factory()() as s:
        await record_user_ledger(
            user_id=person["id"],
            amount_cents=amount,
            reason="test:topup",
            session=s,
        )
        await s.commit()


async def _balance(person: dict) -> int:
    async with get_session_factory()() as s:
        return (await s.get(User, person["id"])).balance_cents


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


async def _purchase(booking_id: UUID) -> Purchase:
    async with get_session_factory()() as s:
        return (
            await s.execute(select(Purchase).where(Purchase.booking_id == booking_id))
        ).scalar_one()


async def _payer(booking_id: UUID) -> tuple[UUID | None, int]:
    """(who pays -- the company or None, what the buyer paid)."""
    purchase = await _purchase(booking_id)
    return purchase.company_school_id, purchase.paid_cents


async def _at(practice_id: UUID) -> datetime:
    async with get_session_factory()() as s:
        return (await s.get(Practice, practice_id)).scheduled_at


async def _used(company: UUID, person: dict, practice_id: UUID, period: str) -> int:
    """The person's seats of the company in the period of the practice's
    session."""
    first, last = period_days(period, instance_day(await _at(practice_id)))
    async with get_session_factory()() as s:
        return (await used_sessions(s, company, first, last, [person["id"]])).get(
            person["id"], 0
        )


async def _cancel(person: dict, booking_id: UUID) -> None:
    async with get_session_factory()() as s:
        await cancel_booking(booking_id, await s.get(User, person["id"]), s)
        await s.commit()


async def _move(practice_id: UUID, at: datetime) -> None:
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice).where(Practice.id == practice_id).values(scheduled_at=at)
        )
        await s.commit()


async def _finalize(practice_id: UUID, attended: list[UUID] = ()) -> None:
    async with get_session_factory()() as s:
        for booking_id in attended:
            await s.execute(
                update(Booking)
                .where(Booking.id == booking_id)
                .values(joined_at=datetime.now(UTC))
            )
        await auto_finalize_practice(practice_id, s)
        await s.commit()


async def _correct(admin: dict, booking_id: UUID, outcome: SessionOutcome) -> None:
    async with get_session_factory()() as s:
        await correct_session_outcome(
            s,
            booking_id,
            outcome,
            "agreed",
            await s.get(User, admin["id"]),
        )
        await s.commit()


async def _outcome(booking_id: UUID) -> SessionOutcomeRow:
    async with get_session_factory()() as s:
        return (
            await s.execute(
                select(SessionOutcomeRow).where(
                    SessionOutcomeRow.booking_id == booking_id
                )
            )
        ).scalar_one()


async def _ledgers_sum(practice_id: UUID) -> int:
    """The three ledgers' rows of this practice, summed: always 0."""
    pattern = f"%practice={practice_id}%"
    total = 0
    async with get_session_factory()() as s:
        for model in (UserLedger, MasterLedger, CompanyLedger):
            total += (
                await s.execute(
                    select(func.coalesce(func.sum(model.amount_cents), 0)).where(
                        model.reason.like(pattern)
                    )
                )
            ).scalar_one()
    return total


async def _limit_audits(school_id: UUID) -> list[dict]:
    async with get_session_factory()() as s:
        rows = (
            await s.execute(
                select(AuditLog)
                .where(
                    AuditLog.event == "school_session_limit_set",
                    AuditLog.target_id == school_id,
                )
                .order_by(AuditLog.created_at)
            )
        ).scalars()
        return [row.data for row in rows]


def _next_year_at(month: int, day: int, hour: int = 10) -> datetime:
    return datetime(datetime.now(UTC).year + 1, month, day, hour, tzinfo=UTC)


# ---------------------------------------------------------------------------
# 5.1 -- the limit of a company: PUT, the admin's route
# ---------------------------------------------------------------------------


async def test_an_admin_sets_changes_and_removes_a_limit_each_audited(
    client: AsyncClient,
    world: dict,
) -> None:
    company = await _company(world["a"], [world["e"]])
    h = world["admin"]["h"]
    resp = await client.put(
        LIMIT.format(company),
        json={"session_limit": 3, "period": "month"},
        headers=h,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "school_id": str(company),
        "session_limit": 3,
        "period": "month",
    }
    resp = await client.put(
        LIMIT.format(company),
        json={"session_limit": 10, "period": "half_year"},
        headers=h,
    )
    assert resp.status_code == 200, resp.text
    resp = await client.put(
        LIMIT.format(company),
        json={"session_limit": None, "period": None},
        headers=h,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["session_limit"] is None
    async with get_session_factory()() as s:
        school = await s.get(School, company)
        assert (school.session_limit, school.session_limit_period) == (None, None)
    assert await _limit_audits(company) == [
        {"from": None, "to": {"session_limit": 3, "period": "month"}},
        {
            "from": {"session_limit": 3, "period": "month"},
            "to": {"session_limit": 10, "period": "half_year"},
        },
        {"from": {"session_limit": 10, "period": "half_year"}, "to": None},
    ]


async def test_the_same_limit_again_writes_nothing(
    client: AsyncClient,
    world: dict,
) -> None:
    """Повтор: the same values -- 200, no second audit. Removing a limit
    the company does not have -- nothing either."""
    company = await _company(world["a"], [world["e"]])
    h = world["admin"]["h"]
    for _ in range(2):
        resp = await client.put(
            LIMIT.format(company),
            json={"session_limit": 2, "period": "year"},
            headers=h,
        )
        assert resp.status_code == 200, resp.text
    assert len(await _limit_audits(company)) == 1
    other = await _company(world["c"], [])
    resp = await client.put(
        LIMIT.format(other),
        json={"session_limit": None, "period": None},
        headers=h,
    )
    assert resp.status_code == 200, resp.text
    assert await _limit_audits(other) == []


async def test_a_limit_of_zero_is_a_value(client: AsyncClient, world: dict) -> None:
    company = await _company(world["a"], [world["e"]])
    resp = await client.put(
        LIMIT.format(company),
        json={"session_limit": 0, "period": "month"},
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["session_limit"] == 0


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"session_limit": 3},
        {"period": "month"},
        {"session_limit": -1, "period": "month"},
        {"session_limit": 1001, "period": "month"},
        {"session_limit": 3.0, "period": "month"},
        {"session_limit": "3", "period": "month"},
        {"session_limit": True, "period": "month"},
        {"session_limit": 3, "period": "week"},
        {"session_limit": 3, "period": "month", "extra": 1},
    ],
)
async def test_a_wrong_body_is_422(
    client: AsyncClient, world: dict, body: dict
) -> None:
    """Пустота и нехватка of the body: nothing is written."""
    company = await _company(world["a"], [world["e"]])
    resp = await client.put(
        LIMIT.format(company), json=body, headers=world["admin"]["h"]
    )
    assert resp.status_code == 422, resp.text
    assert await _limit_audits(company) == []


@pytest.mark.parametrize(
    "body",
    [
        {"session_limit": 3, "period": None},
        {"session_limit": None, "period": "month"},
    ],
)
async def test_one_of_the_two_is_limit_period_mismatch(
    client: AsyncClient,
    world: dict,
    body: dict,
) -> None:
    company = await _company(world["a"], [world["e"]])
    resp = await client.put(
        LIMIT.format(company), json=body, headers=world["admin"]["h"]
    )
    assert resp.status_code == 422, resp.text
    assert resp.json()["error"] == "limit_period_mismatch"


async def test_an_open_school_or_none_is_refused(
    client: AsyncClient,
    world: dict,
) -> None:
    open_school = await _company(world["a"], [world["e"]], closed=False)
    h = world["admin"]["h"]
    body = {"session_limit": 3, "period": "month"}
    resp = await client.put(LIMIT.format(open_school), json=body, headers=h)
    assert resp.status_code == 409, resp.text
    assert resp.json()["error"] == "school_not_closed"
    resp = await client.get(LIMIT.format(open_school), headers=h)
    assert resp.status_code == 409, resp.text
    resp = await client.put(LIMIT.format(uuid4()), json=body, headers=h)
    assert resp.status_code == 404, resp.text
    assert resp.json()["error"] == "school_not_found"
    resp = await client.get(LIMIT.format(uuid4()), headers=h)
    assert resp.status_code == 404, resp.text


async def test_the_limit_is_the_admins(client: AsyncClient, world: dict) -> None:
    company = await _company(world["a"], [world["e"]])
    body = {"session_limit": 3, "period": "month"}
    for headers, code in ((world["a"]["h"], 403), ({}, 401)):
        assert (
            await client.put(LIMIT.format(company), json=body, headers=headers)
        ).status_code == code
        assert (
            await client.get(LIMIT.format(company), headers=headers)
        ).status_code == code


# ---------------------------------------------------------------------------
# 5.7 -- opening a school clears its limit (owner 10.12)
# ---------------------------------------------------------------------------


async def test_opening_a_school_clears_its_limit_audited(
    client: AsyncClient,
    world: dict,
) -> None:
    company = await _company(world["a"], [world["e"]], limit=3, period="month")
    h = world["admin"]["h"]
    resp = await client.patch(
        SCHOOLS.format(company), json={"is_closed": False}, headers=h
    )
    assert resp.status_code == 200, resp.text
    async with get_session_factory()() as s:
        school = await s.get(School, company)
        assert (school.session_limit, school.session_limit_period) == (None, None)
    assert await _limit_audits(company) == [
        {
            "from": {"session_limit": 3, "period": "month"},
            "to": None,
            "reason": "school_opened",
        }
    ]
    # Closed again -- without a limit until an admin sets one.
    resp = await client.patch(
        SCHOOLS.format(company), json={"is_closed": True}, headers=h
    )
    assert resp.status_code == 200, resp.text
    async with get_session_factory()() as s:
        assert (await s.get(School, company)).session_limit is None
    assert len(await _limit_audits(company)) == 1


async def test_opening_without_a_limit_writes_no_limit_event(
    client: AsyncClient,
    world: dict,
) -> None:
    """Пустота: a closed school without a limit opened; повтор: an open
    school opened again -- no event of a limit either way."""
    company = await _company(world["a"], [world["e"]])
    h = world["admin"]["h"]
    for _ in range(2):
        resp = await client.patch(
            SCHOOLS.format(company),
            json={"is_closed": False},
            headers=h,
        )
        assert resp.status_code == 200, resp.text
    assert await _limit_audits(company) == []


async def test_an_open_school_with_a_limit_is_an_error_of_the_database(
    world: dict,
) -> None:
    """Нехватка: an opening that forgot the clearing -- the CHECK refuses."""
    company = await _company(world["a"], [world["e"]], limit=3, period="month")
    async with get_session_factory()() as s:
        with pytest.raises(IntegrityError, match="ck_school_session_limit_closed"):
            await s.execute(
                update(School).where(School.id == company).values(is_closed=False)
            )
        await s.rollback()


@pytest.mark.parametrize(
    "values, name",
    [
        ({"session_limit": 3}, "ck_school_session_limit_with_period"),
        ({"session_limit_period": "month"}, "ck_school_session_limit_with_period"),
        (
            {"session_limit": -1, "session_limit_period": "month"},
            "ck_school_session_limit_non_negative",
        ),
        (
            {"session_limit": 1, "session_limit_period": "week"},
            "ck_school_session_limit_period",
        ),
    ],
)
async def test_the_checks_of_a_limit(world: dict, values: dict, name: str) -> None:
    company = await _company(world["a"], [])
    async with get_session_factory()() as s:
        with pytest.raises(IntegrityError, match=name):
            await s.execute(update(School).where(School.id == company).values(**values))
        await s.rollback()


# ---------------------------------------------------------------------------
# 5.2 -- who pays, at the booking
# ---------------------------------------------------------------------------


async def test_three_sessions_the_company_pays_the_fourth_the_employee(
    client: AsyncClient,
    world: dict,
) -> None:
    """The handoff's done-when: limit 3 -- the first three of the period
    are 0 to the employee and the company's; the fourth is the practice's
    price, taken from his balance."""
    e = world["e"]
    company = await _company(world["a"], [e], limit=3, period="month")
    await _topup(e)
    practices = [
        await _practice(client, world["a"], school_id=company, at=_next_year_at(3, d))
        for d in (10, 11, 12, 13)
    ]
    bookings = []
    for practice_id in practices[:3]:
        bookings.append(await _book(client, e, practice_id))
    for booking_id in bookings:
        assert await _payer(booking_id) == (company, 0)
    assert await _balance(e) == 100_000
    fourth = await _book(client, e, practices[3])
    assert await _payer(fourth) == (None, PRICE)
    assert await _balance(e) == 100_000 - PRICE
    for practice_id in practices:
        assert await _ledgers_sum(practice_id) == 0


async def test_a_company_without_a_limit_pays_every_consultation(
    client: AsyncClient,
    world: dict,
) -> None:
    e = world["e"]
    company = await _company(world["a"], [e])
    for d in (10, 11, 12, 13, 14):
        practice_id = await _practice(
            client,
            world["a"],
            school_id=company,
            at=_next_year_at(3, d),
        )
        assert await _payer(await _book(client, e, practice_id)) == (company, 0)


async def test_a_limit_of_zero_the_employee_pays_every_consultation(
    client: AsyncClient,
    world: dict,
) -> None:
    e = world["e"]
    company = await _company(world["a"], [e], limit=0, period="month")
    await _topup(e)
    practice_id = await _practice(client, world["a"], school_id=company)
    assert await _payer(await _book(client, e, practice_id)) == (None, PRICE)


async def test_an_event_of_the_company_is_its_own_and_takes_no_seat(
    client: AsyncClient,
    world: dict,
) -> None:
    """BE-323: the company pays its event as a whole -- 0 to the employee,
    the company's, and no seat of the limit; at a limit of 0 as well."""
    await _kinds()
    e = world["e"]
    company = await _company(world["a"], [e], limit=1, period="month")
    at = _next_year_at(3, 10)
    event = await _practice(
        client,
        world["a"],
        school_id=company,
        at=at,
        kind=EVENT_KIND,
    )
    booking = await _book(client, e, event)
    assert await _payer(booking) == (company, 0)
    assert await _used(company, e, event, "month") == 0
    # The one seat is still free for a consultation, with a kind or none.
    consultation = await _practice(
        client,
        world["a"],
        school_id=company,
        at=at + timedelta(days=1),
        kind=CONSULTATION_KIND,
    )
    assert await _payer(await _book(client, e, consultation)) == (company, 0)
    zero = await _company(world["c"], [world["f"]], limit=0, period="year")
    zero_event = await _practice(
        client,
        world["c"],
        school_id=zero,
        at=at,
        kind=EVENT_KIND,
    )
    assert await _payer(await _book(client, world["f"], zero_event)) == (zero, 0)


async def test_who_is_no_employee_pays_himself(
    client: AsyncClient,
    world: dict,
) -> None:
    """Outside any school; an open school's student; the curator on a
    practice of his company; a frozen company (its curator not verified)."""
    await _topup(world["o"])
    await _topup(world["a"])
    await _topup(world["f"])
    outside = await _practice(client, world["c"])
    assert await _payer(await _book(client, world["o"], outside)) == (None, PRICE)
    open_school = await _company(world["c"], [world["o"]], closed=False)
    on_open = await _practice(client, world["c"], school_id=open_school)
    assert await _payer(await _book(client, world["o"], on_open)) == (None, PRICE)
    company = await _company(world["a"], [world["e"]])
    of_c = await _practice(client, world["c"], school_id=company)
    assert await _payer(await _book(client, world["a"], of_c)) == (None, PRICE)
    frozen = await _company(world["c"], [world["f"]])
    async with get_session_factory()() as s:
        (await s.get(MasterProfile, world["c"]["id"])).data = {
            "account": {"status": "pending"},
            "profile": {"display_name": "Test Master", "bio": "m"},
        }
        await s.commit()
    on_frozen = await _practice(client, world["a"], school_id=frozen)
    async with get_session_factory()() as s:
        practice = await s.get(Practice, on_frozen)
        assert (
            await decide_payer(s, user_id=world["f"]["id"], practice=practice) is None
        )


async def test_a_free_practice_past_the_limit_is_the_employees_at_0(
    client: AsyncClient,
    world: dict,
) -> None:
    e = world["e"]
    company = await _company(world["a"], [e], limit=0, period="month")
    free = await _practice(client, world["a"], school_id=company, price=0)
    booking = await _book(client, e, free)
    assert await _payer(booking) == (None, 0)
    await _finalize(free)
    assert (await _outcome(booking)).segment == "b2c"


async def test_an_employee_of_two_companies_has_two_limits(
    client: AsyncClient,
    world: dict,
) -> None:
    e = world["e"]
    await _topup(e)
    first = await _company(world["a"], [e], limit=1, period="month")
    second = await _company(world["c"], [e], limit=1, period="month")
    at = _next_year_at(3, 10)
    p1 = await _practice(client, world["a"], school_id=first, at=at)
    p2 = await _practice(client, world["c"], school_id=second, at=at)
    p3 = await _practice(client, world["a"], school_id=first, at=at + timedelta(days=1))
    assert await _payer(await _book(client, e, p1)) == (first, 0)
    assert await _payer(await _book(client, e, p2)) == (second, 0)
    assert await _payer(await _book(client, e, p3)) == (None, PRICE)


async def test_a_promo_is_neither_applied_nor_used_on_the_companys_booking(
    client: AsyncClient,
    world: dict,
) -> None:
    """R8: the company pays -- the promo is not applied, its use not
    counted; past the limit it works as in velo."""
    e = world["e"]
    await _topup(e)
    company = await _company(world["a"], [e], limit=1, period="month")
    code = f"{PROMO_PREFIX}{uuid4().hex[:6]}".upper()
    async with get_session_factory()() as s:
        promo = Promo(
            code=code,
            type=PromoType.MASTER.value,
            discount_percent=50,
            master_id=world["a"]["id"],
            used_count=0,
            valid_from=datetime.now(UTC) - timedelta(hours=1),
            is_active=True,
        )
        s.add(promo)
        await s.commit()
        promo_id = promo.id
    at = _next_year_at(3, 10)
    p1 = await _practice(client, world["a"], school_id=company, at=at)
    p2 = await _practice(
        client, world["a"], school_id=company, at=at + timedelta(days=1)
    )
    first = await _purchase(await _book(client, e, p1, promo=code))
    assert (first.company_school_id, first.promo_id, first.paid_cents) == (
        company,
        None,
        0,
    )
    async with get_session_factory()() as s:
        assert (await s.get(Promo, promo_id)).used_count == 0
    second = await _purchase(await _book(client, e, p2, promo=code))
    assert (second.company_school_id, second.promo_id, second.paid_cents) == (
        None,
        promo_id,
        PRICE // 2,
    )
    async with get_session_factory()() as s:
        assert (await s.get(Promo, promo_id)).used_count == 1


async def test_past_the_limit_without_the_money_nothing_is_written(
    client: AsyncClient,
    world: dict,
) -> None:
    """Нехватка: 400 insufficient_balance -- no booking, no purchase, and
    the seat count unchanged."""
    e = world["e"]
    company = await _company(world["a"], [e], limit=1, period="month")
    at = _next_year_at(3, 10)
    p1 = await _practice(client, world["a"], school_id=company, at=at)
    p2 = await _practice(
        client, world["a"], school_id=company, at=at + timedelta(days=1)
    )
    await _book(client, e, p1)
    resp = await client.post(BOOKINGS, json={"practice_id": str(p2)}, headers=e["h"])
    assert resp.status_code == 400, resp.text
    assert resp.json()["error"] == "insufficient_balance"
    async with get_session_factory()() as s:
        assert (
            await s.execute(
                select(func.count())
                .select_from(Booking)
                .where(Booking.practice_id == p2)
            )
        ).scalar_one() == 0
    assert await _used(company, e, p1, "month") == 1


async def test_the_same_booking_twice_takes_one_seat(
    client: AsyncClient,
    world: dict,
) -> None:
    """Повтор: the second booking of the same practice is 409, the seat is
    not counted twice."""
    e = world["e"]
    company = await _company(world["a"], [e], limit=3, period="month")
    practice_id = await _practice(client, world["a"], school_id=company)
    await _book(client, e, practice_id)
    resp = await client.post(
        BOOKINGS,
        json={"practice_id": str(practice_id)},
        headers=e["h"],
    )
    assert resp.status_code == 409, resp.text
    assert await _used(company, e, practice_id, "month") == 1


async def test_the_waitlist_road_takes_the_same_decision(
    client: AsyncClient,
    world: dict,
) -> None:
    """confirm_waitlist: the company's while a seat is free, the employee's
    past the limit -- the one decision of the purchase."""
    e, f, o = world["e"], world["f"], world["o"]
    company = await _company(world["a"], [e, f, o], limit=1, period="month")
    await _topup(e)
    await _topup(f)
    at = _next_year_at(3, 10)

    async def held_spot(person: dict, day_offset: int) -> UUID:
        """A practice of capacity 1, booked by O and freed by his early
        cancel: `person`, waiting, is notified and confirms."""
        practice_id = await _practice(
            client,
            world["a"],
            school_id=company,
            at=at + timedelta(days=day_offset),
            capacity=1,
        )
        taken = await _book(client, o, practice_id)
        resp = await client.post(
            f"{PRACTICES}/{practice_id}/waitlist",
            headers=person["h"],
        )
        assert resp.status_code == 201, resp.text
        entry = resp.json()["id"]
        await _cancel(o, taken)
        resp = await client.post(
            f"/api/v1/waitlist/{entry}/confirm", headers=person["h"]
        )
        assert resp.status_code == 201, resp.text
        return UUID(resp.json()["booking_id"])

    # O takes and frees the month's seat on each practice: his cancels are
    # early -- not billable, no seat. F's first is the company's.
    assert await _payer(await held_spot(f, 0)) == (company, 0)
    # E has used his seat on an ordinary booking; his confirmed spot is his.
    await _book(
        client,
        e,
        await _practice(
            client,
            world["a"],
            school_id=company,
            at=at + timedelta(days=1),
        ),
    )
    assert await _payer(await held_spot(e, 2)) == (None, PRICE)


async def test_the_preview_shows_what_the_booking_will_cost(
    client: AsyncClient,
    world: dict,
) -> None:
    """preview-purchase: 0 and the company while it pays, the practice's
    price past the limit -- the same decision, without the lock."""
    e = world["e"]
    company = await _company(world["a"], [e], limit=1, period="month")
    at = _next_year_at(3, 10)
    p1 = await _practice(client, world["a"], school_id=company, at=at)
    p2 = await _practice(
        client, world["a"], school_id=company, at=at + timedelta(days=1)
    )
    resp = await client.post(f"{PRACTICES}/{p1}/preview-purchase", headers=e["h"])
    assert resp.status_code == 200, resp.text
    assert (resp.json()["paid_cents"], resp.json()["company_school_id"]) == (
        0,
        str(company),
    )
    await _book(client, e, p1)
    resp = await client.post(f"{PRACTICES}/{p2}/preview-purchase", headers=e["h"])
    assert resp.status_code == 200, resp.text
    assert (resp.json()["paid_cents"], resp.json()["company_school_id"]) == (
        PRICE,
        None,
    )


async def test_the_purchase_response_names_the_company(
    client: AsyncClient,
    world: dict,
) -> None:
    e = world["e"]
    company = await _company(world["a"], [e])
    practice_id = await _practice(client, world["a"], school_id=company)
    resp = await client.post(f"{PRACTICES}/{practice_id}/purchase", headers=e["h"])
    assert resp.status_code == 201, resp.text
    assert (resp.json()["company_school_id"], resp.json()["paid_cents"]) == (
        str(company),
        0,
    )


async def test_a_purchase_the_company_pays_costs_its_buyer_nothing(
    client: AsyncClient,
    world: dict,
) -> None:
    """The CHECK: a purchase of the company with money of the buyer is an
    error of the database."""
    e = world["e"]
    company = await _company(world["a"], [e])
    booking = await _book(
        client, e, await _practice(client, world["a"], school_id=company)
    )
    async with get_session_factory()() as s:
        with pytest.raises(
            IntegrityError,
            match="ck_purchases_company_pays_nothing_of_buyer",
        ):
            await s.execute(
                update(Purchase)
                .where(Purchase.booking_id == booking)
                .values(amount_cents=PRICE, paid_cents=PRICE)
            )
        await s.rollback()


# ---------------------------------------------------------------------------
# 5.3 -- the segment of the outcome is the purchase's
# ---------------------------------------------------------------------------


async def test_the_companys_session_is_b2b_and_invoiced_the_employees_b2c_and_not(
    client: AsyncClient,
    world: dict,
) -> None:
    """The card's done-when: the first sessions in the invoice to the
    company, the one past the limit in neither -- B2C; and a B2B outcome
    holds no money of the buyer (the double count of BE-250's observation
    cannot be built)."""
    e = world["e"]
    await _topup(e)
    company = await _company(world["a"], [e], limit=1, period="month")
    at = _next_year_at(3, 3)
    p1 = await _practice(client, world["a"], school_id=company, at=at)
    p2 = await _practice(
        client, world["a"], school_id=company, at=at + timedelta(days=1)
    )
    b1 = await _book(client, e, p1)
    b2 = await _book(client, e, p2)
    await _finalize(p1, attended=[b1])
    await _finalize(p2, attended=[b2])
    o1, o2 = await _outcome(b1), await _outcome(b2)
    assert (o1.segment, o1.school_id) == ("b2b", company)
    assert (o2.segment, o2.school_id) == ("b2c", None)
    async with get_session_factory()() as s:
        invoice = await company_invoice(s, company, half_of(at.strftime("%Y-%m"), 1))
    assert [line.booking_id for line in invoice.lines] == [b1]
    # Every B2B outcome of the company: its purchase paid nothing.
    async with get_session_factory()() as s:
        paid = (
            (
                await s.execute(
                    select(Purchase.paid_cents)
                    .join(
                        SessionOutcomeRow,
                        SessionOutcomeRow.booking_id == Purchase.booking_id,
                    )
                    .where(SessionOutcomeRow.segment == "b2b")
                    .where(SessionOutcomeRow.school_id == company)
                )
            )
            .scalars()
            .all()
        )
    assert paid == [0]
    assert await _ledgers_sum(p1) == 0
    assert await _ledgers_sum(p2) == 0


async def test_an_employee_removed_after_the_booking_stays_the_companys(
    client: AsyncClient,
    world: dict,
) -> None:
    """The company agreed when the booking was made: B2B by the snapshot,
    after the employee left it -- and after the school was opened."""
    e = world["e"]
    company = await _company(world["a"], [e], limit=2, period="month")
    practice_id = await _practice(client, world["a"], school_id=company)
    booking = await _book(client, e, practice_id)
    async with get_session_factory()() as s:
        await s.execute(delete(SchoolMember).where(SchoolMember.user_id == e["id"]))
        await s.execute(
            update(School)
            .where(School.id == company)
            .values(is_closed=False, session_limit=None, session_limit_period=None)
        )
        await s.commit()
    await _finalize(practice_id)
    row = await _outcome(booking)
    assert (row.segment, row.school_id, row.outcome) == ("b2b", company, "no_show")


# ---------------------------------------------------------------------------
# 5.4 -- what takes a seat
# ---------------------------------------------------------------------------


async def test_an_early_cancel_frees_the_seat_a_late_one_keeps_it(
    client: AsyncClient,
    world: dict,
) -> None:
    e = world["e"]
    company = await _company(world["a"], [e], limit=1, period="month")
    early = await _practice(
        client,
        world["a"],
        school_id=company,
        at=datetime.now(UTC) + timedelta(days=3),
    )
    booking = await _book(client, e, early)
    assert await _used(company, e, early, "month") == 1
    await _cancel(e, booking)
    assert await _used(company, e, early, "month") == 0
    assert await _ledgers_sum(early) == 0
    late = await _practice(
        client,
        world["a"],
        school_id=company,
        at=datetime.now(UTC) + timedelta(hours=2),
    )
    booking = await _book(client, e, late)
    assert await _payer(booking) == (company, 0)
    await _cancel(e, booking)
    assert (await _outcome(booking)).outcome == "late_cancel"
    assert await _used(company, e, late, "month") == 1
    assert await _ledgers_sum(late) == 0


async def test_held_and_no_show_keep_the_seat(
    client: AsyncClient,
    world: dict,
) -> None:
    e, f = world["e"], world["f"]
    company = await _company(world["a"], [e, f], limit=3, period="month")
    practice_id = await _practice(client, world["a"], school_id=company)
    held = await _book(client, e, practice_id)
    missed = await _book(client, f, practice_id)
    await _finalize(practice_id, attended=[held])
    assert (await _outcome(held)).outcome == "attended"
    assert (await _outcome(missed)).outcome == "no_show"
    assert await _used(company, e, practice_id, "month") == 1
    assert await _used(company, f, practice_id, "month") == 1
    assert await _ledgers_sum(practice_id) == 0


async def test_a_correction_to_not_billable_frees_the_seat_and_back_takes_it(
    client: AsyncClient,
    world: dict,
) -> None:
    """A cancel agreed with the psychologist: the admin corrects the late
    cancel to not billable -- the seat is free. Corrected back, it is
    taken again, and the employee's used can stand above the limit
    (KNOWN CEILING of used_sessions) -- remaining stays 0."""
    e = world["e"]
    admin = world["admin"]
    await _topup(e)
    company = await _company(world["a"], [e], limit=1, period="month")
    at = _next_year_at(3, 10)
    first = await _practice(client, world["a"], school_id=company, at=at)
    booking = await _book(client, e, first)
    await _finalize(first)
    assert (await _outcome(booking)).outcome == "no_show"
    await _correct(admin, booking, SessionOutcome.NOT_BILLABLE)
    assert await _used(company, e, first, "month") == 0
    # The freed seat goes to the next booking of the period.
    second = await _practice(
        client,
        world["a"],
        school_id=company,
        at=at + timedelta(days=1),
    )
    assert await _payer(await _book(client, e, second)) == (company, 0)
    await _correct(admin, booking, SessionOutcome.LATE_CANCEL)
    assert await _used(company, e, first, "month") == 2
    resp = await client.get(
        MINE, headers=e["h"], params={"on": instance_day(await _at(first)).isoformat()}
    )
    assert resp.status_code == 200, resp.text
    (item,) = resp.json()["items"]
    assert (item["used"], item["remaining"]) == (2, 0)


async def test_a_practice_the_master_cancels_frees_the_seat(
    client: AsyncClient,
    world: dict,
) -> None:
    e = world["e"]
    company = await _company(world["a"], [e], limit=1, period="month")
    practice_id = await _practice(client, world["a"], school_id=company)
    await _book(client, e, practice_id)
    async with get_session_factory()() as s:
        await cancel_practice(practice_id, await s.get(User, world["a"]["id"]), s)
        await s.commit()
    assert await _used(company, e, practice_id, "month") == 0
    assert await _ledgers_sum(practice_id) == 0


async def test_a_block_in_the_school_frees_the_seat(
    client: AsyncClient,
    world: dict,
) -> None:
    e = world["e"]
    company = await _company(world["a"], [e], limit=1, period="month")
    practice_id = await _practice(client, world["a"], school_id=company)
    await _book(client, e, practice_id)
    async with get_session_factory()() as s:
        await block_school_member(
            world["a"]["id"],
            company,
            e["id"],
            s,
            actor=await s.get(User, world["a"]["id"]),
        )
        await s.commit()
    assert await _used(company, e, practice_id, "month") == 0
    assert await _ledgers_sum(practice_id) == 0


async def test_the_period_is_the_sessions_not_the_bookings(
    client: AsyncClient,
    world: dict,
) -> None:
    """Booked now, the session forty days on -- another month: the seat is
    of that month; the month of a session two days on is free."""
    e = world["e"]
    company = await _company(world["a"], [e], limit=1, period="month")
    soon_at = datetime.now(UTC) + timedelta(days=2)
    later = await _practice(
        client,
        world["a"],
        school_id=company,
        at=soon_at + timedelta(days=40),
    )
    assert await _payer(await _book(client, e, later)) == (company, 0)
    soon = await _practice(client, world["a"], school_id=company, at=soon_at)
    assert await _payer(await _book(client, e, soon)) == (company, 0)
    assert await _used(company, e, soon, "month") == 1
    assert await _used(company, e, later, "month") == 1


@pytest.mark.parametrize(
    "period, before, after",
    [
        # 22:30 UTC of January 31 is February 1 in Kyiv.
        ("month", (1, 31, 21), (1, 31, 22)),
        # June 30 / July 1 -- the halves of the year.
        ("half_year", (6, 30, 20), (6, 30, 21)),
        # December 31 / January 1 -- the year.
        ("year", (12, 31, 21), (12, 31, 22)),
    ],
)
async def test_the_border_of_a_period_is_the_day_of_the_instance(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
    period: str,
    before: tuple,
    after: tuple,
) -> None:
    """Limit 1: a session at the last hour of the period (Kyiv) and one an
    hour later -- the next period's day in Kyiv, the same day in UTC --
    are both the company's."""
    monkeypatch.setattr(settings, "timezone", "Europe/Kyiv")
    e = world["e"]
    company = await _company(world["a"], [e], limit=1, period=period)
    year = datetime.now(UTC).year + 1
    p1 = await _practice(
        client,
        world["a"],
        school_id=company,
        at=datetime(year, before[0], before[1], before[2], 30, tzinfo=UTC),
    )
    p2 = await _practice(
        client,
        world["a"],
        school_id=company,
        at=datetime(year, after[0], after[1], after[2], 30, tzinfo=UTC),
    )
    assert instance_day(await _at(p1)) != instance_day(await _at(p2))
    assert await _payer(await _book(client, e, p1)) == (company, 0)
    assert await _payer(await _book(client, e, p2)) == (company, 0)
    assert await _used(company, e, p1, period) == 1
    assert await _used(company, e, p2, period) == 1


async def test_a_moved_session_moves_its_seat(
    client: AsyncClient,
    world: dict,
) -> None:
    """R6: the session moved by its master to another month -- its seat
    goes with it; the booking is not decided again, so the new month can
    hold more than the limit."""
    e = world["e"]
    await _topup(e)
    company = await _company(world["a"], [e], limit=1, period="month")
    march = await _practice(
        client, world["a"], school_id=company, at=_next_year_at(3, 10)
    )
    april = await _practice(
        client, world["a"], school_id=company, at=_next_year_at(4, 10)
    )
    moved = await _book(client, e, march)
    assert await _payer(await _book(client, e, april)) == (company, 0)
    await _move(march, _next_year_at(4, 20))
    assert await _payer(moved) == (company, 0)
    assert await _used(company, e, april, "month") == 2
    other = await _practice(
        client, world["a"], school_id=company, at=_next_year_at(3, 20)
    )
    assert await _payer(await _book(client, e, other)) == (company, 0)


async def test_a_kind_changed_after_the_booking_moves_the_seat(
    client: AsyncClient,
    world: dict,
) -> None:
    """R3: the count reads the kind now. A consultation made an event
    frees its seat; an event made a consultation takes one."""
    await _kinds()
    e = world["e"]
    company = await _company(world["a"], [e], limit=1, period="month")
    at = _next_year_at(3, 10)
    p1 = await _practice(
        client,
        world["a"],
        school_id=company,
        at=at,
        kind=CONSULTATION_KIND,
    )
    await _book(client, e, p1)
    assert await _used(company, e, p1, "month") == 1
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice).where(Practice.id == p1).values(service_kind=EVENT_KIND)
        )
        await s.commit()
    assert await _used(company, e, p1, "month") == 0
    event = await _practice(
        client,
        world["a"],
        school_id=company,
        at=at + timedelta(days=1),
        kind=EVENT_KIND,
    )
    await _book(client, e, event)
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice)
            .where(Practice.id.in_([p1, event]))
            .values(service_kind=CONSULTATION_KIND)
        )
        await s.commit()
    assert await _used(company, e, p1, "month") == 2


async def test_a_limit_changed_mid_period_reaches_the_next_bookings(
    client: AsyncClient,
    world: dict,
) -> None:
    """6.7: lowered -- the next booking is the employee's, the ones made
    stay the company's; removed -- every next one is the company's."""
    e = world["e"]
    await _topup(e)
    company = await _company(world["a"], [e], limit=3, period="month")
    at = _next_year_at(3, 10)
    made = [
        await _book(
            client,
            e,
            await _practice(
                client, world["a"], school_id=company, at=at + timedelta(days=d)
            ),
        )
        for d in (0, 1)
    ]
    h = world["admin"]["h"]
    resp = await client.put(
        LIMIT.format(company),
        json={"session_limit": 1, "period": "month"},
        headers=h,
    )
    assert resp.status_code == 200, resp.text
    lowered = await _practice(
        client, world["a"], school_id=company, at=at + timedelta(days=2)
    )
    assert await _payer(await _book(client, e, lowered)) == (None, PRICE)
    for booking in made:
        assert await _payer(booking) == (company, 0)
    resp = await client.put(
        LIMIT.format(company),
        json={"session_limit": None, "period": None},
        headers=h,
    )
    assert resp.status_code == 200, resp.text
    removed = await _practice(
        client, world["a"], school_id=company, at=at + timedelta(days=3)
    )
    assert await _payer(await _book(client, e, removed)) == (company, 0)


# ---------------------------------------------------------------------------
# 5.5 -- the race of two bookings of one employee on the last seat
# ---------------------------------------------------------------------------


def _booking_call(person: dict, practice_id: UUID):
    async def call(session: AsyncSession) -> UUID:
        user = await session.get(User, person["id"])
        return (await create_booking(user, practice_id, session)).id

    return call


def _confirm_call(person: dict, entry_id: UUID):
    async def call(session: AsyncSession) -> UUID:
        user = await session.get(User, person["id"])
        _entry, booking = await confirm_waitlist(entry_id, user, session)
        return booking.id

    return call


async def _notified(person: dict, practice_id: UUID) -> UUID:
    """A held spot of `person` on the practice, notified now."""
    async with get_session_factory()() as s:
        entry = Waitlist(
            practice_id=practice_id,
            user_id=person["id"],
            position=1,
            status=WaitlistStatus.NOTIFIED.value,
            joined_at=datetime.now(UTC),
            notified_at=datetime.now(UTC),
            expires_at=datetime.now(UTC) + timedelta(minutes=30),
        )
        s.add(entry)
        await s.commit()
        return entry.id


@pytest.mark.parametrize(
    "holder_road, rival_road",
    [("book", "book"), ("book", "waitlist"), ("waitlist", "book")],
)
@pytest.mark.parametrize("first", ["p1", "p2"])
async def test_two_bookings_on_the_last_seat_one_is_the_companys(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
    holder_road: str,
    rival_road: str,
    first: str,
) -> None:
    """Limit 1, two bookings of one employee at once on two practices of
    the period, by either road, in both orders: the holder stops right
    after its decision; the rival waits on the buyer's row (P-07) and,
    released, counts the holder's seat. One is the company's, the other
    the employee's."""
    e = world["e"]
    await _topup(e)
    company = await _company(world["a"], [e], limit=1, period="month")
    at = _next_year_at(3, 10)
    practices = {
        "p1": await _practice(client, world["a"], school_id=company, at=at),
        "p2": await _practice(
            client,
            world["a"],
            school_id=company,
            at=at + timedelta(days=1),
        ),
    }
    order = ["p1", "p2"] if first == "p1" else ["p2", "p1"]

    async def call_for(road: str, key: str):
        if road == "book":
            return _booking_call(e, practices[key])
        return _confirm_call(e, await _notified(e, practices[key]))

    result = await race(
        monkeypatch,
        holder=await call_for(holder_road, order[0]),
        pause_in=(purchase_module, "decide_payer"),
        pause="after",
        rival=await call_for(rival_road, order[1]),
    )
    assert_no_deadlock(result)
    assert result.holder.committed and result.rival.committed, (
        result.holder.error,
        result.rival.error,
    )
    # The decisions first: without the buyer's lock both are the company's.
    assert sorted(
        [await _payer(result.holder.result), await _payer(result.rival.result)],
        key=str,
    ) == [(None, PRICE), (company, 0)]
    assert await _payer(result.holder.result) == (company, 0)
    assert result.rival_waited
    for practice_id in practices.values():
        assert await _ledgers_sum(practice_id) == 0


# ---------------------------------------------------------------------------
# 5.6 -- the limit for the app and for the admin
# ---------------------------------------------------------------------------


async def test_the_employee_sees_his_limit_in_each_company(
    client: AsyncClient,
    world: dict,
) -> None:
    e = world["e"]
    first = await _company(world["a"], [e], limit=2, period="half_year")
    second = await _company(world["c"], [e])
    at = _next_year_at(3, 10)
    await _book(client, e, await _practice(client, world["a"], school_id=first, at=at))
    resp = await client.get(MINE, headers=e["h"], params={"on": f"{at.year}-05-01"})
    assert resp.status_code == 200, resp.text
    items = {item["school_id"]: item for item in resp.json()["items"]}
    async with get_session_factory()() as s:
        name = (await s.get(School, first)).name
    assert items[str(first)] == {
        "school_id": str(first),
        "school_name": name,
        "session_limit": 2,
        "period": "half_year",
        "period_start": f"{at.year}-01-01",
        "period_end": f"{at.year}-06-30",
        "used": 1,
        "remaining": 1,
    }
    assert {
        key: items[str(second)][key]
        for key in ("session_limit", "period", "period_start", "used", "remaining")
    } == dict.fromkeys(
        ("session_limit", "period", "period_start", "used", "remaining"),
    )
    # Another half-year: nothing used.
    resp = await client.get(MINE, headers=e["h"], params={"on": f"{at.year}-07-01"})
    assert {i["school_id"]: i["used"] for i in resp.json()["items"]}[str(first)] == 0


async def test_who_is_no_employee_has_no_items(
    client: AsyncClient,
    world: dict,
) -> None:
    """Пустота: [] for an outsider; 401 without a session; 422 for a day
    that is no day."""
    resp = await client.get(MINE, headers=world["o"]["h"])
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"items": []}
    assert (await client.get(MINE)).status_code == 401
    assert (
        await client.get(MINE, headers=world["o"]["h"], params={"on": "2027-02-30"})
    ).status_code == 422


async def test_the_admin_sees_the_employees_use_of_the_limit(
    client: AsyncClient,
    world: dict,
) -> None:
    """Students now, and one who left holding a seat of the period
    (is_student false); without a limit the counts are null."""
    e, f = world["e"], world["f"]
    company = await _company(world["a"], [e, f], limit=2, period="month")
    at = _next_year_at(3, 10)
    await _book(
        client, e, await _practice(client, world["a"], school_id=company, at=at)
    )
    async with get_session_factory()() as s:
        await s.execute(delete(SchoolMember).where(SchoolMember.user_id == e["id"]))
        await s.commit()
    h = world["admin"]["h"]
    resp = await client.get(
        LIMIT.format(company),
        headers=h,
        params={"on": at.date().isoformat()},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert (body["session_limit"], body["period"]) == (2, "month")
    assert (body["period_start"], body["period_end"]) == (
        f"{at.year}-03-01",
        f"{at.year}-03-31",
    )
    rows = {
        row["user_id"]: (row["is_student"], row["used"], row["remaining"])
        for row in body["employees"]["items"]
    }
    assert rows == {str(e["id"]): (False, 1, 1), str(f["id"]): (True, 0, 2)}
    assert body["employees"]["total"] == 2
    resp = await client.get(
        LIMIT.format(company),
        headers=h,
        params={"on": at.date().isoformat(), "limit": 1, "offset": 1},
    )
    assert resp.status_code == 200, resp.text
    assert len(resp.json()["employees"]["items"]) == 1
    resp = await client.put(
        LIMIT.format(company),
        json={"session_limit": None, "period": None},
        headers=h,
    )
    assert resp.status_code == 200, resp.text
    resp = await client.get(LIMIT.format(company), headers=h)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert (body["period_start"], body["period_end"]) == (None, None)
    assert [(row["used"], row["remaining"]) for row in body["employees"]["items"]] == [
        (None, None)
    ]
    for params in ({"on": "nope"}, {"limit": 0}, {"offset": -1}):
        assert (
            await client.get(LIMIT.format(company), headers=h, params=params)
        ).status_code == 422


async def test_a_moment_of_the_period_is_counted_by_the_day_of_the_instance() -> None:
    """period_days, by hand: the three periods, their borders."""
    assert period_days("month", date(2027, 2, 14)) == (
        date(2027, 2, 1),
        date(2027, 2, 28),
    )
    assert period_days("month", date(2028, 2, 14)) == (
        date(2028, 2, 1),
        date(2028, 2, 29),
    )
    assert period_days("month", date(2027, 12, 31)) == (
        date(2027, 12, 1),
        date(2027, 12, 31),
    )
    assert period_days("half_year", date(2027, 6, 30)) == (
        date(2027, 1, 1),
        date(2027, 6, 30),
    )
    assert period_days("half_year", date(2027, 7, 1)) == (
        date(2027, 7, 1),
        date(2027, 12, 31),
    )
    assert period_days("year", date(2027, 3, 3)) == (
        date(2027, 1, 1),
        date(2027, 12, 31),
    )
