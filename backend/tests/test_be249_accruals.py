# =============================================================================
# VELO -- BE-249: accruals to masters -- sessions and company events at rates
# =============================================================================
# Band 79740-79779 (the line's plan, telegram_id_bands.py).
#
# One test per state of the BE-249 gate (the report maps them): the paid
# outcomes, B2B and B2C, at the master's rate of the session's day in the
# instance's zone; the five rate states; a company event as one line, its
# bookings out of the sessions; an open webinar as sessions; a company
# deleted after its event; a revoked master; the screens' totals and the
# card's tiles; the refusals; the number of queries.
#
# THE WORLD: outcomes are written as the system writes them, practices as
# rows; the month is July 2024 in Europe/Kyiv (UTC+3 then) -- a month no
# other file of the suite counts in. The catalog rows are named be249_* and
# removed around every test (an active kind left behind would make other
# files' practices require one, BE-318); so are the rates this file set,
# the instance's default included.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime
from itertools import count
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, event, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_engine, get_session_factory
from app.modules.admin.masters.service import revoke_master
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import SessionOutcome, SessionOutcomeRow
from app.modules.finance.accruals import master_accruals, month_days
from app.modules.finance.events import set_event_terms
from app.modules.finance.models import FinancePrice, PriceKind
from app.modules.finance.prices import set_price
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import MasterLedger
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.practices.service_kind_models import PracticeServiceKind
from app.modules.schools.models import School
from app.modules.schools.service import delete_school
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, login_user

BAND_MIN, BAND_MAX = 79740, 79779
# Participants, made as rows, take the band's top.
_ROWS_FROM = BAND_MIN + 20
_row_numbers = count()

ACCRUALS = "/api/v1/admin/finance/accruals"
MONTH = "2024-07"
JULY_1, JULY_31 = date(2024, 7, 1), date(2024, 7, 31)
JULY_5 = datetime(2024, 7, 5, 10, 0, tzinfo=UTC)
JULY_20 = datetime(2024, 7, 20, 10, 0, tzinfo=UTC)
JUNE_10 = datetime(2024, 6, 10, 10, 0, tzinfo=UTC)
# 21:30 UTC is 00:30 the next day in Kyiv (UTC+3 in summer).
JUNE_30_LATE = datetime(2024, 6, 30, 21, 30, tzinfo=UTC)  # 1 July in Kyiv
JULY_31_LATE = datetime(2024, 7, 31, 21, 30, tzinfo=UTC)  # 1 August in Kyiv

WEBINAR = "be249_webinar"
CONSULTATION = "be249_consultation"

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
        delete(PracticeServiceKind).where(PracticeServiceKind.value.like("be249_%"))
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
    client: AsyncClient, n: int, *, role: UserRole | None = None, name: str = "P",
    methods: list[str] | None = None,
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
                        "profile": {
                            "display_name": f"{name} Profile",
                            "bio": "m", "methods": methods or [],
                        },
                    },
                )
            )
        await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    """An admin, two masters (Iryna with methods, Bohdan), a person, and the
    catalog's webinar (billed per event) and consultation."""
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
            client, 1, role=UserRole.MASTER, name="Iryna", methods=["КПТ", "EMDR"],
        ),
        "m2": await _person(client, 2, role=UserRole.MASTER, name="Bohdan"),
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
    at: datetime = JULY_5,
    *,
    school: UUID | None = None,
    kind: str | None = CONSULTATION,
    status: PracticeStatus = PracticeStatus.COMPLETED,
) -> UUID:
    async with get_session_factory()() as s:
        practice = Practice(
            master_id=master["id"],
            practice_type="live",
            status=status.value,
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
    at: datetime = JULY_5,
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
    master: dict, outcomes: list[SessionOutcome], at: datetime = JULY_5, **kw,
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


async def _accruals(master: dict | None = None, start=JULY_1, end=JULY_31):
    async with get_session_factory()() as s:
        return await master_accruals(
            s, start, end, master_id=master["id"] if master else None,
        )


async def _one(master: dict, **kw):
    found = await _accruals(master, **kw)
    assert len(found) <= 1
    return found[0] if found else None


async def _list(client: AsyncClient, world: dict, month: str = MONTH) -> dict:
    resp = await client.get(
        ACCRUALS, params={"month": month}, headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def _item(body: dict, master: dict) -> dict | None:
    return next(
        (i for i in body["items"] if i["master_id"] == str(master["id"])), None,
    )


async def _card(client: AsyncClient, world: dict, master: dict, month=MONTH) -> dict:
    resp = await client.get(
        f"{ACCRUALS}/{master['id']}", params={"month": month},
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


# ---------------------------------------------------------------------------
# The sessions
# ---------------------------------------------------------------------------


async def test_the_paid_outcomes_b2b_and_b2c_at_the_days_rate(world: dict) -> None:
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    company = await _school(world["m2"], closed=True)
    await _sessions(m1, [A, A, L])
    await _sessions(m1, [N, A], school=company)

    accrual = await _one(m1)
    assert (accrual.attended, accrual.late_cancel, accrual.no_show) == (3, 1, 1)
    assert accrual.payable_sessions == 5
    assert sorted(s.segment for s in accrual.sessions) == ["b2b"] * 2 + ["b2c"] * 3
    assert (accrual.rate_state, accrual.rate_cents) == ("single", 50000)
    assert accrual.accrued_cents == 5 * 50000
    assert accrual.events == ()


async def test_an_outcome_not_billable_is_no_session(world: dict) -> None:
    """The twin of the paid ones: an early cancel, a cancelled practice,
    a block -- not_billable -- is paid nothing."""
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    practice = await _sessions(m1, [A])
    await _outcome(practice, m1["id"], SessionOutcome.NOT_BILLABLE)
    accrual = await _one(m1)
    assert accrual.payable_sessions == 1
    assert accrual.accrued_cents == 50000


async def test_the_month_and_the_rate_take_the_instances_day(world: dict) -> None:
    """30 June 21:30 UTC is 1 July in Kyiv: July's session, at July's rate.
    31 July 21:30 UTC is 1 August: not July's."""
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 6, 1), 40000)
    await _rate(world, m1, JULY_1, 50000)
    await _sessions(m1, [A], JUNE_30_LATE)
    await _sessions(m1, [A], JULY_31_LATE)

    july = await _one(m1)
    assert [s.day for s in july.sessions] == [JULY_1]
    assert (july.rate_state, july.accrued_cents) == ("single", 50000)
    august = await _one(m1, start=date(2024, 8, 1), end=date(2024, 8, 31))
    assert [s.day for s in august.sessions] == [date(2024, 8, 1)]


async def test_a_period_takes_both_its_days(world: dict) -> None:
    """BE-306 asks a period, not a month: its first and last day are in."""
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 100)
    await _sessions(m1, [A], datetime(2024, 7, 10, 0, 30, tzinfo=UTC))
    await _sessions(m1, [A], datetime(2024, 7, 12, 20, 0, tzinfo=UTC))
    await _sessions(m1, [A], datetime(2024, 7, 12, 21, 30, tzinfo=UTC))  # 13th
    accrual = await _one(m1, start=date(2024, 7, 10), end=date(2024, 7, 12))
    assert [s.day for s in accrual.sessions] == [date(2024, 7, 10), date(2024, 7, 12)]


async def test_an_own_rate_from_the_tenth_makes_the_month_mixed(world: dict) -> None:
    m1 = world["m1"]
    await _rate(world, None, date(2024, 1, 1), 30000)
    await _rate(world, m1, date(2024, 7, 10), 50000)
    await _sessions(m1, [A], JULY_5)
    await _sessions(m1, [A, N], JULY_20)

    accrual = await _one(m1)
    assert [s.rate_cents for s in accrual.sessions] == [30000, 50000, 50000]
    assert (accrual.rate_state, accrual.rate_cents) == ("mixed", None)
    assert accrual.accrued_cents == 130000


async def test_an_own_rate_of_zero_is_a_rate(world: dict) -> None:
    """The default does not stand in for an own 0: a volunteer is paid 0."""
    m1 = world["m1"]
    await _rate(world, None, date(2024, 1, 1), 30000)
    await _rate(world, m1, date(2024, 1, 1), 0)
    await _sessions(m1, [A, A])
    accrual = await _one(m1)
    assert (accrual.rate_state, accrual.rate_cents, accrual.accrued_cents) == (
        "single", 0, 0,
    )


async def test_a_session_without_a_rate_leaves_the_sum_unknown(world: dict) -> None:
    """No own rate, no default that day: missing, the sessions counted."""
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 7, 10), 50000)
    await _sessions(m1, [A], JULY_5)
    await _sessions(m1, [A], JULY_20)
    accrual = await _one(m1)
    assert [s.rate_cents for s in accrual.sessions] == [None, 50000]
    assert accrual.payable_sessions == 2
    assert (accrual.rate_state, accrual.rate_cents, accrual.accrued_cents) == (
        "missing", None, None,
    )


async def test_a_rate_set_for_days_past_reaches_the_next_read(world: dict) -> None:
    m1 = world["m1"]
    await _sessions(m1, [A])
    assert (await _one(m1)).rate_state == "missing"
    await _rate(world, m1, date(2024, 1, 1), 45000)
    assert (await _one(m1)).accrued_cents == 45000


async def test_an_outcome_corrected_is_read_as_it_is_now(world: dict) -> None:
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    practice = await _practice(m1)
    first = await _outcome(practice, m1["id"], A)
    second = await _outcome(practice, m1["id"], A)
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
    accrual = await _one(m1)
    assert (accrual.attended, accrual.no_show, accrual.accrued_cents) == (0, 1, 50000)


async def test_a_company_event_is_one_line_and_its_bookings_no_session(
    world: dict,
) -> None:
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    company = await _school(world["m2"], closed=True)
    event = await _sessions(m1, [A, A, N, L], kind=WEBINAR, school=company)
    await _event_rate(world, event, 200000)

    accrual = await _one(m1)
    assert accrual.sessions == ()
    assert [(e.practice_id, e.day, e.rate_cents) for e in accrual.events] == [
        (event, date(2024, 7, 5), 200000)
    ]
    assert (accrual.rate_state, accrual.rate_cents, accrual.accrued_cents) == (
        "events", None, 200000,
    )


async def test_an_open_webinar_is_sessions_at_the_usual_rate(world: dict) -> None:
    """A webinar outside a company is an ordinary practice (owner, BE-249
    gate): every paid booking a session at the master's rate, no event --
    in an open school or in none."""
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    school = await _school(world["m2"], closed=False)
    await _sessions(m1, [A, L], kind=WEBINAR)
    await _sessions(m1, [N], kind=WEBINAR, school=None)
    await _sessions(m1, [A], kind=WEBINAR, at=JULY_20, school=None)
    practice = await _practice(m1, kind=WEBINAR, school=school)
    await _outcome(practice, m1["id"], A)

    accrual = await _one(m1)
    assert accrual.events == ()
    assert accrual.payable_sessions == 5
    assert (accrual.rate_state, accrual.accrued_cents) == ("single", 5 * 50000)


async def test_a_practice_without_a_kind_in_a_company_is_sessions(world: dict) -> None:
    """The clause of an event is NULL for a practice without a kind; its
    outcomes stay sessions."""
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    company = await _school(world["m2"], closed=True)
    await _sessions(m1, [A, A], kind=None, school=company)
    accrual = await _one(m1)
    assert (accrual.payable_sessions, accrual.events) == (2, ())


async def test_sessions_and_events_add_up(world: dict) -> None:
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    company = await _school(world["m2"], closed=True)
    await _sessions(m1, [A, N])
    event = await _practice(m1, JULY_20, kind=WEBINAR, school=company)
    await _event_rate(world, event, 150000)
    accrual = await _one(m1)
    assert (accrual.rate_state, accrual.rate_cents) == ("single", 50000)
    assert accrual.accrued_cents == 2 * 50000 + 150000


async def test_an_event_without_a_booking_is_paid(world: dict) -> None:
    """Guests by a link leave no booking: the event is held all the same."""
    m1 = world["m1"]
    company = await _school(world["m2"], closed=True)
    event = await _practice(m1, kind=WEBINAR, school=company)
    await _event_rate(world, event, 90000)
    assert (await _one(m1)).accrued_cents == 90000


@pytest.mark.parametrize(
    ("rate", "state", "accrued"),
    [(None, "missing", None), (0, "events", 0)],
    ids=["not-agreed", "zero"],
)
async def test_an_events_rate_not_agreed_and_zero(
    world: dict, rate: int | None, state: str, accrued: int | None,
) -> None:
    m1 = world["m1"]
    company = await _school(world["m2"], closed=True)
    event = await _practice(m1, kind=WEBINAR, school=company)
    if rate is not None:
        await _event_rate(world, event, rate)
    accrual = await _one(m1)
    assert [e.rate_cents for e in accrual.events] == [rate]
    assert (accrual.rate_state, accrual.accrued_cents) == (state, accrued)


@pytest.mark.parametrize(
    "status",
    [PracticeStatus.SCHEDULED, PracticeStatus.CANCELLED],
    ids=["not-yet-held", "cancelled"],
)
async def test_an_event_not_held_is_paid_nothing(
    world: dict, status: PracticeStatus,
) -> None:
    m1 = world["m1"]
    company = await _school(world["m2"], closed=True)
    event = await _practice(m1, kind=WEBINAR, school=company, status=status)
    await _event_rate(world, event, 90000)
    assert await _one(m1) is None


async def test_an_event_by_the_month_boundary_counts_by_the_instances_day(
    world: dict,
) -> None:
    m1 = world["m1"]
    company = await _school(world["m2"], closed=True)
    july = await _practice(m1, JUNE_30_LATE, kind=WEBINAR, school=company)
    august = await _practice(m1, JULY_31_LATE, kind=WEBINAR, school=company)
    await _event_rate(world, july, 10)
    await _event_rate(world, august, 20)
    assert [e.practice_id for e in (await _one(m1)).events] == [july]


async def test_a_company_deleted_after_its_event_leaves_ordinary_sessions(
    world: dict,
) -> None:
    """Deleting the school clears practices.school_id (practices/models.py):
    the practice is an ordinary open one, company_event_clause() knows it no
    more -- no event's line, its bookings sessions at the usual rate. The
    signs are read when counted (BE-249 gate, 4.17), as the company's
    invoice drops such an event (BE-323)."""
    m1, m2 = world["m1"], world["m2"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    company = await _school(m2, closed=True)
    event = await _sessions(m1, [A, N], kind=WEBINAR, school=company)
    await _event_rate(world, event, 200000)
    assert (await _one(m1)).accrued_cents == 200000

    async with get_session_factory()() as s:
        await delete_school(m2["id"], company, s)
        await s.commit()

    accrual = await _one(m1)
    assert accrual.events == ()
    assert [s.practice_id for s in accrual.sessions] == [event, event]
    assert (accrual.rate_state, accrual.accrued_cents) == ("single", 2 * 50000)


# ---------------------------------------------------------------------------
# What an accrual is not
# ---------------------------------------------------------------------------


async def test_the_wallet_is_no_accrual(world: dict) -> None:
    """A curator's school share (BE-302) and a master's sales live in the
    wallet; with no outcome, there is no accrual."""
    m2 = world["m2"]
    async with get_session_factory()() as s:
        s.add(
            MasterLedger(
                user_id=m2["id"], amount_cents=1000, is_frozen=False,
                reason="school_share:practice=x", title="Доля школы",
            )
        )
        await s.commit()
    assert await _one(m2) is None


async def test_one_master_asked_is_that_master_alone(world: dict) -> None:
    m1, m2 = world["m1"], world["m2"]
    await _sessions(m1, [A])
    await _sessions(m2, [A, A])
    assert [a.master_id for a in await _accruals(m2)] == [m2["id"]]
    assert {a.master_id for a in await _accruals()} >= {m1["id"], m2["id"]}


# ---------------------------------------------------------------------------
# GET /admin/finance/accruals
# ---------------------------------------------------------------------------


async def test_the_list_of_a_month(client: AsyncClient, world: dict) -> None:
    """The whole row of a master, its event's line included.

    Before BE-342 the row was compared whole without event_lines: right
    then, the row had no such field. BE-342 added the required
    event_lines, so the row is compared whole with it -- the line of the
    one event, its title and company as stored now."""
    m1, m2 = world["m1"], world["m2"]
    await _rate(world, None, date(2024, 1, 1), 30000)
    await _rate(world, m1, date(2024, 7, 10), 50000)
    company = await _school(m2, closed=True)
    await _sessions(m1, [A, L], JULY_5)
    await _sessions(m1, [N], JULY_20)
    event = await _practice(m1, JULY_20, kind=WEBINAR, school=company)
    await _event_rate(world, event, 100000)
    await _sessions(m2, [A, A, A])

    async with get_session_factory()() as s:
        title = (await s.get(Practice, event)).title
        company_name = (await s.get(School, company)).name

    body = await _list(client, world)
    assert (body["month"], body["currency"]) == (MONTH, settings.currency)
    assert [i["name"] for i in body["items"]] == [
        "Bohdan Profile", "Iryna Profile",
    ]
    row = _item(body, m1)
    lines = row.pop("event_lines")
    assert [datetime.fromisoformat(line.pop("scheduled_at")) for line in lines] == [
        JULY_20
    ]
    assert lines == [
        {
            "practice_id": str(event),
            "practice_title": title,
            "session_date": "2024-07-20",
            "service_kind": WEBINAR,
            "company_id": str(company),
            "company_name": company_name,
            "rate_cents": 100000,
        }
    ]
    assert row == {
        "master_id": str(m1["id"]),
        "name": "Iryna Profile",
        "methods": ["КПТ", "EMDR"],
        "attended": 1,
        "late_cancel_and_no_show": 2,
        "payable_sessions": 3,
        "events": 1,
        "rate_state": "mixed",
        "rate_cents": None,
        "accrued_cents": 30000 * 2 + 50000 + 100000,
    }
    assert _item(body, m2)["methods"] == []
    assert body["totals"] == {
        "masters": 2,
        "attended": 4,
        "late_cancel_and_no_show": 2,
        "payable_sessions": 6,
        "events": 1,
        "accrued_cents": 210000 + 90000,
        "masters_without_rate": 0,
        # (30000 * 5 + 50000) // 6
        "average_rate_cents": 200000 // 6,
    }


async def test_a_master_without_a_rate_is_out_of_the_sum_and_counted(
    client: AsyncClient, world: dict,
) -> None:
    m1, m2 = world["m1"], world["m2"]
    await _rate(world, m2, date(2024, 1, 1), 40000)
    await _sessions(m1, [A, A])
    await _sessions(m2, [A])
    body = await _list(client, world)
    assert (_item(body, m1)["rate_state"], _item(body, m1)["accrued_cents"]) == (
        "missing", None,
    )
    assert body["totals"]["payable_sessions"] == 3
    assert body["totals"]["accrued_cents"] == 40000
    assert body["totals"]["masters_without_rate"] == 1
    assert body["totals"]["average_rate_cents"] == 40000


async def test_a_month_without_accruals_is_zeros(
    client: AsyncClient, world: dict,
) -> None:
    body = await _list(client, world, "2024-02")
    assert body["items"] == []
    assert body["totals"] == {
        "masters": 0,
        "attended": 0,
        "late_cancel_and_no_show": 0,
        "payable_sessions": 0,
        "events": 0,
        "accrued_cents": 0,
        "masters_without_rate": 0,
        "average_rate_cents": None,
    }


async def test_the_same_month_twice_is_the_same_answer(
    client: AsyncClient, world: dict,
) -> None:
    await _rate(world, None, date(2024, 1, 1), 30000)
    await _sessions(world["m1"], [A, N])
    assert await _list(client, world) == await _list(client, world)


@pytest.mark.parametrize(
    "month", ["2024-13", "2024-7", "1999-01", "2024-07-01", "july", ""],
)
async def test_a_month_out_of_form_is_422(
    client: AsyncClient, world: dict, month: str,
) -> None:
    resp = await client.get(
        ACCRUALS, params={"month": month}, headers=world["admin"]["h"],
    )
    assert resp.status_code == 422


async def test_a_month_not_sent_is_422(client: AsyncClient, world: dict) -> None:
    resp = await client.get(ACCRUALS, headers=world["admin"]["h"])
    assert resp.status_code == 422


async def test_a_revoked_master_is_paid_his_sessions(
    client: AsyncClient, world: dict,
) -> None:
    """Revoking keeps the profile and every row (revoke_master): the
    sessions he held are accrued as anyone's, on the list and his card."""
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    await _sessions(m1, [A, L])
    async with get_session_factory()() as s:
        await revoke_master(m1["id"], await s.get(User, world["admin"]["id"]), s)
        await s.commit()
    row = _item(await _list(client, world), m1)
    assert (row["name"], row["payable_sessions"], row["accrued_cents"]) == (
        "Iryna Profile", 2, 100000,
    )
    assert (await _card(client, world, m1))["accrued_cents"] == 100000


async def test_the_accruals_ask_a_login(client: AsyncClient, world: dict) -> None:
    for path in (ACCRUALS, f"{ACCRUALS}/{world['m1']['id']}"):
        resp = await client.get(path, params={"month": MONTH})
        assert resp.status_code == 401


@pytest.mark.parametrize("who", ["m1", "u"])
async def test_the_accruals_are_the_admins(
    client: AsyncClient, world: dict, who: str,
) -> None:
    resp = await client.get(ACCRUALS, params={"month": MONTH}, headers=world[who]["h"])
    assert resp.status_code == 403
    resp = await client.get(
        f"{ACCRUALS}/{world['m1']['id']}", params={"month": MONTH},
        headers=world[who]["h"],
    )
    assert resp.status_code == 403


# ---------------------------------------------------------------------------
# GET /admin/finance/accruals/{master_id}
# ---------------------------------------------------------------------------


async def test_the_card_of_a_month_against_the_month_before(
    client: AsyncClient, world: dict,
) -> None:
    """The whole answer of the card. BE-306 added attended and
    late_cancel_and_no_show to the tiles (the parts of the paid sessions,
    the list row's formulas): the answer is BE-249's with those two more,
    so the expectation names them instead of dropping the equality."""
    m1 = world["m1"]
    await _rate(world, m1, date(2024, 1, 1), 50000)
    company = await _school(world["m2"], closed=True)
    await _sessions(m1, [A, A], JUNE_10)
    await _sessions(m1, [A, L, N, A, A])
    event = await _practice(m1, JULY_20, kind=WEBINAR, school=company)
    await _event_rate(world, event, 70000)

    assert await _card(client, world, m1) == {
        "master_id": str(m1["id"]),
        "month": MONTH,
        "currency": settings.currency,
        "sessions": 5,
        "sessions_change": 3,
        "attended": 3,
        "late_cancel_and_no_show": 2,
        "events": 1,
        "rate_state": "single",
        "rate_cents": 50000,
        "accrued_cents": 5 * 50000 + 70000,
    }
    june = await _card(client, world, m1, "2024-06")
    assert (june["sessions"], june["sessions_change"]) == (2, 2)


async def test_the_card_of_a_known_master_without_a_session_is_empty(
    client: AsyncClient, world: dict,
) -> None:
    await _sessions(world["m1"], [A, A], JUNE_10)
    card = await _card(client, world, world["m1"])
    assert (card["sessions"], card["sessions_change"], card["events"]) == (0, -2, 0)
    assert (card["rate_state"], card["rate_cents"], card["accrued_cents"]) == (
        "empty", None, 0,
    )


async def test_the_card_of_the_first_month_of_the_range_reads_the_one_before(
    client: AsyncClient, world: dict,
) -> None:
    """2000-01 asks December 1999 for the change: there is nothing."""
    card = await _card(client, world, world["m2"], "2000-01")
    assert (card["sessions"], card["sessions_change"]) == (0, 0)


async def test_an_unknown_master_is_404(client: AsyncClient, world: dict) -> None:
    """Known is a master profile: a random id, and a person who is no
    master, are 404."""
    for unknown in (uuid4(), world["u"]["id"]):
        resp = await client.get(
            f"{ACCRUALS}/{unknown}", params={"month": MONTH},
            headers=world["admin"]["h"],
        )
        assert resp.status_code == 404
        assert resp.json()["error"] == "master_not_found"


async def test_a_card_with_a_bad_month_or_id_is_422(
    client: AsyncClient, world: dict,
) -> None:
    resp = await client.get(
        f"{ACCRUALS}/{world['m1']['id']}", params={"month": "2024-00"},
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 422
    resp = await client.get(
        f"{ACCRUALS}/not-a-uuid", params={"month": MONTH},
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 422


def test_month_days() -> None:
    assert month_days("2024-02") == (date(2024, 2, 1), date(2024, 2, 29))
    assert month_days("2025-02") == (date(2025, 2, 1), date(2025, 2, 28))
    assert month_days("2024-12") == (date(2024, 12, 1), date(2024, 12, 31))


async def test_five_queries_however_many_sessions(world: dict) -> None:
    """Outcomes, events, the masters' own rates, the default rate, the
    events' terms: five statements for two masters, nine sessions, three
    events -- none per session (finance/accruals.py header)."""
    m1, m2 = world["m1"], world["m2"]
    await _rate(world, None, date(2024, 1, 1), 30000)
    await _rate(world, m1, date(2024, 7, 10), 50000)
    company = await _school(m2, closed=True)
    await _sessions(m1, [A, L, N, A], JULY_5)
    await _sessions(m1, [A, A], JULY_20)
    await _sessions(m2, [A, N, A])
    for at in (JULY_5, JULY_20):
        await _practice(m1, at, kind=WEBINAR, school=company)
    await _practice(m2, JULY_20, kind=WEBINAR, school=company)

    statements: list[str] = []

    def seen(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    engine = get_engine().sync_engine
    event.listen(engine, "before_cursor_execute", seen)
    try:
        accruals = await _accruals()
    finally:
        event.remove(engine, "before_cursor_execute", seen)

    mine = {a.master_id: a for a in accruals}
    assert mine[m1["id"]].payable_sessions == 6
    assert len(mine[m1["id"]].events) == 2
    assert mine[m2["id"]].payable_sessions == 3
    selects = [st for st in statements if st.lstrip().upper().startswith("SELECT")]
    assert len(selects) == 5, selects
