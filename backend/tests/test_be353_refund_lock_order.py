# =============================================================================
# VELO -- BE-353: a refund takes the buyer's row before the ledgers' owners
# =============================================================================
# Band 80140-80179 (the BE-353 handoff, telegram_id_bands.py).
#
# A purchase takes its buyer's users row FOR UPDATE and then the ledgers'
# owners (payments/purchase.py LOCKS). A refund took the owners -- the
# master's profile FOR UPDATE -- and then the buyer's row: the wallet
# (record_user_ledger) and the KEY SHARE of every row referencing the buyer
# (the master's "Возврат" row, the diary). The same person cancelling one
# place and buying another of the same master was a 40P01. Every refund
# now takes the buyers first (payments/service.py lock_buyers).
#
# One race per path of a refund against that purchase, in both orders --
# the refund holding the owners while the purchase comes, the purchase
# holding the buyer while the refund comes: an early cancel, a late cancel
# (early_finalize_booking: the caller's diary row is the buyer's), the
# master's cancel of the practice, a block by the master, a block in a
# school (against a purchase of the same master's practice outside the
# school). Then two cancels of practices with buyers in common, in opposite
# orders; and the axes: an empty set takes nothing, a repeated refund takes
# nothing, a buyer who is an owner too.
# =============================================================================

from collections.abc import AsyncGenerator, Callable
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import event, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.admin.masters.service as admin_masters_module
import app.modules.payments.purchase as purchase_module
import app.modules.payments.refund as refund_module
from app.core.config import settings
from app.core.database import get_engine, get_session_factory
from app.modules.admin.masters.schemas import AdminMasterProfileUpdate
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.service import cancel_booking, create_booking
from app.modules.masters.groups_models import MasterStudent
from app.modules.masters.groups_service import block_student
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import (
    CompanyLedger,
    MasterLedger,
    Purchase,
    PurchaseStatus,
    UserLedger,
)
from app.modules.payments.refund import refund_booking
from app.modules.payments.service import lock_buyers, record_user_ledger
from app.modules.practices.cancel_service import cancel_practice
from app.modules.practices.models import Practice
from app.modules.schools.models import School, SchoolMember, SchoolMemberKind
from app.modules.schools.service import block_school_member
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 80140, 80179

BOOKINGS = "/api/v1/bookings"
PRACTICES = "/api/v1/practices"
PLATFORM = 15
PRICE = 10_000
TOPUP = 100_000


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


async def _clean(session: AsyncSession) -> None:
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
    await session.commit()


@pytest.fixture(autouse=True)
async def _cleanup(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncGenerator[None, None]:
    monkeypatch.setattr(settings, "platform_share_percent", PLATFORM)
    await _clean(db_session)
    yield
    await _clean(db_session)


async def _person(
    client: AsyncClient,
    n: int,
    *,
    master: bool = False,
    name: str = "P",
) -> dict:
    auth = await login_user(client, telegram_id=BAND_MIN + n, first_name=name)
    uid = UUID(auth["user"]["id"])
    if master:
        async with get_session_factory()() as s:
            (await s.get(User, uid)).role = UserRole.MASTER.value
            s.add(
                MasterProfile(
                    user_id=uid,
                    data={"account": {"status": "verified"}, "profile": {"bio": "m"}},
                )
            )
            await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    """Masters M and N, curator C (a master too), buyers U and V, topped up."""
    world = {
        "m": await _person(client, 1, master=True, name="Iryna"),
        "n": await _person(client, 2, master=True, name="Taras"),
        "c": await _person(client, 3, master=True, name="Sofiia"),
        "u": await _person(client, 4, name="Pavlo"),
        "v": await _person(client, 5, name="Marta"),
    }
    for who in ("u", "v", "c"):
        async with get_session_factory()() as s:
            await record_user_ledger(
                user_id=world[who]["id"],
                amount_cents=TOPUP,
                reason="test:topup",
                session=s,
            )
            await s.commit()
    return world


async def _school(curator: dict, share: int = 10) -> UUID:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=curator["id"],
            name=f"S{uuid4().hex[:8]}",
            share_percent=share,
        )
        s.add(school)
        await s.commit()
        return school.id


async def _practice(
    client: AsyncClient,
    master: dict,
    *,
    school_id: UUID | None = None,
    hours_ahead: int = 168,
) -> UUID:
    """A scheduled paid practice of the master, created as he creates one;
    the school is put on the row afterwards (a public practice of it)."""
    body = {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": f"BE-353 {uuid4().hex[:8]}",
        "scheduled_at": (datetime.now(UTC) + timedelta(hours=hours_ahead)).isoformat(),
        "duration_minutes": 60,
        "timezone": "UTC",
        "is_free": False,
        "price_cents": PRICE,
    }
    resp = await client.post(PRACTICES, json=body, headers=master["h"])
    assert resp.status_code == 201, resp.text
    practice_id = UUID(resp.json()["id"])
    resp = await client.patch(
        f"{PRACTICES}/{practice_id}",
        json={"status": "scheduled"},
        headers=master["h"],
    )
    assert resp.status_code == 200, resp.text
    if school_id is not None:
        async with get_session_factory()() as s:
            await s.execute(
                update(Practice)
                .where(Practice.id == practice_id)
                .values(school_id=school_id)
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


async def _statuses(practice_id: UUID, person: dict) -> list[str]:
    async with get_session_factory()() as s:
        return sorted(
            (
                await s.execute(
                    select(Booking.status).where(
                        Booking.practice_id == practice_id,
                        Booking.user_id == person["id"],
                    )
                )
            ).scalars()
        )


async def _wallet(person: dict) -> int:
    async with get_session_factory()() as s:
        return (await s.get(User, person["id"])).balance_cents


# ---------------------------------------------------------------------------
# The calls
# ---------------------------------------------------------------------------


def _buy(person: dict, practice_id: UUID):
    async def call(session: AsyncSession) -> None:
        await create_booking(
            await session.get(User, person["id"]), practice_id, session
        )

    return call


def _cancel(person: dict, booking_id: UUID):
    async def call(session: AsyncSession) -> None:
        await cancel_booking(booking_id, await session.get(User, person["id"]), session)

    return call


def _cancel_practice(master: dict, practice_id: UUID, *, heap_order: bool = False):
    """heap_order: the practice's bookings are read in the order they were
    written -- the plan a small bookings table gets (a sequential scan) --
    and not in the order of the partial unique index (practice_id, user_id)
    the planner picks on a large one, which hands every loop its buyers by
    user_id. The loop has no ORDER BY: its order is the plan's."""

    async def call(session: AsyncSession) -> None:
        if heap_order:
            await session.execute(text("SET LOCAL enable_indexscan = off"))
            await session.execute(text("SET LOCAL enable_bitmapscan = off"))
        await cancel_practice(
            practice_id, await session.get(User, master["id"]), session
        )

    return call


def _block_by_master(master: dict, student: dict):
    async def call(session: AsyncSession) -> None:
        await block_student(master["id"], student["id"], session)

    return call


def _block_in_school(curator: dict, school_id: UUID, student: dict):
    async def call(session: AsyncSession) -> None:
        await block_school_member(
            curator["id"],
            school_id,
            student["id"],
            session,
            actor=await session.get(User, curator["id"]),
        )

    return call


# ---------------------------------------------------------------------------
# A refund of each path against a purchase by the same buyer of the same master
# ---------------------------------------------------------------------------

PATHS = [
    "early_cancel",
    "late_cancel",
    "practice_cancel",
    "master_block",
    "school_block",
]


async def _path(client: AsyncClient, world: dict, path: str) -> tuple:
    """U's places on M's practices for the path to refund, and the call that
    refunds them: (refund call, the practices refunded)."""
    m, u = world["m"], world["u"]
    if path == "early_cancel":
        practice = await _practice(client, m)
        return _cancel(u, await _book(client, u, practice)), [practice]
    if path == "late_cancel":
        practice = await _practice(client, m, hours_ahead=1)
        return _cancel(u, await _book(client, u, practice)), [practice]
    if path == "practice_cancel":
        practice = await _practice(client, m)
        await _book(client, u, practice)
        return _cancel_practice(m, practice), [practice]
    if path == "master_block":
        # Two places of the student: one buyer, two refunds (the repeat).
        # The student is tagged -- his master_student row exists, so the
        # block's upsert updates it and takes nothing on his users row
        # (an INSERT would: the FK's KEY SHARE, before everything else).
        first, second = await _practice(client, m), await _practice(client, m)
        await _book(client, u, first)
        await _book(client, u, second)
        async with get_session_factory()() as s:
            s.add(MasterStudent(master_id=m["id"], student_user_id=u["id"], tag="t"))
            await s.commit()
        return _block_by_master(m, u), [first, second]
    assert path == "school_block"
    # Green before BE-353 too, measured: the block's SchoolBlock row
    # references the student, and its INSERT takes KEY SHARE on his users
    # row before the practices -- so the purchase waits for the block at
    # that row in either order. Kept as the race of this path: the buyers
    # are taken for it by the same lock_refund_owners.
    school = await _school(world["c"])
    practice = await _practice(client, m, school_id=school)
    async with get_session_factory()() as s:
        s.add(
            SchoolMember(
                school_id=school,
                user_id=u["id"],
                kind=SchoolMemberKind.STUDENT.value,
            )
        )
        await s.commit()
    await _book(client, u, practice)
    return _block_in_school(world["c"], school, u), [practice]


@pytest.mark.parametrize("first", ["refund", "purchase"])
@pytest.mark.parametrize("path", PATHS)
async def test_a_refund_and_a_purchase_of_the_same_buyer_do_not_deadlock(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
    path: str,
    first: str,
) -> None:
    """refund first: the refund stops once it holds the ledgers' owners
    (after lock_ledger_owners); U buys a place on M's other practice --
    outside any school -- and must wait for U's row, which the refund took
    before the owners. Taken after them, the purchase would hold U's row
    FOR UPDATE and wait for M's profile while the refund waits for U's row:
    40P01.

    purchase first: the purchase stops holding U's row, before the owners;
    the refund comes and must wait for U's row before it takes M's profile.
    Taken after the owners, the refund would hold M's profile and wait for
    U's row while the purchase waits for M's profile: 40P01."""
    u = world["u"]
    refund, refunded = await _path(client, world, path)
    other = await _practice(client, world["m"])

    if first == "refund":
        result = await race(
            monkeypatch,
            holder=refund,
            pause_in=(refund_module, "lock_ledger_owners"),
            pause="after",
            rival=_buy(u, other),
        )
    else:
        result = await race(
            monkeypatch,
            holder=_buy(u, other),
            pause_in=(purchase_module, "lock_ledger_owners"),
            pause="before",
            rival=refund,
        )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error
    assert await _statuses(other, u) == [BookingStatus.CONFIRMED.value]
    for practice in refunded:
        assert await _statuses(practice, u) == [BookingStatus.CANCELLED.value]
        assert await _ledgers_sum(practice) == 0
    assert await _ledgers_sum(other) == 0


@pytest.mark.parametrize("first", ["m", "n"])
async def test_two_cancels_of_practices_with_buyers_in_common_do_not_deadlock(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
    first: str,
) -> None:
    """M cancels his practice, N hers; U and V hold a place on both, booked
    in opposite orders, and each loop reads them in that order (heap_order).
    Refund by refund in the order of their loops, the holder -- stopped
    after its first refund -- would hold one buyer's row and want the
    other's, which the rival took first: 40P01. Every buyer is taken,
    sorted, before the first refund (lock_refund_owners)."""
    m, n, u, v = world["m"], world["n"], world["u"], world["v"]
    practice_m = await _practice(client, m)
    practice_n = await _practice(client, n)
    await _book(client, u, practice_m)
    await _book(client, v, practice_m)
    await _book(client, v, practice_n)
    await _book(client, u, practice_n)
    cancels = {
        "m": _cancel_practice(m, practice_m, heap_order=True),
        "n": _cancel_practice(n, practice_n, heap_order=True),
    }
    second = "n" if first == "m" else "m"

    result = await race(
        monkeypatch,
        holder=cancels[first],
        pause_in=(refund_module, "refund_booking"),
        pause="after",
        rival=cancels[second],
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error
    for practice in (practice_m, practice_n):
        for person in (u, v):
            assert await _statuses(practice, person) == [BookingStatus.CANCELLED.value]
        assert await _ledgers_sum(practice) == 0
    assert await _wallet(u) == TOPUP
    assert await _wallet(v) == TOPUP


# ---------------------------------------------------------------------------
# The admin renames a curator while he buys or cancels in his own school
# ---------------------------------------------------------------------------
# edit_master_profile wrote the name -- an UPDATE of the users row -- after
# taking the profile FOR UPDATE. A curator buying a place in his own school
# holds his row FOR UPDATE and waits for his profile (an owner); cancelling
# one, he now holds it FOR NO KEY UPDATE (lock_buyers) and waits the same:
# 40P01 either way. The edit takes the row first (users -> master_profiles).


def _rename(person: dict, admin: dict, **fields):
    async def call(session: AsyncSession) -> None:
        await admin_masters_module.edit_master_profile(
            person["id"],
            AdminMasterProfileUpdate(**fields),
            await session.get(User, admin["id"]),
            session,
        )

    return call


@pytest.mark.parametrize("first", ["rename", "money"])
@pytest.mark.parametrize("money", ["purchase", "refund"])
async def test_a_rename_and_the_curators_own_money_do_not_deadlock(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
    money: str,
    first: str,
) -> None:
    """rename first: the edit stops before its audit row -- before the
    flush that writes the name -- holding the profile (and, now, the row);
    C buys or cancels and must wait at his row, before the owners.

    money first: the purchase stops holding C's row FOR UPDATE, the refund
    holding it FOR NO KEY UPDATE, both before the owners; the edit comes
    and must wait at C's row, before the profile."""
    c, m = world["c"], world["m"]
    school = await _school(c)
    practice = await _practice(client, m, school_id=school)
    if money == "purchase":
        money_call = _buy(c, practice)
        money_pause = (purchase_module, "lock_ledger_owners")
    else:
        money_call = _cancel(c, await _book(client, c, practice))
        money_pause = (refund_module, "lock_ledger_owners")
    rename = _rename(c, m, first_name="Renamed")

    if first == "rename":
        result = await race(
            monkeypatch,
            holder=rename,
            pause_in=(admin_masters_module, "record_audit"),
            pause="before",
            rival=money_call,
        )
    else:
        result = await race(
            monkeypatch,
            holder=money_call,
            pause_in=money_pause,
            pause="before",
            rival=rename,
        )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error
    async with get_session_factory()() as s:
        assert (await s.get(User, c["id"])).first_name == "Renamed"
    expected = (
        BookingStatus.CONFIRMED if money == "purchase" else BookingStatus.CANCELLED
    )
    assert await _statuses(practice, c) == [expected.value]
    assert await _ledgers_sum(practice) == 0


@pytest.mark.parametrize(
    ("fields", "rows"),
    [({"bio": "Нове"}, 0), ({"first_name": "Nova"}, 1), ({"last_name": "Nova"}, 1)],
)
async def test_a_profile_edit_takes_the_row_only_for_a_name(
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
    fields: dict,
    rows: int,
) -> None:
    """Without a name the edit does not write the users row and does not
    take it; with one it takes it once, and the name is written."""
    taken: list[UUID] = []
    real = admin_masters_module.lock_user_row

    async def spy(session, user_id):
        taken.append(user_id)
        return await real(session, user_id)

    monkeypatch.setattr(admin_masters_module, "lock_user_row", spy)
    c = world["c"]
    async with get_session_factory()() as s:
        await _rename(c, world["m"], **fields)(s)
        await s.commit()
    assert taken == [c["id"]] * rows
    async with get_session_factory()() as s:
        user = await s.get(User, c["id"])
        profile = await s.get(MasterProfile, c["id"])
    assert (user.first_name, user.last_name or None) == (
        fields.get("first_name", "Sofiia"),
        fields.get("last_name"),
    )
    assert profile.data["profile"].get("bio") == fields.get("bio", "m")


# ---------------------------------------------------------------------------
# The axes: emptiness, the repeat, a buyer who is an owner too
# ---------------------------------------------------------------------------


def _watch_statements() -> tuple[list[str], Callable[[], None]]:
    statements: list[str] = []

    def seen(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    engine = get_engine().sync_engine
    event.listen(engine, "before_cursor_execute", seen)

    def stop() -> None:
        event.remove(engine, "before_cursor_execute", seen)

    return statements, stop


async def test_an_empty_set_of_buyers_takes_nothing() -> None:
    statements, stop = _watch_statements()
    try:
        async with get_session_factory()() as s:
            await lock_buyers(user_ids=set(), session=s)
            await s.rollback()
    finally:
        stop()
    assert statements == []


async def test_a_cancel_of_a_practice_without_bookings_takes_no_buyer(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """No booking to refund: no buyer is taken, and the cancel commits."""
    taken: list[set] = []
    real = refund_module.lock_buyers

    async def spy(*, user_ids, session):
        taken.append(set(user_ids))
        await real(user_ids=user_ids, session=session)

    monkeypatch.setattr(refund_module, "lock_buyers", spy)
    practice = await _practice(client, world["m"])
    async with get_session_factory()() as s:
        await _cancel_practice(world["m"], practice)(s)
        await s.commit()
    assert taken == []
    async with get_session_factory()() as s:
        assert (await s.get(Practice, practice)).status == "cancelled"


async def test_a_repeated_refund_takes_no_buyer(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A refund of a purchase no longer pending returns before any lock: the
    buyer is taken once, by the refund that moves the money."""
    taken: list[set] = []
    real = refund_module.lock_buyers

    async def spy(*, user_ids, session):
        taken.append(set(user_ids))
        await real(user_ids=user_ids, session=session)

    monkeypatch.setattr(refund_module, "lock_buyers", spy)
    u = world["u"]
    practice = await _practice(client, world["m"])
    booking_id = await _book(client, u, practice)
    async with get_session_factory()() as s:
        booking = await s.get(Booking, booking_id)
        booking.status = BookingStatus.CANCELLED.value
        held = await s.get(Practice, practice)
        first = await refund_booking(booking=booking, practice=held, session=s)
        again = await refund_booking(booking=booking, practice=held, session=s)
        await s.commit()
    assert taken == [{u["id"]}]
    assert first.status == again.status == PurchaseStatus.REFUNDED.value
    assert await _wallet(u) == TOPUP
    assert await _ledgers_sum(practice) == 0


async def test_a_buyer_who_curates_the_school_is_refunded(
    client: AsyncClient,
    world: dict,
) -> None:
    """C buys a place on M's practice in C's own school: the buyer is an
    owner too -- his row taken FOR NO KEY UPDATE, then FOR KEY SHARE among
    the owners, by the same transaction. The cancel commits, the money
    comes back whole."""
    c = world["c"]
    school = await _school(c)
    practice = await _practice(client, world["m"], school_id=school)
    booking_id = await _book(client, c, practice)
    async with get_session_factory()() as s:
        await _cancel(c, booking_id)(s)
        await s.commit()
    assert await _statuses(practice, c) == [BookingStatus.CANCELLED.value]
    assert await _wallet(c) == TOPUP
    assert await _ledgers_sum(practice) == 0
    async with get_session_factory()() as s:
        purchase = (
            await s.execute(select(Purchase).where(Purchase.booking_id == booking_id))
        ).scalar_one()
        assert purchase.status == PurchaseStatus.REFUNDED.value
        profile = await s.get(MasterProfile, c["id"])
        assert (profile.frozen_cents, profile.available_cents) == (0, 0)
