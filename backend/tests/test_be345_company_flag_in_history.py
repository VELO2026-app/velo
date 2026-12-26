# =============================================================================
# VELO -- BE-345: "the company paid" in the employee's bookings and purchases
# =============================================================================
# Band 79860-79899 (the BE-345 handoff, telegram_id_bands.py).
#
# BE-317 writes who pays a booking into its purchase: company_school_id, the
# company, or null -- the booker himself. BE-345 gives that snapshot to the
# answers the employee sees his bookings and purchases by: GET /purchases/me,
# GET /bookings/me, GET /bookings/me/upcoming, GET /bookings/{id}. One row
# per state of the BE-345 gate's table, the three axes, the statements of a
# page counted.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, event, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_engine, get_session_factory
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import Purchase
from app.modules.payments.service import record_user_ledger
from app.modules.practices.models import Practice
from app.modules.practices.service_kind_models import PracticeServiceKind
from app.modules.schools.models import School, SchoolMember, SchoolMemberKind
from app.modules.schools.service import delete_school
from app.modules.users.models import User, UserRole
from tests.helpers import InstanceValues, auth_headers, full_cleanup_range, login_user

BAND_MIN, BAND_MAX = 79860, 79899

BOOKINGS = "/api/v1/bookings"
PRACTICES = "/api/v1/practices"
PURCHASES = "/api/v1/purchases/me"
KIND_PREFIX = "be345_"
EVENT_KIND = f"{KIND_PREFIX}webinar"
CONSULTATION_KIND = f"{KIND_PREFIX}consultation"
PRICE = 10_000
# The days of every practice here are counted from it (BE-446). A limit counts
# the sessions of one calendar period, by the day of the session: counted
# from today, those of one scenario fell into two years at the end of
# December, and each year had a free seat. Next year's March, as
# tests/test_be317_company_session_limit.py takes it.
SEASON = datetime(datetime.now(UTC).year + 1, 3, 10, 10, tzinfo=UTC)


async def _clean(session: AsyncSession) -> None:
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
    await instance_values(platform_share_percent=15)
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
    """Master A, the company's curator; master C; employee E; outsider O."""
    world = {
        "a": await _person(client, 0, role=UserRole.MASTER, name="Iryna"),
        "c": await _person(client, 1, role=UserRole.MASTER, name="Sofiia"),
        "e": await _person(client, 2, name="Pavlo"),
        "o": await _person(client, 3, name="Taras"),
    }
    for key in ("e", "o"):
        async with get_session_factory()() as s:
            await record_user_ledger(
                user_id=world[key]["id"],
                amount_cents=100_000,
                reason="test:topup",
                session=s,
            )
            await s.commit()
    return world


async def _company(
    curator: dict,
    employees: list[dict],
    *,
    limit: int | None = None,
) -> UUID:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=curator["id"],
            name=f"Co{uuid4().hex[:8]}",
            is_closed=True,
            session_limit=limit,
            session_limit_period="year" if limit is not None else None,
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
    days: int = 7,
    kind: str | None = None,
) -> UUID:
    """A scheduled practice of the master, created as he creates one, on the
    day SEASON + `days`; the day and the school are put on the row
    afterwards."""
    body = {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": f"BE-345 {uuid4().hex[:8]}",
        "scheduled_at": (datetime.now(UTC) + timedelta(days=7)).isoformat(),
        "duration_minutes": 60,
        "timezone": "UTC",
        "is_free": price == 0,
        "price_cents": price,
    }
    if kind is not None:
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
    values: dict = {"scheduled_at": SEASON + timedelta(days=days)}
    if school_id is not None:
        values["school_id"] = school_id
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice).where(Practice.id == practice_id).values(**values)
        )
        await s.commit()
    return practice_id


async def _book(client: AsyncClient, person: dict, practice_id: UUID) -> UUID:
    resp = await client.post(
        BOOKINGS,
        json={"practice_id": str(practice_id)},
        headers=person["h"],
    )
    assert resp.status_code == 201, resp.text
    return UUID(resp.json()["id"])


async def _snapshot(booking_id: UUID) -> UUID | None:
    async with get_session_factory()() as s:
        return (
            await s.execute(
                select(Purchase.company_school_id).where(
                    Purchase.booking_id == booking_id
                )
            )
        ).scalar_one()


async def _bookings_me(client: AsyncClient, person: dict) -> dict[str, str | None]:
    resp = await client.get(
        f"{BOOKINGS}/me", headers=person["h"], params={"limit": 100}
    )
    assert resp.status_code == 200, resp.text
    return {row["id"]: row["company_school_id"] for row in resp.json()["items"]}


async def _upcoming(client: AsyncClient, person: dict) -> dict[str, str | None]:
    resp = await client.get(f"{BOOKINGS}/me/upcoming", headers=person["h"])
    assert resp.status_code == 200, resp.text
    return {row["id"]: row["company_school_id"] for row in resp.json()}


async def _detail(client: AsyncClient, person: dict, booking_id: UUID) -> str | None:
    resp = await client.get(f"{BOOKINGS}/{booking_id}", headers=person["h"])
    assert resp.status_code == 200, resp.text
    return resp.json()["company_school_id"]


async def _purchases_me(client: AsyncClient, person: dict) -> dict[str, str | None]:
    resp = await client.get(PURCHASES, headers=person["h"], params={"limit": 100})
    assert resp.status_code == 200, resp.text
    return {row["booking_id"]: row["company_school_id"] for row in resp.json()["items"]}


def _s(value: UUID | None) -> str | None:
    return str(value) if value is not None else None


# ---------------------------------------------------------------------------
# Every state on a page of its own, in all four answers
# ---------------------------------------------------------------------------


async def test_a_page_of_every_kind_of_booking_names_who_pays_each(
    client: AsyncClient,
    world: dict,
) -> None:
    """Limit 1 a year: the company's event (BE-317: the company pays it,
    no seat taken); the consultation of the limit; the next one past it,
    paid by the employee; a free practice past the limit -- a purchase of
    0, like the company's, and only the field tells them apart; a booking
    of the seed, without a purchase. Each of the four answers says the
    same of each."""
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
    a, e = world["a"], world["e"]
    company = await _company(a, [e], limit=1)

    async def booked(
        days: int, *, kind: str = CONSULTATION_KIND, price: int = PRICE
    ) -> UUID:
        return await _book(
            client,
            e,
            await _practice(
                client, a, school_id=company, days=days, kind=kind, price=price
            ),
        )

    event_booking = await booked(3, kind=EVENT_KIND)
    in_limit = await booked(4)
    past_limit = await booked(5)
    free = await booked(6, price=0)
    seeded_practice = await _practice(
        client,
        a,
        school_id=company,
        days=9,
        kind=CONSULTATION_KIND,
    )
    async with get_session_factory()() as s:
        seeded = Booking(
            practice_id=seeded_practice,
            user_id=e["id"],
            status=BookingStatus.CONFIRMED.value,
        )
        s.add(seeded)
        await s.commit()
        seeded_id = seeded.id
    expected = {
        event_booking: company,
        in_limit: company,
        past_limit: None,
        free: None,
        seeded_id: None,
    }
    # The snapshots as BE-317 wrote them -- the decisions this test rests on.
    for booking_id, company_id in expected.items():
        if booking_id != seeded_id:
            assert await _snapshot(booking_id) == company_id
    want = {str(k): _s(v) for k, v in expected.items()}
    assert await _bookings_me(client, e) == want
    assert await _upcoming(client, e) == want
    for booking_id, company_id in expected.items():
        assert await _detail(client, e, booking_id) == _s(company_id)
    want.pop(str(seeded_id))
    assert await _purchases_me(client, e) == want


async def test_who_is_no_employee_pays_himself(
    client: AsyncClient, world: dict
) -> None:
    o = world["o"]
    booking = await _book(client, o, await _practice(client, world["c"]))
    assert (await _bookings_me(client, o)) == {str(booking): None}
    assert (await _purchases_me(client, o)) == {str(booking): None}
    assert await _detail(client, o, booking) is None


async def test_a_cancelled_booking_keeps_the_snapshot(
    client: AsyncClient,
    world: dict,
) -> None:
    """Early cancel: the booking cancelled, the purchase refunded -- the
    field stays the company's; the upcoming list holds confirmed ones only."""
    e = world["e"]
    company = await _company(world["a"], [e])
    booking = await _book(
        client, e, await _practice(client, world["a"], school_id=company)
    )
    resp = await client.delete(f"{BOOKINGS}/{booking}", headers=e["h"])
    assert resp.status_code == 200, resp.text
    assert await _bookings_me(client, e) == {str(booking): str(company)}
    assert await _upcoming(client, e) == {}
    resp = await client.get(PURCHASES, headers=e["h"])
    (row,) = resp.json()["items"]
    assert (row["status"], row["company_school_id"]) == ("refunded", str(company))
    assert await _detail(client, e, booking) == str(company)


async def test_a_confirmed_spot_of_the_waitlist_names_the_company(
    client: AsyncClient,
    world: dict,
) -> None:
    e, o = world["e"], world["o"]
    company = await _company(world["a"], [e, o])
    practice_id = await _practice(client, world["a"], school_id=company)
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice)
            .where(Practice.id == practice_id)
            .values(max_participants=1)
        )
        await s.commit()
    taken = await _book(client, o, practice_id)
    resp = await client.post(f"{PRACTICES}/{practice_id}/waitlist", headers=e["h"])
    assert resp.status_code == 201, resp.text
    entry = resp.json()["id"]
    resp = await client.delete(f"{BOOKINGS}/{taken}", headers=o["h"])
    assert resp.status_code == 200, resp.text
    resp = await client.post(f"/api/v1/waitlist/{entry}/confirm", headers=e["h"])
    assert resp.status_code == 201, resp.text
    booking = resp.json()["booking_id"]
    assert await _bookings_me(client, e) == {booking: str(company)}


async def test_the_snapshot_outlives_the_membership_and_the_school(
    client: AsyncClient,
    world: dict,
) -> None:
    """The employee removed, the school opened, then deleted: the id stays
    -- of a school that is no more (a snapshot, no reference)."""
    a, e = world["a"], world["e"]
    company = await _company(a, [e])
    booking = await _book(client, e, await _practice(client, a, school_id=company))
    async with get_session_factory()() as s:
        await s.execute(delete(SchoolMember).where(SchoolMember.user_id == e["id"]))
        await s.execute(
            update(School).where(School.id == company).values(is_closed=False)
        )
        await s.commit()
    assert await _bookings_me(client, e) == {str(booking): str(company)}
    async with get_session_factory()() as s:
        await delete_school(a["id"], company, s)
        await s.commit()
    async with get_session_factory()() as s:
        assert await s.get(School, company) is None
    assert await _bookings_me(client, e) == {str(booking): str(company)}
    assert await _detail(client, e, booking) == str(company)
    assert await _purchases_me(client, e) == {str(booking): str(company)}


# ---------------------------------------------------------------------------
# The detail: its master sees the same; nobody else sees it
# ---------------------------------------------------------------------------


async def test_the_master_of_the_practice_sees_the_same(
    client: AsyncClient,
    world: dict,
) -> None:
    """Owner 10.12: the field is one for both viewers -- the master's ledger
    already shows the booking's payment of 0."""
    a, e, o = world["a"], world["e"], world["o"]
    company = await _company(a, [e])
    practice_id = await _practice(client, a, school_id=company)
    own = await _book(client, e, practice_id)
    others = await _book(client, o, practice_id)
    assert await _detail(client, a, own) == str(company)
    assert await _detail(client, a, others) is None


async def test_a_booking_of_another_is_404_and_none_without_a_session(
    client: AsyncClient,
    world: dict,
) -> None:
    e = world["e"]
    company = await _company(world["a"], [e])
    booking = await _book(
        client, e, await _practice(client, world["a"], school_id=company)
    )
    resp = await client.get(f"{BOOKINGS}/{booking}", headers=world["o"]["h"])
    assert resp.status_code == 404, resp.text
    resp = await client.get(f"{BOOKINGS}/{booking}", headers=world["c"]["h"])
    assert resp.status_code == 404, resp.text
    for path in (
        f"{BOOKINGS}/{booking}",
        f"{BOOKINGS}/me",
        f"{BOOKINGS}/me/upcoming",
        PURCHASES,
    ):
        assert (await client.get(path)).status_code == 401


# ---------------------------------------------------------------------------
# The statements of a page
# ---------------------------------------------------------------------------


async def _selects(client: AsyncClient, person: dict, path: str) -> list[str]:
    statements: list[str] = []

    def seen(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    engine = get_engine().sync_engine
    event.listen(engine, "before_cursor_execute", seen)
    try:
        resp = await client.get(path, headers=person["h"])
        assert resp.status_code == 200, resp.text
    finally:
        event.remove(engine, "before_cursor_execute", seen)
    return [st for st in statements if st.lstrip().upper().startswith("SELECT")]


@pytest.mark.parametrize("path", [f"{BOOKINGS}/me", f"{BOOKINGS}/me/upcoming"])
async def test_the_queries_do_not_grow_with_the_bookings(
    client: AsyncClient,
    world: dict,
    path: str,
) -> None:
    """One booking or five of one master: the same statements -- one of
    them reads the purchases of the whole page."""
    a, e = world["a"], world["e"]
    company = await _company(a, [e])
    await _book(client, e, await _practice(client, a, school_id=company, days=2))
    one = await _selects(client, e, path)
    for days in (3, 4, 5, 6):
        await _book(client, e, await _practice(client, a, school_id=company, days=days))
    five = await _selects(client, e, path)
    assert len(five) == len(one)
    assert sum("FROM purchases" in st for st in five) == 1


async def test_an_empty_page_reads_no_purchase(
    client: AsyncClient, world: dict
) -> None:
    """Пустота: no bookings -- an empty page, and no statement on the
    purchases."""
    o = world["o"]
    for path in (f"{BOOKINGS}/me", f"{BOOKINGS}/me/upcoming"):
        statements = await _selects(client, o, path)
        assert not any("FROM purchases" in st for st in statements)
    assert await _bookings_me(client, o) == {}
    assert await _upcoming(client, o) == {}
    assert await _purchases_me(client, o) == {}
