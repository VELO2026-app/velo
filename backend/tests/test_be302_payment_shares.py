# =============================================================================
# VELO -- BE-302: a paid practice shared by the platform, the school, the master
# =============================================================================
# Band 79700-79739 (free window after test_be323_event_terms, telegram_id_bands.py).
#
# One test per row of the BE-302 gate's tables of states -- the gate and
# the pre-gate of variant B (owner 09.12: the school's share is written at
# the purchase, frozen, freed at the completion, returned by every refund);
# the report maps them -- the three axes of the twins, the route of the
# school's share, the platform's share of the instance's settings (BE-360;
# the passport's PLATFORM_SHARE_PERCENT before it), the checks of the
# snapshot, and the races of purchase.py LOCKS: two purchases, two refunds,
# two completions of a crossed curation; a purchase by a curator against a
# refund that returns his share; a block's refunds of two curators against
# a purchase.
#
# THE PLATFORM'S SHARE IS SET HERE, 15, into the instance's settings (the
# instance_values fixture, put back at teardown): the store starts at 0
# (owner, BE-360), and the sums below are written for 15.
#
# Every money row of a practice names it in its reason (`...practice=<id>`),
# so "the three ledgers still sum to 0" is checked per practice of this file,
# not over the whole database (top-ups have no counterpart in tests).
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

import app.modules.payments.purchase as purchase_module
import app.modules.payments.refund as refund_module
import app.modules.practices.close_service as close_module
from app.core.audit import AuditLog
from app.core.database import get_session_factory
from app.core.exceptions import BadRequestError
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.service import (
    auto_finalize_practice,
    cancel_booking,
    create_booking,
)
from app.modules.masters.groups_service import block_student
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import (
    CompanyLedger,
    MasterLedger,
    Purchase,
    PurchaseStatus,
    UserLedger,
)
from app.modules.payments.purchase import finalize_purchases
from app.modules.payments.refund import refund_booking
from app.modules.payments.service import record_user_ledger
from app.modules.practices.models import Practice
from app.modules.promos.models import Promo, PromoType
from app.modules.schools.models import School, SchoolMember, SchoolMemberKind
from app.modules.schools.service import block_school_member
from app.modules.users.models import User, UserRole
from tests.helpers import (
    InstanceValues,
    auth_headers,
    full_cleanup_range,
    instance_value,
    login_user,
)
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 79700, 79739

BOOKINGS = "/api/v1/bookings"
PRACTICES = "/api/v1/practices"
SHARE = "/api/v1/admin/schools/{}/share"
ADMIN_SETTINGS = "/api/v1/admin/settings"
PROMO_PREFIX = "BE302"

PLATFORM = 15
COMMISSION = "Комиссия"
SCHOOL_SHARE = "Доля школы"


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


async def _clean(session: AsyncSession) -> None:
    band_users = select(User.id).where(User.telegram_id.between(BAND_MIN, BAND_MAX))
    band_practices = select(Practice.id).where(Practice.master_id.in_(band_users))
    ids = [str(pid) for pid in (await session.execute(band_practices)).scalars()]
    # A company promo's marketing row names no purchase (reference_id is
    # NULL at the purchase): it is found by the practice in its reason.
    if ids:
        await session.execute(
            delete(CompanyLedger).where(
                or_(*(CompanyLedger.reason.like(f"%practice={i}%") for i in ids))
            )
        )
    await session.execute(delete(Promo).where(Promo.code.like(f"{PROMO_PREFIX}%")))
    # Committed before the helper: full_cleanup_range opens with a rollback.
    await session.commit()
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
    await session.commit()


@pytest.fixture(autouse=True)
async def _cleanup(
    db_session: AsyncSession,
    instance_values: InstanceValues,
) -> AsyncGenerator[None, None]:
    await instance_values(platform_share_percent=PLATFORM)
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
    """An admin, master A, curator B, a third master C, two buyers."""
    return {
        "admin": await _person(client, 0, role=UserRole.ADMIN, name="Olena"),
        "a": await _person(client, 1, role=UserRole.MASTER, name="Iryna"),
        "b": await _person(client, 2, role=UserRole.MASTER, name="Bohdan"),
        "c": await _person(client, 3, role=UserRole.MASTER, name="Sofiia"),
        "u": await _person(client, 4, name="Pavlo"),
        "v": await _person(client, 5, name="Marta"),
    }


async def _school(curator: dict, share: int = 0) -> UUID:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=curator["id"],
            name=f"S{uuid4().hex[:8]}",
            share_percent=share,
        )
        s.add(school)
        await s.commit()
        return school.id


async def _set_share(school_id: UUID, share: int) -> None:
    async with get_session_factory()() as s:
        await s.execute(
            update(School).where(School.id == school_id).values(share_percent=share)
        )
        await s.commit()


async def _practice(
    client: AsyncClient,
    master: dict,
    *,
    price: int = 10000,
    school_id: UUID | None = None,
    hours_ahead: int = 168,
) -> UUID:
    """A scheduled practice of the master, created as he creates one; the
    school is put on the row afterwards -- a public practice of the school,
    which anybody books."""
    body = {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": f"BE-302 {uuid4().hex[:8]}",
        "scheduled_at": (datetime.now(UTC) + timedelta(hours=hours_ahead)).isoformat(),
        "duration_minutes": 60,
        "timezone": "UTC",
        "is_free": price == 0,
        "price_cents": price,
    }
    resp = await client.post(PRACTICES, json=body, headers=master["h"])
    assert resp.status_code == 201, resp.text
    practice_id = UUID(resp.json()["id"])
    resp = await client.patch(
        f"{PRACTICES}/{practice_id}", json={"status": "scheduled"}, headers=master["h"],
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


async def _topup(person: dict, amount: int = 100_000) -> None:
    async with get_session_factory()() as s:
        await record_user_ledger(
            user_id=person["id"], amount_cents=amount, reason="test:topup", session=s,
        )
        await s.commit()


async def _book(
    client: AsyncClient, person: dict, practice_id: UUID, promo: str | None = None,
) -> UUID:
    body: dict = {"practice_id": str(practice_id)}
    if promo is not None:
        body["promo_code"] = promo
    resp = await client.post(BOOKINGS, json=body, headers=person["h"])
    assert resp.status_code == 201, resp.text
    return UUID(resp.json()["id"])


async def _finalize(practice_id: UUID) -> None:
    async with get_session_factory()() as s:
        await auto_finalize_practice(practice_id, s)
        await s.commit()


async def _purchase(booking_id: UUID) -> Purchase:
    async with get_session_factory()() as s:
        return (
            await s.execute(select(Purchase).where(Purchase.booking_id == booking_id))
        ).scalar_one()


async def _rows(person: dict, practice_id: UUID) -> list[tuple]:
    """The person's titled master_ledger rows of this practice:
    (title, amount, counterparty, is_frozen), by title and amount -- the
    rows of one transaction share their created_at, so the order written
    is not kept."""
    async with get_session_factory()() as s:
        rows = (
            await s.execute(
                select(MasterLedger)
                .where(
                    MasterLedger.user_id == person["id"],
                    MasterLedger.practice_id == practice_id,
                    MasterLedger.title.isnot(None),
                )
            )
        ).scalars()
        return sorted(
            ((r.title, r.amount_cents, r.counterparty_id, r.is_frozen) for r in rows),
            key=lambda row: (row[0], row[1]),
        )


async def _shares(person: dict, practice_id: UUID) -> list[tuple]:
    """The person's rows of this practice that are not the sale."""
    return [r for r in await _rows(person, practice_id) if r[0] != "Оплата за практику"]


async def _balances(person: dict) -> tuple[int, int]:
    """(frozen, available) of the person's master profile, and the ledger
    agreeing with them."""
    async with get_session_factory()() as s:
        profile = await s.get(MasterProfile, person["id"])
        sums = (
            await s.execute(
                select(
                    func.coalesce(
                        func.sum(MasterLedger.amount_cents).filter(
                            MasterLedger.is_frozen.is_(True)
                        ),
                        0,
                    ),
                    func.coalesce(
                        func.sum(MasterLedger.amount_cents).filter(
                            MasterLedger.is_frozen.is_(False)
                        ),
                        0,
                    ),
                ).where(MasterLedger.user_id == person["id"])
            )
        ).one()
        assert (profile.frozen_cents, profile.available_cents) == tuple(sums)
        return profile.frozen_cents, profile.available_cents


async def _company(practice_id: UUID) -> int:
    async with get_session_factory()() as s:
        return (
            await s.execute(
                select(func.coalesce(func.sum(CompanyLedger.amount_cents), 0)).where(
                    CompanyLedger.reason == f"commission:practice={practice_id}"
                )
            )
        ).scalar_one()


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


async def _school_rows_anywhere(practice_id: UUID) -> int:
    async with get_session_factory()() as s:
        return (
            await s.execute(
                select(func.count()).where(
                    MasterLedger.reason == f"school_share:practice={practice_id}"
                )
            )
        ).scalar_one()


# ---------------------------------------------------------------------------
# The states at the completion
# ---------------------------------------------------------------------------


async def test_a_practice_outside_any_school_pays_the_platform_alone(
    client: AsyncClient, world: dict,
) -> None:
    a, u = world["a"], world["u"]
    practice = await _practice(client, a)
    await _topup(u)
    booking = await _book(client, u, practice)
    p = await _purchase(booking)
    assert (p.platform_share_percent, p.school_share_percent) == (PLATFORM, 0)
    assert p.school_curator_user_id is None

    await _finalize(practice)

    p = await _purchase(booking)
    assert (p.status, p.commission_cents, p.school_share_cents) == (
        PurchaseStatus.COMPLETED.value, 1500, 0,
    )
    assert await _shares(a, practice) == [(COMMISSION, -1500, None, False)]
    assert await _school_rows_anywhere(practice) == 0
    assert await _company(practice) == 1500
    assert await _balances(a) == (0, 8500)
    assert await _ledgers_sum(practice) == 0


async def test_a_school_practice_pays_the_platform_the_curator_and_the_master(
    client: AsyncClient, world: dict,
) -> None:
    a, b, u = world["a"], world["b"], world["u"]
    school = await _school(b, share=10)
    practice = await _practice(client, a, school_id=school)
    await _topup(u)
    booking = await _book(client, u, practice)
    p = await _purchase(booking)
    assert (p.platform_share_percent, p.school_share_percent) == (PLATFORM, 10)
    assert p.school_curator_user_id == b["id"]
    # At the purchase: the school's share, frozen, out of the master's.
    assert p.school_share_cents == 1000
    assert await _shares(a, practice) == [(SCHOOL_SHARE, -1000, b["id"], True)]
    assert await _shares(b, practice) == [(SCHOOL_SHARE, 1000, a["id"], True)]
    assert await _balances(a) == (9000, 0)
    assert await _balances(b) == (1000, 0)
    assert await _ledgers_sum(practice) == 0

    await _finalize(practice)

    p = await _purchase(booking)
    assert (p.commission_cents, p.school_share_cents) == (1500, 1000)
    assert await _shares(a, practice) == [
        (SCHOOL_SHARE, -1000, b["id"], False),
        (COMMISSION, -1500, None, False),
    ]
    assert await _shares(b, practice) == [(SCHOOL_SHARE, 1000, a["id"], False)]
    assert await _company(practice) == 1500
    assert await _balances(a) == (0, 7500)
    assert await _balances(b) == (0, 1000)
    assert await _ledgers_sum(practice) == 0


async def test_a_curator_of_his_own_practice_gets_both_rows(
    client: AsyncClient, world: dict,
) -> None:
    """The master is the curator: the two rows of the school's share are
    written, one against the other, into his one ledger (owner, gate 09.12:
    no branch of its own)."""
    a, u = world["a"], world["u"]
    school = await _school(a, share=10)
    practice = await _practice(client, a, school_id=school)
    await _topup(u)
    booking = await _book(client, u, practice)
    assert (await _purchase(booking)).school_curator_user_id == a["id"]

    await _finalize(practice)

    assert await _shares(a, practice) == [
        (SCHOOL_SHARE, -1000, a["id"], False),
        (SCHOOL_SHARE, 1000, a["id"], False),
        (COMMISSION, -1500, None, False),
    ]
    assert await _balances(a) == (0, 8500)
    assert await _ledgers_sum(practice) == 0


@pytest.mark.parametrize(
    ("platform", "school_share", "price", "expected"),
    [
        # Goodo: 0 / 0 -- the master gets all; the zero rows are written.
        pytest.param(0, 0, 10000, (0, 0, 10000), id="goodo-0-0"),
        pytest.param(15, 10, 10000, (1500, 1000, 7500), id="15-10"),
        pytest.param(0, 100, 10000, (0, 10000, 0), id="0-100-master-0"),
        pytest.param(100, 0, 10000, (10000, 0, 0), id="100-0"),
        # Rounding down each share: 149.85 -> 149, 99.9 -> 99, 751 left.
        pytest.param(15, 10, 999, (149, 99, 751), id="rounding-to-the-master"),
    ],
)
async def test_the_shares_by_the_snapshot(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
    platform: int,
    school_share: int,
    price: int,
    expected: tuple[int, int, int],
) -> None:
    a, b, u = world["a"], world["b"], world["u"]
    await instance_values(platform_share_percent=platform)
    school = await _school(b, share=school_share)
    practice = await _practice(client, a, school_id=school, price=price)
    await _topup(u)
    booking = await _book(client, u, practice)

    await _finalize(practice)

    platform_cents, school_cents, master_cents = expected
    p = await _purchase(booking)
    assert (p.commission_cents, p.school_share_cents) == (platform_cents, school_cents)
    assert await _shares(a, practice) == [
        (SCHOOL_SHARE, -school_cents, b["id"], False),
        (COMMISSION, -platform_cents, None, False),
    ]
    assert await _shares(b, practice) == [(SCHOOL_SHARE, school_cents, a["id"], False)]
    assert await _balances(a) == (0, master_cents)
    assert await _balances(b) == (0, school_cents)
    assert await _ledgers_sum(practice) == 0


async def test_a_free_practice_of_a_school_writes_the_zero_pairs(
    client: AsyncClient, world: dict,
) -> None:
    a, b, u = world["a"], world["b"], world["u"]
    school = await _school(b, share=10)
    practice = await _practice(client, a, school_id=school, price=0)
    booking = await _book(client, u, practice)

    await _finalize(practice)

    p = await _purchase(booking)
    assert (p.paid_cents, p.commission_cents, p.school_share_cents) == (0, 0, 0)
    assert await _shares(a, practice) == [
        (SCHOOL_SHARE, 0, b["id"], False),
        (COMMISSION, 0, None, False),
    ]
    assert await _shares(b, practice) == [(SCHOOL_SHARE, 0, a["id"], False)]
    assert await _ledgers_sum(practice) == 0


async def test_a_company_promo_credits_the_price_and_shares_the_paid(
    client: AsyncClient, world: dict, db_session: AsyncSession,
) -> None:
    """The master is credited the price (the company pays the discount);
    both shares are of what the participant paid."""
    a, b, u = world["a"], world["b"], world["u"]
    school = await _school(b, share=10)
    practice = await _practice(client, a, school_id=school, price=10000)
    code = f"{PROMO_PREFIX}{uuid4().hex[:6].upper()}"
    db_session.add(
        Promo(
            code=code,
            type=PromoType.COMPANY.value,
            discount_percent=50,
            used_count=0,
            valid_from=datetime.now(UTC) - timedelta(hours=1),
            is_active=True,
        )
    )
    await db_session.commit()
    await _topup(u)
    booking = await _book(client, u, practice, promo=code)
    p = await _purchase(booking)
    assert (p.amount_cents, p.paid_cents) == (10000, 5000)

    await _finalize(practice)

    p = await _purchase(booking)
    assert (p.commission_cents, p.school_share_cents) == (750, 500)
    assert await _balances(a) == (0, 10000 - 750 - 500)
    assert await _balances(b) == (0, 500)
    assert await _ledgers_sum(practice) == 0


async def test_the_share_goes_to_the_curator_of_the_purchase(
    client: AsyncClient, world: dict,
) -> None:
    """The school is handed to C between the purchase and the completion:
    the share of that purchase stays B's (owner 07.12)."""
    a, b, c, u = world["a"], world["b"], world["c"], world["u"]
    school = await _school(b, share=10)
    practice = await _practice(client, a, school_id=school)
    await _topup(u)
    booking = await _book(client, u, practice)
    async with get_session_factory()() as s:
        await s.execute(
            update(School).where(School.id == school).values(curator_user_id=c["id"])
        )
        await s.commit()

    await _finalize(practice)

    assert (await _purchase(booking)).school_curator_user_id == b["id"]
    assert await _shares(b, practice) == [(SCHOOL_SHARE, 1000, a["id"], False)]
    assert await _shares(c, practice) == []
    assert await _ledgers_sum(practice) == 0


async def test_shares_changed_after_the_purchase_do_not_reach_it(
    client: AsyncClient, world: dict, instance_values: InstanceValues,
) -> None:
    """Two purchases of one practice, one completion: each by its own
    snapshot, whatever the shares are at the completion."""
    a, b, u, v = world["a"], world["b"], world["u"], world["v"]
    school = await _school(b, share=10)
    practice = await _practice(client, a, school_id=school)
    await _topup(u)
    await _topup(v)
    first = await _book(client, u, practice)
    await _set_share(school, 20)
    await instance_values(platform_share_percent=5)
    second = await _book(client, v, practice)
    await _set_share(school, 50)
    await instance_values(platform_share_percent=40)

    await _finalize(practice)

    p1, p2 = await _purchase(first), await _purchase(second)
    assert (p1.platform_share_percent, p1.school_share_percent) == (15, 10)
    assert (p1.commission_cents, p1.school_share_cents) == (1500, 1000)
    assert (p2.platform_share_percent, p2.school_share_percent) == (5, 20)
    assert (p2.commission_cents, p2.school_share_cents) == (500, 2000)
    assert await _balances(a) == (0, 20000 - 1500 - 1000 - 500 - 2000)
    assert await _balances(b) == (0, 3000)
    assert await _ledgers_sum(practice) == 0


async def test_a_share_over_what_the_platform_leaves_is_cut_at_the_purchase(
    client: AsyncClient, world: dict, instance_values: InstanceValues,
) -> None:
    """The school's 20% was set under the platform's 15%; the settings say
    90 now -- written past the admin's check of BE-360, the state the race
    of an admin's commission against a purchase leaves (purchase.py
    _school_share). The purchase takes 10 -- what is left -- and says so."""
    a, b, u = world["a"], world["b"], world["u"]
    school = await _school(b, share=20)
    practice = await _practice(client, a, school_id=school)
    await _topup(u)
    await instance_values(platform_share_percent=90)
    with capture_logs() as logs:
        booking = await _book(client, u, practice)

    p = await _purchase(booking)
    assert (p.platform_share_percent, p.school_share_percent) == (90, 10)
    cuts = [e for e in logs if e["event"] == "school_share_cut_at_purchase"]
    assert len(cuts) == 1
    assert cuts[0]["log_level"] == "error"
    assert (cuts[0]["school_share_percent"], cuts[0]["cut_to"]) == (20, 10)

    await _finalize(practice)
    assert (await _purchase(booking)).school_share_cents == 1000
    assert await _balances(a) == (0, 0)
    assert await _ledgers_sum(practice) == 0


async def test_a_share_within_what_the_platform_leaves_is_not_cut(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The border of the cut: 85 + 15 is 100, taken as it is, nothing logged."""
    a, b, u = world["a"], world["b"], world["u"]
    school = await _school(b, share=85)
    practice = await _practice(client, a, school_id=school)
    await _topup(u)
    with capture_logs() as logs:
        booking = await _book(client, u, practice)
    assert (await _purchase(booking)).school_share_percent == 85
    assert not [e for e in logs if e["event"] == "school_share_cut_at_purchase"]


# ---------------------------------------------------------------------------
# The late cancel -- the shares booked early, by the same snapshot
# ---------------------------------------------------------------------------


async def test_a_late_cancel_frees_the_shares_at_once(
    client: AsyncClient, world: dict,
) -> None:
    """The late cancel frees the master's money and the curator's share of
    this purchase at once, and books the platform's share; the titled rows
    of the school's share stay as the purchase wrote them, frozen, until
    the practice's completion flips them -- the money is in the untitled
    pairs (refund.py B)."""
    a, b, u = world["a"], world["b"], world["u"]
    school = await _school(b, share=10)
    practice = await _practice(client, a, school_id=school, hours_ahead=1)
    await _topup(u)
    booking = await _book(client, u, practice)

    resp = await client.delete(f"{BOOKINGS}/{booking}", headers=u["h"])
    assert resp.status_code == 200, resp.text

    p = await _purchase(booking)
    assert (p.status, p.commission_cents, p.school_share_cents) == (
        PurchaseStatus.COMPLETED.value, 1500, 1000,
    )
    assert await _shares(a, practice) == [
        (SCHOOL_SHARE, -1000, b["id"], True),
        (COMMISSION, -1500, None, False),
    ]
    assert await _shares(b, practice) == [(SCHOOL_SHARE, 1000, a["id"], True)]
    assert await _balances(a) == (0, 7500)
    assert await _balances(b) == (0, 1000)
    assert await _ledgers_sum(practice) == 0

    # The repeat: the booking is cancelled, the purchase completed --
    # nothing is booked a second time, by the cancel or by the completion.
    # The completion finds no pending purchase and returns before its bulk
    # unfreeze, so the frozen pairs stay frozen, each netting 0 -- as the
    # master's sale row did before BE-302.
    resp = await client.delete(f"{BOOKINGS}/{booking}", headers=u["h"])
    assert resp.status_code == 400
    await _finalize(practice)
    assert await _shares(b, practice) == [(SCHOOL_SHARE, 1000, a["id"], True)]
    assert await _balances(a) == (0, 7500)
    assert await _balances(b) == (0, 1000)
    assert await _ledgers_sum(practice) == 0


# ---------------------------------------------------------------------------
# The refunds -- every one returns the curator's frozen share
# ---------------------------------------------------------------------------

REFUND = "Возврат"


async def _refunded(
    booking: UUID, practice: UUID, master: dict, curator: dict,
    *, credit: int = 10000, school: int = 1000,
) -> None:
    """The purchase refunded: the master returns his credit less the
    school's share, the curator of the snapshot returns the share, each
    netting 0 of this practice; the snapshot's cents stay."""
    p = await _purchase(booking)
    assert (p.status, p.commission_cents, p.school_share_cents) == (
        PurchaseStatus.REFUNDED.value, 0, school,
    )
    assert p.school_curator_user_id == curator["id"]
    assert await _shares(curator, practice) == [
        (REFUND, -school, master["id"], True),
        (SCHOOL_SHARE, school, master["id"], True),
    ]
    master_rows = await _shares(master, practice)
    assert (REFUND, -(credit - school), p.user_id, True) in master_rows
    assert (SCHOOL_SHARE, -school, curator["id"], True) in master_rows
    assert await _balances(curator) == (0, 0)
    assert await _balances(master) == (0, 0)
    assert await _ledgers_sum(practice) == 0


async def _school_world(client: AsyncClient, world: dict) -> tuple[UUID, UUID, UUID]:
    school = await _school(world["b"], share=10)
    practice = await _practice(client, world["a"], school_id=school)
    await _topup(world["u"])
    booking = await _book(client, world["u"], practice)
    return school, practice, booking


async def test_an_early_cancel_returns_the_curators_share(
    client: AsyncClient, world: dict,
) -> None:
    _school_id, practice, booking = await _school_world(client, world)
    resp = await client.delete(f"{BOOKINGS}/{booking}", headers=world["u"]["h"])
    assert resp.status_code == 200, resp.text
    await _refunded(booking, practice, world["a"], world["b"])

    # The repeat: refund_booking skips a purchase no longer pending.
    async with get_session_factory()() as s:
        b = await s.get(Booking, booking)
        p = await s.get(Practice, practice)
        await refund_booking(booking=b, practice=p, session=s)
        await s.commit()
    await _refunded(booking, practice, world["a"], world["b"])


async def test_the_practices_cancel_returns_the_curators_share(
    client: AsyncClient, world: dict,
) -> None:
    _school_id, practice, booking = await _school_world(client, world)
    resp = await client.post(
        f"{PRACTICES}/{practice}/cancel", headers=world["a"]["h"],
    )
    assert resp.status_code == 200, resp.text
    await _refunded(booking, practice, world["a"], world["b"])


async def test_a_block_in_the_school_returns_the_curators_share(
    client: AsyncClient, world: dict,
) -> None:
    school, practice, booking = await _school_world(client, world)
    async with get_session_factory()() as s:
        s.add(
            SchoolMember(
                school_id=school,
                user_id=world["u"]["id"],
                kind=SchoolMemberKind.STUDENT.value,
            )
        )
        await s.commit()
    async with get_session_factory()() as s:
        await block_school_member(
            world["b"]["id"], school, world["u"]["id"], s,
            actor=await s.get(User, world["b"]["id"]),
        )
        await s.commit()
    await _refunded(booking, practice, world["a"], world["b"])


async def test_a_block_by_the_master_returns_the_curators_share(
    client: AsyncClient, world: dict,
) -> None:
    _school_id, practice, booking = await _school_world(client, world)
    async with get_session_factory()() as s:
        await block_student(world["a"]["id"], world["u"]["id"], s)
        await s.commit()
    await _refunded(booking, practice, world["a"], world["b"])


async def test_a_refund_of_a_company_promo_returns_the_price_less_the_share(
    client: AsyncClient, world: dict, db_session: AsyncSession,
) -> None:
    """_get_master_frozen_amount: the full price less the share of what was
    paid -- 10000 - 500, not 5000 - 500."""
    a, b, u = world["a"], world["b"], world["u"]
    school = await _school(b, share=10)
    practice = await _practice(client, a, school_id=school)
    code = f"{PROMO_PREFIX}{uuid4().hex[:6].upper()}"
    db_session.add(
        Promo(
            code=code,
            type=PromoType.COMPANY.value,
            discount_percent=50,
            used_count=0,
            valid_from=datetime.now(UTC) - timedelta(hours=1),
            is_active=True,
        )
    )
    await db_session.commit()
    await _topup(u)
    booking = await _book(client, u, practice, promo=code)
    assert await _balances(a) == (9500, 0)
    assert await _balances(b) == (500, 0)

    resp = await client.delete(f"{BOOKINGS}/{booking}", headers=u["h"])
    assert resp.status_code == 200, resp.text
    await _refunded(booking, practice, a, b, credit=10000, school=500)


async def test_a_free_practice_of_a_school_refunds_the_zero_pairs(
    client: AsyncClient, world: dict,
) -> None:
    a, b, u = world["a"], world["b"], world["u"]
    school = await _school(b, share=10)
    practice = await _practice(client, a, school_id=school, price=0)
    booking = await _book(client, u, practice)
    resp = await client.delete(f"{BOOKINGS}/{booking}", headers=u["h"])
    assert resp.status_code == 200, resp.text
    await _refunded(booking, practice, a, b, credit=0, school=0)


async def test_a_refund_after_a_transfer_returns_from_the_curator_of_the_purchase(
    client: AsyncClient, world: dict,
) -> None:
    a, b, c, u = world["a"], world["b"], world["c"], world["u"]
    school, practice, booking = await _school_world(client, world)
    async with get_session_factory()() as s:
        await s.execute(
            update(School).where(School.id == school).values(curator_user_id=c["id"])
        )
        await s.commit()
    resp = await client.delete(f"{BOOKINGS}/{booking}", headers=u["h"])
    assert resp.status_code == 200, resp.text
    await _refunded(booking, practice, a, b)
    assert await _shares(c, practice) == []


async def test_a_refund_of_a_curator_of_his_own_practice(
    client: AsyncClient, world: dict,
) -> None:
    """One person, one ledger: the four rows, the practice nets 0."""
    a, u = world["a"], world["u"]
    school = await _school(a, share=10)
    practice = await _practice(client, a, school_id=school)
    await _topup(u)
    booking = await _book(client, u, practice)
    assert await _balances(a) == (10000, 0)
    resp = await client.delete(f"{BOOKINGS}/{booking}", headers=u["h"])
    assert resp.status_code == 200, resp.text
    assert await _shares(a, practice) == [
        (REFUND, -9000, u["id"], True),
        (REFUND, -1000, a["id"], True),
        (SCHOOL_SHARE, -1000, a["id"], True),
        (SCHOOL_SHARE, 1000, a["id"], True),
    ]
    assert await _balances(a) == (0, 0)
    assert await _ledgers_sum(practice) == 0


async def test_a_completion_writes_nothing_twice(
    client: AsyncClient, world: dict,
) -> None:
    """The repeat of the completion: the practice refuses it, and the
    purchases' completion itself, called again, finds nothing pending."""
    _school_id, practice, _booking = await _school_world(client, world)
    await _finalize(practice)
    with pytest.raises(BadRequestError):
        await _finalize(practice)
    async with get_session_factory()() as s:
        p = await s.get(Practice, practice)
        again = await finalize_purchases(practice_id=practice, practice=p, session=s)
        assert again == []
        await s.commit()
    assert len(await _shares(world["b"], practice)) == 1
    assert await _balances(world["b"]) == (0, 1000)
    assert await _ledgers_sum(practice) == 0


# ---------------------------------------------------------------------------
# The checks of the snapshot
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("values", "check"),
    [
        pytest.param(
            {"platform_share_percent": 101}, "ck_purchases_platform_share_percent",
            id="platform-101",
        ),
        pytest.param(
            {"school_share_percent": -1}, "ck_purchases_school_share_percent",
            id="school-negative",
        ),
        pytest.param(
            {"platform_share_percent": 90, "school_share_percent": 20},
            "ck_purchases_shares_at_most_100",
            id="sum-over-100",
        ),
        pytest.param(
            {"school_share_percent": 10, "school_curator_user_id": None},
            "ck_purchases_school_share_has_curator",
            id="share-without-curator",
        ),
        pytest.param(
            {"school_share_cents": 1, "school_curator_user_id": None},
            "ck_purchases_school_share_has_curator",
            id="cents-without-curator",
        ),
        pytest.param(
            {"school_share_cents": -1}, "ck_purchases_school_share_cents_non_negative",
            id="cents-negative",
        ),
        pytest.param(
            {"commission_cents": 9000, "school_share_cents": 1001},
            "ck_purchases_shares_within_paid",
            id="over-the-paid",
        ),
    ],
)
async def test_the_database_refuses_a_snapshot_out_of_its_bounds(
    client: AsyncClient, world: dict, values: dict, check: str,
) -> None:
    _school_id, _practice_id, booking = await _school_world(client, world)
    async with get_session_factory()() as s:
        with pytest.raises(IntegrityError, match=check):
            await s.execute(
                update(Purchase).where(Purchase.booking_id == booking).values(**values)
            )
            await s.commit()


async def test_the_database_holds_the_bounds_that_are_allowed(
    client: AsyncClient, world: dict,
) -> None:
    """The pair of the refusals above: the borders themselves are taken."""
    _school_id, _practice_id, booking = await _school_world(client, world)
    async with get_session_factory()() as s:
        await s.execute(
            update(Purchase)
            .where(Purchase.booking_id == booking)
            .values(
                platform_share_percent=0,
                school_share_percent=100,
                commission_cents=0,
                school_share_cents=10000,
            )
        )
        await s.commit()
    p = await _purchase(booking)
    assert (p.school_share_percent, p.school_share_cents) == (100, 10000)


@pytest.mark.parametrize("share", [-1, 101])
async def test_a_schools_share_out_of_bounds_is_refused_by_the_database(
    world: dict, share: int,
) -> None:
    school = await _school(world["b"])
    async with get_session_factory()() as s:
        with pytest.raises(IntegrityError, match="ck_school_share_percent"):
            await s.execute(
                update(School).where(School.id == school).values(share_percent=share)
            )
            await s.commit()


async def test_a_new_school_takes_no_share(world: dict) -> None:
    async with get_session_factory()() as s:
        school = School(curator_user_id=world["b"]["id"], name=f"S{uuid4().hex[:8]}")
        s.add(school)
        await s.commit()
        await s.refresh(school)
        assert school.share_percent == 0


# ---------------------------------------------------------------------------
# PUT /admin/schools/{id}/share
# ---------------------------------------------------------------------------


async def _share_audits(school_id: UUID) -> list[dict]:
    async with get_session_factory()() as s:
        return [
            row.data
            for row in (
                await s.execute(
                    select(AuditLog)
                    .where(
                        AuditLog.event == "school_share_set",
                        AuditLog.target_id == school_id,
                    )
                    .order_by(AuditLog.created_at)
                )
            ).scalars()
        ]


async def test_the_admin_sets_the_schools_share(
    client: AsyncClient, world: dict,
) -> None:
    school = await _school(world["b"])
    resp = await client.put(
        SHARE.format(school), json={"share_percent": 10}, headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "school_id": str(school),
        "share_percent": 10,
        "platform_share_percent": PLATFORM,
    }
    async with get_session_factory()() as s:
        assert (await s.get(School, school)).share_percent == 10
    assert await _share_audits(school) == [
        {
            "share_percent": 10,
            "was_share_percent": 0,
            "platform_share_percent": PLATFORM,
        }
    ]

    # The same share again: the same answer, nothing written.
    resp = await client.put(
        SHARE.format(school), json={"share_percent": 10}, headers=world["admin"]["h"],
    )
    assert resp.status_code == 200
    assert resp.json()["share_percent"] == 10
    assert len(await _share_audits(school)) == 1

    # Back to 0: a school that takes nothing.
    resp = await client.put(
        SHARE.format(school), json={"share_percent": 0}, headers=world["admin"]["h"],
    )
    assert resp.status_code == 200
    assert len(await _share_audits(school)) == 2


async def test_the_share_reaches_the_purchases_made_after(
    client: AsyncClient, world: dict,
) -> None:
    a, b, u = world["a"], world["b"], world["u"]
    school = await _school(b)
    practice = await _practice(client, a, school_id=school)
    await _topup(u)
    resp = await client.put(
        SHARE.format(school), json={"share_percent": 25}, headers=world["admin"]["h"],
    )
    assert resp.status_code == 200
    booking = await _book(client, u, practice)
    assert (await _purchase(booking)).school_share_percent == 25


@pytest.mark.parametrize(
    ("share", "status", "code"),
    [
        pytest.param(85, 200, None, id="85-plus-15-is-100"),
        pytest.param(86, 422, "share_over_100", id="86-plus-15"),
        pytest.param(100, 422, "share_over_100", id="100-plus-15"),
    ],
)
async def test_the_shares_together_are_at_most_100(
    client: AsyncClient, world: dict, share: int, status: int, code: str | None,
) -> None:
    school = await _school(world["b"])
    resp = await client.put(
        SHARE.format(school),
        json={"share_percent": share},
        headers=world["admin"]["h"],
    )
    assert resp.status_code == status, resp.text
    if code is not None:
        assert resp.json()["error"] == code
        assert await _share_audits(school) == []
        async with get_session_factory()() as s:
            assert (await s.get(School, school)).share_percent == 0


async def test_a_share_the_platform_outgrew_is_refused_again(
    client: AsyncClient, world: dict, instance_values: InstanceValues,
) -> None:
    """20 was right under 15; under 90 the same 20 is refused, not confirmed."""
    school = await _school(world["b"], share=20)
    await instance_values(platform_share_percent=90)
    resp = await client.put(
        SHARE.format(school), json={"share_percent": 20}, headers=world["admin"]["h"],
    )
    assert resp.status_code == 422
    assert resp.json()["error"] == "share_over_100"
    resp = await client.put(
        SHARE.format(school), json={"share_percent": 10}, headers=world["admin"]["h"],
    )
    assert resp.status_code == 200
    assert resp.json()["platform_share_percent"] == 90


@pytest.mark.parametrize(
    "body",
    [
        pytest.param({"share_percent": -1}, id="negative"),
        pytest.param({"share_percent": 101}, id="over-100"),
        pytest.param({"share_percent": "10"}, id="a-string"),
        pytest.param({"share_percent": 10.0}, id="a-float"),
        pytest.param({"share_percent": True}, id="a-bool"),
        pytest.param({"share_percent": None}, id="null"),
        pytest.param({}, id="absent"),
        pytest.param({"share_percent": 10, "curator": "x"}, id="an-extra-field"),
    ],
)
async def test_a_body_that_is_not_a_share_is_refused(
    client: AsyncClient, world: dict, body: dict,
) -> None:
    school = await _school(world["b"])
    resp = await client.put(
        SHARE.format(school), json=body, headers=world["admin"]["h"],
    )
    assert resp.status_code == 422, resp.text
    async with get_session_factory()() as s:
        assert (await s.get(School, school)).share_percent == 0


async def test_an_unknown_school_is_404(client: AsyncClient, world: dict) -> None:
    resp = await client.put(
        SHARE.format(uuid4()), json={"share_percent": 10}, headers=world["admin"]["h"],
    )
    assert resp.status_code == 404
    assert resp.json()["error"] == "school_not_found"


@pytest.mark.parametrize("who", ["b", "u"])
async def test_only_the_admin_sets_a_share(
    client: AsyncClient, world: dict, who: str,
) -> None:
    """Not the curator either: the share is the platform's terms with the
    school."""
    school = await _school(world["b"])
    resp = await client.put(
        SHARE.format(school), json={"share_percent": 10}, headers=world[who]["h"],
    )
    assert resp.status_code == 403
    async with get_session_factory()() as s:
        assert (await s.get(School, school)).share_percent == 0


# ---------------------------------------------------------------------------
# The platform's share of the instance's settings (BE-360)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("value", [0, 15, 100])
async def test_the_admins_share_is_taken(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
    value: int,
) -> None:
    """BE-360: these were the passport's values the start took
    (PLATFORM_SHARE_PERCENT); the param is gone, the admin sets the share
    and the next purchase takes it. No school holds a share here, so no
    value of 0..100 is refused by the 100 % check. The string "7" of the
    passport is not a case any more: the admin's body is JSON, strict --
    test_a_share_the_admin_cannot_give_is_refused."""
    await instance_values(platform_share_percent=PLATFORM)
    resp = await client.patch(
        ADMIN_SETTINGS,
        json={"platform_share_percent": value},
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["platform_share_percent"] == value
    assert await instance_value("platform_share_percent") == value


@pytest.mark.parametrize(
    "value",
    [
        pytest.param(None, id="null"),
        pytest.param("", id="empty"),
        pytest.param(-1, id="negative"),
        pytest.param(101, id="over-100"),
        pytest.param(1.5, id="a-fraction"),
        pytest.param("7", id="a-string"),
        pytest.param("fifteen", id="a-word"),
    ],
)
async def test_a_share_the_admin_cannot_give_is_refused(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
    value: object,
) -> None:
    """BE-360: what refused the start as a passport's value (absent, empty,
    out of 0..100, not a whole number) is now refused by the admin's
    PATCH, and the store keeps what it had. "Absent" has no twin: a body
    without the name does not change it (test_be360_instance_settings)."""
    await instance_values(platform_share_percent=PLATFORM)
    resp = await client.patch(
        ADMIN_SETTINGS,
        json={"platform_share_percent": value},
        headers=world["admin"]["h"],
    )
    assert resp.status_code == 422, resp.text
    assert await instance_value("platform_share_percent") == PLATFORM


# ---------------------------------------------------------------------------
# The races (purchase.py LOCKS)
# ---------------------------------------------------------------------------


async def _crossed(
    client: AsyncClient, world: dict, *, book: bool = True,
) -> tuple[UUID, UUID, UUID | None, UUID | None]:
    """A curates B's school and B curates A's: A's practice in B's school
    (10%), B's practice in A's school (20%); U and V topped up, and -- when
    `book` -- U booked on A's, V on B's."""
    a, b, u, v = world["a"], world["b"], world["u"], world["v"]
    school_b = await _school(b, share=10)
    school_a = await _school(a, share=20)
    practice_a = await _practice(client, a, school_id=school_b)
    practice_b = await _practice(client, b, school_id=school_a)
    await _topup(u)
    await _topup(v)
    if not book:
        return practice_a, practice_b, None, None
    return (
        practice_a,
        practice_b,
        await _book(client, u, practice_a),
        await _book(client, v, practice_b),
    )


def _buy(person: dict, practice_id: UUID):
    async def call(session: AsyncSession) -> None:
        buyer = await session.get(User, person["id"])
        await create_booking(buyer, practice_id, session)

    return call


def _cancel(person: dict, booking_id: UUID):
    async def call(session: AsyncSession) -> None:
        who = await session.get(User, person["id"])
        await cancel_booking(booking_id, who, session)

    return call


def _complete(practice_id: UUID):
    async def call(session: AsyncSession) -> None:
        await auto_finalize_practice(practice_id, session)

    return call


@pytest.mark.parametrize("first", ["a", "b"])
async def test_two_purchases_of_a_crossed_curation_do_not_deadlock(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
    first: str,
) -> None:
    """The holder stops after its first ledger write -- its master's sale.
    Without the owners taken first it would hold its master's profile only;
    the rival, writing its own master and then the holder's master as its
    curator, would wait for it while the holder waits for the rival's
    master as its curator: 40P01. Both start orders."""
    practice_a, practice_b, _ba, _bb = await _crossed(client, world, book=False)
    u, v = world["u"], world["v"]
    holder, rival = (
        (_buy(u, practice_a), _buy(v, practice_b))
        if first == "a"
        else (_buy(v, practice_b), _buy(u, practice_a))
    )
    result = await race(
        monkeypatch,
        holder=holder,
        pause_in=(purchase_module, "record_master_ledger"),
        pause="after",
        rival=rival,
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    a, b = world["a"], world["b"]
    # A: 10000 - 1000 of his own sale, + 2000 from B's; B: 10000 - 2000, + 1000.
    assert await _balances(a) == (9000 + 2000, 0)
    assert await _balances(b) == (8000 + 1000, 0)
    assert await _ledgers_sum(practice_a) == 0
    assert await _ledgers_sum(practice_b) == 0


@pytest.mark.parametrize("first", ["a", "b"])
async def test_two_refunds_of_a_crossed_curation_do_not_deadlock(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
    first: str,
) -> None:
    """The same cross in refund_booking: the holder stops after its master's
    reversal; the rival's master and then its curator -- the holder's
    master. Both start orders."""
    practice_a, practice_b, booking_a, booking_b = await _crossed(client, world)
    u, v = world["u"], world["v"]
    holder, rival = (
        (_cancel(u, booking_a), _cancel(v, booking_b))
        if first == "a"
        else (_cancel(v, booking_b), _cancel(u, booking_a))
    )
    result = await race(
        monkeypatch,
        holder=holder,
        pause_in=(refund_module, "record_master_ledger"),
        pause="after",
        rival=rival,
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    assert await _balances(world["a"]) == (0, 0)
    assert await _balances(world["b"]) == (0, 0)
    assert await _ledgers_sum(practice_a) == 0
    assert await _ledgers_sum(practice_b) == 0


@pytest.mark.parametrize("first", ["a", "b"])
async def test_two_completions_of_a_crossed_curation_do_not_deadlock(
    client: AsyncClient,
    world: dict,
    monkeypatch: pytest.MonkeyPatch,
    first: str,
) -> None:
    """Two completions of the cross: each frees its master's money and its
    curator's share, and refreshes both owners; the holder stops after its
    first ledger write, the platform's share."""
    practice_a, practice_b, _ba, _bb = await _crossed(client, world)
    holder, rival = (
        (practice_a, practice_b) if first == "a" else (practice_b, practice_a)
    )
    result = await race(
        monkeypatch,
        holder=_complete(holder),
        pause_in=(purchase_module, "record_master_ledger"),
        pause="after",
        rival=_complete(rival),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    a, b = world["a"], world["b"]
    # A: 10000 - 1500 - 1000 of his own, + 2000 from B's practice.
    assert await _balances(a) == (0, 7500 + 2000)
    # B: 10000 - 1500 - 2000 of his own, + 1000 from A's practice.
    assert await _balances(b) == (0, 6500 + 1000)
    assert await _ledgers_sum(practice_a) == 0
    assert await _ledgers_sum(practice_b) == 0


async def test_a_late_cancel_and_a_completion_of_a_crossed_curation_do_not_deadlock(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The late cancel frees one purchase of the cross, the completion the
    other practice; the holder stops after its master's frozen reversal."""
    a, b, u, v = world["a"], world["b"], world["u"], world["v"]
    school_b = await _school(b, share=10)
    school_a = await _school(a, share=20)
    practice_a = await _practice(client, a, school_id=school_b, hours_ahead=1)
    practice_b = await _practice(client, b, school_id=school_a)
    await _topup(u)
    await _topup(v)
    booking_a = await _book(client, u, practice_a)
    await _book(client, v, practice_b)

    result = await race(
        monkeypatch,
        holder=_cancel(u, booking_a),
        pause_in=(refund_module, "record_master_ledger"),
        pause="after",
        rival=_complete(practice_b),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    assert await _balances(a) == (0, 7500 + 2000)
    assert await _balances(b) == (0, 6500 + 1000)
    assert await _ledgers_sum(practice_a) == 0
    assert await _ledgers_sum(practice_b) == 0


async def test_a_purchase_by_the_curator_against_the_refund_of_his_share(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The refund of U's place on A's practice in B's school holds the
    owners A and B (users, then profiles) when B buys a place on A's other
    practice. The purchase holds B's users row and wants A's profile; while
    it held the row FOR UPDATE (until BE-419), a refund that took the
    profiles alone held A's and waited for the KEY SHARE on B's users row
    that B's returning row needs: 40P01 (payments/service.py lock_ledger_owners)."""
    a, b, u = world["a"], world["b"], world["u"]
    school_b = await _school(b, share=10)
    practice = await _practice(client, a, school_id=school_b)
    other = await _practice(client, a)
    await _topup(u)
    await _topup(b)
    booking = await _book(client, u, practice)

    result = await race(
        monkeypatch,
        holder=_cancel(u, booking),
        pause_in=(refund_module, "lock_ledger_owners"),
        pause="after",
        rival=_buy(b, other),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    assert await _balances(b) == (0, 0)
    async with get_session_factory()() as s:
        booked = (
            await s.execute(
                select(func.count()).where(
                    Booking.practice_id == other,
                    Booking.user_id == b["id"],
                    Booking.status == BookingStatus.CONFIRMED.value,
                )
            )
        ).scalar_one()
    assert booked == 1
    assert await _ledgers_sum(practice) == 0
    assert await _ledgers_sum(other) == 0


async def test_a_blocks_refunds_of_two_curators_against_a_purchase(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A block by master M refunds U's places on two of M's practices: one
    in a school of curator HIGH, one in a school of curator LOW, where
    LOW < M by user_id. The block stops after its first refund (HIGH's);
    the rival buys a place on LOW's practice in a school M curates, taking
    LOW then M. Refund by refund, the block would hold M and HIGH and then
    want LOW, which the rival holds while it waits for M: 40P01. Taken
    before the loop (refund.py lock_refund_owners), the rival waits."""
    by_id = sorted((world["a"], world["b"], world["c"]), key=lambda p: p["id"])
    low, high, master = by_id
    u, v = world["u"], world["v"]
    school_high = await _school(high, share=10)
    school_low = await _school(low, share=20)
    school_master = await _school(master, share=5)
    first, second = sorted(
        [await _practice(client, master), await _practice(client, master)]
    )
    # The block's loop runs in the order of the practices' ids: the first
    # refund is HIGH's.
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice).where(Practice.id == first).values(school_id=school_high)
        )
        await s.execute(
            update(Practice).where(Practice.id == second).values(school_id=school_low)
        )
        await s.commit()
    rivals_practice = await _practice(client, low, school_id=school_master)
    await _topup(u)
    await _topup(v)
    await _book(client, u, first)
    await _book(client, u, second)

    async def block(session: AsyncSession) -> None:
        await block_student(master["id"], u["id"], session)

    result = await race(
        monkeypatch,
        holder=block,
        pause_in=(close_module, "refund_booking"),
        pause="after",
        rival=_buy(v, rivals_practice),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    assert await _balances(high) == (0, 0)
    assert await _balances(master) == (500, 0)
    assert await _ledgers_sum(first) == 0
    assert await _ledgers_sum(second) == 0
    assert await _ledgers_sum(rivals_practice) == 0
