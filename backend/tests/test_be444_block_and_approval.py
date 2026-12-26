# =============================================================================
# VELO -- BE-444: a school's block of a person and his approval as a master
# =============================================================================
#
# telegram_id band: 84080-84199.
#
# A school offered its student to become its master; he waits for an admin's
# verification and has a booking in the school. Its curator blocks him while
# he is made a master -- by verify_master, make_master, or his own application
# that is approved at once (apply_for_master). The block took his offer and
# then, for the refund, his users row; the approval took them the other way
# round: 40P01. The offer goes after the refunds now (schools/service.py
# _block_member_core; the order: app/core/lock_order.py).
#
#   1. the block against each approval, in both orders, and what the person
#      is told in each;
#   2. the block against the others who take an offer;
#   3. which offers a block takes.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.admin.masters.service as admin_masters
import app.modules.admin.users.service as admin_users
import app.modules.schools.service as schools_module
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.core.exceptions import NotFoundError
from app.modules.bookings.models import Booking
from app.modules.bookings.service import create_booking
from app.modules.masters.models import MasterProfile
from app.modules.masters.schemas import MasterApplyRequest
from app.modules.masters.service import apply_for_master
from app.modules.packages.models import SessionPackage
from app.modules.payments.models import (
    CompanyLedger,
    MasterLedger,
    Purchase,
    UserLedger,
)
from app.modules.payments.service import record_user_ledger
from app.modules.practices.models import Practice
from app.modules.practices.one_on_one_models import OneOnOneLink, OneOnOneRequest
from app.modules.schools.models import (
    School,
    SchoolBlock,
    SchoolMasterOffer,
    SchoolMember,
)
from app.modules.users.models import User, UserRole
from tests.be254_world import admin, person, practice, school
from tests.be314_world import apply_body
from tests.helpers import full_cleanup_range
from tests.school_race_harness import Race, assert_no_deadlock, race

BAND_MIN, BAND_MAX = 84080, 84199

PRICE = 10_000
WALLET = 100_000
TOPUP = "test:be444"

VERIFIED, ASKED = "master.verified", "school.master_offered"
BLOCKED = "school.member_blocked"

APPROVALS = ["verify", "make", "make_new", "apply"]
BOOKED = pytest.mark.parametrize("booked", [True, False], ids=["booked", "free"])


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
    """A school, its master, `one` -- its student with an offer --, an admin."""
    curator, master = [
        await person(
            client, BAND_MIN + n, f"M{n}", role=UserRole.MASTER,
            profile={"bio": "m", "methods": ["meditation"]},
        )
        for n in (0, 1)
    ]
    one = await person(client, BAND_MIN + 2, "One")
    school_id = await school(
        curator, f"BE-444 {uuid4().hex[:8]}", masters=[master], students=[one],
    )
    async with get_session_factory()() as s:
        await record_user_ledger(
            user_id=one["id"], amount_cents=WALLET, reason=TOPUP, session=s,
        )
        await s.commit()
    await _offered(school_id, one)
    return {
        "curator": curator, "master": master, "one": one,
        "admin": await admin(client, BAND_MIN + 3), "school": school_id,
    }


async def _offered(school_id: UUID, who: dict) -> None:
    async with get_session_factory()() as s:
        s.add(SchoolMasterOffer(school_id=school_id, to_user_id=who["id"]))
        await s.commit()


async def _booked(w: dict) -> UUID:
    made = await practice(
        w["master"], uuid4().hex, datetime.now(UTC) + timedelta(days=7),
        price_cents=PRICE, of="none",
    )
    async with get_session_factory()() as s:
        (await s.get(Practice, made)).school_id = w["school"]
        await s.commit()
    async with get_session_factory()() as s:
        await create_booking(await s.get(User, w["one"]["id"]), made, s)
        await s.commit()
    return made


async def _candidate(w: dict, approval: str) -> None:
    """`one` as this approval finds him."""
    async with get_session_factory()() as s:
        if approval == "apply":
            # The master mode without a profile: approved at once.
            (await s.get(User, w["one"]["id"])).role = UserRole.MASTER.value
        elif approval != "make_new":
            s.add(
                MasterProfile(
                    user_id=w["one"]["id"],
                    data={"account": {"status": "pending"}, "profile": {}},
                )
            )
        await s.commit()


# -- The acts ------------------------------------------------------------------------


def _by(who: dict, act):
    async def call(session: AsyncSession):
        return await act(await session.get(User, who["id"]), session)

    return call


def _blocks(w: dict):
    return _by(
        w["curator"],
        lambda u, s: schools_module.block_school_member(
            u.id, w["school"], w["one"]["id"], s, actor=u,
        ),
    )


def _approves(w: dict, approval: str):
    """The approval, and the call by which it comes to the offers."""
    one = w["one"]["id"]
    if approval == "verify":
        return (
            _by(
                w["admin"],
                lambda u, s: admin_masters.verify_master(one, u, None, s),
            ),
            (admin_masters, "announce_pending_master_offers"),
        )
    if approval == "apply":
        body = MasterApplyRequest.model_validate(apply_body())
        return (
            _by(w["one"], lambda u, s: apply_for_master(u, body, s)),
            (schools_module, "announce_pending_master_offers"),
        )
    return (
        _by(w["admin"], lambda u, s: admin_users.make_master(one, u, s)),
        (admin_users, "announce_pending_master_offers"),
    )


# -- What is left ----------------------------------------------------------------------


async def _offers() -> set[tuple[UUID, UUID]]:
    async with get_session_factory()() as s:
        band = select(User.id).where(User.telegram_id.between(BAND_MIN, BAND_MAX))
        rows = await s.execute(
            select(SchoolMasterOffer.school_id, SchoolMasterOffer.to_user_id).where(
                SchoolMasterOffer.to_user_id.in_(band)
            )
        )
        return {tuple(row) for row in rows}


async def _told(who: dict) -> set[str]:
    async with get_session_factory()() as s:
        types = await s.scalars(
            select(OutboxEvent.payload["type"].astext).where(
                OutboxEvent.payload["target_value"].astext == str(who["id"])
            )
        )
        return {t for t in types if t in (VERIFIED, ASKED, BLOCKED)}


async def _is_blocked(w: dict) -> None:
    """Blocked, no member any more, every booking back in the wallet, the
    three journals summing to 0 without the top-up."""
    one = w["one"]["id"]
    band = select(User.id).where(User.telegram_id.between(BAND_MIN, BAND_MAX))
    refs = (
        select(Purchase.id)
        .where(Purchase.user_id.in_(band))
        .union(select(SessionPackage.id).where(SessionPackage.user_id.in_(band)))
    )
    async with get_session_factory()() as s:
        for row, there in ((SchoolBlock, 1), (SchoolMember, 0)):
            count = await s.scalar(
                select(func.count()).where(
                    row.school_id == w["school"], row.user_id == one,
                )
            )
            assert count == there
        statuses = await s.scalars(select(Booking.status).where(Booking.user_id == one))
        assert set(statuses) <= {"cancelled"}
        assert (await s.get(User, one)).balance_cents == WALLET
        total = 0
        for ledger, *mine in (
            (UserLedger, UserLedger.user_id.in_(band), UserLedger.reason != TOPUP),
            (MasterLedger, MasterLedger.user_id.in_(band)),
            (CompanyLedger, CompanyLedger.reference_id.in_(refs)),
        ):
            total += await s.scalar(
                select(func.coalesce(func.sum(ledger.amount_cents), 0)).where(*mine)
            )
        assert total == 0


async def _is_verified(w: dict) -> None:
    async with get_session_factory()() as s:
        profile = await s.get(MasterProfile, w["one"]["id"])
        assert profile.data["account"]["status"] == "verified"


def _assert_both(result: Race) -> None:
    assert_no_deadlock(result)
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error


# -- 1. The block and an approval --------------------------------------------------


@BOOKED
@pytest.mark.parametrize("approval", APPROVALS)
@pytest.mark.parametrize(
    "first",
    ["approval", "approval with the offers", "block", "block with the offer"],
)
async def test_a_block_and_an_approval(
    w: dict, monkeypatch: pytest.MonkeyPatch, first: str, approval: str,
    booked: bool,
) -> None:
    """approval: it holds his users row and comes to the offers; with the
    offers: it has asked him. block: it has the member row and has not come to
    the refunds; with the offer: it has done both and comes to the school.

    Both succeed. He is asked by the school only if the approval came to the
    offer before the block did; the block then takes the offer all the same.
    A person approved by his own application is not told he is verified
    (BE-104)."""
    if booked:
        await _booked(w)
    await _candidate(w, approval)
    approve, comes_to_offers = _approves(w, approval)
    if first.startswith("approval"):
        result = await race(
            monkeypatch, holder=approve, pause_in=comes_to_offers,
            pause="before" if first == "approval" else "after", rival=_blocks(w),
        )
    else:
        result = await race(
            monkeypatch, holder=_blocks(w),
            pause_in=(
                schools_module,
                "close_practices_to" if first == "block"
                else "_lock_school_as_owner",
            ),
            rival=approve,
        )
    _assert_both(result)
    # A block that has not come to the refunds holds nothing of the approval;
    # one without a refund wants nothing of it but the offer.
    passes = first == "block" or (first == "approval" and not booked)
    assert result.rival_waited is not passes
    told = {BLOCKED}
    if approval != "apply":
        told.add(VERIFIED)
    if first != "block with the offer" and not (first == "approval" and passes):
        told.add(ASKED)
    assert await _told(w["one"]) == told
    assert await _offers() == set()
    await _is_blocked(w)
    await _is_verified(w)


@pytest.mark.parametrize("approval_first", [True, False])
async def test_an_approval_and_a_block_that_declines_a_request(
    w: dict, monkeypatch: pytest.MonkeyPatch, approval_first: bool,
) -> None:
    """No booking, an open request to a «Личная»: the block takes his users
    row for the hold as it does for a refund."""
    made = await practice(
        w["master"], uuid4().hex, datetime.now(UTC) + timedelta(days=7), of="none",
    )
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice)
            .where(Practice.id == made)
            .values(
                school_id=w["school"], practice_type="one_on_one",
                audience_kind="addressee", max_participants=1,
            )
        )
        link = OneOnOneLink(practice_id=made, token_sha256=uuid4().hex * 2)
        s.add(link)
        await s.flush()
        s.add(
            OneOnOneRequest(
                practice_id=made, link_id=link.id, user_id=w["one"]["id"],
            )
        )
        await s.commit()
    await _candidate(w, "verify")
    approve, comes_to_offers = _approves(w, "verify")
    if approval_first:
        result = await race(
            monkeypatch, holder=approve, pause_in=comes_to_offers,
            rival=_blocks(w),
        )
    else:
        result = await race(
            monkeypatch, holder=_blocks(w),
            pause_in=(schools_module, "close_practices_to"), pause="after",
            rival=approve,
        )
    _assert_both(result)
    assert result.rival_waited
    assert await _offers() == set()
    await _is_blocked(w)
    async with get_session_factory()() as s:
        status = await s.scalar(
            select(OneOnOneRequest.status).where(OneOnOneRequest.practice_id == made)
        )
    assert status == "declined"


async def test_an_exclusion_from_a_company_and_an_approval(
    w: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The admin's door to the same block (BE-315)."""
    await _booked(w)
    await _candidate(w, "verify")
    async with get_session_factory()() as s:
        (await s.get(School, w["school"])).is_closed = True
        await s.commit()
    approve, comes_to_offers = _approves(w, "verify")
    result = await race(
        monkeypatch, holder=approve, pause_in=comes_to_offers,
        rival=_by(
            w["admin"],
            lambda u, s: schools_module.exclude_company_student(
                w["school"], w["one"]["id"], s, actor=u,
            ),
        ),
    )
    _assert_both(result)
    assert result.rival_waited
    assert await _offers() == set()
    await _is_blocked(w)
    await _is_verified(w)


# -- 2. The block and the others who take an offer -----------------------------------


@BOOKED
@pytest.mark.parametrize("act", ["cancel", "decline", "reject", "delete school"])
@pytest.mark.parametrize("block_first", [True, False])
async def test_a_block_and_another_end_of_the_offer(
    w: dict, monkeypatch: pytest.MonkeyPatch, act: str, block_first: bool,
    booked: bool,
) -> None:
    """The curator withdraws it, the person declines it, an admin rejects his
    application, the school is deleted. block_first: the block has come to the
    refunds, the offer still ahead of it. Otherwise the act has the offer and
    comes to its next step -- the school, for the first two and the last."""
    if booked:
        await _booked(w)
    await _candidate(w, "verify")
    one = w["one"]["id"]
    acts = {
        "cancel": (
            _by(
                w["curator"],
                lambda u, s: schools_module.cancel_school_master_offer(
                    u.id, w["school"], one, s, actor=u,
                ),
            ),
            (schools_module, "_lock_school_as_owner"),
        ),
        "decline": (
            _by(
                w["one"],
                lambda u, s: schools_module.decline_school_master_offer(
                    w["school"], u.id, s, actor=u,
                ),
            ),
            (schools_module, "_name_in_school"),
        ),
        "reject": (
            _by(
                w["admin"],
                lambda u, s: admin_masters.reject_master(one, u, "no", s),
            ),
            (schools_module, "_name_in_school"),
        ),
        "delete school": (
            _by(
                w["curator"],
                lambda u, s: schools_module.delete_school(u.id, w["school"], s),
            ),
            None,
        ),
    }
    call, next_step = acts[act]
    if act == "delete school" and not block_first:
        # Its children are gone, the member row with them; its practices next.
        next_step = _paused_at_the_practices(monkeypatch)
    if block_first:
        result = await race(
            monkeypatch, holder=_blocks(w),
            pause_in=(schools_module, "close_practices_to"), pause="after",
            rival=call,
        )
    else:
        result = await race(
            monkeypatch, holder=call, pause_in=next_step, rival=_blocks(w),
        )
    assert_no_deadlock(result)
    assert result.holder.committed, result.holder.error
    assert await _offers() == set()
    if act == "delete school" and not block_first:
        assert isinstance(result.rival.error, NotFoundError), result.rival.error
        return
    assert result.rival.committed, result.rival.error
    if act != "delete school":
        await _is_blocked(w)


def _paused_at_the_practices(monkeypatch: pytest.MonkeyPatch) -> tuple:
    """delete_school makes no call of its own between its children and its
    practices: a seam in front of that statement."""

    async def _reached() -> None:
        return None

    monkeypatch.setattr(schools_module, "_be444_pause", _reached, raising=False)
    real = AsyncSession.execute

    async def _execute(self, statement, *args, **kwargs):
        sql = str(statement) if getattr(statement, "is_select", False) else ""
        if sql.startswith("SELECT practices.id") and "practices.school_id = " in sql:
            await schools_module._be444_pause()
        return await real(self, statement, *args, **kwargs)

    monkeypatch.setattr(AsyncSession, "execute", _execute)
    return schools_module, "_be444_pause"


async def test_two_blocks_at_once(w: dict, monkeypatch: pytest.MonkeyPatch) -> None:
    await _booked(w)
    result = await race(
        monkeypatch, holder=_blocks(w),
        pause_in=(schools_module, "close_practices_to"), pause="after",
        rival=_blocks(w),
    )
    _assert_both(result)
    assert result.rival_waited
    assert await _offers() == set()
    await _is_blocked(w)


# -- 3. Which offers a block takes ----------------------------------------------------


async def test_a_block_takes_the_offer_of_this_person_in_this_school(
    client: AsyncClient, w: dict,
) -> None:
    """Another school's offer to him and this school's to another stay, and
    the approval after it asks him for the other school alone. Without a
    booking, a second block, a person never offered: as before."""
    two = await person(client, BAND_MIN + 4, "Two")
    other = await school(
        w["master"], f"BE-444 {uuid4().hex[:8]}", students=[w["one"]],
    )
    async with get_session_factory()() as s:
        s.add(SchoolMember(school_id=w["school"], user_id=two["id"], kind="student"))
        await s.commit()
    await _offered(other, w["one"])
    await _offered(w["school"], two)
    for _ in range(2):
        async with get_session_factory()() as s:
            await _blocks(w)(s)
            await s.commit()
    assert await _offers() == {(other, w["one"]["id"]), (w["school"], two["id"])}
    await _is_blocked(w)

    await _candidate(w, "verify")
    approve, _ = _approves(w, "verify")
    async with get_session_factory()() as s:
        await approve(s)
        await s.commit()
    async with get_session_factory()() as s:
        asked = await s.scalars(
            select(OutboxEvent.payload["action_data"]["params"]["school_id"].astext)
            .where(
                OutboxEvent.payload["target_value"].astext == str(w["one"]["id"]),
                OutboxEvent.payload["type"].astext == ASKED,
            )
        )
        assert asked.all() == [str(other)]


async def test_a_block_of_a_person_never_offered(w: dict) -> None:
    async with get_session_factory()() as s:
        await s.execute(
            update(SchoolMasterOffer)
            .where(SchoolMasterOffer.to_user_id == w["one"]["id"])
            .values(to_user_id=w["master"]["id"])
        )
        await s.commit()
    async with get_session_factory()() as s:
        await _blocks(w)(s)
        await s.commit()
    assert await _offers() == {(w["school"], w["master"]["id"])}
    await _is_blocked(w)
    assert await _told(w["one"]) == {BLOCKED}
