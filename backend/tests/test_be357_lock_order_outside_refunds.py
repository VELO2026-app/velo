# =============================================================================
# VELO -- BE-357: the person's users row before a master profile, outside
# the refunds
# =============================================================================
# Band 80220-80259 (the BE-357 handoff, telegram_id_bands.py).
#
# A purchase takes its buyer's users row and then the profiles of
# the ledgers' owners: the practice's master and its school's curator
# (payments/purchase.py LOCKS). A writer holding such a profile and THEN
# taking the buyer's row -- if only by an INSERT referencing him, an FK's
# KEY SHARE -- closed a cycle with that purchase (40P01) while it held the
# row FOR UPDATE; since BE-419 it holds it FOR NO KEY UPDATE, and a writer of
# the row itself is what waits for it there. BE-353 turned the
# refunds; here the others found by the probe of every writer of a master
# profile (the BE-357 report):
#   - a withdrawal: the master's profile, then the Withdrawal and ledger
#     rows referencing him -- against a purchase by him as the curator of
#     the bought practice's school;
#   - the completion of a practice: the master's profile, then the diary
#     rows of the participants -- against a purchase by a participant of
#     another practice of the master;
#   - a curator creating a practice for a master or publishing his draft:
#     the master's profile FOR SHARE, then the practice's own row --
#     against a purchase by that master as a curator;
#   - an offer of mastership: the candidate's profile FOR SHARE, then the
#     offer referencing him -- the same purchase.
# Each now takes the person's row first. One race per writer, both orders;
# then the window the offer's users row closes (a profile born under it).
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.bookings.service as bookings_module
import app.modules.payments.purchase as purchase_module
import app.modules.practices.service as practices_module
import app.modules.schools.service as schools_module
import app.modules.withdrawals.service as withdrawals_module
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.modules.admin.users.service import make_master
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.service import auto_finalize_practice, create_booking
from app.modules.diary.models import DiaryEvent
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import (
    CompanyLedger,
    MasterLedger,
    UserLedger,
)
from app.modules.payments.service import record_master_ledger, record_user_ledger
from app.modules.practices.models import Practice
from app.modules.practices.schemas import CreatePracticeRequest, UpdatePracticeRequest
from app.modules.practices.service import create_practice, update_practice
from app.modules.schools.models import (
    School,
    SchoolMasterOffer,
    SchoolMember,
    SchoolMemberKind,
)
from app.modules.schools.service import offer_school_master
from app.modules.stream.models import PracticeMeeting
from app.modules.users.models import User, UserRole
from app.modules.withdrawals.models import Withdrawal
from app.modules.withdrawals.service import create_withdrawal
from tests.helpers import InstanceValues, auth_headers, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 80220, 80259

PRACTICES = "/api/v1/practices"
BOOKINGS = "/api/v1/bookings"
PLATFORM = 15
PRICE = 10_000
TOPUP = 100_000
CREDIT = 5_000
WITHDRAW = 1_000


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


async def _clean(session: AsyncSession) -> None:
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
    await session.commit()


@pytest.fixture(autouse=True)
async def _cleanup(
    db_session: AsyncSession,
    instance_values: InstanceValues,
) -> AsyncGenerator[None, None]:
    await instance_values(
        platform_share_percent=PLATFORM,
        min_withdrawal_cents=1,
        withdrawal_fee_cents=0,
    )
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
                    data={
                        "account": {"status": "verified"},
                        "profile": {"display_name": "Test Master", "bio": "m"},
                        "payout": {"method": "card", "card": "4111"},
                    },
                )
            )
            await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    """Masters M and N; C, a master who curates a school where M teaches;
    U, a participant; X, a member with no profile. U and C topped up."""
    world = {
        "m": await _person(client, 1, master=True, name="Iryna"),
        "n": await _person(client, 2, master=True, name="Taras"),
        "c": await _person(client, 3, master=True, name="Sofiia"),
        "u": await _person(client, 4, name="Pavlo"),
        "x": await _person(client, 5, name="Marta"),
    }
    for who in ("u", "c"):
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


async def _member(school_id: UUID, person: dict, kind: SchoolMemberKind) -> None:
    async with get_session_factory()() as s:
        s.add(SchoolMember(school_id=school_id, user_id=person["id"], kind=kind.value))
        await s.commit()


def _practice_body(**extra) -> dict:
    return {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": f"BE-357 {uuid4().hex[:8]}",
        "scheduled_at": (datetime.now(UTC) + timedelta(days=7)).isoformat(),
        "duration_minutes": 60,
        "timezone": "UTC",
        **extra,
    }


async def _practice(
    client: AsyncClient,
    master: dict,
    *,
    school_id: UUID | None = None,
    publish: bool = True,
) -> UUID:
    """A paid practice of the master, created as he creates one; the school
    is put on the row afterwards (a practice of that school)."""
    resp = await client.post(
        PRACTICES,
        json=_practice_body(is_free=False, price_cents=PRICE),
        headers=master["h"],
    )
    assert resp.status_code == 201, resp.text
    practice_id = UUID(resp.json()["id"])
    if school_id is not None:
        async with get_session_factory()() as s:
            await s.execute(
                update(Practice)
                .where(Practice.id == practice_id)
                .values(school_id=school_id)
            )
            await s.commit()
    if publish:
        resp = await client.patch(
            f"{PRACTICES}/{practice_id}",
            json={"status": "scheduled"},
            headers=master["h"],
        )
        assert resp.status_code == 200, resp.text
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


def _buy(person: dict, practice_id: UUID):
    async def call(session: AsyncSession) -> None:
        await create_booking(
            await session.get(User, person["id"]), practice_id, session
        )

    return call


async def _curator_buys_in_his_school(client: AsyncClient, world: dict) -> UUID:
    """C curates a school where M teaches: C's purchase of M's practice
    there takes C's own profile among the ledgers' owners."""
    school = await _school(world["c"])
    return await _practice(client, world["m"], school_id=school)


async def _race(
    monkeypatch, first: str, writer, writer_pause, purchase, *,
    purchase_pause: str = "before",
) -> object:
    """writer first: the writer stops at writer_pause holding the profile;
    the purchase comes. purchase first: the purchase stops holding its
    buyer's row, before the owners -- or after them (purchase_pause) -- and
    the writer comes."""
    if first == "writer":
        return await race(
            monkeypatch,
            holder=writer,
            pause_in=writer_pause,
            pause="after",
            rival=purchase,
        )
    return await race(
        monkeypatch,
        holder=purchase,
        pause_in=(purchase_module, "lock_ledger_owners"),
        pause=purchase_pause,
        rival=writer,
    )


def _assert_both_committed(result) -> None:
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error


# ---------------------------------------------------------------------------
# A withdrawal against a purchase by the withdrawing master as a curator
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("first", ["writer", "purchase"])
async def test_a_withdrawal_and_a_purchase_of_the_same_master_do_not_deadlock(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
    first: str,
) -> None:
    """writer first: the withdrawal stops once it holds C's row and C's
    profile (after lock_ledger_owners); C buys M's place in his school and
    must wait: at his profile. purchase first: the purchase stops holding
    C's row and C's profile; the withdrawal comes and must wait at the
    profile.

    The purchase used to stop before the owners, and the withdrawal waited
    at C's row: right while the purchase held it FOR UPDATE, which no KEY
    SHARE passes -- profile first, the withdrawal's rows referencing C
    waited for the purchase while the purchase waited for C's profile:
    40P01. BE-419 made that lock FOR NO KEY UPDATE: a withdrawal takes only
    a KEY SHARE of the row and passes it; the profile is where the two
    meet."""
    c = world["c"]
    practice = await _curator_buys_in_his_school(client, world)
    async with get_session_factory()() as s:
        await record_master_ledger(
            user_id=c["id"],
            amount_cents=CREDIT,
            reason="test:credit",
            is_frozen=False,
            session=s,
        )
        await s.commit()

    async def withdraw(session: AsyncSession) -> None:
        # The route's call: the profile is read under its lock inside
        # (BE-403), nothing is handed in.
        await create_withdrawal(
            await session.get(User, c["id"]),
            WITHDRAW,
            session,
        )

    result = await _race(
        monkeypatch,
        first,
        withdraw,
        (withdrawals_module, "lock_ledger_owners"),
        _buy(c, practice),
        purchase_pause="after",
    )
    _assert_both_committed(result)
    assert await _statuses(practice, c) == [BookingStatus.CONFIRMED.value]
    assert await _ledgers_sum(practice) == 0
    async with get_session_factory()() as s:
        withdrawals = (
            (await s.execute(select(Withdrawal).where(Withdrawal.user_id == c["id"])))
            .scalars()
            .all()
        )
        assert [w.amount_cents for w in withdrawals] == [WITHDRAW]
        held = (
            await s.execute(
                select(func.coalesce(func.sum(MasterLedger.amount_cents), 0)).where(
                    MasterLedger.reason == f"withdrawal_hold:{withdrawals[0].id}"
                )
            )
        ).scalar_one()
        assert held == 0
        profile = await s.get(MasterProfile, c["id"])
        assert profile.available_cents == CREDIT - WITHDRAW


# ---------------------------------------------------------------------------
# The completion of a practice against a purchase by a participant
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("first", ["writer", "purchase"])
async def test_a_completion_and_a_purchase_of_a_participant_do_not_deadlock(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
    first: str,
) -> None:
    """writer first: the completion of M's P1 stops after finalize_purchases
    -- it holds M's profile, and U's row before it; U buys M's P2 and must
    wait at his own row. purchase first: the purchase stops holding U's
    row; the completion comes and must wait at it, before M's profile.
    Profile first, the diary row of U's outcome waited for the purchase
    while the purchase waited for M's profile: 40P01."""
    m, u = world["m"], world["u"]
    first_practice = await _practice(client, m)
    second_practice = await _practice(client, m)
    booking = await _book(client, u, first_practice)

    async def complete(session: AsyncSession) -> None:
        await auto_finalize_practice(first_practice, session)

    result = await _race(
        monkeypatch,
        first,
        complete,
        (bookings_module, "finalize_purchases"),
        _buy(u, second_practice),
    )
    _assert_both_committed(result)
    assert await _statuses(first_practice, u) == [BookingStatus.NO_SHOW.value]
    assert await _statuses(second_practice, u) == [BookingStatus.CONFIRMED.value]
    for practice in (first_practice, second_practice):
        assert await _ledgers_sum(practice) == 0
    async with get_session_factory()() as s:
        cards = (
            await s.execute(
                select(func.count())
                .select_from(DiaryEvent)
                .where(
                    DiaryEvent.user_id == u["id"],
                    DiaryEvent.source_id == booking,
                )
            )
        ).scalar_one()
        assert cards >= 1


# ---------------------------------------------------------------------------
# A curator acting for a master, an offer of mastership -- against a
# purchase by that master as a curator
# ---------------------------------------------------------------------------


async def _for_master_writer(client: AsyncClient, world: dict, kind: str):
    """N curates a school where C is a master; N creates a practice for C,
    or publishes C's draft there."""
    c, n = world["c"], world["n"]
    school = await _school(n)
    await _member(school, c, SchoolMemberKind.MASTER)
    if kind == "create":
        body = CreatePracticeRequest.model_validate(
            _practice_body(is_free=True, master_id=str(c["id"]), school_id=str(school))
        )

        async def create(session: AsyncSession) -> None:
            await create_practice(await session.get(User, n["id"]), body, session)

        return create
    draft = await _practice(client, c, school_id=school, publish=False)

    async def publish(session: AsyncSession) -> None:
        await update_practice(
            draft,
            await session.get(User, n["id"]),
            UpdatePracticeRequest(status="scheduled"),
            session,
        )

    return publish


@pytest.mark.parametrize("first", ["writer", "purchase"])
@pytest.mark.parametrize("kind", ["create", "publish"])
async def test_a_curator_acting_for_a_master_and_his_purchase_do_not_deadlock(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    first: str,
) -> None:
    """writer first: N's act stops after _lock_school_master_or_400 -- C's
    member row, C's users row, C's profile FOR SHARE; C buys M's place in
    his own school and must wait at his row. purchase first: the purchase
    stops holding C's row; N's act must wait at it, before C's profile.
    Profile first, the row referencing C -- the practice's own on a create,
    its FK's KEY SHARE -- waits for the purchase while the purchase waits for
    C's profile: 40P01."""
    c = world["c"]
    practice = await _curator_buys_in_his_school(client, world)
    writer = await _for_master_writer(client, world, kind)

    result = await _race(
        monkeypatch,
        first,
        writer,
        (practices_module, "_lock_school_master_or_400"),
        _buy(c, practice),
    )
    _assert_both_committed(result)
    assert await _statuses(practice, c) == [BookingStatus.CONFIRMED.value]
    assert await _ledgers_sum(practice) == 0
    async with get_session_factory()() as s:
        published = (
            await s.execute(
                select(func.count())
                .select_from(Practice)
                .where(Practice.master_id == c["id"], Practice.status == "scheduled")
            )
        ).scalar_one()
        assert published == 1
        # And the publication went through whole: its meeting is wanted. (His
        # registration with a service was the row that met the purchase until
        # BE-422; the worker writes it now, after the commit.)
        wanted = (
            await s.execute(
                select(func.count())
                .select_from(PracticeMeeting)
                .join(Practice, Practice.id == PracticeMeeting.practice_id)
                .where(Practice.master_id == c["id"], Practice.status == "scheduled")
            )
        ).scalar_one()
        assert wanted == 1


@pytest.mark.parametrize("first", ["writer", "purchase"])
async def test_an_offer_of_mastership_and_the_candidates_purchase_do_not_deadlock(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
    first: str,
) -> None:
    """writer first: N's offer to C stops after _lock_master_profile -- C's
    member row, C's users row, C's profile FOR SHARE; C buys M's place in
    his own school and must wait at his row. purchase first: the purchase
    stops holding C's row; the offer must wait at it, before C's profile.
    Profile first, the offer's row referencing C waited for the purchase
    while the purchase waited for C's profile: 40P01."""
    c, n = world["c"], world["n"]
    practice = await _curator_buys_in_his_school(client, world)
    school = await _school(n)
    await _member(school, c, SchoolMemberKind.STUDENT)

    async def offer(session: AsyncSession) -> None:
        await offer_school_master(
            n["id"],
            school,
            c["id"],
            session,
            actor=await session.get(User, n["id"]),
        )

    result = await _race(
        monkeypatch,
        first,
        offer,
        (schools_module, "_lock_master_profile"),
        _buy(c, practice),
    )
    _assert_both_committed(result)
    assert await _statuses(practice, c) == [BookingStatus.CONFIRMED.value]
    assert await _ledgers_sum(practice) == 0
    async with get_session_factory()() as s:
        offers = (
            await s.execute(
                select(func.count())
                .select_from(SchoolMasterOffer)
                .where(SchoolMasterOffer.to_user_id == c["id"])
            )
        ).scalar_one()
        assert offers == 1


# ---------------------------------------------------------------------------
# The window the offer's users row closes: a profile born under the offer
# ---------------------------------------------------------------------------


async def test_a_master_made_while_he_is_offered_mastership_is_asked(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """N offers mastership to X, a member with no profile; the offer stops
    once it has read X's verification ("not verified": there is no
    profile). The admin makes X a master meanwhile -- make_master takes
    X's users row FOR NO KEY UPDATE before it INSERTs the profile, so it
    waits for the offer's commit, and its announce then finds the offer:
    X is asked to answer. Without the offer's users row the profile was
    born under the offer: the announce ran over a set without it, the offer
    read "not verified", and nobody asked X."""
    n, x = world["n"], world["x"]
    school = await _school(n)
    await _member(school, x, SchoolMemberKind.STUDENT)

    async def offer(session: AsyncSession) -> None:
        await offer_school_master(
            n["id"],
            school,
            x["id"],
            session,
            actor=await session.get(User, n["id"]),
        )

    async def made(session: AsyncSession) -> None:
        await make_master(x["id"], await session.get(User, n["id"]), session)

    result = await race(
        monkeypatch,
        holder=offer,
        pause_in=(schools_module, "_has_master_capability"),
        pause="after",
        rival=made,
    )
    _assert_both_committed(result)
    async with get_session_factory()() as s:
        offer_id = (
            await s.execute(
                select(SchoolMasterOffer.id).where(
                    SchoolMasterOffer.to_user_id == x["id"],
                )
            )
        ).scalar_one()
        keys = (
            (
                await s.execute(
                    select(OutboxEvent.payload["idempotency_key"].astext).where(
                        OutboxEvent.payload["target_value"].astext == str(x["id"]),
                        OutboxEvent.payload["type"].astext == "school.master_offered",
                    )
                )
            )
            .scalars()
            .all()
        )
    assert [k for k in keys if k.startswith(f"school-master-offer-ready:{offer_id}:")]


# ---------------------------------------------------------------------------
# Emptiness: a completion with nobody to write takes nobody
# ---------------------------------------------------------------------------


async def test_a_completion_without_participants_takes_nobody(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """No confirmed booking: the set is empty and lock_people takes nothing
    (its own emptiness is tests/test_be353_refund_lock_order.py's)."""
    taken: list[set] = []
    real = bookings_module.lock_people

    async def spy(*, user_ids, session):
        taken.append(set(user_ids))
        await real(user_ids=user_ids, session=session)

    monkeypatch.setattr(bookings_module, "lock_people", spy)
    practice = await _practice(client, world["m"])
    async with get_session_factory()() as s:
        await auto_finalize_practice(practice, s)
        await s.commit()
    assert taken == [set()]
    async with get_session_factory()() as s:
        assert (await s.get(Practice, practice)).status == "completed"
