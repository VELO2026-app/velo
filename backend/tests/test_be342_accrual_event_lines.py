# =============================================================================
# VELO -- BE-342: accruals to masters -- a company event as a line of its row
# =============================================================================
# telegram_id band: 80660-80699 (the plan's band for BE-342).
#
# One test per state of the BE-342 gate (S1-S15; the report maps them): the
# line of each company event a master held, in the row of
# GET /admin/finance/accruals -- one per event counted, by its moment then
# practice, its title, kind and company read now, the master's rate agreed
# for it. Beside them: the row's sum against its lines (item 3), the line
# against the company invoice's line of the same event (item 4), and the
# master's card, which has no lines.
#
# Every list read checks len(event_lines) == events of every row (_list).
#
# THE WORLD: outcomes are written as the system writes them, practices as
# rows; the month is August 2022 in Europe/Kyiv (UTC+3 then) -- a month no
# other file of the suite counts in. The catalog rows are named be342_* and
# removed around every test (an active kind left behind would make other
# files' practices require one, BE-318); so are the rates this file set.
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
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import SessionOutcome, SessionOutcomeRow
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

BAND_MIN, BAND_MAX = 80660, 80699
# Participants, made as rows, take the band's top.
_ROWS_FROM = BAND_MIN + 20
_row_numbers = count()

ACCRUALS = "/api/v1/admin/finance/accruals"
INVOICES = "/api/v1/admin/finance/invoices"

MONTH = "2022-08"
AUG_5 = datetime(2022, 8, 5, 10, 0, tzinfo=UTC)
AUG_20 = datetime(2022, 8, 20, 10, 0, tzinfo=UTC)
# 21:30 UTC is 00:30 the next day in Kyiv (UTC+3 in summer).
JUL_31_LATE = datetime(2022, 7, 31, 21, 30, tzinfo=UTC)  # 1 August in Kyiv
AUG_31_LATE = datetime(2022, 8, 31, 21, 30, tzinfo=UTC)  # 1 September in Kyiv
AUG_20_LATE = datetime(2022, 8, 20, 21, 30, tzinfo=UTC)  # 21 August in Kyiv

WEBINAR = "be342_webinar"
TRAINING = "be342_training"
CONSULTATION = "be342_consultation"

A, L = SessionOutcome.ATTENDED, SessionOutcome.LATE_CANCEL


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
        delete(PracticeServiceKind).where(PracticeServiceKind.value.like("be342_%"))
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
                            "display_name": "Test Master",
                            "bio": "m", "methods": [],
                        },
                    },
                )
            )
        await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    """An admin, two masters (Iryna, Bohdan), and the catalog's webinar and
    training (billed per event) and consultation."""
    async with get_session_factory()() as s:
        s.add_all(
            [
                PracticeServiceKind(
                    value=WEBINAR, label="Вебінар", billed_per_event=True,
                ),
                PracticeServiceKind(
                    value=TRAINING, label="Тренінг", billed_per_event=True,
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
        "m1": await _person(client, 1, role=UserRole.MASTER, name="Iryna"),
        "m2": await _person(client, 2, role=UserRole.MASTER, name="Bohdan"),
    }


async def _row_user(name: str = "E") -> UUID:
    """A person made as a row of the band -- no login needed."""
    async with get_session_factory()() as s:
        user = User(telegram_id=_ROWS_FROM + next(_row_numbers) % 20, first_name=name)
        s.add(user)
        await s.commit()
        return user.id


async def _school(curator: dict, *, closed: bool = True) -> UUID:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=curator["id"], name=f"S{uuid4().hex[:8]}", is_closed=closed,
        )
        s.add(school)
        await s.commit()
        return school.id


async def _practice(
    master: dict,
    at: datetime = AUG_5,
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


async def _event(
    master: dict, company: UUID, at: datetime = AUG_20, *, kind: str = WEBINAR,
) -> UUID:
    """A company event held: a completed practice of a per-event kind in a
    closed school."""
    return await _practice(master, at, school=company, kind=kind)


async def _sessions(master: dict, outcomes: list[SessionOutcome]) -> UUID:
    """A B2C practice of the master with a booking and its outcome each."""
    practice = await _practice(master)
    for outcome in outcomes:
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
                    master_id=master["id"],
                    school_id=None,
                    segment="b2c",
                    direction=None,
                    service_kind=None,
                    session_at=AUG_5,
                    outcome=SessionOutcome(outcome).value,
                    decided_by="system",
                )
            )
            await s.commit()
    return practice


async def _rate(world: dict, master: dict, amount: int) -> None:
    async with get_session_factory()() as s:
        await set_price(
            s,
            admin=await s.get(User, world["admin"]["id"]),
            kind=PriceKind.MASTER_RATE,
            target_id=master["id"],
            effective_from=date(2022, 1, 1),
            amount_cents=amount,
        )
        await s.commit()


async def _terms(world: dict, practice: UUID, **changes: int | None) -> None:
    async with get_session_factory()() as s:
        await set_event_terms(
            s,
            admin=await s.get(User, world["admin"]["id"]),
            practice_id=practice,
            changes=changes,
        )
        await s.commit()


async def _set(model, row_id: UUID, **values) -> None:
    async with get_session_factory()() as s:
        await s.execute(update(model).where(model.id == row_id).values(**values))
        await s.commit()


async def _names(practice: UUID, company: UUID) -> tuple[str, str]:
    """(the practice's title, the company's name) as stored now."""
    async with get_session_factory()() as s:
        return (
            (await s.get(Practice, practice)).title,
            (await s.get(School, company)).name,
        )


async def _list(client: AsyncClient, world: dict, month: str = MONTH) -> dict:
    """The month's accruals -- and, of every row, as many lines as events."""
    resp = await client.get(
        ACCRUALS, params={"month": month}, headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    for item in body["items"]:
        assert len(item["event_lines"]) == item["events"], item
    return body


def _item(body: dict, master: dict) -> dict:
    return next(i for i in body["items"] if i["master_id"] == str(master["id"]))


def _ids(row: dict) -> list[str]:
    return [line["practice_id"] for line in row["event_lines"]]


def _line(
    practice: UUID,
    title: str,
    at: datetime,
    day: str,
    kind: str,
    company: UUID,
    company_name: str,
    rate: int | None,
) -> dict:
    """A line as the API serializes it, its moment read back as a datetime."""
    return {
        "practice_id": str(practice),
        "practice_title": title,
        "scheduled_at": at,
        "session_date": day,
        "service_kind": kind,
        "company_id": str(company),
        "company_name": company_name,
        "rate_cents": rate,
    }


def _parsed(row: dict) -> list[dict]:
    """The row's lines with scheduled_at as a datetime: the serialized form
    of a UTC moment is the serializer's, not this card's."""
    return [
        {**line, "scheduled_at": datetime.fromisoformat(line["scheduled_at"])}
        for line in row["event_lines"]
    ]


# ---------------------------------------------------------------------------
# S1-S5: none, sessions only, one event -- its rate, none, zero
# ---------------------------------------------------------------------------


async def test_s1_a_month_without_accruals_has_no_row(
    client: AsyncClient, world: dict,
) -> None:
    body = await _list(client, world)
    assert body["items"] == []
    assert body["totals"]["events"] == 0


async def test_s2_sessions_only_have_no_lines(client: AsyncClient, world: dict) -> None:
    m1 = world["m1"]
    await _rate(world, m1, 50000)
    await _sessions(m1, [A, L])

    row = _item(await _list(client, world), m1)
    assert (row["payable_sessions"], row["events"], row["event_lines"]) == (2, 0, [])


async def test_s3_one_event_at_its_rate_is_one_line(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    company = await _school(world["m2"])
    event = await _event(m1, company)
    await _terms(world, event, rate_cents=120000, price_cents=900000)
    title, name = await _names(event, company)

    row = _item(await _list(client, world), m1)
    assert _parsed(row) == [
        _line(event, title, AUG_20, "2022-08-20", WEBINAR, company, name, 120000)
    ]
    # The master's rate, not the company's price.
    assert (row["rate_state"], row["rate_cents"], row["accrued_cents"]) == (
        "events", None, 120000,
    )


@pytest.mark.parametrize(
    "terms",
    [{}, {"price_cents": 900000}],
    ids=["no_terms", "a_price_and_no_rate"],
)
async def test_s4_an_event_without_a_rate_has_a_null_line(
    client: AsyncClient, world: dict, terms: dict,
) -> None:
    m1 = world["m1"]
    event = await _event(m1, await _school(world["m2"]))
    if terms:
        await _terms(world, event, **terms)

    row = _item(await _list(client, world), m1)
    assert [line["rate_cents"] for line in row["event_lines"]] == [None]
    assert (row["rate_state"], row["accrued_cents"]) == ("missing", None)


async def test_s5_a_rate_of_zero_is_a_rate(client: AsyncClient, world: dict) -> None:
    m1 = world["m1"]
    event = await _event(m1, await _school(world["m2"]))
    await _terms(world, event, rate_cents=0)

    row = _item(await _list(client, world), m1)
    assert [line["rate_cents"] for line in row["event_lines"]] == [0]
    assert (row["rate_state"], row["accrued_cents"]) == ("events", 0)


# ---------------------------------------------------------------------------
# S6-S7: the order -- by the moment, then practice, the invoice's
# ---------------------------------------------------------------------------


async def test_s6_events_of_one_day_go_by_their_moment_not_their_id(
    client: AsyncClient, world: dict,
) -> None:
    """The later practice_id is held first: the lines go by time."""
    m1 = world["m1"]
    company = await _school(world["m2"])
    low, high = sorted([await _event(m1, company), await _event(m1, company)], key=str)
    await _set(Practice, high, scheduled_at=datetime(2022, 8, 20, 6, 0, tzinfo=UTC))
    await _set(Practice, low, scheduled_at=datetime(2022, 8, 20, 15, 0, tzinfo=UTC))

    row = _item(await _list(client, world), m1)
    assert _ids(row) == [str(high), str(low)]
    assert {line["session_date"] for line in row["event_lines"]} == {"2022-08-20"}


async def test_s6_events_of_one_moment_go_by_practice(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    company = await _school(world["m2"])
    both = [await _event(m1, company), await _event(m1, company)]

    row = _item(await _list(client, world), m1)
    assert _ids(row) == sorted(str(p) for p in both)


async def test_s7_events_of_different_days_go_by_day(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    company = await _school(world["m2"])
    later = await _event(m1, company, AUG_20)
    earlier = await _event(m1, company, AUG_5)

    row = _item(await _list(client, world), m1)
    assert _ids(row) == [str(earlier), str(later)]
    assert [line["session_date"] for line in row["event_lines"]] == [
        "2022-08-05", "2022-08-20",
    ]


# ---------------------------------------------------------------------------
# S8: sessions and events -- the row's sum is its sessions' and its lines'
# ---------------------------------------------------------------------------


async def test_s8_sessions_and_events_add_up_to_the_sum(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    await _rate(world, m1, 50000)
    await _sessions(m1, [A, A, L])
    company = await _school(world["m2"])
    for at, rate in ((AUG_5, 100000), (AUG_20, 70000)):
        await _terms(world, await _event(m1, company, at), rate_cents=rate)

    row = _item(await _list(client, world), m1)
    assert (row["payable_sessions"], row["events"]) == (3, 2)
    assert [line["rate_cents"] for line in row["event_lines"]] == [100000, 70000]
    assert row["rate_state"] == "single"
    assert row["accrued_cents"] == 3 * row["rate_cents"] + sum(
        line["rate_cents"] for line in row["event_lines"]
    )
    assert row["accrued_cents"] == 3 * 50000 + 170000


# ---------------------------------------------------------------------------
# S9-S11: what is no event -- no line, no count
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "status",
    [
        PracticeStatus.DRAFT,
        PracticeStatus.SCHEDULED,
        PracticeStatus.LIVE,
        PracticeStatus.CANCELLED,
        PracticeStatus.DELETED,
    ],
)
async def test_s9_an_event_not_held_has_no_line(
    client: AsyncClient, world: dict, status: PracticeStatus,
) -> None:
    m1 = world["m1"]
    company = await _school(world["m2"])
    held = await _event(m1, company, AUG_5)
    await _practice(m1, AUG_20, school=company, kind=WEBINAR, status=status)

    row = _item(await _list(client, world), m1)
    assert (row["events"], _ids(row)) == (1, [str(held)])


async def _open_school(event: UUID, company: UUID, m2: dict) -> None:
    await _set(School, company, is_closed=False)


async def _delete_school(event: UUID, company: UUID, m2: dict) -> None:
    async with get_session_factory()() as s:
        await delete_school(m2["id"], company, s)
        await s.commit()


async def _plain_kind(event: UUID, company: UUID, m2: dict) -> None:
    await _set(Practice, event, service_kind=CONSULTATION)


async def _kind_not_per_event(event: UUID, company: UUID, m2: dict) -> None:
    async with get_session_factory()() as s:
        await s.execute(
            update(PracticeServiceKind)
            .where(PracticeServiceKind.value == WEBINAR)
            .values(billed_per_event=False)
        )
        await s.commit()


@pytest.mark.parametrize(
    "change",
    [_open_school, _delete_school, _plain_kind, _kind_not_per_event],
    ids=["school_opened", "school_deleted", "kind_changed", "kind_not_per_event"],
)
async def test_s10_a_practice_that_stopped_being_an_event_has_no_line(
    client: AsyncClient, world: dict, change,
) -> None:
    m1, m2 = world["m1"], world["m2"]
    company = await _school(m2)
    other = await _school(m2)
    kept = await _event(m1, other, AUG_5, kind=TRAINING)
    event = await _event(m1, company)
    await _terms(world, event, rate_cents=100000)
    assert _item(await _list(client, world), m1)["events"] == 2

    await change(event, company, m2)

    row = _item(await _list(client, world), m1)
    assert (row["events"], _ids(row)) == (1, [str(kept)])


async def test_s11_a_practice_without_a_kind_in_a_company_has_no_line(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    company = await _school(world["m2"])
    kept = await _event(m1, company, AUG_5)
    await _practice(m1, AUG_20, school=company, kind=None)

    row = _item(await _list(client, world), m1)
    assert (row["events"], _ids(row)) == (1, [str(kept)])


# ---------------------------------------------------------------------------
# S12-S15: read now, the month's edges, two companies, two masters
# ---------------------------------------------------------------------------


async def test_s12_the_title_kind_and_company_are_read_now(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    company = await _school(world["m2"])
    event = await _event(m1, company)
    await _list(client, world)

    await _set(Practice, event, title="Renamed", service_kind=TRAINING)
    await _set(School, company, name="Renamed company")

    [line] = _item(await _list(client, world), m1)["event_lines"]
    assert (line["practice_title"], line["service_kind"], line["company_name"]) == (
        "Renamed", TRAINING, "Renamed company",
    )


async def test_s13_the_months_edges_are_the_instances_days(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    company = await _school(world["m2"])
    first = await _event(m1, company, JUL_31_LATE)
    next_month = await _event(m1, company, AUG_31_LATE)

    august = _item(await _list(client, world), m1)
    assert (_ids(august), august["event_lines"][0]["session_date"]) == (
        [str(first)], "2022-08-01",
    )
    september = _item(await _list(client, world, "2022-09"), m1)
    assert (_ids(september), september["event_lines"][0]["session_date"]) == (
        [str(next_month)], "2022-09-01",
    )


async def test_s14_events_of_two_companies_each_name_its_own(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    north, south = await _school(world["m2"]), await _school(world["m2"])
    in_north = await _event(m1, north, AUG_5)
    in_south = await _event(m1, south, AUG_20)
    _, north_name = await _names(in_north, north)
    _, south_name = await _names(in_south, south)

    row = _item(await _list(client, world), m1)
    assert [
        (line["company_id"], line["company_name"]) for line in row["event_lines"]
    ] == [(str(north), north_name), (str(south), south_name)]


async def test_s15_two_masters_each_have_their_own_lines(
    client: AsyncClient, world: dict,
) -> None:
    m1, m2 = world["m1"], world["m2"]
    company = await _school(m2)
    of_m1 = await _event(m1, company)
    of_m2 = [await _event(m2, company), await _event(m2, company)]

    body = await _list(client, world)
    assert _ids(_item(body, m1)) == [str(of_m1)]
    assert sorted(_ids(_item(body, m2))) == sorted(str(p) for p in of_m2)
    assert body["totals"]["events"] == 3


# ---------------------------------------------------------------------------
# Item 4: the line is the company invoice's line of the same event
# ---------------------------------------------------------------------------


async def test_the_line_is_the_invoices_line_of_the_event(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    company = await _school(world["m2"])
    event = await _event(m1, company, AUG_20_LATE)
    await _terms(world, event, rate_cents=120000, price_cents=900000)

    [line] = _item(await _list(client, world), m1)["event_lines"]
    resp = await client.get(
        f"{INVOICES}/{company}",
        params={"month": MONTH, "half": "2"},
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text
    invoice = resp.json()
    [billed] = invoice["event_lines"]

    shared = ("practice_id", "practice_title", "session_date", "service_kind")
    assert {k: line[k] for k in shared} == {k: billed[k] for k in shared}
    assert datetime.fromisoformat(line["scheduled_at"]) == datetime.fromisoformat(
        billed["scheduled_at"]
    )
    assert (line["company_id"], line["company_name"]) == (
        invoice["company_id"], invoice["company_name"],
    )
    # The instance's day, not the UTC one -- on both sides.
    assert line["session_date"] == "2022-08-21"


# ---------------------------------------------------------------------------
# The master's card has no lines
# ---------------------------------------------------------------------------


async def test_the_card_of_a_master_counts_his_events_without_lines(
    client: AsyncClient, world: dict,
) -> None:
    m1 = world["m1"]
    await _event(m1, await _school(world["m2"]))

    resp = await client.get(
        f"{ACCRUALS}/{m1['id']}", params={"month": MONTH}, headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text
    card = resp.json()
    assert card["events"] == 1
    assert "event_lines" not in card
