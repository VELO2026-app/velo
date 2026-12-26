# =============================================================================
# VELO -- BE-443: one procedure closes practices to a person
# =============================================================================
#
# telegram_id band: 83960-84079.
#
# A master's block of a student (masters/groups_service.py block_student) and
# a school's block of a member (schools/service.py block_school_member) call
# one procedure (practices/close_service.py close_practices_to). Here:
#
#   1. what is one for both, run through each side;
#   2. what each side passes of its own: the practices, the reason, the
#      moment, the practices held and left as they are;
#   3. the answers: the counts, the empty sets, the repeat.
#
# The races of the two blocks: tests/test_be79_school_block_access.py,
# tests/test_be111_close_practices_lock_order.py,
# tests/test_block_student_lock_order.py.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

import app.modules.bookings.service as bookings_module
import app.modules.masters.groups_service as groups_module
import app.modules.packages.service as packages_module
import app.modules.practices.close_service as close_module
import app.modules.schools.service as schools_module
from app.core.database import get_session_factory
from app.modules.bookings.models import Booking
from app.modules.bookings.outcome_models import SessionOutcomeRow
from app.modules.masters.groups_models import MasterStudentJoin
from app.modules.packages.models import SessionPackage
from app.modules.payments.models import UserLedger
from app.modules.payments.service import record_user_ledger
from app.modules.practices.models import Practice
from app.modules.practices.one_on_one_models import OneOnOneLink, OneOnOneRequest
from app.modules.schools.models import SchoolBlock
from app.modules.users.models import User, UserRole
from app.modules.waitlist.models import Waitlist
from tests.be254_world import person, practice, school
from tests.helpers import full_cleanup_range
from tests.school_race_harness import race

BAND_MIN, BAND_MAX = 83960, 84079

PRICE = 10_000
WALLET = 100_000
SIDES = pytest.mark.parametrize("side", ["master", "school"])
REASON = {"master": "Blocked by master", "school": "Blocked in school"}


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
    """A school of a curator with two masters; `one` is its student and a
    student of `master`, `two` waits behind him."""
    curator, master, other = [await _master(client, n) for n in range(3)]
    one, two = [await _student(client, n) for n in (3, 4)]
    school_id = await school(
        curator, f"BE-443 {uuid4().hex[:8]}", masters=[master, other],
        students=[one, two],
    )
    async with get_session_factory()() as s:
        s.add(MasterStudentJoin(master_id=master["id"], student_user_id=one["id"]))
        await s.commit()
    return {
        "curator": curator, "master": master, "other": other,
        "one": one, "two": two, "school": school_id,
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
            user_id=who["id"], amount_cents=WALLET, reason="test:be443", session=s,
        )
        await s.commit()
    return who


async def _practice(
    w: dict, *, by: str = "master", in_school: bool = True, price: int = PRICE,
    status: str = "scheduled",
) -> UUID:
    made = await practice(
        w[by], uuid4().hex, datetime.now(UTC) + timedelta(days=7),
        price_cents=price, status=status, of="none",
    )
    if in_school:
        await _set(made, school_id=w["school"])
    return made


async def _set(practice_id: UUID, **values) -> None:
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice).where(Practice.id == practice_id).values(**values)
        )
        await s.commit()


async def _book(who: dict, practice_id: UUID) -> None:
    async with get_session_factory()() as s:
        await bookings_module.create_booking(
            await s.get(User, who["id"]), practice_id, s,
        )
        await s.commit()


async def _queued(
    who: dict, practice_id: UUID, *, status: str = "waiting", position: int = 1,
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


async def _asked(who: dict, practice_id: UUID) -> UUID:
    """The free practice becomes a «Личная», with an open request to it."""
    await _set(
        practice_id, practice_type="one_on_one", audience_kind="addressee",
        max_participants=1,
    )
    async with get_session_factory()() as s:
        link = OneOnOneLink(
            practice_id=practice_id, token_sha256=uuid4().hex * 2,
        )
        s.add(link)
        await s.flush()
        request = OneOnOneRequest(
            practice_id=practice_id, link_id=link.id, user_id=who["id"],
        )
        s.add(request)
        await s.commit()
        return request.id


async def _block(w: dict, side: str, session: AsyncSession, who: str = "one"):
    if side == "master":
        return await groups_module.block_student(
            w["master"]["id"], w[who]["id"], session,
        )
    return await schools_module.block_school_member(
        w["curator"]["id"], w["school"], w[who]["id"], session,
        actor=await session.get(User, w["curator"]["id"]),
    )


async def _blocks(w: dict, side: str, who: str = "one"):
    async with get_session_factory()() as s:
        result = await _block(w, side, s, who)
        await s.commit()
    return result


# -- What is left ------------------------------------------------------------------


async def _bookings(who: dict) -> dict[UUID, Booking]:
    async with get_session_factory()() as s:
        rows = await s.scalars(select(Booking).where(Booking.user_id == who["id"]))
        return {row.practice_id: row for row in rows}


async def _status(model, row_id: UUID) -> str:
    async with get_session_factory()() as s:
        return await s.scalar(select(model.status).where(model.id == row_id))


async def _wallet(who: dict) -> int:
    async with get_session_factory()() as s:
        cached = await s.scalar(select(User.balance_cents).where(User.id == who["id"]))
        journal = await s.scalar(
            select(func.coalesce(func.sum(UserLedger.amount_cents), 0)).where(
                UserLedger.user_id == who["id"]
            )
        )
    assert cached == journal
    return cached


# -- 1. One for both ---------------------------------------------------------------


@SIDES
async def test_a_block_takes_everything_of_the_future(w: dict, side: str) -> None:
    """A booking from the wallet, one of a package, a free one; a place that
    waits and one that is offered; an open request. The past stays."""
    one, two = w["one"], w["two"]
    paid, packed = await _practice(w), await _practice(w, price=PRICE * 2)
    free, past = await _practice(w, price=0), await _practice(w)
    await _book(one, paid)
    async with get_session_factory()() as s:
        await packages_module.purchase_package(
            s, user=await s.get(User, one["id"]), practice_id=packed, sessions=2,
            idempotency_key=uuid4().hex,
        )
        await s.commit()
    for p in (packed, free, past):
        await _book(one, p)
    await _set(past, scheduled_at=datetime.now(UTC) - timedelta(minutes=5))
    waits = await _queued(one, await _practice(w))
    full = await _practice(w)
    offered = await _queued(one, full, status="notified")
    after = await _queued(two, full, position=2)
    request = await _asked(one, await _practice(w, price=0))
    assert await _wallet(one) == WALLET - 6 * PRICE

    began = datetime.now(UTC)
    await _blocks(w, side)

    mine = await _bookings(one)
    assert mine.pop(past).status == "confirmed"
    assert set(mine) == {paid, packed, free}
    for booking in mine.values():
        assert booking.status == "cancelled"
        assert booking.cancellation_reason == REASON[side]
        assert began <= booking.cancelled_at <= datetime.now(UTC)
    async with get_session_factory()() as s:
        outcomes = await s.scalars(
            select(SessionOutcomeRow.outcome).where(
                SessionOutcomeRow.booking_id.in_([b.id for b in mine.values()])
            )
        )
        assert outcomes.all() == ["not_billable"] * 3
        left = await s.scalar(
            select(SessionPackage.sessions_available).where(
                SessionPackage.user_id == one["id"]
            )
        )
        counts = await s.scalars(
            select(Practice.current_participants).where(Practice.id.in_(mine))
        )
        assert counts.all() == [0, 0, 0]
    # The wallet's booking is back in the wallet, the package's in the
    # package; the past one stays paid.
    assert left == 2
    assert await _wallet(one) == WALLET - 5 * PRICE
    assert await _status(Waitlist, waits) == "removed"
    assert await _status(Waitlist, offered) == "removed"
    assert await _status(Waitlist, after) == "notified"
    assert await _status(OneOnOneRequest, request) == "declined"


@SIDES
async def test_a_place_offered_since_it_was_read_goes_on(w: dict, side: str) -> None:
    """The session of the block holds the entry from before the place was
    offered: what counts is the row under the lock."""
    p = await _practice(w)
    mine, after = await _queued(w["one"], p), await _queued(w["two"], p, position=2)
    async with get_session_factory()() as s:
        held = await s.get(Waitlist, mine)
        assert held.status == "waiting"
        async with get_session_factory()() as elsewhere:
            await elsewhere.execute(
                update(Waitlist)
                .where(Waitlist.id == mine)
                .values(
                    status="notified",
                    expires_at=datetime.now(UTC) + timedelta(minutes=30),
                )
            )
            await elsewhere.commit()
        await _block(w, side, s)
        await s.commit()
    assert await _status(Waitlist, mine) == "removed"
    assert await _status(Waitlist, after) == "notified"


@SIDES
async def test_the_places_go_on_by_the_order_of_the_practices(
    w: dict, side: str, monkeypatch: pytest.MonkeyPatch,
) -> None:
    practices = [await _practice(w) for _ in range(5)]
    for p in practices:
        await _queued(w["one"], p, status="notified")
    seen: list[UUID] = []
    real = close_module.process_waitlist

    async def _spy(practice_id, session):
        seen.append(practice_id)
        return await real(practice_id, session)

    monkeypatch.setattr(close_module, "process_waitlist", _spy)
    await _blocks(w, side)
    assert seen == sorted(practices)


# -- 2. What each side passes ------------------------------------------------------


@SIDES
async def test_a_block_closes_its_own_practices_only(w: dict, side: str) -> None:
    """Three practices: the master's in the school, his own outside it, the
    other master's in the school. A master's block closes the first two, the
    school's the first and the third -- bookings, places and requests."""
    one = w["one"]
    of = {"both": {}, "his": {"in_school": False}, "schools": {"by": "other"}}
    booked, places, requests = {}, {}, {}
    for name, where in of.items():
        booked[name] = await _practice(w, **where)
        await _book(one, booked[name])
        places[name] = await _queued(one, await _practice(w, **where))
        requests[name] = await _asked(
            one, await _practice(w, price=0, **where),
        )
    await _blocks(w, side)
    closed = {"both", "his" if side == "master" else "schools"}
    mine = await _bookings(one)
    assert {n for n in of if mine[booked[n]].status == "cancelled"} == closed
    assert {
        n for n in of if await _status(Waitlist, places[n]) == "removed"
    } == closed
    assert {
        n for n in of if await _status(OneOnOneRequest, requests[n]) == "declined"
    } == closed
    assert await _wallet(one) == WALLET - PRICE


async def test_the_masters_moment_is_one(w: dict) -> None:
    """blocked_at is the moment the bookings are cancelled at, and the one
    that tells the future from the past: taken before the first wait."""
    p = await _practice(w)
    await _book(w["one"], p)
    result = await _blocks(w, "master")
    assert (await _bookings(w["one"]))[p].cancelled_at == result["blocked_at"]


@pytest.mark.parametrize("status", ["scheduled", "draft", "deleted"])
@SIDES
async def test_the_blocked_persons_own_practices(
    w: dict, monkeypatch: pytest.MonkeyPatch, side: str, status: str,
) -> None:
    """A school holds the blocked master's own practices in it, all he could
    still edit, and leaves them as they are. A master's block holds none of
    the student's."""
    other = w["other"]
    async with get_session_factory()() as s:
        s.add(MasterStudentJoin(
            master_id=w["master"]["id"], student_user_id=other["id"],
        ))
        await s.commit()
    own = await _practice(w, by="other", status=status)
    # Something to close, so that the procedure goes to its end.
    await _queued(other, await _practice(w))

    async def _probe(_session: AsyncSession) -> bool:
        async with get_session_factory()() as s:
            try:
                await s.execute(
                    text("SELECT 1 FROM practices WHERE id = :id FOR UPDATE NOWAIT"),
                    {"id": own},
                )
            except DBAPIError as exc:
                assert "could not obtain lock" in str(exc.orig), exc
                return True
            finally:
                await s.rollback()
        return False

    result = await race(
        monkeypatch, holder=lambda s: _block(w, side, s, "other"),
        pause_in=(close_module, "lock_refund_owners"), rival=_probe,
    )
    assert result.holder.committed, result.holder.error
    assert result.rival.result is (side == "school" and status != "deleted")
    async with get_session_factory()() as s:
        row = await s.get(Practice, own)
        assert (row.status, row.school_id) == (status, w["school"])


# -- 3. The answers ----------------------------------------------------------------


async def test_the_masters_block_counts_what_it_closed(w: dict) -> None:
    for _ in range(2):
        await _book(w["one"], await _practice(w))
    for _ in range(3):
        await _queued(w["one"], await _practice(w))
    with capture_logs() as logs:
        result = await _blocks(w, "master")
    assert result["cancelled_bookings_count"] == 2
    [line] = [x for x in logs if x["event"] == "master_student_blocked"]
    assert line["cancelled_bookings_count"] == 2
    assert line["removed_waitlist_count"] == 3
    # Again: nothing is left to close, the block is renewed.
    again = await _blocks(w, "master")
    assert again["cancelled_bookings_count"] == 0
    assert again["blocked_at"] > result["blocked_at"]


@pytest.mark.parametrize("who", ["one", "other"], ids=["nothing", "own practice"])
async def test_a_school_blocks_a_person_with_nothing_to_close(
    w: dict, who: str,
) -> None:
    own = await _practice(w, by="other")
    for _ in range(2):
        await _blocks(w, "school", who)
    async with get_session_factory()() as s:
        blocked = await s.scalars(
            select(SchoolBlock.user_id).where(SchoolBlock.school_id == w["school"])
        )
        assert blocked.all() == [w[who]["id"]]
    assert await _status(Practice, own) == "scheduled"
    assert await _wallet(w["one"]) == WALLET
