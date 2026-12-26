# =============================================================================
# VELO -- BE-127, BE-351, BE-387: one rule of a name
# =============================================================================
#
# A master is named by his application (data.profile.display_name), anybody
# else by the account (users.first_name + last_name) -- users/helpers.py.
#
# telegram_id band: 84200-84319.
#
# Every person here has THREE different names -- Telegram's ("TestUser", the
# sign-in helper's), the account's and, a master, the application's -- so an
# answer tells which of them was read. The rows of the state tables:
#   1. the account's name, the helper
#   2. the master's name on every surface; the same person as a participant
#   3. notifications: the letters of one practice carry one name
#   4. chats: a name by the side of the pair; support
#   5. schools: a curator and a master by the application, a student not
#   6. the writers of the application's name; the master's own route
#   7. the account's name: sign-ins, sign-up by mail, PATCH /users/me
#   8. make_master
# The two parts a meeting is registered under are in test_be234_brand_free.py.
# =============================================================================
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.masters.service as masters_service
from app.core.app_links import parse_invite
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.core.exceptions import ForbiddenError
from app.modules.admin.masters.schemas import AdminMasterProfileUpdate
from app.modules.admin.masters.service import edit_master_profile
from app.modules.auth.account import link_telegram
from app.modules.auth.service import upsert_user_on_login
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.service import auto_finalize_practice, auto_start_practice
from app.modules.chats.models import ChatThread
from app.modules.diary.models import DiaryEvent
from app.modules.masters.models import MasterProfile
from app.modules.masters.service import update_master_display_name
from app.modules.payments.service import record_master_ledger, record_user_ledger
from app.modules.practices.models import Practice
from app.modules.practices.service_kind_models import PracticeServiceKind
from app.modules.promos.models import Promo
from app.modules.reports.models import Report
from app.modules.schools.models import School
from app.modules.stream.attendance import decide_one
from app.modules.stream.entry import enter
from app.modules.stream.move import _tell_busy, master_moves
from app.modules.users.helpers import display_name, full_name
from app.modules.users.models import User, UserRole
from app.modules.withdrawals.models import Withdrawal
from tests.be254_world import admin, person, practice, school
from tests.helpers import (
    BOT_TOKEN,
    auth_headers,
    build_init_data,
    fresh_execute,
    full_cleanup_range,
    login_user,
)
from tests.school_race_harness import assert_no_deadlock, race
from tests.stream_world import FakeConnector, World, connect, install

BAND_MIN, BAND_MAX = 84200, 84319

PRACTICES = "/api/v1/practices"
ME = "/api/v1/users/me"
NAME_ROUTE = "/api/v1/masters/me/display-name"
APPLY = "/api/v1/masters/apply"
CHATS = "/api/v1/chats"
_COMMS = "app.modules.chats.router.comms_request"

STUDIO = "Studio Quillon"
ACCOUNT = "Ira Bondar"
NEW_NAME = "Quillon Renamed"
_SLOT = datetime(2031, 6, 7, 10, 0, tzinfo=UTC)


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        band = select(User.id).where(User.telegram_id.between(BAND_MIN, BAND_MAX))
        await db_session.execute(
            delete(ChatThread).where(ChatThread.client_user_id.in_(band))
        )
        await db_session.commit()
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


@pytest.fixture(autouse=True)
def _bot(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "telegram_bot_url", "https://t.me/be127_bot")


def _profile(name: str) -> dict:
    return {"display_name": name, "methods": ["yoga"], "bio": "b"}


async def _master(
    client: AsyncClient,
    n: int = 1,
    first: str | None = "Ira",
    last: str | None = "Bondar",
    *,
    name: str = STUDIO,
    **kw,
) -> dict:
    return await person(
        client, BAND_MIN + n, first, last,
        role=UserRole.MASTER, profile=_profile(name), **kw,
    )


@pytest.fixture
async def master(client: AsyncClient) -> dict:
    return await _master(client)


@pytest.fixture
async def student(client: AsyncClient) -> dict:
    who = await person(client, BAND_MIN + 2, "Olha", "Student")
    async with get_session_factory()() as s:
        await record_user_ledger(
            user_id=who["id"], amount_cents=100_000, reason="test:topup", session=s,
        )
        await s.commit()
    return who


@pytest.fixture
async def boss(client: AsyncClient) -> dict:
    return await admin(client, BAND_MIN)


async def _ok(call, status: int = 200) -> dict:
    resp = await call
    assert resp.status_code == status, resp.text
    return resp.json()


def _refused(resp, status: int, code: str | None = None) -> None:
    assert resp.status_code == status, resp.text
    if code is not None:
        assert resp.json()["error"] == code, resp.text


async def _account(who: dict) -> tuple[str | None, str | None]:
    row = await fresh_execute(
        select(User.first_name, User.last_name).where(User.id == who["id"])
    )
    return tuple(row.one())


async def _data(who: dict) -> dict:
    row = await fresh_execute(
        select(MasterProfile.data).where(MasterProfile.user_id == who["id"])
    )
    return row.scalar_one()


async def _letters(who: dict, field: str) -> dict[str, set[str]]:
    """{type: the values of `field`} of the notifications made to him."""
    rows = await fresh_execute(
        select(OutboxEvent.payload)
        .where(OutboxEvent.event_type == "notification_request")
        .where(OutboxEvent.payload["target_value"].astext == str(who["id"]))
    )
    found: dict[str, set[str]] = {}
    for payload in rows.scalars():
        data = payload.get("action_data") or {}
        if field in data:
            found.setdefault(payload["type"], set()).add(data[field])
    return found


async def _book_one(client: AsyncClient, who: dict, pid: UUID) -> dict:
    return await _ok(
        client.post(
            "/api/v1/bookings", headers=who["h"], json={"practice_id": str(pid)},
        ),
        201,
    )


async def _wait_for_the_only_place(client: AsyncClient, master: dict) -> dict:
    """Two people and a practice of one place: the first holds it (`holder`
    of the answer, with the `booking`), the second waits and is returned."""
    pid = await practice(master, "One place", _SLOT + timedelta(days=2))
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice).where(Practice.id == pid).values(max_participants=1)
        )
        await s.commit()
    holder = await person(client, BAND_MIN + 20, "Lev", "Holder")
    waiting = await person(client, BAND_MIN + 21, "Vira", "Waiting")
    booking = await _book_one(client, holder, pid)
    await _ok(
        client.post(f"{PRACTICES}/{pid}/waitlist", headers=waiting["h"]), 201,
    )
    return {**waiting, "holder": holder, "booking": booking["id"]}


def _names(answer: object, key: str = "master_name") -> list[str | None]:
    """Every value under `key`, however deep."""
    if isinstance(answer, dict):
        own = [answer[key]] if key in answer else []
        return own + [n for v in answer.values() for n in _names(v, key)]
    if isinstance(answer, list):
        return [n for v in answer for n in _names(v, key)]
    return []


# ---------------------------------------------------------------------------
# 1. The account's name
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("first", "last", "full", "shown"),
    [
        ("Ira", "Bondar", "Ira Bondar", "Ira Bondar"),
        ("Ira", None, "Ira", "Ira"),
        (None, "Bondar", "Bondar", "Bondar"),
        ("  Ira ", " Bondar ", "Ira Bondar", "Ira Bondar"),
        (None, None, "", "Участник"),
        ("", "", "", "Участник"),
        ("  ", "\t", "", "Участник"),
    ],
)
def test_the_name_of_an_account(
    first: str | None, last: str | None, full: str, shown: str,
) -> None:
    assert full_name(first, last) == full
    assert display_name(first, last) == shown


# ---------------------------------------------------------------------------
# 2. The master's name on the screens
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("first", "last"),
    [("Ira", "Bondar"), ("Ira", None), (None, None), ("Studio", "Quillon")],
    ids=["other", "one part", "nameless", "the same"],
)
async def test_the_cards_name_the_master_by_his_application(
    client: AsyncClient, student: dict, boss: dict,
    first: str | None, last: str | None,
) -> None:
    """Whatever his account holds, and each of the answers has a name."""
    master = await _master(client, 1, first, last)
    pid = await practice(master, "Quillon hour", _SLOT)
    booked = await _ok(
        client.post(
            "/api/v1/bookings", headers=student["h"], json={"practice_id": str(pid)},
        ),
        201,
    )
    answers = {
        "booking": await _ok(
            client.get(f"/api/v1/bookings/{booked['id']}", headers=student["h"])
        ),
        "own card": await _ok(client.get(f"{PRACTICES}/{pid}", headers=master["h"])),
        "card": await _ok(client.get(f"{PRACTICES}/{pid}", headers=student["h"])),
        "feed": await _ok(
            client.get(
                PRACTICES, headers=student["h"],
                params={"master_id": str(master["id"])},
            )
        ),
        "bookings": await _ok(
            client.get("/api/v1/bookings/me", headers=student["h"])
        ),
        "own list": await _ok(
            client.get("/api/v1/masters/me/practices", headers=master["h"])
        ),
        "admin": await _ok(
            client.get(
                "/api/v1/admin/practices", headers=boss["h"],
                params={"search": "Quillon hour"},
            )
        ),
    }
    for where, answer in answers.items():
        found = _names(answer)
        assert found, where
        assert set(found) == {STUDIO}, where
    public = await _ok(
        client.get(f"/api/v1/masters/{master['id']}", headers=student["h"])
    )
    assert public["display_name"] == STUDIO


async def test_the_answers_of_the_masters_acts_name_him_too(
    client: AsyncClient, master: dict,
) -> None:
    """Create, edit, publish, cancel: the answer used to hold the bare
    first name of the account."""
    made = await _ok(
        client.post(
            PRACTICES, headers=master["h"],
            json={
                "practice_type": "live", "direction": "yoga",
                "difficulty": "beginner", "title": "Quillon act", "description": "x",
                "scheduled_at": _SLOT.isoformat(), "duration_minutes": 60,
                "timezone": "UTC", "is_free": True, "price_cents": 0,
                "max_participants": 5,
            },
        ),
        201,
    )
    url = f"{PRACTICES}/{made['id']}"
    edited = await _ok(client.patch(url, headers=master["h"], json={"title": "Q2"}))
    published = await _ok(
        client.patch(url, headers=master["h"], json={"status": "scheduled"})
    )
    cancelled = await _ok(client.post(f"{url}/cancel", headers=master["h"]))
    assert [r["master_name"] for r in (made, edited, published, cancelled)] == (
        [STUDIO] * 4
    )


async def test_a_master_at_anothers_practice_is_a_participant(
    client: AsyncClient, master: dict,
) -> None:
    """One person, two roles: his account's name in the attendance of the
    other master, his application's on his own card."""
    guest = await _master(client, 3, "Taras", "Guest", name="Taras the Teacher")
    pid = await practice(master, "Quillon hour", _SLOT)
    await _ok(
        client.post(
            "/api/v1/bookings", headers=guest["h"], json={"practice_id": str(pid)},
        ),
        201,
    )
    seen = await _ok(
        client.get(f"{PRACTICES}/{pid}/attendance", headers=master["h"])
    )
    assert _names(seen, "user_display_name") == ["Taras Guest"]
    own = await practice(guest, "Own hour", _SLOT)
    card = await _ok(client.get(f"{PRACTICES}/{own}", headers=master["h"]))
    assert card["master_name"] == "Taras the Teacher"


async def test_a_revoked_master_keeps_his_name(
    client: AsyncClient, student: dict,
) -> None:
    gone = await _master(client, 1, status="suspended")
    pid = await practice(gone, "Old hour", _SLOT, status="completed")
    async with get_session_factory()() as s:
        s.add(
            Booking(
                practice_id=pid, user_id=student["id"],
                status=BookingStatus.ATTENDED.value,
            )
        )
        await s.commit()
    mine = await _ok(client.get("/api/v1/bookings/me", headers=student["h"]))
    assert _names(mine) == [STUDIO]


async def test_the_lists_of_a_person_name_the_master(
    client: AsyncClient, master: dict, student: dict,
) -> None:
    """The purchases and the waiting list, each with the card of a practice."""
    pid = await practice(master, "Quillon hour", _SLOT, price_cents=1000)
    await _book_one(client, student, pid)
    waiting = await _wait_for_the_only_place(client, master)
    for url, who in (
        ("/api/v1/purchases/me", student), ("/api/v1/waitlist/me", waiting),
    ):
        listed = await _ok(client.get(url, headers=who["h"]))
        assert _names(listed) == [STUDIO], url


async def test_a_companys_invoice_names_the_master(
    client: AsyncClient, master: dict, boss: dict,
) -> None:
    """The line of a company event names who held it -- the one place of an
    invoice with a master's name."""
    company = await school(master, "Quillon Co")
    at = datetime(2025, 3, 5, 12, 0, tzinfo=UTC)
    pid = await practice(master, "Company event", at, status="completed")
    kind = "be127_event"
    async with get_session_factory()() as s:
        await s.execute(
            delete(PracticeServiceKind).where(PracticeServiceKind.value == kind)
        )
        s.add(PracticeServiceKind(value=kind, label=kind, billed_per_event=True))
        await s.flush()
        await s.execute(
            update(School).where(School.id == company).values(is_closed=True)
        )
        await s.execute(
            update(Practice)
            .where(Practice.id == pid)
            .values(school_id=company, service_kind=kind)
        )
        await s.commit()
    try:
        detail = await _ok(
            client.get(
                f"/api/v1/admin/finance/invoices/{company}", headers=boss["h"],
                params={"month": "2025-03", "half": 1},
            )
        )
    finally:
        async with get_session_factory()() as s:
            await s.execute(
                update(Practice).where(Practice.id == pid).values(service_kind=None)
            )
            await s.execute(
                delete(PracticeServiceKind).where(PracticeServiceKind.value == kind)
            )
            await s.commit()
    assert _names(detail) == [STUDIO]


async def test_the_admins_lists_name_the_master(
    client: AsyncClient, master: dict, student: dict, boss: dict,
) -> None:
    """The masters' list, the payouts, a report about a master, a promo."""
    async with get_session_factory()() as s:
        s.add(
            Withdrawal(
                user_id=master["id"], amount_cents=5000, fee_cents=100,
                currency="eur", payout_details={"method": "bank", "details": {}},
            )
        )
        await record_master_ledger(
            user_id=master["id"], amount_cents=5000, reason="test:hold",
            is_frozen=True, session=s,
        )
        s.add(
            Report(
                reporter_id=master["id"], target_type="master",
                target_id=master["id"], reason="other",
            )
        )
        code = f"Q{uuid4().hex[:8]}".upper()
        for owner, suffix in ((master["id"], "M"), (None, "C")):
            s.add(
                Promo(
                    code=code + suffix, master_id=owner, discount_percent=10,
                    type="master" if owner else "company",
                    valid_from=datetime.now(UTC),
                )
            )
        await s.commit()

    async def rows(url: str, **params) -> list[dict]:
        body = await _ok(
            client.get(url, headers=boss["h"], params={"limit": 100, **params})
        )
        return body["items"]

    [listed] = await rows("/api/v1/admin/masters/list", search=STUDIO)
    assert (listed["id"], listed["display_name"]) == (str(master["id"]), STUDIO)
    [payout] = await rows("/api/v1/admin/withdrawals", master_id=str(master["id"]))
    assert payout["master_name"] == STUDIO
    # One person, two roles in one row: he reports as a person, and is
    # reported as a master.
    [report] = [
        r for r in await rows("/api/v1/admin/reports")
        if r["target_id"] == str(master["id"])
    ]
    assert (report["reporter_name"], report["target_name"]) == (ACCOUNT, STUDIO)
    promos = {
        r["code"]: r["master_name"] for r in await rows("/api/v1/admin/promos")
        if r["code"].startswith(code)
    }
    assert promos == {code + "M": STUDIO, code + "C": None}


async def test_the_diary_keeps_the_name_it_was_written_with(
    client: AsyncClient, master: dict, student: dict,
) -> None:
    """A new event takes the name of the day; the old one stays."""

    async def _book(title: str) -> None:
        pid = await practice(master, title, _SLOT)
        await _ok(
            client.post(
                "/api/v1/bookings", headers=student["h"],
                json={"practice_id": str(pid)},
            ),
            201,
        )

    await _book("Before")
    await _ok(
        client.patch(NAME_ROUTE, headers=master["h"], json={"display_name": NEW_NAME})
    )
    async with get_session_factory()() as s:
        await s.execute(
            update(Booking)
            .where(Booking.user_id == student["id"])
            .values(status=BookingStatus.CANCELLED.value)
        )
        await s.commit()
    await _book("After")
    rows = await fresh_execute(
        select(DiaryEvent.snapshot).where(DiaryEvent.user_id == student["id"])
    )
    told = {
        (r["practice_title"], r["master_name"])
        for r in rows.scalars()
        if r.get("practice_title")
    }
    assert told == {("Before", STUDIO), ("After", NEW_NAME)}


async def _diary_names(who: dict, title: str) -> dict[str, str]:
    """{kind of the card: the master's name} of his diary about the practice."""
    rows = await fresh_execute(
        select(DiaryEvent.kind, DiaryEvent.snapshot)
        .where(DiaryEvent.user_id == who["id"])
        .where(DiaryEvent.snapshot["practice_title"].astext == title)
    )
    return {kind: snapshot["master_name"] for kind, snapshot in rows}


async def test_each_card_of_the_diary_is_under_his_name(
    client: AsyncClient, master: dict, student: dict,
) -> None:
    """His own cancellation, the master's, the end of a practice, a review --
    each is written by code of its own."""
    left = await practice(master, "Left", _SLOT)
    booked = await _book_one(client, student, left)
    await _ok(client.delete(f"/api/v1/bookings/{booked['id']}", headers=student["h"]))

    dropped = await practice(master, "Dropped", _SLOT + timedelta(days=1))
    await _book_one(client, student, dropped)
    await _ok(client.post(f"{PRACTICES}/{dropped}/cancel", headers=master["h"]))

    held = await practice(
        master, "Held", datetime.now(UTC) - timedelta(hours=2), status="live",
    )
    async with get_session_factory()() as s:
        s.add(
            Booking(
                practice_id=held, user_id=student["id"], joined_at=datetime.now(UTC),
                status=BookingStatus.CONFIRMED.value,
            )
        )
        await s.commit()
        await auto_finalize_practice(held, s)
        await s.commit()
    done = await _diary_names(student, "Held")
    resp = await client.post(
        f"{PRACTICES}/{held}/feedback", headers=student["h"], json={"rating": 9},
    )
    assert resp.status_code in (200, 201), resp.text
    reviewed = await _diary_names(student, "Held")

    of_left = await _diary_names(student, "Left")
    of_dropped = await _diary_names(student, "Dropped")
    assert set(of_left.values()) == {STUDIO} and len(of_left) == 2, of_left
    assert set(of_dropped.values()) == {STUDIO} and len(of_dropped) == 2, of_dropped
    assert len(done) == 1 and len(reviewed) == 2, reviewed
    assert set(reviewed.values()) == {STUDIO}


async def test_the_nearest_bookings_name_the_master(
    client: AsyncClient, master: dict, student: dict,
) -> None:
    pid = await practice(master, "Soon", datetime.now(UTC) + timedelta(days=2))
    await _book_one(client, student, pid)
    soon = await _ok(client.get("/api/v1/bookings/me/upcoming", headers=student["h"]))
    assert _names(soon) == [STUDIO]


async def test_a_group_joined_names_its_master(
    client: AsyncClient, master: dict, student: dict,
) -> None:
    made = await client.post(
        "/api/v1/masters/me/groups", headers=master["h"], json={"name": "Q group"},
    )
    assert made.status_code in (200, 201), made.text
    link = await _ok(
        client.post(
            f"/api/v1/masters/me/groups/{made.json()['id']}/invite",
            headers=master["h"],
        )
    )
    _kind, token = parse_invite(link["invite_url"].rsplit("/", 1)[1])
    joined = await _ok(
        client.post(
            "/api/v1/masters/groups/join", headers=student["h"],
            json={"token": token},
        )
    )
    assert joined["master_name"] == STUDIO


async def test_the_admins_cards_name_the_master(
    client: AsyncClient, master: dict, boss: dict,
) -> None:
    """The master, his request for other methods, his practice, his school
    after each act of the admin on it."""
    await _ok(
        client.post(
            "/api/v1/masters/me/method-change-request", headers=master["h"],
            json={"proposed_methods": ["breathwork"]},
        ),
        201,
    )
    pid = await practice(master, "Quillon hour", _SLOT)
    company = await school(master, "Quillon Co")
    base = "/api/v1/admin"

    async def _get(path: str) -> dict:
        return await _ok(client.get(f"{base}/{path}", headers=boss["h"]))

    assert (await _get(f"masters/{master['id']}"))["display_name"] == STUDIO
    asked = await _get("masters/method-change-requests?limit=100")
    assert [
        i["display_name"] for i in asked["items"]
        if i["user_id"] == str(master["id"])
    ] == [STUDIO]
    assert (await _get(f"practices/{pid}"))["master_name"] == STUDIO

    closed = await _ok(
        client.patch(
            f"{base}/schools/{company}", headers=boss["h"], json={"is_closed": True},
        )
    )
    assert closed["school"]["curator"]["display_name"] == STUDIO
    written = await _ok(
        client.put(
            f"{base}/schools/{company}/requisites", headers=boss["h"],
            json={
                "contact_email": None, "contract_number": "7", "contract_date": None,
            },
        )
    )
    assert written["curator"]["display_name"] == STUDIO


# ---------------------------------------------------------------------------
# 3. Notifications
# ---------------------------------------------------------------------------

_REMINDERS = ("booking.reminder_24h", "booking.reminder_1h", "booking.reminder_10m")


async def test_the_letters_of_a_booking_carry_one_name(
    client: AsyncClient, master: dict, student: dict,
) -> None:
    """BE-351: the confirmation, the reminders made at the booking, the ones
    made anew by a move, the cancellation. The two reminders used to differ:
    one read the first name, the other the whole one."""
    pid = await practice(master, "Quillon hour", _SLOT)
    await _ok(
        client.post(
            "/api/v1/bookings", headers=student["h"], json={"practice_id": str(pid)},
        ),
        201,
    )
    at_booking = await _letters(student, "master_name")
    assert set(at_booking) >= {"booking.confirmed", *_REMINDERS}
    await _ok(
        client.patch(
            f"{PRACTICES}/{pid}", headers=master["h"],
            json={"scheduled_at": (_SLOT + timedelta(days=1)).isoformat()},
        )
    )
    async with get_session_factory()() as s:
        made = await s.execute(
            select(OutboxEvent)
            .where(OutboxEvent.payload["target_value"].astext == str(student["id"]))
            .where(OutboxEvent.payload["type"].astext.in_(_REMINDERS))
        )
        assert len(made.scalars().all()) == 6  # three at the booking, three moved
    await _ok(client.post(f"{PRACTICES}/{pid}/cancel", headers=master["h"]))
    after = await _letters(student, "master_name")
    assert set().union(*after.values()) == {STUDIO}, after


async def test_the_letters_of_a_one_on_one_carry_one_name(
    client: AsyncClient, master: dict, student: dict,
) -> None:
    """BE-387: «Вы теперь ученик», the invitation, the request that expired."""
    link = await _ok(
        client.post("/api/v1/masters/me/students/invite", headers=master["h"])
    )
    _kind, token = parse_invite(link["invite_url"].rsplit("/", 1)[1])
    joined = await _ok(
        client.post(
            "/api/v1/masters/students/join", headers=student["h"],
            json={"token": token},
        )
    )
    assert joined["master_name"] == STUDIO

    body = {
        "practice_type": "one_on_one", "direction": "yoga",
        "difficulty": "beginner", "title": "Just us", "description": "x",
        "scheduled_at": _SLOT.isoformat(), "duration_minutes": 60,
        "timezone": "UTC", "is_free": True, "price_cents": 0,
    }

    async def _published(**over) -> str:
        made = await _ok(
            client.post(PRACTICES, headers=master["h"], json={**body, **over}), 201,
        )
        await _ok(
            client.patch(
                f"{PRACTICES}/{made['id']}", headers=master["h"],
                json={"status": "scheduled"},
            )
        )
        return made["id"]

    await _published(addressee_user_id=str(student["id"]))
    asked = await _published(
        title="Ask me", scheduled_at=(_SLOT + timedelta(days=1)).isoformat(),
    )
    link = await _ok(
        client.post(f"{PRACTICES}/{asked}/one-on-one/link", headers=master["h"]), 201,
    )
    _kind, token = parse_invite(link["url"].rsplit("/", 1)[1])
    await _ok(
        client.post(
            "/api/v1/one-on-one/open", headers=student["h"], json={"token": token},
        )
    )
    await _ok(
        client.post(
            f"{PRACTICES}/{asked}/one-on-one/request", headers=student["h"],
        ),
        201,
    )
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice)
            .where(Practice.id == UUID(asked))
            .values(scheduled_at=datetime.now(UTC) - timedelta(minutes=1))
        )
        await s.commit()
        await auto_start_practice(UUID(asked), s)
        await s.commit()
    letters = await _letters(student, "master_name")
    assert set(letters) >= {
        "practice.one_on_one_assigned", "practice.one_on_one_expired",
    }
    assert set().union(*letters.values()) == {STUDIO}, letters


async def test_the_place_that_came_free_is_offered_under_his_name(
    client: AsyncClient, master: dict,
) -> None:
    waiting = await _wait_for_the_only_place(client, master)
    await _ok(
        client.delete(
            f"/api/v1/bookings/{waiting['booking']}", headers=waiting["holder"]["h"],
        )
    )
    letters = await _letters(waiting, "master_name")
    assert letters["waitlist.spot_available"] == {STUDIO}


async def test_a_master_asks_for_anothers_practice_as_a_person(
    client: AsyncClient, master: dict,
) -> None:
    """The master of the practice reads who asks: the account's name of the
    one who does, though he is a master too -- there he is a participant."""
    guest = await _master(client, 3, "Taras", "Guest", name="Taras the Teacher")
    pid = await practice(master, "Ask me", _SLOT)
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice)
            .where(Practice.id == pid)
            .values(
                practice_type="one_on_one", audience_kind="addressee",
                max_participants=1,
            )
        )
        await s.commit()
    link = await _ok(
        client.post(f"{PRACTICES}/{pid}/one-on-one/link", headers=master["h"]), 201,
    )
    _kind, token = parse_invite(link["url"].rsplit("/", 1)[1])
    await _ok(
        client.post(
            "/api/v1/one-on-one/open", headers=guest["h"], json={"token": token},
        )
    )
    await _ok(
        client.post(f"{PRACTICES}/{pid}/one-on-one/request", headers=guest["h"]),
        201,
    )
    letters = await _letters(master, "requester_name")
    assert letters == {"practice.one_on_one_requested": {"Taras Guest"}}


# -- The meeting of a practice (stream/) --------------------------------------


@pytest.fixture
async def world(
    master: dict, monkeypatch: pytest.MonkeyPatch,
) -> AsyncGenerator[World, None]:
    """The stream tests' world with the master of this file."""
    connect(monkeypatch, main=None, reserve=1)
    connector = FakeConnector()
    install(monkeypatch, connector)
    made = World()
    made.asked = connector
    made.master = master["id"]
    yield made


_ACTIVE = {"connection": "main", "status": "active", "external_id": "x-1"}


async def _told_of(pid: UUID) -> dict[str, set[str]]:
    """{type: the master's names} of the letters of the practice, to anybody."""
    rows = await fresh_execute(
        select(OutboxEvent.payload)
        .where(OutboxEvent.event_type == "notification_request")
        .where(
            OutboxEvent.payload["action_data"]["params"]["practice_id"].astext
            == str(pid)
        )
    )
    found: dict[str, set[str]] = {}
    for payload in rows.scalars():
        name = payload["action_data"]["master_name"]
        found.setdefault(payload["type"], set()).add(name)
    return found


async def test_a_moved_meeting_is_told_under_his_name(
    world: World, student: dict,
) -> None:
    """To the people booked and to the admins."""
    meeting = await world.meeting(**_ACTIVE)
    pid = (await world.row(meeting)).practice_id
    await world.booking(pid, person=student["id"])
    async with get_session_factory()() as s:
        user = await s.get(User, world.master)
        await master_moves(pid, user, s, seen=1)
    assert await _told_of(pid) == {
        "practice.meeting_moved": {STUDIO},
        "practice.meeting_moved_admins": {STUDIO},
    }


async def test_a_move_without_a_place_is_told_under_his_name(world: World) -> None:
    meeting = await world.meeting(**_ACTIVE)
    pid = (await world.row(meeting)).practice_id
    await _tell_busy(pid)
    assert await _told_of(pid) == {"practice.service_busy_admins": {STUDIO}}


async def test_the_host_enters_under_his_name(
    world: World, client: AsyncClient, master: dict,
) -> None:
    """The name the others of the call see, and the answer that asks for the
    meeting anew."""
    meeting = await world.meeting(**_ACTIVE)
    pid = (await world.row(meeting)).practice_id
    async with get_session_factory()() as s:
        # Minutes ahead: the host's door is open.
        await s.execute(
            update(Practice)
            .where(Practice.id == pid)
            .values(scheduled_at=datetime.now(UTC) + timedelta(minutes=5))
        )
        await s.commit()
        await enter(await s.get(Practice, pid), await s.get(User, master["id"]), s)
    [(_, (_, host))] = world.asked.asked("enter")
    assert (host.is_host, host.display_name) == (True, STUDIO)

    lost = await world.meeting(starts=timedelta(days=1), status="no_place")
    pid = (await world.row(lost)).practice_id
    again = await _ok(
        client.post(f"{PRACTICES}/{pid}/meeting/retry", headers=master["h"])
    )
    assert again["master_name"] == STUDIO


async def test_the_attendance_is_told_under_his_name(
    world: World, student: dict,
) -> None:
    """What stream/attendance.py tells a person is a card of his diary, not a
    letter: whether he was there."""
    world.at = datetime.now(UTC)
    meeting = await world.meeting(
        starts=-timedelta(minutes=181), practice="completed", **_ACTIVE,
    )
    pid = (await world.row(meeting)).practice_id
    await world.booking(pid, person=student["id"])
    assert await decide_one(pid) == []  # past the deadline: decided
    rows = await fresh_execute(
        select(DiaryEvent.snapshot).where(DiaryEvent.user_id == student["id"])
    )
    [card] = rows.scalars()
    assert card["master_name"] == STUDIO


async def test_the_applicant_is_named_by_his_application(
    client: AsyncClient, boss: dict,
) -> None:
    who = await person(client, BAND_MIN + 5, "Ira", "Bondar")
    await _ok(client.post(APPLY, headers=who["h"], json=_application(STUDIO)), 201)
    rows = await fresh_execute(
        select(OutboxEvent.payload)
        .where(OutboxEvent.event_type == "notification_request")
        .where(OutboxEvent.payload["action_data"]["applicant_name"].astext != "")
        .order_by(OutboxEvent.id.desc())
        .limit(1)
    )
    assert rows.scalar_one()["action_data"]["applicant_name"] == STUDIO


# ---------------------------------------------------------------------------
# 4. Chats and support
# ---------------------------------------------------------------------------


def _thread(client_id: UUID, operator_id: UUID) -> dict:
    return {
        "id": str(uuid4()), "client": str(client_id), "operator_kind": "user",
        "operator_value": str(operator_id), "assignee": None, "kind": "dm",
        "status": "open", "subject_type": None, "subject_id": None, "title": None,
        "priority": None, "last_message_at": None, "last_message": None,
        "created_at": "2026-09-30T10:00:00+00:00", "revision": 1, "unread": 0,
        "created": True,
    }


@pytest.mark.parametrize("second", ["student", "master", "admin"])
async def test_a_chat_names_each_by_his_side_of_the_pair(
    client: AsyncClient, master: dict, monkeypatch: pytest.MonkeyPatch, second: str,
) -> None:
    """The student sees the application's name of the master, the master the
    account's of the student -- a master or an admin who writes to a master
    is there as a client."""
    if second == "master":
        other = await _master(client, 3, "Taras", "Writer", name="Taras the Teacher")
    else:
        role = UserRole.ADMIN if second == "admin" else UserRole.USER
        other = await person(client, BAND_MIN + 3, "Taras", "Writer", role=role)
    thread = _thread(other["id"], master["id"])
    monkeypatch.setattr(_COMMS, AsyncMock(return_value=thread))
    opened = await _ok(
        client.post(CHATS, headers=other["h"], json={"master_id": str(master["id"])})
    )
    assert opened["peer"]["name"] == STUDIO

    async def _comms(method: str, path: str, **kw) -> dict:
        if path.endswith("unread-counts") or method == "POST":
            return {"counts": {}, "unread": {}}
        mine = kw["params"].get("client") or kw["params"].get("operator")
        side = "client" if "client" in kw["params"] else "operator_value"
        return {
            "items": [thread] if thread[side] == str(mine) else [],
            "next_cursor": None,
        }

    monkeypatch.setattr(_COMMS, _comms)
    if second == "admin":
        monkeypatch.setattr(
            "app.modules.chats.router._unread_by_thread", AsyncMock(return_value={}),
        )
    for viewer, expected in ((other, STUDIO), (master, "Taras Writer")):
        listed = await _ok(client.get(CHATS, headers=viewer["h"]))
        assert [t["peer"]["name"] for t in listed["threads"]] == [expected]


async def test_support_knows_a_master_as_a_person(
    client: AsyncClient, master: dict,
) -> None:
    from app.modules.support.service import _peer_payload

    async with get_session_factory()() as s:
        user = await s.get(User, master["id"])
        assert _peer_payload(user)["name"] == ACCOUNT


# ---------------------------------------------------------------------------
# 5. Schools
# ---------------------------------------------------------------------------


async def test_a_school_names_people_by_their_role_in_it(
    client: AsyncClient, boss: dict, student: dict,
) -> None:
    """The curator and a master by the application, a student by the account
    -- a master who studies there too. The admin finds the school by the name
    shown, the curator's."""
    curator = await _master(client, 6, "Kira", "Head", name="Quillon Curator")
    teacher = await _master(client, 1)
    studying = await _master(client, 3, "Taras", "Pupil", name="Taras the Teacher")
    sid = await school(
        curator, "Q school", masters=[teacher], students=[student, studying],
    )
    base = f"/api/v1/masters/me/schools/{sid}"

    async def _roster(kind: str) -> set[str]:
        body = await _ok(
            client.get(
                f"{base}/members", headers=curator["h"],
                params={"kind": kind, "limit": 100},
            )
        )
        return {i["name"] for i in body["items"]}

    assert await _roster("master") >= {STUDIO}
    assert await _roster("student") == {"Olha Student", "Taras Pupil"}

    async def _found(search: str) -> list[str]:
        body = await _ok(
            client.get(
                "/api/v1/admin/schools", headers=boss["h"], params={"search": search},
            )
        )
        return [i["curator"]["display_name"] for i in body["items"]]

    assert await _found("Quillon Curator") == ["Quillon Curator"]
    assert await _found("Kira Head") == []

    for gone in (teacher, studying):
        resp = await client.delete(f"{base}/members/{gone['id']}", headers=curator["h"])
        assert resp.status_code == 204, resp.text
    journal = await _ok(client.get(f"{base}/journal", headers=curator["h"]))
    told = str(journal)
    assert STUDIO in told and "Taras Pupil" in told and "Quillon Curator" in told
    for other in (ACCOUNT, "Taras the Teacher", "Kira Head"):
        assert other not in told


async def test_a_curator_cancels_a_masters_practice_by_their_names(
    client: AsyncClient,
) -> None:
    """The curator's list of the school's practices names the master; the
    journal line of the cancellation, the curator."""
    curator = await _master(client, 6, "Kira", "Head", name="Quillon Curator")
    teacher = await _master(client, 1)
    sid = await school(curator, "Q school", masters=[teacher])
    pid = await practice(teacher, "Of the school", _SLOT)
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice).where(Practice.id == pid).values(school_id=sid)
        )
        await s.commit()
    base = f"/api/v1/masters/me/schools/{sid}"
    listed = await _ok(client.get(f"{base}/practices/manage", headers=curator["h"]))
    assert _names(listed) == [STUDIO]
    await _ok(client.post(f"{PRACTICES}/{pid}/cancel", headers=curator["h"]))
    journal = await _ok(client.get(f"{base}/journal", headers=curator["h"]))
    [line] = [
        i for i in journal["items"]
        if i["data"].get("practice_title") == "Of the school"
    ]
    assert line["data"]["actor_name"] == "Quillon Curator"


# ---------------------------------------------------------------------------
# 6. The application's name: three writers and the master's route
# ---------------------------------------------------------------------------


def _application(name: object) -> dict:
    return {
        "profile": {"display_name": name},
        "experience": {"methods": ["yoga"], "experience_years": 3},
    }


_BAD = {
    "empty": "", "blank": " \t ", "null": None, "NUL": "a\x00b", "long": "x" * 101,
}


@pytest.mark.parametrize("bad", _BAD.values(), ids=_BAD)
@pytest.mark.parametrize("writer", ["application", "route", "admin"])
async def test_no_writer_takes_a_bad_name(
    client: AsyncClient, boss: dict, writer: str, bad: str | None,
) -> None:
    """422, and nothing is written -- the same for each of the three."""
    if writer == "application":
        who = await person(client, BAND_MIN + 5, "Ira", "Bondar")
        resp = await client.post(APPLY, headers=who["h"], json=_application(bad))
        _refused(resp, 422)
        rows = await fresh_execute(
            select(MasterProfile).where(MasterProfile.user_id == who["id"])
        )
        assert rows.scalar_one_or_none() is None
        return
    who = await _master(client)
    url, headers = (
        (NAME_ROUTE, who["h"])
        if writer == "route"
        else (f"/api/v1/admin/masters/{who['id']}/profile", boss["h"])
    )
    _refused(await client.patch(url, headers=headers, json={"display_name": bad}), 422)
    assert (await _data(who))["profile"] == _profile(STUDIO)


@pytest.mark.parametrize("name", ["  Ira  ", "I", "x" * 100])
async def test_the_master_writes_his_name(
    client: AsyncClient, master: dict, student: dict, name: str,
) -> None:
    """Cut at its edges; twice is the same; his account's name, his other
    fields stay; the next card and the next letter carry it."""
    for _ in range(2):
        body = await _ok(
            client.patch(NAME_ROUTE, headers=master["h"], json={"display_name": name})
        )
        assert body["display_name"] == name.strip()
    assert await _data(master) == {
        "account": {"status": "verified"}, "profile": _profile(name.strip()),
    }
    assert await _account(master) == ("Ira", "Bondar")
    pid = await practice(master, "Quillon hour", _SLOT)
    card = await _ok(client.get(f"{PRACTICES}/{pid}", headers=student["h"]))
    assert card["master_name"] == name.strip()
    await _ok(
        client.post(
            "/api/v1/bookings", headers=student["h"], json={"practice_id": str(pid)},
        ),
        201,
    )
    letters = await _letters(student, "master_name")
    assert letters["booking.confirmed"] == {name.strip()}


async def test_the_body_of_the_route_is_the_name(
    client: AsyncClient, master: dict,
) -> None:
    _refused(await client.patch(NAME_ROUTE, headers=master["h"], json={}), 422)
    assert (await _data(master))["profile"]["display_name"] == STUDIO


async def test_the_route_is_the_masters(client: AsyncClient) -> None:
    body = {"display_name": NEW_NAME}
    _refused(await client.patch(NAME_ROUTE, json=body), 401)
    nobody = await person(client, BAND_MIN + 5)
    _refused(await client.patch(NAME_ROUTE, headers=nobody["h"], json=body), 403)
    pending = await person(
        client, BAND_MIN + 6, role=UserRole.MASTER, profile=_profile(STUDIO),
        status="pending",
    )
    _refused(
        await client.patch(NAME_ROUTE, headers=pending["h"], json=body),
        403, "master_profile_not_verified",
    )
    assert (await _data(pending))["profile"]["display_name"] == STUDIO


async def test_a_master_revoked_before_the_lock_writes_nothing(
    client: AsyncClient,
) -> None:
    """The route has let him in, then he is revoked: the check is made again
    under the lock."""
    gone = await _master(client, 1, status="suspended")
    async with get_session_factory()() as s:
        with pytest.raises(ForbiddenError) as refused:
            await update_master_display_name(gone["id"], NEW_NAME, s)
        await s.rollback()
    assert refused.value.code == "master_profile_not_verified"
    assert (await _data(gone))["profile"]["display_name"] == STUDIO


@pytest.mark.parametrize("first", ["master", "admin"])
async def test_the_master_and_the_admin_at_once(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch, master: dict, boss: dict,
    first: str,
) -> None:
    """The master's name and the admin's edit of the methods of his profile,
    either first: one waits for the other's row, and both are written -- the
    data is one JSON, so a writer without the lock would put back what it had
    read."""

    async def by_master(session: AsyncSession):
        return await update_master_display_name(master["id"], NEW_NAME, session)

    async def by_admin(session: AsyncSession):
        return await edit_master_profile(
            master["id"],
            AdminMasterProfileUpdate(phone="+380001112233"),
            await session.get(User, boss["id"]),
            session,
        )

    if first == "master":
        # Held after his name is on the row and not committed.
        result = await race(
            monkeypatch, holder=by_master, rival=by_admin,
            pause_in=(masters_service, "_lock_own_profile"), pause="after",
        )
    else:
        import app.modules.admin.masters.service as admin_service

        result = await race(
            monkeypatch, holder=by_admin, rival=by_master,
            pause_in=(admin_service, "record_audit"),
        )
    assert_no_deadlock(result)
    assert result.holder.committed and result.rival.committed, result
    assert result.rival_waited
    written = (await _data(master))["profile"]
    assert (written["display_name"], written["phone"]) == (NEW_NAME, "+380001112233")


# ---------------------------------------------------------------------------
# 7. The account's name: sign-ins, sign-up, the person's own edit
# ---------------------------------------------------------------------------


def _telegram(tid: int, **over) -> dict:
    return {"id": tid, "first_name": "Tele", "last_name": "Gram", **over}


async def _sign_in(tid: int, **over) -> tuple[str | None, str | None]:
    async with get_session_factory()() as s:
        user = await upsert_user_on_login(_telegram(tid, **over), s)
        await s.commit()
        await s.refresh(user)
        return user.first_name, user.last_name


@pytest.mark.parametrize(
    ("before", "expected"),
    [
        (("Ira", "Bondar"), ("Ira", "Bondar")),
        (("Ira", None), ("Ira", None)),
        ((None, None), (None, None)),
    ],
    ids=["own", "no last name", "empty"],
)
async def test_a_sign_in_leaves_the_name(
    before: tuple, expected: tuple,
) -> None:
    """BE-127: Telegram's name is taken once, by a new account; a later sign-in
    -- with another name -- changes nothing, an empty one too."""
    tid = BAND_MIN + 10
    assert await _sign_in(tid) == ("Tele", "Gram")
    async with get_session_factory()() as s:
        await s.execute(
            update(User)
            .where(User.telegram_id == tid)
            .values(first_name=before[0], last_name=before[1])
        )
        await s.commit()
    assert await _sign_in(tid, first_name="Other", last_name="Name") == expected


async def test_a_name_set_by_the_person_outlives_the_sign_in(
    client: AsyncClient,
) -> None:
    """The defect of the card, through the doors: PATCH, then Telegram again."""
    tid = BAND_MIN + 11
    auth = await login_user(client, telegram_id=tid, first_name="Tele")
    who = {"id": UUID(auth["user"]["id"]), "h": auth_headers(auth["session_token"])}
    await _ok(
        client.patch(
            ME, headers=who["h"], json={"first_name": " Ira ", "last_name": "Bondar"},
        )
    )
    again = await login_user(client, telegram_id=tid, first_name="Tele")
    assert again["user"]["first_name"] == "Ira"
    assert await _account(who) == ("Ira", "Bondar")


async def test_a_second_tab_that_says_i_am_new_leaves_the_name(
    client: AsyncClient,
) -> None:
    """Two tabs hold one unknown Telegram; the first makes the account and
    the person names himself; the second signs in to it."""
    init = {"id": BAND_MIN + 12, "first_name": "Tele", "username": "tele"}
    tabs = []
    with patch.object(settings, "telegram_bot_token", BOT_TOKEN):
        for _ in range(2):
            held = await client.post(
                "/api/v1/auth/telegram", json={"init_data": build_init_data(init)},
            )
            _refused(held, 409, "telegram_unknown")
            tabs.append(held.json()["pending"])
    first, second = tabs
    url = "/api/v1/auth/telegram/pending/new"
    made = await _ok(client.post(url, json={"pending": first}))
    headers = auth_headers(made["session_token"])
    await _ok(client.patch(ME, headers=headers, json={"first_name": "Ira"}))
    again = await _ok(client.post(url, json={"pending": second}))
    assert again["user"]["id"] == made["user"]["id"]
    assert again["user"]["first_name"] == "Ira"


async def test_a_telegram_linked_to_an_account_leaves_its_name(
    client: AsyncClient,
) -> None:
    who = await person(client, BAND_MIN + 13, "Ira", "Bondar")
    async with get_session_factory()() as s:
        user = await s.get(User, who["id"])
        user.telegram_id = None
        await s.flush()
        await link_telegram(
            s, user, telegram_id=BAND_MIN + 13, username="tele", first_name="Tele",
        )
        await s.commit()
    assert await _account(who) == ("Ira", "Bondar")
    assert await _sign_in(BAND_MIN + 13) == ("Ira", "Bondar")


@pytest.mark.parametrize("bad", _BAD.values(), ids=_BAD)
async def test_a_person_does_not_empty_his_name(
    client: AsyncClient, bad: str | None,
) -> None:
    who = await person(client, BAND_MIN + 5, "Ira", "Bondar")
    resp = await client.patch(ME, headers=who["h"], json={"first_name": bad})
    _refused(resp, 422)
    if bad is not None:  # a last name is cleared by null, by nothing else
        _refused(
            await client.patch(ME, headers=who["h"], json={"last_name": bad}), 422,
        )
    assert await _account(who) == ("Ira", "Bondar")


async def test_a_last_name_is_cleared_by_null(client: AsyncClient) -> None:
    who = await person(client, BAND_MIN + 5, "Ira", "Bondar")
    await _ok(client.patch(ME, headers=who["h"], json={"last_name": None}))
    assert await _account(who) == ("Ira", None)
    await _ok(client.patch(ME, headers=who["h"], json={"timezone": "Europe/Kyiv"}))
    assert await _account(who) == ("Ira", None)


@pytest.mark.parametrize("bad", _BAD.values(), ids=_BAD)
async def test_a_sign_up_by_mail_has_a_name(
    client: AsyncClient, bad: str | None,
) -> None:
    resp = await client.post(
        "/api/v1/auth/email/register/start",
        json={
            "address": "be127@tests.example.com", "password": "correct-horse-9",
            "first_name": bad, "language": "ru", "timezone": "Europe/Kyiv",
        },
    )
    _refused(resp, 422)
    assert "first_name" in resp.text


async def test_a_sign_up_by_mail_without_the_field_makes_nobody(
    client: AsyncClient,
) -> None:
    async def _people() -> int:
        rows = await fresh_execute(select(func.count()).select_from(User))
        return rows.scalar_one()

    before = await _people()
    address = "be127-nameless@tests.example.com"
    resp = await client.post(
        "/api/v1/auth/email/register/start",
        json={
            "address": address, "password": "correct-horse-9",
            "language": "ru", "timezone": "Europe/Kyiv",
        },
    )
    _refused(resp, 422)
    assert "first_name" in resp.text and "attempt" not in resp.json()
    assert await _people() == before
    rows = await fresh_execute(select(User.id).where(User.email == address))
    assert rows.scalar_one_or_none() is None


async def test_the_masters_own_edit_of_the_account_is_not_his_masters_name(
    client: AsyncClient, master: dict,
) -> None:
    await _ok(client.patch(ME, headers=master["h"], json={"first_name": "Iryna"}))
    assert await _account(master) == ("Iryna", "Bondar")
    assert (await _data(master))["profile"]["display_name"] == STUDIO


# ---------------------------------------------------------------------------
# 8. make_master
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("first", "last", "expected"),
    [
        ("Ira", "Bondar", "Ira Bondar"),
        ("Ira", None, "Ira"),
        (None, "Bondar", "Bondar"),
        ("x" * 100, "y" * 100, "x" * 100 + " " + "y" * 100),
    ],
    ids=["whole", "first", "last", "over the limit"],
)
async def test_a_person_made_a_master_keeps_his_whole_name(
    client: AsyncClient, boss: dict, first: str | None, last: str | None,
    expected: str,
) -> None:
    """BE-351: the surname was lost here. A second time is a 409, and the
    name is not written again."""
    who = await person(client, BAND_MIN + 5, first, last)
    url = f"/api/v1/admin/users/{who['id']}/make-master"
    await _ok(client.post(url, headers=boss["h"]))
    assert (await _data(who))["profile"]["display_name"] == expected
    _refused(await client.post(url, headers=boss["h"]), 409, "already_master")


@pytest.mark.parametrize(("first", "last"), [(None, None), ("", ""), (" ", "\t")])
async def test_a_nameless_person_is_not_made_a_master(
    client: AsyncClient, boss: dict, first: str | None, last: str | None,
) -> None:
    who = await person(client, BAND_MIN + 5, first, last)
    url = f"/api/v1/admin/users/{who['id']}/make-master"
    _refused(await client.post(url, headers=boss["h"]), 409, "account_name_missing")
    rows = await fresh_execute(
        select(User.role, MasterProfile.user_id)
        .outerjoin(MasterProfile, MasterProfile.user_id == User.id)
        .where(User.id == who["id"])
    )
    assert tuple(rows.one()) == (UserRole.USER.value, None)


async def test_a_revoked_master_made_again_keeps_the_name_of_his_profile(
    client: AsyncClient, boss: dict,
) -> None:
    """The profile is there: its name is the master's own, and a nameless
    account is no obstacle."""
    who = await person(
        client, BAND_MIN + 5, None, None, profile=_profile(STUDIO),
        status="suspended",
    )
    url = f"/api/v1/admin/users/{who['id']}/make-master"
    await _ok(client.post(url, headers=boss["h"]))
    data = await _data(who)
    assert data["profile"]["display_name"] == STUDIO
    assert data["account"]["status"] == "verified"
