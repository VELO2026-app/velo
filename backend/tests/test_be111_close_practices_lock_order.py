# =============================================================================
# VELO -- BE-111, BE-116: closing a practice, or a person's practices, meets
# nobody the other way round
# =============================================================================
#
# telegram_id band: 83840-83959.
#
#   1. block_student against the confirmation of a place from the queue: the
#      practices of the queue are taken with those of the bookings;
#   2. a cancellation takes every row of its money before the school, once for
#      all its occurrences -- against those who come to the school through the
#      master's profile, and against a booking of one of its buyers;
#   3. an unblock and a block against the deletion of the school; the school
#      is free until they come to it;
#   4. leaving the queue against a cancellation of its practice.
#
# Each race is two real service calls through tests/school_race_harness.py,
# in both orders; after those that move money the wallets and the three
# journals are counted.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.bookings.service as bookings_module
import app.modules.masters.groups_service as groups_module
import app.modules.packages.service as packages_module
import app.modules.practices.cancel_service as cancel_module
import app.modules.practices.close_service as close_module
import app.modules.practices.service as practices_module
import app.modules.schools.service as schools_module
import app.modules.waitlist.service as waitlist_module
from app.core.database import get_session_factory
from app.core.exceptions import BadRequestError, NotFoundError
from app.modules.bookings.models import Booking
from app.modules.masters.groups_models import MasterStudentJoin
from app.modules.packages.models import SessionPackage
from app.modules.payments.models import (
    CompanyLedger,
    MasterLedger,
    Purchase,
    UserLedger,
)
from app.modules.payments.service import record_user_ledger
from app.modules.practices.models import Practice
from app.modules.practices.schemas import CreatePracticeRequest, UpdatePracticeRequest
from app.modules.schools.models import (
    School,
    SchoolBlock,
    SchoolMasterOffer,
    SchoolMember,
)
from app.modules.users.models import User, UserRole
from app.modules.waitlist.models import Waitlist
from tests.be254_world import admin, person, practice, school
from tests.helpers import full_cleanup_range
from tests.school_race_harness import Race, assert_no_deadlock, race

BAND_MIN, BAND_MAX = 83840, 83959

PRICE = 10_000
WALLET = 100_000
TOPUP = "test:be111"
ORDERS = pytest.mark.parametrize("closing_first", [True, False])


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


# -- The world ---------------------------------------------------------------------


@pytest.fixture
async def w(client: AsyncClient) -> dict:
    """A school with a share: its curator, a master, two students with money;
    an admin."""
    curator = await _master(client, 0)
    master = await _master(client, 1)
    one, two = await _student(client, 2), await _student(client, 3)
    school_id = await school(
        curator, f"BE-111 {uuid4().hex[:8]}", masters=[master], students=[one, two],
    )
    async with get_session_factory()() as s:
        (await s.get(School, school_id)).share_percent = 10
        for who in (one, two):
            s.add(MasterStudentJoin(master_id=master["id"], student_user_id=who["id"]))
        await s.commit()
    return {
        "curator": curator, "master": master, "one": one, "two": two,
        "admin": await admin(client, BAND_MIN + 4), "school": school_id,
    }


async def _master(client: AsyncClient, n: int) -> dict:
    return await person(
        client, BAND_MIN + n, f"M{n}", role=UserRole.MASTER,
        profile={"bio": "m", "methods": ["meditation"]},
    )


async def _student(client: AsyncClient, n: int) -> dict:
    who = await person(client, BAND_MIN + n, f"S{n}")
    async with get_session_factory()() as s:
        await record_user_ledger(
            user_id=who["id"], amount_cents=WALLET, reason=TOPUP, session=s,
        )
        await s.commit()
    return who


async def _practice(
    w: dict, *, days: int = 7, in_school: bool = True, root: UUID | None = None,
    status: str = "scheduled", series: bool = False,
) -> UUID:
    made = await practice(
        w["master"], uuid4().hex, datetime.now(UTC) + timedelta(days=days),
        price_cents=PRICE, status=status, of="none",
        practice_type="series" if series or root else "live",
    )
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice)
            .where(Practice.id == made)
            .values(
                school_id=w["school"] if in_school else None,
                parent_practice_id=root,
            )
        )
        await s.commit()
    return made


async def _book(who: dict, practice_id: UUID) -> None:
    async with get_session_factory()() as s:
        await _books(who, practice_id)(s)
        await s.commit()


async def _queued(
    who: dict, practice_id: UUID, *, status: str = "notified", position: int = 1,
) -> UUID:
    now = datetime.now(UTC)
    held = status == "notified"
    async with get_session_factory()() as s:
        entry = Waitlist(
            practice_id=practice_id, user_id=who["id"], position=position,
            status=status, joined_at=now, notified_at=now if held else None,
            expires_at=now + timedelta(minutes=30) if held else None,
        )
        s.add(entry)
        await s.commit()
        return entry.id


# -- The acts ----------------------------------------------------------------------


def _as(who: dict, act):
    async def call(session: AsyncSession):
        return await act(await session.get(User, who["id"]), session)

    return call


def _books(who: dict, practice_id: UUID):
    return _as(who, lambda u, s: bookings_module.create_booking(u, practice_id, s))


def _cancels(who: dict, practice_id: UUID, *, scope: str = "this", **kw):
    return _as(
        who,
        lambda u, s: cancel_module.cancel_practice(
            practice_id, u, s, scope=scope, **kw,
        ),
    )


def _confirms(who: dict, entry_id: UUID):
    return _as(who, lambda u, s: waitlist_module.confirm_waitlist(entry_id, u, s))


def _leaves(who: dict, entry_id: UUID):
    return _as(who, lambda u, s: waitlist_module.leave_waitlist(entry_id, u, s))


def _blocks_student(w: dict, who: dict):
    return lambda s: groups_module.block_student(w["master"]["id"], who["id"], s)


def _school_act(fn, w: dict, who: dict):
    return _as(
        w["curator"],
        lambda u, s: fn(u.id, w["school"], who["id"], s, actor=u),
    )


def _deletes_school(w: dict):
    return lambda s: schools_module.delete_school(w["curator"]["id"], w["school"], s)


# -- What is left ------------------------------------------------------------------


async def _bookings(who: dict) -> dict[UUID, str]:
    async with get_session_factory()() as s:
        return dict(
            (
                await s.execute(
                    select(Booking.practice_id, Booking.status).where(
                        Booking.user_id == who["id"]
                    )
                )
            ).tuples().all()
        )


async def _entry(entry_id: UUID) -> str:
    async with get_session_factory()() as s:
        return await s.scalar(select(Waitlist.status).where(Waitlist.id == entry_id))


async def _status(practice_id: UUID) -> str:
    async with get_session_factory()() as s:
        return await s.scalar(
            select(Practice.status).where(Practice.id == practice_id)
        )


async def _wallet(who: dict) -> int:
    async with get_session_factory()() as s:
        cached = await s.scalar(select(User.balance_cents).where(User.id == who["id"]))
        journal = await s.scalar(
            select(func.coalesce(func.sum(UserLedger.amount_cents), 0)).where(
                UserLedger.user_id == who["id"]
            )
        )
    assert cached == journal >= 0
    return cached


async def _assert_ledgers_meet() -> None:
    """The three journals of the band, the top-ups left out, sum to 0."""
    band = select(User.id).where(User.telegram_id.between(BAND_MIN, BAND_MAX))
    refs = (
        select(Purchase.id)
        .where(Purchase.user_id.in_(band))
        .union(select(SessionPackage.id).where(SessionPackage.user_id.in_(band)))
    )
    total = 0
    async with get_session_factory()() as s:
        for ledger, *mine in (
            (UserLedger, UserLedger.user_id.in_(band), UserLedger.reason != TOPUP),
            (MasterLedger, MasterLedger.user_id.in_(band)),
            (CompanyLedger, CompanyLedger.reference_id.in_(refs)),
        ):
            total += await s.scalar(
                select(func.coalesce(func.sum(ledger.amount_cents), 0)).where(*mine)
            )
    assert total == 0


def _assert_both(result: Race) -> None:
    assert_no_deadlock(result)
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error


# -- 1. The master's block and the queue -------------------------------------------


@pytest.mark.parametrize("booked", [True, False], ids=["booked", "queue-only"])
@pytest.mark.parametrize("block_first", [True, False])
async def test_a_block_and_a_confirmation(
    w: dict, monkeypatch: pytest.MonkeyPatch, booked: bool, block_first: bool,
) -> None:
    """Whichever comes first, the blocked student is left with neither a
    booking nor a place, and his money is back. Confirmed first, the place is
    a booking by the time the block reads the bookings: read before that
    wait, it stayed alive beside the block."""
    one = w["one"]
    if booked:
        other = await _practice(w, in_school=False)
        await _book(one, other)
    queued = await _practice(w, in_school=False)
    entry = await _queued(one, queued)
    after = await _queued(w["two"], queued, status="waiting", position=2)
    block, confirm = _blocks_student(w, one), _confirms(one, entry)
    if block_first:
        result = await race(
            monkeypatch, holder=block,
            pause_in=(close_module, "lock_refund_owners"), pause="after",
            rival=confirm,
        )
        assert_no_deadlock(result)
        assert result.holder.committed, result.holder.error
        assert isinstance(result.rival.error, BadRequestError)
        assert await _entry(entry) == "removed"
        # The place he held goes to the next one.
        assert await _entry(after) == "notified"
    else:
        result = await race(
            monkeypatch, holder=confirm,
            pause_in=(waitlist_module, "assert_viewer_can_access_practice"),
            pause="after", rival=block,
        )
        _assert_both(result)
        assert await _entry(entry) == "converted"
        assert (await _bookings(one))[queued] == "cancelled"
    assert result.rival_waited
    assert set((await _bookings(one)).values()) <= {"cancelled"}
    assert await _wallet(one) == WALLET
    await _assert_ledgers_meet()


@pytest.mark.parametrize("has", ["nothing", "bookings", "queue"])
async def test_a_block_of_what_there_is(w: dict, has: str) -> None:
    one = w["one"]
    mine = [await _practice(w, in_school=False) for _ in range(2)]
    entries = []
    if has == "bookings":
        for p in mine:
            await _book(one, p)
    elif has == "queue":
        entries = [await _queued(one, p, status="waiting") for p in mine]
    for _ in range(2):
        async with get_session_factory()() as s:
            await _blocks_student(w, one)(s)
            await s.commit()
    assert set((await _bookings(one)).values()) == (
        {"cancelled"} if has == "bookings" else set()
    )
    assert [await _entry(e) for e in entries] == ["removed"] * len(entries)
    assert await _wallet(one) == WALLET


async def test_a_queue_entry_is_taken_only_under_its_practice(
    w: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A place on another practice, got after the block read what to take, is
    not touched: its practice is not held (KNOWN CEILING, block_student)."""
    seen = await _queued(w["one"], await _practice(w, in_school=False))
    late = await _practice(w, in_school=False)
    made = []
    real = close_module.open_request_practice_ids

    # The last read before the practices are taken.
    async def _meanwhile(*args, **kwargs):
        made.append(await _queued(w["one"], late, status="waiting"))
        return await real(*args, **kwargs)

    monkeypatch.setattr(close_module, "open_request_practice_ids", _meanwhile)
    async with get_session_factory()() as s:
        await _blocks_student(w, w["one"])(s)
        await s.commit()
    assert await _entry(seen) == "removed"
    assert await _entry(made[0]) == "waiting"


# -- 2. A cancellation -------------------------------------------------------------


def _new_practice(w: dict, master: dict) -> CreatePracticeRequest:
    return CreatePracticeRequest(
        practice_type="live", direction="meditation", difficulty="beginner",
        title=uuid4().hex, scheduled_at=datetime.now(UTC) + timedelta(days=3),
        duration_minutes=60, timezone="UTC", is_free=True,
        master_id=master["id"], school_id=w["school"],
    )


async def _comes_to_the_school(w: dict, act: str):
    """The act that holds an owner's profile on its way to the school, and
    where it holds it."""
    curator, master = w["curator"], w["master"]
    if act == "create":
        body = _new_practice(w, master)
        return (
            _as(curator, lambda u, s: practices_module.create_practice(u, body, s)),
            (practices_module, "_lock_school_master_or_400"),
        )
    if act == "admin-create":
        # For the curator, who owns the school's share of the purchase.
        body = _new_practice(w, curator)
        return (
            _as(
                w["admin"],
                lambda u, s: practices_module.create_practice(
                    u, body, s, as_admin=True,
                ),
            ),
            (practices_module, "_lock_verified_master_or_400"),
        )
    if act == "publish":
        draft = await _practice(w, status="draft")
        return (
            _as(
                curator,
                lambda u, s: practices_module.update_practice(
                    draft, u, UpdatePracticeRequest(status="scheduled"), s,
                ),
            ),
            (practices_module, "_lock_school_master_or_400"),
        )
    # A master of the school's practices who is its student by now.
    async with get_session_factory()() as s:
        await s.execute(
            update(SchoolMember)
            .where(SchoolMember.user_id == master["id"])
            .values(kind="student")
        )
        await s.commit()
    return (
        _school_act(schools_module.offer_school_master, w, master),
        (schools_module, "_lock_master_profile"),
    )


@ORDERS
@pytest.mark.parametrize("scope", ["this", "this_and_future"])
@pytest.mark.parametrize("act", ["create", "publish", "offer", "admin-create"])
async def test_a_curators_cancellation_and_who_comes_to_the_school(
    w: dict, monkeypatch: pytest.MonkeyPatch, act: str, scope: str,
    closing_first: bool,
) -> None:
    root = await _practice(w, series=True)
    later = await _practice(w, days=14, root=root)
    await _book(w["one"], root)
    await _book(w["two"], later)
    other, holds = await _comes_to_the_school(w, act)
    cancel = _cancels(w["curator"], root, scope=scope)
    if closing_first:
        result = await race(
            monkeypatch, holder=cancel,
            pause_in=(schools_module, "_lock_school_as_owner"), pause="after",
            rival=other,
        )
    else:
        result = await race(
            monkeypatch, holder=other, pause_in=holds, pause="after", rival=cancel,
        )
    _assert_both(result)
    assert result.rival_waited
    whole = scope == "this_and_future"
    assert (await _status(root), await _status(later)) == (
        "cancelled", "cancelled" if whole else "scheduled",
    )
    assert await _wallet(w["one"]) == WALLET
    assert await _wallet(w["two"]) == (WALLET if whole else WALLET - PRICE)
    await _assert_ledgers_meet()
    async with get_session_factory()() as s:
        offers = await s.scalar(
            select(func.count()).where(SchoolMasterOffer.school_id == w["school"])
        )
        made = await s.scalar(
            select(func.count()).where(
                Practice.school_id == w["school"],
                Practice.status.in_(("draft", "scheduled")),
                Practice.id.notin_((root, later)),
            )
        )
    assert (offers, made) == ((1, 0) if act == "offer" else (0, 1))


@pytest.mark.parametrize(
    ("who", "window"),
    [
        ("master", "first occurrence"),
        ("curator", "first occurrence"),
        ("admin", "first occurrence"),
        # The only one who takes the school.
        ("curator", "school"),
    ],
)
async def test_a_series_cancellation_and_a_booking_of_its_second_buyer(
    w: dict, monkeypatch: pytest.MonkeyPatch, who: str, window: str,
) -> None:
    """The buyer of the later occurrence books another practice of the same
    master: he holds his row and comes to the profile. The cancellation,
    stopped after its first occurrence -- or at the school, where only a
    curator goes -- must hold his row already."""
    root = await _practice(w, series=True)
    later = await _practice(w, days=14, root=root)
    other = await _practice(w, in_school=False)
    await _book(w["one"], root)
    await _book(w["two"], later)
    result = await race(
        monkeypatch,
        holder=_cancels(
            w[who], root, scope="this_and_future", as_admin=who == "admin",
        ),
        pause_in=(
            (cancel_module, "_cancel_one") if window == "first occurrence"
            else (schools_module, "_lock_school_as_owner")
        ),
        pause="after" if window == "first occurrence" else "before",
        rival=_books(w["two"], other),
    )
    _assert_both(result)
    assert result.rival_waited
    assert await _bookings(w["two"]) == {later: "cancelled", other: "confirmed"}
    assert await _wallet(w["one"]) == WALLET
    assert await _wallet(w["two"]) == WALLET - PRICE
    await _assert_ledgers_meet()


async def test_each_booking_of_a_series_is_refunded_once(w: dict) -> None:
    """One buyer on two occurrences, one of them paid by his package; an
    occurrence nobody booked. A second cancellation is refused."""
    root = await _practice(w, series=True)
    later = await _practice(w, days=14, root=root)
    await _practice(w, days=21, root=root)
    one = w["one"]
    await _book(one, root)
    async with get_session_factory()() as s:
        await packages_module.purchase_package(
            s, user=await s.get(User, one["id"]), practice_id=later, sessions=2,
            idempotency_key=uuid4().hex,
        )
        await s.commit()
    await _book(one, later)
    assert await _wallet(one) == WALLET - 3 * PRICE
    async with get_session_factory()() as s:
        await _cancels(w["curator"], root, scope="this_and_future")(s)
        await s.commit()
    assert await _bookings(one) == {root: "cancelled", later: "cancelled"}
    assert await _wallet(one) == WALLET - 2 * PRICE
    async with get_session_factory()() as s:
        left = await s.scalar(
            select(SessionPackage.sessions_available).where(
                SessionPackage.user_id == one["id"]
            )
        )
        assert left == 2
        with pytest.raises(BadRequestError):
            await _cancels(w["curator"], root)(s)
    await _assert_ledgers_meet()


async def test_two_cancellations_at_once(
    w: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    only = await _practice(w)
    await _book(w["one"], only)
    result = await race(
        monkeypatch, holder=_cancels(w["master"], only),
        pause_in=(cancel_module, "_cancel_one"),
        rival=_cancels(w["curator"], only),
    )
    assert_no_deadlock(result)
    assert result.holder.committed, result.holder.error
    assert isinstance(result.rival.error, BadRequestError)
    assert await _wallet(w["one"]) == WALLET
    await _assert_ledgers_meet()


# -- 3. A school's block and its deletion ------------------------------------------


async def _place(w: dict, who: dict) -> tuple[bool, bool]:
    """(a member, blocked)."""
    async with get_session_factory()() as s:
        return tuple(
            [
                await s.scalar(
                    select(
                        select(row.id)
                        .where(
                            row.school_id == w["school"], row.user_id == who["id"],
                        )
                        .exists()
                    )
                )
                for row in (SchoolMember, SchoolBlock)
            ]
        )


async def _acts_on(w: dict, act: str):
    """The curator's block of a student, or its lifting; or the admin's
    binding of an excluded employee, the same core."""
    one = w["one"]
    if act != "block":
        async with get_session_factory()() as s:
            await _school_act(schools_module.block_school_member, w, one)(s)
            await s.commit()
    if act == "admin-unblock":
        async with get_session_factory()() as s:
            (await s.get(School, w["school"])).is_closed = True
            await s.commit()
        return _as(
            w["admin"],
            lambda u, s: schools_module.bind_company_student(
                w["school"], one["id"], s, actor=u,
            ),
        )
    return _school_act(
        schools_module.block_school_member if act == "block"
        else schools_module.unblock_school_member,
        w, one,
    )


@ORDERS
@pytest.mark.parametrize("act", ["block", "unblock", "admin-unblock"])
async def test_a_block_or_its_lifting_and_the_deletion_of_the_school(
    w: dict, monkeypatch: pytest.MonkeyPatch, act: str, closing_first: bool,
) -> None:
    """closing_first: the deletion has the children and comes to the
    practices. Otherwise the act has deleted its row and written nothing yet:
    the lifting then came to the school the deletion held, while the
    cascade waited for the block row."""
    moves = await _acts_on(w, act)
    if closing_first:
        result = await _race_after_children(monkeypatch, _deletes_school(w), moves)
        assert_no_deadlock(result)
        assert result.holder.committed, result.holder.error
        assert isinstance(result.rival.error, NotFoundError), result.rival.error
    else:
        result = await race(
            monkeypatch, holder=moves, pause_in=(AsyncSession, "flush"),
            rival=_deletes_school(w),
        )
        _assert_both(result)
    assert result.rival_waited
    async with get_session_factory()() as s:
        assert await s.get(School, w["school"]) is None
    assert await _place(w, w["one"]) == (False, False)


async def _race_after_children(monkeypatch, delete_school, rival) -> Race:
    """delete_school stopped at its practices, every child row deleted."""

    async def _reached() -> None:
        return None

    monkeypatch.setattr(schools_module, "_be111_pause", _reached, raising=False)
    real = AsyncSession.execute

    async def _execute(self, statement, *args, **kwargs):
        if (
            getattr(statement, "is_select", False)
            and str(statement).startswith("SELECT practices.id")
            and "practices.school_id = " in str(statement)
            and "FOR UPDATE" in str(statement)
        ):
            await schools_module._be111_pause()
        return await real(self, statement, *args, **kwargs)

    monkeypatch.setattr(AsyncSession, "execute", _execute)
    return await race(
        monkeypatch, holder=delete_school,
        pause_in=(schools_module, "_be111_pause"), rival=rival,
    )


@pytest.mark.parametrize("act", ["block", "unblock"])
async def test_the_school_is_free_until_the_act_comes_to_it(
    w: dict, monkeypatch: pytest.MonkeyPatch, act: str,
) -> None:
    """The school is taken once, at the strength it ends up needing: no row
    that references it is inserted before."""
    moves = await _acts_on(w, act)

    async def _probe(_session: AsyncSession) -> bool:
        async with get_session_factory()() as s:
            try:
                await s.execute(
                    text("SELECT 1 FROM school WHERE id = :id FOR UPDATE NOWAIT"),
                    {"id": w["school"]},
                )
            except DBAPIError as exc:
                assert "could not obtain lock" in str(exc.orig), exc
                return False
            finally:
                await s.rollback()
        return True

    result = await race(
        monkeypatch, holder=moves,
        pause_in=(schools_module, "_lock_school_as_owner"), rival=_probe,
    )
    _assert_both(result)
    assert result.rival.result is True
    assert await _place(w, w["one"]) == (act == "unblock", act == "block")


# -- 4. Leaving the queue ----------------------------------------------------------


@ORDERS
async def test_leaving_the_queue_and_a_cancellation(
    w: dict, monkeypatch: pytest.MonkeyPatch, closing_first: bool,
) -> None:
    """The one who declines takes his entry and the next one's; the
    cancellation updates the whole queue, here the next one's first (it was
    written first)."""
    only = await _practice(w)
    after = await _queued(w["two"], only, status="waiting", position=2)
    mine = await _queued(w["one"], only)
    leave, cancel = _leaves(w["one"], mine), _cancels(w["master"], only)
    if closing_first:
        result = await race(
            monkeypatch, holder=cancel, pause_in=(cancel_module, "_cancel_one"),
            rival=leave,
        )
        assert_no_deadlock(result)
        assert result.holder.committed, result.holder.error
        assert isinstance(result.rival.error, BadRequestError)
        assert await _entry(mine) == "left"
    else:
        result = await race(
            monkeypatch, holder=leave,
            pause_in=(waitlist_module, "process_waitlist"), rival=cancel,
        )
        _assert_both(result)
        assert await _entry(mine) == "declined"
    assert result.rival_waited
    assert await _entry(after) == "left"
    assert await _status(only) == "cancelled"


async def test_a_stranger_cannot_leave_for_another(w: dict) -> None:
    only = await _practice(w)
    entry = await _queued(w["one"], only)
    async with get_session_factory()() as s:
        for who, which in ((w["two"], entry), (w["one"], uuid4())):
            with pytest.raises(NotFoundError):
                await _leaves(who, which)(s)
        # Refused holding nothing.
        async with get_session_factory()() as probe:
            await probe.execute(
                text("SELECT 1 FROM practices WHERE id = :id FOR UPDATE NOWAIT"),
                {"id": only},
            )
    assert await _entry(entry) == "notified"
