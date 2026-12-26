# =============================================================================
# VELO -- BE-315: a company's employees in the admin -- the list with their
# addresses, the exclusion, the binding by mail
# =============================================================================
# Band 80460-80499 (the BE-315 handoff, telegram_id_bands.py).
#
# A company is a closed school (BE-247), its employees its students
# (BE-317). The admin lists them with name, confirmed email, Telegram, the
# day they joined and member / excluded; excludes one -- the school block
# of BE-79 through its core, kind='student', with _lock_company in the
# place of the curator's ownership -- cancelling his future bookings of the
# company's practices and refunding what he paid himself (owner ruling 40
# (1)); binds a person by a confirmed email (owner ruling 40 (2)).
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.admin.schools.service as admin_schools_module
import app.modules.bookings.service as bookings_module
import app.modules.schools.service as schools_module
from app.core.audit import AuditLog
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.modules.admin.schools.service import (
    bind_company_employee,
    exclude_company_employee,
    set_school_closed,
)
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.service import create_booking
from app.modules.masters.groups_models import MasterStudent
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import MasterLedger, Purchase, UserLedger
from app.modules.payments.service import record_user_ledger
from app.modules.practices.models import Practice
from app.modules.practices.service_kind_models import PracticeServiceKind
from app.modules.schools.models import (
    School,
    SchoolBlock,
    SchoolEvent,
    SchoolMember,
    SchoolMemberKind,
)
from app.modules.schools.service import join_school_by_token
from app.modules.support.service import _sender_name
from app.modules.users.models import User, UserRole
from app.modules.waitlist.models import Waitlist, WaitlistStatus
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 80460, 80499

URL = "/api/v1/admin/schools/{school_id}/employees"
PRACTICES = "/api/v1/practices"
BOOKINGS = "/api/v1/bookings"
PRICE = 10_000
TOPUP = 100_000
CONSULT = "be315_consult"
WEBINAR = "be315_webinar"


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


async def _clean(session: AsyncSession) -> None:
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
    await session.execute(
        delete(PracticeServiceKind).where(PracticeServiceKind.value.like("be315_%"))
    )
    await session.commit()


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await _clean(db_session)
    yield
    await _clean(db_session)


class _Tids:
    def __init__(self) -> None:
        self.next = BAND_MIN

    def take(self) -> int:
        tid = self.next
        self.next += 1
        assert tid <= BAND_MAX
        return tid


async def _person(
    client: AsyncClient,
    tids: _Tids,
    *,
    first_name: str = "Person",
    last_name: str | None = None,
    username: str = "person",
    role: UserRole | None = None,
    verified_master: bool = False,
    email: str | None = None,
    topup: int = 0,
) -> dict:
    auth = await login_user(
        client,
        telegram_id=tids.take(),
        first_name=first_name,
        username=username,
    )
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        user = await s.get(User, uid)
        user.last_name = last_name
        if role is not None:
            user.role = role.value
        if email is not None:
            user.email = email
            user.email_verified_at = datetime.now(UTC)
        if verified_master:
            user.role = UserRole.MASTER.value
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
    if topup:
        async with get_session_factory()() as s:
            await record_user_ledger(
                user_id=uid,
                amount_cents=topup,
                reason="test:topup",
                session=s,
            )
            await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


async def _company(
    curator: dict, *, closed: bool = True, limit: int | None = None
) -> UUID:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=curator["id"],
            name=f"Company {uuid4().hex[:8]}",
            share_percent=0,
            is_closed=closed,
            session_limit=limit,
            session_limit_period="month" if limit is not None else None,
        )
        s.add(school)
        await s.commit()
        return school.id


async def _member(
    school_id: UUID,
    person: dict,
    kind: SchoolMemberKind = SchoolMemberKind.STUDENT,
    *,
    joined_at: datetime | None = None,
) -> None:
    async with get_session_factory()() as s:
        row = SchoolMember(school_id=school_id, user_id=person["id"], kind=kind.value)
        if joined_at is not None:
            row.joined_at = joined_at
        s.add(row)
        await s.commit()


async def _block_row(school_id: UUID, person: dict, kind: SchoolMemberKind) -> None:
    async with get_session_factory()() as s:
        s.add(
            SchoolBlock(
                school_id=school_id,
                user_id=person["id"],
                kind=kind.value,
                joined_at=datetime.now(UTC) - timedelta(days=3),
            )
        )
        await s.commit()


async def _kinds() -> None:
    async with get_session_factory()() as s:
        s.add_all(
            [
                PracticeServiceKind(
                    value=WEBINAR, label="Webinar", billed_per_event=True
                ),
                PracticeServiceKind(
                    value=CONSULT, label="Consult", billed_per_event=False
                ),
            ]
        )
        await s.commit()


async def _practice(
    client: AsyncClient,
    master: dict,
    school_id: UUID,
    *,
    kind: str = CONSULT,
    seats: int | None = None,
) -> UUID:
    body = {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": f"BE-315 {uuid4().hex[:8]}",
        "scheduled_at": (datetime.now(UTC) + timedelta(days=7)).isoformat(),
        "duration_minutes": 60,
        "timezone": "UTC",
        "is_free": False,
        "price_cents": PRICE,
        "service_kind": kind,
    }
    if seats is not None:
        body["max_participants"] = seats
    resp = await client.post(PRACTICES, json=body, headers=master["h"])
    assert resp.status_code == 201, resp.text
    practice_id = UUID(resp.json()["id"])
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice)
            .where(Practice.id == practice_id)
            .values(school_id=school_id)
        )
        await s.commit()
    resp = await client.patch(
        f"{PRACTICES}/{practice_id}",
        json={"status": "scheduled"},
        headers=master["h"],
    )
    assert resp.status_code == 200, resp.text
    return practice_id


async def _book(client: AsyncClient, person: dict, practice_id: UUID) -> UUID:
    resp = await client.post(
        BOOKINGS, json={"practice_id": str(practice_id)}, headers=person["h"]
    )
    assert resp.status_code == 201, resp.text
    return UUID(resp.json()["id"])


@pytest.fixture
def tids() -> _Tids:
    return _Tids()


@pytest.fixture
async def world(client: AsyncClient, tids: _Tids) -> dict:
    """The admin; curator C of company S; master M of S; employees U, V."""
    await _kinds()
    admin = await _person(client, tids, first_name="Olena", role=UserRole.ADMIN)
    curator = await _person(client, tids, first_name="Kurator", verified_master=True)
    master = await _person(client, tids, first_name="Iryna", verified_master=True)
    u = await _person(
        client,
        tids,
        first_name="Pavlo",
        last_name="Kovalenko",
        username="pavlo_k",
        email="pavlo@acme.test",
        topup=TOPUP,
    )
    v = await _person(
        client,
        tids,
        first_name="Marta",
        last_name="Shevchenko",
        username="marta",
        email="marta@acme.test",
        topup=TOPUP,
    )
    company = await _company(curator)
    await _member(company, master, SchoolMemberKind.MASTER)
    await _member(company, u, joined_at=datetime.now(UTC) - timedelta(days=2))
    await _member(company, v, joined_at=datetime.now(UTC) - timedelta(days=1))
    return {
        "admin": admin,
        "curator": curator,
        "master": master,
        "u": u,
        "v": v,
        "company": company,
    }


def _url(school_id: UUID) -> str:
    return URL.format(school_id=school_id)


async def _list(
    client: AsyncClient, world: dict, school_id: UUID | None = None, **params
):
    resp = await client.get(
        _url(school_id or world["company"]),
        params=params,
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _exclude(client: AsyncClient, world: dict, person_id: UUID, school_id=None):
    return await client.delete(
        f"{_url(school_id or world['company'])}/{person_id}",
        headers=world["admin"]["h"],
    )


async def _bind(client: AsyncClient, world: dict, email: str, school_id=None):
    return await client.post(
        _url(school_id or world["company"]),
        json={"email": email},
        headers=world["admin"]["h"],
    )


async def _journal(school_id: UUID) -> list[tuple[str, UUID]]:
    async with get_session_factory()() as s:
        return [
            (event, actor)
            for event, actor in (
                await s.execute(
                    select(SchoolEvent.event, SchoolEvent.actor_id)
                    .where(SchoolEvent.school_id == school_id)
                    .order_by(SchoolEvent.seq)
                )
            ).all()
        ]


async def _notified(person: dict, kind: str) -> int:
    async with get_session_factory()() as s:
        return (
            await s.execute(
                select(func.count())
                .select_from(OutboxEvent)
                .where(
                    OutboxEvent.payload["target_value"].astext == str(person["id"]),
                    OutboxEvent.payload["type"].astext == kind,
                )
            )
        ).scalar_one()


async def _rows(school_id: UUID, person: dict) -> dict:
    async with get_session_factory()() as s:
        member = (
            await s.execute(
                select(SchoolMember.kind).where(
                    SchoolMember.school_id == school_id,
                    SchoolMember.user_id == person["id"],
                )
            )
        ).scalar_one_or_none()
        block = (
            await s.execute(
                select(SchoolBlock.kind).where(
                    SchoolBlock.school_id == school_id,
                    SchoolBlock.user_id == person["id"],
                )
            )
        ).scalar_one_or_none()
    assert member is None or block is None, "one of the two, never both"
    return {"member": member, "block": block}


async def _wallet(person: dict) -> int:
    async with get_session_factory()() as s:
        return (await s.get(User, person["id"])).balance_cents


# ---------------------------------------------------------------------------
# The list
# ---------------------------------------------------------------------------


async def test_the_list_carries_every_employee_and_no_master(
    client: AsyncClient,
    world: dict,
) -> None:
    body = await _list(client, world)
    assert body["total"] == 2
    assert [row["user_id"] for row in body["items"]] == [
        str(world["v"]["id"]),
        str(world["u"]["id"]),
    ]
    row = body["items"][1]
    assert row == {
        "user_id": str(world["u"]["id"]),
        "display_name": "Pavlo Kovalenko",
        "email": "pavlo@acme.test",
        "telegram_username": "pavlo_k",
        "joined_at": row["joined_at"],
        "status": "member",
        "excluded_at": None,
        # BE-392: the admins' note; tests/test_be392_employee_note.py.
        "note": None,
    }
    assert str(world["master"]["id"]) not in {r["user_id"] for r in body["items"]}


async def test_an_excluded_employee_is_listed_as_excluded(
    client: AsyncClient,
    world: dict,
) -> None:
    assert (await _exclude(client, world, world["u"]["id"])).status_code == 204
    body = await _list(client, world)
    by_id = {row["user_id"]: row for row in body["items"]}
    excluded = by_id[str(world["u"]["id"])]
    assert excluded["status"] == "excluded" and excluded["excluded_at"] is not None
    assert by_id[str(world["v"]["id"])]["status"] == "member"
    assert [
        r["user_id"] for r in (await _list(client, world, status="excluded"))["items"]
    ] == [str(world["u"]["id"])]
    members = await _list(client, world, status="member")
    assert members["total"] == 1 and members["items"][0]["user_id"] == str(
        world["v"]["id"]
    )


async def test_a_student_blocked_by_the_curator_is_excluded_too(
    client: AsyncClient,
    world: dict,
    tids: _Tids,
) -> None:
    """The block is one, whoever wrote it."""
    blocked = await _person(client, tids, first_name="Blocked")
    await _block_row(world["company"], blocked, SchoolMemberKind.STUDENT)
    master_blocked = await _person(client, tids, first_name="Masterblocked")
    await _block_row(world["company"], master_blocked, SchoolMemberKind.MASTER)
    ids = {r["user_id"]: r["status"] for r in (await _list(client, world))["items"]}
    assert ids[str(blocked["id"])] == "excluded"
    assert str(master_blocked["id"]) not in ids


@pytest.mark.parametrize(
    ("credentials", "email", "expected"),
    [
        ({"telegram_username": None}, None, (None, None)),
        ({}, None, (None, None)),
        ({"telegram_username": "  @anna  "}, "a@b.test", ("anna", "a@b.test")),
        ({"telegram_username": "@"}, None, (None, None)),
        ({"telegram_username": 7}, None, (None, None)),
    ],
    ids=["no-username", "mail-only", "padded-at", "lone-at", "not-a-string"],
)
async def test_an_employees_telegram_and_email_are_the_bases_or_null(
    client: AsyncClient,
    world: dict,
    tids: _Tids,
    credentials,
    email,
    expected,
) -> None:
    person = await _person(client, tids, first_name=f"T{uuid4().hex[:6]}")
    async with get_session_factory()() as s:
        user = await s.get(User, person["id"])
        user.credentials = credentials
        if credentials == {}:
            user.telegram_id = None
        if email is not None:
            user.email = email
            user.email_verified_at = datetime.now(UTC)
        await s.commit()
    await _member(world["company"], person)
    (row,) = [
        r
        for r in (await _list(client, world, limit=100))["items"]
        if r["user_id"] == str(person["id"])
    ]
    assert (row["telegram_username"], row["email"]) == expected
    assert {"telegram_username", "email"} <= set(row)


async def test_an_employee_without_a_name_is_shown_and_not_found_as_uchastnik(
    client: AsyncClient,
    world: dict,
    tids: _Tids,
) -> None:
    person = await _person(client, tids)
    async with get_session_factory()() as s:
        await s.execute(
            update(User).where(User.id == person["id"]).values(first_name=None)
        )
        await s.commit()
    await _member(world["company"], person)
    rows = (await _list(client, world, limit=100))["items"]
    assert any(r["display_name"] == "Участник" for r in rows)
    assert (await _list(client, world, search="Участник"))["total"] == 0


@pytest.mark.parametrize(
    ("needle", "found"),
    [
        ("Pavlo", {"u"}),
        ("kovalenko", {"u"}),
        ("PAVLO KOVALENKO", {"u"}),
        ("acme.test", {"u", "v"}),
        ("MARTA@ACME", {"v"}),
        ("  Marta  ", {"v"}),
        ("", {"u", "v"}),
        ("   ", {"u", "v"}),
        ("%", set()),
        ("_", set()),
        ("nobody-here", set()),
    ],
)
async def test_search_by_the_name_or_the_address(
    client: AsyncClient,
    world: dict,
    needle: str,
    found: set,
) -> None:
    body = await _list(client, world, search=needle)
    assert {r["user_id"] for r in body["items"]} == {str(world[k]["id"]) for k in found}
    assert body["total"] == len(found)


async def test_wildcards_in_an_address_are_searched_as_themselves(
    client: AsyncClient,
    world: dict,
    tids: _Tids,
) -> None:
    person = await _person(client, tids, email="a_b%c\\d@x.test")
    await _member(world["company"], person)
    body = await _list(client, world, search="a_b%c\\d")
    assert [r["user_id"] for r in body["items"]] == [str(person["id"])]


async def test_a_search_longer_than_100_is_422(
    client: AsyncClient, world: dict
) -> None:
    resp = await client.get(
        _url(world["company"]),
        params={"search": "x" * 101},
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 422
    assert (await _list(client, world, search="x" * 100))["total"] == 0


async def test_the_pages_do_not_overlap(
    client: AsyncClient, world: dict, tids: _Tids
) -> None:
    for i in range(3):
        await _member(world["company"], await _person(client, tids, first_name=f"P{i}"))
    seen = []
    for offset in range(5):
        body = await _list(client, world, limit=1, offset=offset)
        assert body["total"] == 5
        seen += [r["user_id"] for r in body["items"]]
    assert len(seen) == len(set(seen)) == 5
    past = await _list(client, world, limit=1, offset=5)
    assert past["items"] == [] and past["total"] == 5


@pytest.mark.parametrize(
    "params",
    [{"status": "fired"}, {"limit": 0}, {"limit": 101}, {"offset": -1}],
)
async def test_a_value_out_of_its_set_is_422(
    client: AsyncClient, world: dict, params
) -> None:
    resp = await client.get(
        _url(world["company"]), params=params, headers=world["admin"]["h"]
    )
    assert resp.status_code == 422


async def test_an_open_school_and_a_missing_one_are_refused_everywhere(
    client: AsyncClient,
    world: dict,
) -> None:
    open_school = await _company(world["curator"], closed=False)
    await _member(open_school, world["u"])
    for school_id, status, code in (
        (open_school, 409, "school_not_closed"),
        (uuid4(), 404, "school_not_found"),
    ):
        h = world["admin"]["h"]
        for resp in (
            await client.get(_url(school_id), headers=h),
            await client.post(
                _url(school_id), json={"email": "pavlo@acme.test"}, headers=h
            ),
            await client.delete(f"{_url(school_id)}/{world['u']['id']}", headers=h),
        ):
            assert resp.status_code == status, resp.text
            assert resp.json()["error"] == code
    assert (await _rows(open_school, world["u"]))["member"] == "student"


async def test_a_frozen_company_lists_its_employees(
    client: AsyncClient, world: dict
) -> None:
    async with get_session_factory()() as s:
        profile = await s.get(MasterProfile, world["curator"]["id"])
        profile.data = {**profile.data, "account": {"status": "suspended"}}
        await s.commit()
    assert (await _list(client, world))["total"] == 2


async def test_the_employees_are_the_admins_only(
    client: AsyncClient, world: dict
) -> None:
    url = _url(world["company"])
    assert (await client.get(url)).status_code == 401
    for who in ("curator", "u"):
        assert (await client.get(url, headers=world[who]["h"])).status_code == 403
        resp = await client.delete(f"{url}/{world['v']['id']}", headers=world[who]["h"])
        assert resp.status_code == 403
        resp = await client.post(
            url, json={"email": "x@y.test"}, headers=world[who]["h"]
        )
        assert resp.status_code == 403


# ---------------------------------------------------------------------------
# The exclusion: the bookings and the money
# ---------------------------------------------------------------------------


async def _refund_rows(person: dict, practice_id: UUID) -> list[int]:
    async with get_session_factory()() as s:
        return sorted(
            (
                await s.execute(
                    select(UserLedger.amount_cents).where(
                        UserLedger.user_id == person["id"],
                        UserLedger.reason.like(f"%practice={practice_id}%"),
                    )
                )
            ).scalars()
        )


async def _master_sum(practice_id: UUID) -> int:
    async with get_session_factory()() as s:
        return (
            await s.execute(
                select(func.coalesce(func.sum(MasterLedger.amount_cents), 0)).where(
                    MasterLedger.reason.like(f"%practice={practice_id}%")
                )
            )
        ).scalar_one()


async def _status(booking_id: UUID) -> str:
    async with get_session_factory()() as s:
        return (await s.get(Booking, booking_id)).status


async def test_excluding_refunds_what_the_employee_paid_himself(
    client: AsyncClient,
    world: dict,
    tids: _Tids,
) -> None:
    """Over the company's limit (0) the employee pays the price himself:
    the exclusion cancels the booking and gives all of it back."""
    curator = await _person(client, tids, first_name="Kurator2", verified_master=True)
    company = await _company(curator, limit=0)
    await _member(company, world["master"], SchoolMemberKind.MASTER)
    await _member(company, world["u"])
    practice = await _practice(client, world["master"], company)
    booking = await _book(client, world["u"], practice)
    assert await _wallet(world["u"]) == TOPUP - PRICE

    assert (await _exclude(client, world, world["u"]["id"], company)).status_code == 204
    assert await _status(booking) == BookingStatus.CANCELLED.value
    assert await _wallet(world["u"]) == TOPUP
    assert await _refund_rows(world["u"], practice) == [-PRICE, PRICE]
    assert await _master_sum(practice) == 0


@pytest.mark.parametrize(
    "kind", [CONSULT, WEBINAR], ids=["company-session", "company-event"]
)
async def test_excluding_refunds_nothing_the_company_paid(
    client: AsyncClient,
    world: dict,
    kind: str,
) -> None:
    """Without a limit the company pays the session; an event it pays
    whole. The employee paid 0: the booking is cancelled, 0 comes back."""
    practice = await _practice(client, world["master"], world["company"], kind=kind)
    booking = await _book(client, world["u"], practice)
    async with get_session_factory()() as s:
        purchase = (
            await s.execute(select(Purchase).where(Purchase.booking_id == booking))
        ).scalar_one()
        assert (purchase.paid_cents, purchase.company_school_id) == (
            0,
            world["company"],
        )
    assert (await _exclude(client, world, world["u"]["id"])).status_code == 204
    assert await _status(booking) == BookingStatus.CANCELLED.value
    assert await _wallet(world["u"]) == TOPUP
    assert await _refund_rows(world["u"], practice) == [0, 0]
    assert await _master_sum(practice) == 0


async def test_excluding_takes_the_queue_place_and_leaves_the_past(
    client: AsyncClient,
    world: dict,
) -> None:
    full = await _practice(client, world["master"], world["company"], seats=1)
    await _book(client, world["v"], full)
    resp = await client.post(f"{PRACTICES}/{full}/waitlist", headers=world["u"]["h"])
    assert resp.status_code in (200, 201), resp.text
    past = await _practice(client, world["master"], world["company"])
    past_booking = await _book(client, world["u"], past)
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice)
            .where(Practice.id == past)
            .values(scheduled_at=datetime.now(UTC) - timedelta(days=1))
        )
        await s.commit()

    assert (await _exclude(client, world, world["u"]["id"])).status_code == 204
    async with get_session_factory()() as s:
        (status,) = (
            await s.execute(
                select(Waitlist.status).where(
                    Waitlist.practice_id == full,
                    Waitlist.user_id == world["u"]["id"],
                )
            )
        ).one()
    assert status == WaitlistStatus.REMOVED.value
    assert await _status(past_booking) == BookingStatus.CONFIRMED.value


async def test_an_exclusion_is_journaled_notified_and_audited_once(
    client: AsyncClient,
    world: dict,
) -> None:
    """A second exclusion is the state asked for: 204, nothing written."""
    for _ in range(2):
        assert (await _exclude(client, world, world["u"]["id"])).status_code == 204
    assert await _journal(world["company"]) == [
        ("member_blocked", world["admin"]["id"]),
    ]
    assert await _notified(world["u"], "school.member_blocked") == 1
    async with get_session_factory()() as s:
        audits = (
            (
                await s.execute(
                    select(AuditLog.data).where(
                        AuditLog.event == "company_employee_excluded",
                        AuditLog.target_id == world["company"],
                    )
                )
            )
            .scalars()
            .all()
        )
    assert audits == [{"user_id": str(world["u"]["id"])}]
    assert await _rows(world["company"], world["u"]) == {
        "member": None,
        "block": "student",
    }


async def test_who_is_not_an_employee_is_not_excluded(
    client: AsyncClient,
    world: dict,
    tids: _Tids,
) -> None:
    stranger = await _person(client, tids, first_name="Stranger")
    blocked_master = await _person(client, tids, first_name="Bm", verified_master=True)
    await _block_row(world["company"], blocked_master, SchoolMemberKind.MASTER)
    for person in (stranger, world["master"], blocked_master):
        resp = await _exclude(client, world, person["id"])
        assert resp.status_code == 404 and resp.json()["error"] == "employee_not_found"
    assert await _rows(world["company"], world["master"]) == {
        "member": "master",
        "block": None,
    }
    assert await _rows(world["company"], blocked_master) == {
        "member": None,
        "block": "master",
    }
    resp = await _exclude(client, world, world["curator"]["id"])
    assert resp.status_code == 409 and resp.json()["error"] == "cannot_block_curator"
    assert await _journal(world["company"]) == []


async def test_the_admin_as_a_student_is_excluded_like_anybody(
    client: AsyncClient,
    world: dict,
) -> None:
    await _member(world["company"], world["admin"])
    assert (await _exclude(client, world, world["admin"]["id"])).status_code == 204
    assert (await _rows(world["company"], world["admin"]))["block"] == "student"


async def test_an_excluded_employee_cannot_come_back_by_the_link(
    client: AsyncClient,
    world: dict,
) -> None:
    assert (await _exclude(client, world, world["u"]["id"])).status_code == 204
    async with get_session_factory()() as s:
        from app.modules.schools.models import SchoolInvite

        s.add(SchoolInvite(school_id=world["company"], token="be315-" + uuid4().hex))
        await s.commit()
        token = (
            await s.execute(
                select(SchoolInvite.token).where(
                    SchoolInvite.school_id == world["company"]
                )
            )
        ).scalar_one()
    resp = await client.post(
        "/api/v1/schools/join",
        json={"token": token},
        headers=world["u"]["h"],
    )
    assert resp.status_code == 403 and resp.json()["error"] == "blocked_in_school"


# ---------------------------------------------------------------------------
# The binding by mail
# ---------------------------------------------------------------------------


async def test_a_new_person_is_bound_by_his_email(
    client: AsyncClient,
    world: dict,
    tids: _Tids,
) -> None:
    person = await _person(client, tids, first_name="Anna", email="anna@kin.test")
    resp = await _bind(client, world, "  ANNA@Kin.Test ")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["outcome"] == "joined"
    assert body["employee"]["user_id"] == str(person["id"])
    assert body["employee"]["status"] == "member"
    assert body["employee"]["email"] == "anna@kin.test"
    assert await _rows(world["company"], person) == {"member": "student", "block": None}
    assert await _journal(world["company"]) == [("member_joined", world["admin"]["id"])]
    async with get_session_factory()() as s:
        outbox = (
            await s.execute(
                select(func.count())
                .select_from(OutboxEvent)
                .where(OutboxEvent.payload["type"].astext.like("school.%"))
                .where(
                    OutboxEvent.payload["target_value"].astext.in_(
                        [str(person["id"]), str(world["curator"]["id"])]
                    )
                )
            )
        ).scalar_one()
        audit = (
            (
                await s.execute(
                    select(AuditLog.data).where(
                        AuditLog.event == "company_employee_bound"
                    )
                )
            )
            .scalars()
            .all()
        )
    assert outbox == 0
    assert audit == [{"user_id": str(person["id"]), "outcome": "joined"}]


@pytest.mark.parametrize(
    ("email", "status", "code"),
    [
        ("not an email", 422, "address_invalid"),
        ("nobody@nowhere.test", 404, "email_not_registered"),
    ],
)
async def test_a_binding_without_an_account_is_refused(
    client: AsyncClient,
    world: dict,
    email: str,
    status: int,
    code: str,
) -> None:
    resp = await _bind(client, world, email)
    assert resp.status_code == status and resp.json()["error"] == code
    assert await _journal(world["company"]) == []


async def test_binding_an_employee_again_writes_nothing(
    client: AsyncClient,
    world: dict,
) -> None:
    resp = await _bind(client, world, "pavlo@acme.test")
    assert resp.status_code == 200 and resp.json()["outcome"] == "already_member"
    assert await _journal(world["company"]) == []


async def test_who_cannot_be_bound_is_refused(
    client: AsyncClient,
    world: dict,
    tids: _Tids,
) -> None:
    for who, address in (("curator", "kur@acme.test"), ("master", "iryna@acme.test")):
        async with get_session_factory()() as s:
            user = await s.get(User, world[who]["id"])
            user.email = address
            user.email_verified_at = datetime.now(UTC)
            await s.commit()
    blocked_master = await _person(
        client,
        tids,
        first_name="Bm",
        verified_master=True,
        email="bm@acme.test",
    )
    await _block_row(world["company"], blocked_master, SchoolMemberKind.MASTER)
    for address, code in (
        ("kur@acme.test", "own_school"),
        ("iryna@acme.test", "already_master"),
        ("bm@acme.test", "blocked_as_master"),
    ):
        resp = await _bind(client, world, address)
        assert resp.status_code == 409 and resp.json()["error"] == code, resp.text
    assert await _rows(world["company"], blocked_master) == {
        "member": None,
        "block": "master",
    }
    assert await _journal(world["company"]) == []


async def test_binding_an_excluded_employee_brings_him_back_as_he_was(
    client: AsyncClient,
    world: dict,
) -> None:
    async with get_session_factory()() as s:
        joined_at = (
            await s.execute(
                select(SchoolMember.joined_at).where(
                    SchoolMember.school_id == world["company"],
                    SchoolMember.user_id == world["u"]["id"],
                )
            )
        ).scalar_one()
    assert (await _exclude(client, world, world["u"]["id"])).status_code == 204
    resp = await _bind(client, world, "pavlo@acme.test")
    assert resp.status_code == 200 and resp.json()["outcome"] == "restored"
    assert resp.json()["employee"]["status"] == "member"
    async with get_session_factory()() as s:
        back = (
            await s.execute(
                select(SchoolMember.joined_at).where(
                    SchoolMember.school_id == world["company"],
                    SchoolMember.user_id == world["u"]["id"],
                )
            )
        ).scalar_one()
    assert back == joined_at
    assert await _journal(world["company"]) == [
        ("member_blocked", world["admin"]["id"]),
        ("member_unblocked", world["admin"]["id"]),
    ]
    assert await _notified(world["u"], "school.member_unblocked") == 1


@pytest.mark.parametrize("bar", ["blocked-by-curator", "another-company"])
async def test_a_person_with_another_tie_is_bound(
    client: AsyncClient,
    world: dict,
    tids: _Tids,
    bar: str,
) -> None:
    person = await _person(client, tids, first_name="Tied", email="tied@x.test")
    if bar == "blocked-by-curator":
        async with get_session_factory()() as s:
            s.add(
                MasterStudent(
                    master_id=world["curator"]["id"],
                    student_user_id=person["id"],
                    blocked_at=datetime.now(UTC),
                )
            )
            await s.commit()
    else:
        other = await _company(await _person(client, tids, verified_master=True))
        await _member(other, person)
    resp = await _bind(client, world, "tied@x.test")
    assert resp.status_code == 200 and resp.json()["outcome"] == "joined"


# ---------------------------------------------------------------------------
# The races
# ---------------------------------------------------------------------------


def _as_admin_exclude(world: dict, person: dict):
    async def call(session: AsyncSession) -> None:
        await exclude_company_employee(
            world["company"],
            person["id"],
            await session.get(User, world["admin"]["id"]),
            session,
        )

    return call


def _as_admin_bind(world: dict, email: str):
    async def call(session: AsyncSession):
        return await bind_company_employee(
            world["company"],
            email,
            await session.get(User, world["admin"]["id"]),
            session,
        )

    return call


async def _invite(world: dict) -> str:
    from app.modules.schools.models import SchoolInvite

    token = "be315-" + uuid4().hex
    async with get_session_factory()() as s:
        s.add(SchoolInvite(school_id=world["company"], token=token))
        await s.commit()
    return token


def _join(token: str, person: dict):
    async def call(session: AsyncSession):
        return await join_school_by_token(
            token,
            person["id"],
            session,
            actor=await session.get(User, person["id"]),
        )

    return call


async def test_an_exclusion_racing_a_join_by_the_link_leaves_the_block(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The join stops after its first look at the block; the exclusion
    commits. The join then finds no member row, INSERTs, reads the block
    again (K1) and refuses: one block, no membership."""
    token = await _invite(world)
    result = await race(
        monkeypatch,
        holder=_join(token, world["u"]),
        pause_in=(schools_module, "_blocked_in_school"),
        pause="after",
        rival=_as_admin_exclude(world, world["u"]),
    )
    assert_no_deadlock(result)
    assert result.rival.committed, result.rival.error
    assert getattr(result.holder.error, "code", None) == "blocked_in_school"
    assert await _rows(world["company"], world["u"]) == {
        "member": None,
        "block": "student",
    }


async def test_a_join_racing_an_exclusion_answers_from_what_was_committed(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The exclusion holds the swapped rows (stopped before it closes the
    practices); the join reads the committed membership and writes nothing.
    One block; a join after it is refused."""
    token = await _invite(world)
    result = await race(
        monkeypatch,
        holder=_as_admin_exclude(world, world["u"]),
        pause_in=(schools_module, "close_practices_to"),
        pause="before",
        rival=_join(token, world["u"]),
    )
    assert_no_deadlock(result)
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error
    assert result.rival.result["already_member"] is True
    assert await _rows(world["company"], world["u"]) == {
        "member": None,
        "block": "student",
    }
    async with get_session_factory()() as s:
        with pytest.raises(Exception) as refused:
            await _join(token, world["u"])(s)
        await s.rollback()
    assert getattr(refused.value, "code", None) == "blocked_in_school"


def _book_call(person: dict, practice_id: UUID):
    async def call(session: AsyncSession) -> None:
        await create_booking(
            await session.get(User, person["id"]), practice_id, session
        )

    return call


async def test_a_booking_racing_an_exclusion_is_cancelled_by_it(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The booking holds the member row FOR KEY SHARE (K2) and stops; the
    exclusion waits on it at its DELETE. The booking commits; the exclusion
    then cancels and refunds it."""
    practice = await _practice(client, world["master"], world["company"])
    result = await race(
        monkeypatch,
        holder=_book_call(world["u"], practice),
        pause_in=(bookings_module, "assert_viewer_can_access_practice"),
        pause="after",
        rival=_as_admin_exclude(world, world["u"]),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    async with get_session_factory()() as s:
        statuses = (
            (
                await s.execute(
                    select(Booking.status).where(
                        Booking.practice_id == practice,
                        Booking.user_id == world["u"]["id"],
                    )
                )
            )
            .scalars()
            .all()
        )
    assert statuses == [BookingStatus.CANCELLED.value]
    assert await _wallet(world["u"]) == TOPUP


async def test_an_exclusion_racing_a_booking_refuses_it(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The exclusion holds the deleted member row; the booking waits on it
    at its KEY SHARE (K2) and, the exclusion committed, is refused."""
    practice = await _practice(client, world["master"], world["company"])
    result = await race(
        monkeypatch,
        holder=_as_admin_exclude(world, world["u"]),
        pause_in=(schools_module, "close_practices_to"),
        pause="before",
        rival=_book_call(world["u"], practice),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed, result.holder.error
    assert not result.rival.committed
    async with get_session_factory()() as s:
        assert (
            await s.execute(
                select(func.count())
                .select_from(Booking)
                .where(
                    Booking.practice_id == practice, Booking.user_id == world["u"]["id"]
                )
            )
        ).scalar_one() == 0


@pytest.mark.parametrize("first", ["bind", "join"])
async def test_a_binding_racing_a_join_leaves_one_membership(
    client: AsyncClient,
    world: dict,
    tids: _Tids,
    monkeypatch,
    first: str,
) -> None:
    person = await _person(client, tids, first_name="Racer", email="racer@x.test")
    token = await _invite(world)
    if first == "bind":
        result = await race(
            monkeypatch,
            holder=_as_admin_bind(world, "racer@x.test"),
            pause_in=(schools_module, "_lock_company"),
            pause="after",
            rival=_join(token, person),
        )
    else:
        result = await race(
            monkeypatch,
            holder=_join(token, person),
            pause_in=(schools_module, "_notify_school_event"),
            pause="before",
            rival=_as_admin_bind(world, "racer@x.test"),
        )
        assert result.rival_waited
    assert_no_deadlock(result)
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error
    bound = result.holder.result if first == "bind" else result.rival.result
    assert bound.outcome.value == "already_member"
    async with get_session_factory()() as s:
        assert (
            await s.execute(
                select(func.count())
                .select_from(SchoolMember)
                .where(
                    SchoolMember.school_id == world["company"],
                    SchoolMember.user_id == person["id"],
                )
            )
        ).scalar_one() == 1


@pytest.mark.parametrize("first", ["exclude", "open"])
async def test_an_exclusion_racing_the_opening_of_the_company(
    client: AsyncClient,
    world: dict,
    monkeypatch,
    first: str,
) -> None:
    """The opening holds the school FOR UPDATE; an exclusion either commits
    before it or finds the school open under _lock_company and refuses,
    rolled back whole.

    exclude first: the exclusion stops holding the school. It used to stop
    before the practices, and the opening waited there: right while the block
    row was inserted beside the DELETE and its FK held KEY SHARE on the
    school from then on. BE-116 moved that INSERT after _lock_company, and
    until that lock an opening passes -- the other half of this test."""

    async def opening(session: AsyncSession) -> None:
        await set_school_closed(
            world["company"],
            False,
            await session.get(User, world["admin"]["id"]),
            session,
        )

    if first == "exclude":
        result = await race(
            monkeypatch,
            holder=_as_admin_exclude(world, world["u"]),
            pause_in=(schools_module, "_lock_company"),
            pause="after",
            rival=opening,
        )
        assert_no_deadlock(result)
        assert result.rival_waited
        assert result.holder.committed and result.rival.committed
        assert (await _rows(world["company"], world["u"]))["block"] == "student"
    else:
        result = await race(
            monkeypatch,
            holder=opening,
            pause_in=(admin_schools_module, "record_audit"),
            pause="before",
            rival=_as_admin_exclude(world, world["u"]),
        )
        assert_no_deadlock(result)
        assert result.rival_waited
        assert result.holder.committed, result.holder.error
        assert getattr(result.rival.error, "code", None) == "school_not_closed"
        assert await _rows(world["company"], world["u"]) == {
            "member": "student",
            "block": None,
        }


# ---------------------------------------------------------------------------
# The one reader of Telegram, in the support's signal
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("username", "email", "expected"),
    [
        ("anna", None, "@anna"),
        ("@anna", None, "@anna"),
        ("  anna  ", None, "@anna"),
        ("@", "a@b.test", "a@b.test"),
        ("   ", "a@b.test", "a@b.test"),
        (None, None, "—"),
    ],
    ids=["plain", "with-at", "padded", "lone-at", "blank", "nothing"],
)
def test_the_support_signal_names_a_person_by_the_one_reader(
    username: str | None,
    email: str | None,
    expected: str,
) -> None:
    """support/service.py adds the "@" to the one reader's value: a stored
    "@anna" is "@anna" (it was "@@anna"), a lone "@" falls to the address
    (it was "@@") -- edges a sign-in never writes (Telegram gives the
    username without "@"), reachable by a direct write only."""
    user = User(
        first_name=None,
        last_name=None,
        credentials={"telegram_username": username},
        email=email,
    )
    assert _sender_name(user) == expected
