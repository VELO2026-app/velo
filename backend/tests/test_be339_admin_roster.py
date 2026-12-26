# =============================================================================
# VELO -- BE-339: the admin's practice detail -- what the session card shows
# =============================================================================
# Band 80380-80419 (plan, rule 6).
#
# GET /api/v1/admin/practices/{id} carries all FE-358 shows without
# computing: per booking billable, segment, company_name, cancelled_at,
# telegram_username; per practice outcome_counts, company_event,
# late_cancel_threshold_hours. One test per row of the gate's two tables
# ("roster entry", "practice"), and the three axes of each input.
#
# Outcomes are written as rows here (session_outcomes, with their
# snapshots): the detail only reads them, and how each comes to be is the
# business of BE-245's own tests. The one write through the API is the
# admin's correction, the state "corrected by an admin".
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session_factory
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import SessionOutcomeRow
from app.modules.finance.models import InvoiceMark
from app.modules.masters.models import MasterProfile
from app.modules.practices.models import Practice, PracticeStatus, PracticeType
from app.modules.practices.service_kind_models import PracticeServiceKind
from app.modules.schools.models import School
from app.modules.schools.service import delete_school
from app.modules.users.models import User, UserRole
from tests.helpers import (
    InstanceValues,
    auth_headers,
    full_cleanup_range,
    login_user,
)

BAND_MIN, BAND_MAX = 80380, 80419
_PEOPLE_FROM = BAND_MIN + 10

DETAIL = "/api/v1/admin/practices/{}"
CORRECT = "/api/v1/admin/bookings/{}/outcome"

EVENT_KIND = "be339_webinar"
SESSION_KIND = "be339_consultation"

# Schools made here, deleted ones included -- their marks are cleaned by id.
_made: list[UUID] = []


async def _clean(session: AsyncSession) -> None:
    band_users = select(User.id).where(User.telegram_id.between(BAND_MIN, BAND_MAX))
    band_schools = select(School.id).where(School.curator_user_id.in_(band_users))
    made = _made or [uuid4()]
    await session.execute(
        delete(InvoiceMark).where(
            or_(
                InvoiceMark.company_id.in_(band_schools),
                InvoiceMark.company_id.in_(made),
            )
        )
    )
    await session.commit()
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
    await session.execute(
        delete(PracticeServiceKind).where(PracticeServiceKind.value.like("be339_%"))
    )
    await session.commit()


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await _clean(db_session)
    yield
    await _clean(db_session)
    _made.clear()


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    admin = await login_user(client, telegram_id=BAND_MIN, first_name="Olena")
    master = await login_user(client, telegram_id=BAND_MIN + 1, first_name="Iryna")
    admin_id, master_id = UUID(admin["user"]["id"]), UUID(master["user"]["id"])
    async with get_session_factory()() as s:
        (await s.get(User, admin_id)).role = UserRole.ADMIN.value
        (await s.get(User, master_id)).role = UserRole.MASTER.value
        s.add(
            MasterProfile(
                user_id=master_id,
                data={"account": {"status": "verified"}, "profile": {
                    "display_name": "Test Master",
                    "bio": "m",
                }},
            )
        )
        s.add_all(
            [
                PracticeServiceKind(
                    value=EVENT_KIND, label="Вебінар", billed_per_event=True,
                ),
                PracticeServiceKind(
                    value=SESSION_KIND, label="Консультація", billed_per_event=False,
                ),
            ]
        )
        await s.commit()
    return {
        "admin": auth_headers(admin["session_token"]),
        "admin_id": admin_id,
        "master_id": master_id,
        "people": 0,
    }


async def _school(world: dict, *, closed: bool = True, name: str | None = None) -> UUID:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=world["master_id"],
            name=name or f"C{uuid4().hex[:8]}",
            is_closed=closed,
        )
        s.add(school)
        await s.commit()
        _made.append(school.id)
        return school.id


async def _practice(
    world: dict,
    *,
    school_id: UUID | None = None,
    kind: str | None = None,
    days: int = -2,
    price_cents: int = 0,
) -> UUID:
    async with get_session_factory()() as s:
        practice = Practice(
            master_id=world["master_id"],
            title=f"BE-339 {uuid4().hex[:6]}",
            description="x",
            practice_type=PracticeType.LIVE.value,
            status=(
                PracticeStatus.COMPLETED.value if days < 0
                else PracticeStatus.SCHEDULED.value
            ),
            scheduled_at=datetime.now(UTC) + timedelta(days=days),
            duration_minutes=60,
            timezone="UTC",
            max_participants=20,
            current_participants=0,
            is_free=price_cents == 0,
            price_cents=price_cents,
            school_id=school_id,
            service_kind=kind,
        )
        s.add(practice)
        await s.commit()
        return practice.id


async def _person(world: dict, credentials: dict | None = None) -> UUID:
    """A participant of the band, made as a row -- credentials as given."""
    world["people"] += 1
    async with get_session_factory()() as s:
        user = User(
            telegram_id=_PEOPLE_FROM + world["people"],
            first_name=f"E{world['people']}",
            credentials=(
                {"telegram_username": "anna"} if credentials is None else credentials
            ),
        )
        s.add(user)
        await s.commit()
        return user.id


async def _booking(
    world: dict,
    practice_id: UUID,
    *,
    user_id: UUID | None = None,
    status: str = BookingStatus.CONFIRMED.value,
    cancelled_at: datetime | None = None,
    outcome: str | None = None,
    school_id: UUID | None = None,
) -> UUID:
    """A booking, and its outcome row when `outcome` is given: b2b with the
    company `school_id`, else b2c (ck_session_b2b_has_school)."""
    user_id = user_id or await _person(world)
    async with get_session_factory()() as s:
        practice = await s.get(Practice, practice_id)
        booking = Booking(
            practice_id=practice_id,
            user_id=user_id,
            status=status,
            cancelled_at=cancelled_at,
        )
        s.add(booking)
        await s.flush()
        if outcome is not None:
            s.add(
                SessionOutcomeRow(
                    booking_id=booking.id,
                    practice_id=practice_id,
                    user_id=user_id,
                    master_id=practice.master_id,
                    school_id=school_id,
                    segment="b2b" if school_id is not None else "b2c",
                    direction=None,
                    service_kind=practice.service_kind,
                    session_at=practice.scheduled_at,
                    outcome=outcome,
                    decided_by="system",
                )
            )
        await s.commit()
        return booking.id


async def _detail(client: AsyncClient, world: dict, practice_id: UUID) -> dict:
    resp = await client.get(DETAIL.format(practice_id), headers=world["admin"])
    assert resp.status_code == 200, resp.text
    return resp.json()


def _entry(detail: dict, booking_id: UUID) -> dict:
    (entry,) = [e for e in detail["roster"] if e["booking_id"] == str(booking_id)]
    return entry


def _new(entry: dict) -> tuple:
    return (
        entry["billable"],
        entry["segment"],
        entry["company_name"],
        entry["cancelled_at"],
        entry["telegram_username"],
    )


# ===========================================================================
# The roster entry
# ===========================================================================


async def test_an_entry_without_an_outcome_carries_no_outcome_facts(
    client: AsyncClient, world: dict,
) -> None:
    """A future booking (and a past one not judged yet): no outcome
    -> billable, segment, company null; not cancelled -> null; the
    Telegram of the person."""
    future = await _practice(world, days=3)
    waiting = await _practice(world, days=-1)
    for practice in (future, waiting):
        booking = await _booking(world, practice)
        entry = _entry(await _detail(client, world, practice), booking)
        assert entry["outcome"] is None
        assert _new(entry) == (None, None, None, None, "anna")


@pytest.mark.parametrize(
    ("outcome", "billable"),
    [
        ("attended", True),
        ("late_cancel", True),
        ("no_show", True),
        ("not_billable", False),
    ],
)
async def test_billable_is_the_outcomes(
    client: AsyncClient, world: dict, outcome: str, billable: bool,
) -> None:
    """Each of the four outcomes, decided by the system, B2C: billable by
    BILLABLE_OUTCOMES, segment b2c, no company."""
    practice = await _practice(world, kind=SESSION_KIND)
    booking = await _booking(world, practice, outcome=outcome)
    entry = _entry(await _detail(client, world, practice), booking)
    assert entry["outcome_decided_by"] == "system"
    assert _new(entry) == (billable, "b2c", None, None, "anna")


async def test_a_correction_shows_the_new_billable_and_who_decided(
    client: AsyncClient, world: dict,
) -> None:
    """An admin corrects attended to not_billable (a free practice: no money
    moves): the next read shows billable false, decided by the admin, and
    the counts follow."""
    practice = await _practice(world, kind=SESSION_KIND)
    booking = await _booking(world, practice, outcome="attended")
    before = await _detail(client, world, practice)
    assert _entry(before, booking)["billable"] is True
    assert before["outcome_counts"]["billable"] == 1

    resp = await client.patch(
        CORRECT.format(booking),
        json={"outcome": "not_billable", "reason": "did not come in the end"},
        headers=world["admin"],
    )
    assert resp.status_code == 200, resp.text
    after = await _detail(client, world, practice)
    entry = _entry(after, booking)
    assert (entry["outcome"], entry["outcome_decided_by"]) == ("not_billable", "admin")
    assert entry["billable"] is False
    assert after["outcome_counts"] == {
        "attended": 0, "late_cancel": 0, "no_show": 0,
        "not_billable": 1, "billable": 0,
    }


async def test_a_b2b_entry_names_its_company(
    client: AsyncClient, world: dict,
) -> None:
    """A B2B snapshot: segment b2b and the name of the snapshot's company."""
    company = await _school(world, name="Acme Ltd")
    practice = await _practice(world, school_id=company, kind=SESSION_KIND)
    booking = await _booking(world, practice, outcome="attended", school_id=company)
    entry = _entry(await _detail(client, world, practice), booking)
    assert _new(entry) == (True, "b2b", "Acme Ltd", None, "anna")


async def test_the_company_is_named_as_it_is_now(
    client: AsyncClient, world: dict,
) -> None:
    """The snapshot's company renamed by its curator and opened since: the
    entry stays b2b (the snapshot) and shows the name of now."""
    company = await _school(world, name="Acme Ltd")
    practice = await _practice(world, school_id=company, kind=SESSION_KIND)
    booking = await _booking(world, practice, outcome="no_show", school_id=company)
    async with get_session_factory()() as s:
        await s.execute(
            update(School)
            .where(School.id == company)
            .values(name="Acme Group", is_closed=False)
        )
        await s.commit()
    entry = _entry(await _detail(client, world, practice), booking)
    assert _new(entry) == (True, "b2b", "Acme Group", None, "anna")


async def _delete_company(world: dict, company: UUID) -> None:
    """The curator deletes the school (never blocked, I-11): its practices
    lose it, the outcome's snapshot keeps its id."""
    async with get_session_factory()() as s:
        await delete_school(world["master_id"], company, s)
        await s.commit()


async def test_a_deleted_company_is_named_by_its_latest_mark(
    client: AsyncClient, world: dict,
) -> None:
    """Gate answer V1: the one rule of a company's name -- a deleted school's
    from its latest invoice mark that holds a name (two marks: the later
    one wins)."""
    company = await _school(world, name="Acme Ltd")
    practice = await _practice(world, school_id=company, kind=SESSION_KIND)
    booking = await _booking(world, practice, outcome="attended", school_id=company)
    async with get_session_factory()() as s:
        for start, end, name in (
            (date(2026, 10, 1), date(2026, 10, 15), "Acme (October)"),
            (date(2026, 11, 1), date(2026, 11, 15), "Acme (November)"),
        ):
            s.add(
                InvoiceMark(
                    company_id=company,
                    period_start=start,
                    period_end=end,
                    issued_at=datetime.now(UTC),
                    issued_by_user_id=world["admin_id"],
                    sessions=1,
                    amount_cents=100,
                    company_name=name,
                )
            )
        await s.commit()
    await _delete_company(world, company)
    entry = _entry(await _detail(client, world, practice), booking)
    assert _new(entry) == (True, "b2b", "Acme (November)", None, "anna")


async def test_a_deleted_company_no_mark_names_has_no_name(
    client: AsyncClient, world: dict,
) -> None:
    """The other half of the axis: no mark -> null; the segment stays b2b."""
    company = await _school(world, name="Acme Ltd")
    practice = await _practice(world, school_id=company, kind=SESSION_KIND)
    booking = await _booking(world, practice, outcome="attended", school_id=company)
    await _delete_company(world, company)
    entry = _entry(await _detail(client, world, practice), booking)
    assert _new(entry) == (True, "b2b", None, None, "anna")


async def test_cancelled_early_late_and_not(
    client: AsyncClient, world: dict,
) -> None:
    """An early cancel (not billable), a late one (billable), a booking not
    cancelled: cancelled_at is the booking's own moment, or null."""
    practice = await _practice(world, kind=SESSION_KIND)
    early_at = datetime(2026, 12, 1, 9, 0, tzinfo=UTC)
    late_at = datetime(2026, 12, 2, 18, 30, tzinfo=UTC)
    early = await _booking(
        world, practice, status=BookingStatus.CANCELLED.value,
        cancelled_at=early_at, outcome="not_billable",
    )
    late = await _booking(
        world, practice, status=BookingStatus.CANCELLED.value,
        cancelled_at=late_at, outcome="late_cancel",
    )
    held = await _booking(
        world, practice, status=BookingStatus.ATTENDED.value, outcome="attended",
    )
    detail = await _detail(client, world, practice)
    assert _entry(detail, early)["billable"] is False
    assert _entry(detail, late)["billable"] is True
    assert datetime.fromisoformat(_entry(detail, early)["cancelled_at"]) == early_at
    assert datetime.fromisoformat(_entry(detail, late)["cancelled_at"]) == late_at
    assert _entry(detail, held)["cancelled_at"] is None


@pytest.mark.parametrize(
    ("credentials", "shown"),
    [
        pytest.param({"telegram_username": "anna"}, "anna", id="a-username"),
        pytest.param({"telegram_username": "  anna  "}, "anna", id="trimmed"),
        pytest.param({"telegram_username": "@anna"}, "anna", id="an-at-sign"),
        pytest.param({"telegram_username": " @ "}, None, id="an-at-sign-alone"),
        pytest.param({"telegram_username": ""}, None, id="empty"),
        pytest.param({"telegram_username": "   "}, None, id="blank"),
        pytest.param({"telegram_username": None}, None, id="null"),
        pytest.param({"telegram_username": 12345}, None, id="not-a-string"),
        pytest.param({}, None, id="no-key"),
        pytest.param({"phone": "+380"}, None, id="other-keys-only"),
    ],
)
async def test_the_telegram_username(
    client: AsyncClient, world: dict, credentials: dict, shown: str | None,
) -> None:
    """Gate answer V4: the stored value trimmed, without "@"; a missing key,
    null, a blank or a non-string -> null (a Telegram without a username,
    an account with an address alone)."""
    practice = await _practice(world, days=3)
    booking = await _booking(world, practice, user_id=await _person(world, credentials))
    entry = _entry(await _detail(client, world, practice), booking)
    assert entry["telegram_username"] == shown


async def test_an_account_reset_to_onboarding_still_shows_its_facts(
    client: AsyncClient, world: dict,
) -> None:
    """"Deleting" an account (users/service.py) resets it to onboarding: the
    row stays, its credentials keep the Telegram -- the entry shows as a
    living one's."""
    person = await _person(
        world, {"telegram_username": "anna", "onboarding_completed": False},
    )
    practice = await _practice(world, kind=SESSION_KIND)
    booking = await _booking(world, practice, user_id=person, outcome="attended")
    entry = _entry(await _detail(client, world, practice), booking)
    assert _new(entry) == (True, "b2c", None, None, "anna")


@pytest.mark.parametrize(
    "outcome", ["attended", "late_cancel", "no_show", "not_billable"],
)
async def test_a_company_events_bookings_carry_no_billable(
    client: AsyncClient, world: dict, outcome: str,
) -> None:
    """Owner ruling 41: every booking of a company event -- billable null
    whatever its outcome; its snapshot facts stay."""
    company = await _school(world, name="Acme Ltd")
    practice = await _practice(world, school_id=company, kind=EVENT_KIND)
    booking = await _booking(world, practice, outcome=outcome, school_id=company)
    detail = await _detail(client, world, practice)
    assert detail["company_event"] is True
    entry = _entry(detail, booking)
    assert entry["outcome"] == outcome
    assert _new(entry) == (None, "b2b", "Acme Ltd", None, "anna")


async def test_one_person_twice_is_two_entries(
    client: AsyncClient, world: dict,
) -> None:
    """The repeat axis: a cancelled booking and a new one of the same person
    -- two entries, each with its own facts."""
    person = await _person(world)
    practice = await _practice(world, kind=SESSION_KIND)
    cancelled_at = datetime(2026, 12, 1, 9, 0, tzinfo=UTC)
    first = await _booking(
        world, practice, user_id=person, status=BookingStatus.CANCELLED.value,
        cancelled_at=cancelled_at, outcome="not_billable",
    )
    second = await _booking(
        world, practice, user_id=person, status=BookingStatus.ATTENDED.value,
        outcome="attended",
    )
    detail = await _detail(client, world, practice)
    assert len(detail["roster"]) == 2
    assert _entry(detail, first)["billable"] is False
    assert _entry(detail, first)["cancelled_at"] is not None
    assert _entry(detail, second)["billable"] is True
    assert _entry(detail, second)["cancelled_at"] is None


# ===========================================================================
# The practice
# ===========================================================================


async def test_a_practice_without_bookings(
    client: AsyncClient, world: dict,
) -> None:
    """The emptiness axis: no roster, nothing counted, not an event."""
    detail = await _detail(client, world, await _practice(world, days=3))
    assert detail["roster"] == []
    assert detail["outcome_counts"] is None
    assert detail["company_event"] is False
    assert detail["late_cancel_threshold_hours"] == 24


async def test_bookings_without_outcomes_count_nothing(
    client: AsyncClient, world: dict,
) -> None:
    practice = await _practice(world, days=3)
    await _booking(world, practice)
    await _booking(world, practice)
    assert (await _detail(client, world, practice))["outcome_counts"] is None


async def test_the_decided_outcomes_are_counted_zeros_included(
    client: AsyncClient, world: dict,
) -> None:
    """Some decided, one not: five keys, zeros too; cancelled bookings are
    counted; billable is the bookings whose billable is true."""
    practice = await _practice(world, kind=SESSION_KIND)
    await _booking(world, practice, outcome="attended")
    await _booking(world, practice, outcome="attended")
    await _booking(
        world, practice, status=BookingStatus.CANCELLED.value,
        cancelled_at=datetime.now(UTC), outcome="not_billable",
    )
    await _booking(world, practice)
    assert (await _detail(client, world, practice))["outcome_counts"] == {
        "attended": 2, "late_cancel": 0, "no_show": 0,
        "not_billable": 1, "billable": 2,
    }


async def test_a_company_events_counts_have_no_billable(
    client: AsyncClient, world: dict,
) -> None:
    """Gate answer V2: the four outcomes counted as numbers; billable null."""
    company = await _school(world)
    practice = await _practice(world, school_id=company, kind=EVENT_KIND)
    await _booking(world, practice, outcome="attended", school_id=company)
    await _booking(world, practice, outcome="no_show", school_id=company)
    await _booking(world, practice, outcome="late_cancel", school_id=company)
    detail = await _detail(client, world, practice)
    assert detail["company_event"] is True
    assert detail["outcome_counts"] == {
        "attended": 1, "late_cancel": 1, "no_show": 1,
        "not_billable": 0, "billable": None,
    }


@pytest.mark.parametrize(
    ("closed", "kind", "in_school"),
    [
        pytest.param(True, SESSION_KIND, True, id="kind-not-per-event"),
        pytest.param(False, EVENT_KIND, True, id="school-open"),
        pytest.param(True, None, True, id="no-kind"),
        pytest.param(True, EVENT_KIND, False, id="no-school"),
    ],
)
async def test_what_is_not_a_company_event(
    client: AsyncClient,
    world: dict,
    closed: bool,
    kind: str | None,
    in_school: bool,
) -> None:
    """Both halves of the predicate are needed: a kind billed per event AND
    a closed school. Otherwise company_event false and billable by outcome."""
    school = await _school(world, closed=closed)
    practice = await _practice(
        world, school_id=school if in_school else None, kind=kind,
    )
    booking = await _booking(world, practice, outcome="attended")
    detail = await _detail(client, world, practice)
    assert detail["company_event"] is False
    assert _entry(detail, booking)["billable"] is True
    assert detail["outcome_counts"]["billable"] == 1


async def test_a_school_that_became_a_company_after_the_outcomes(
    client: AsyncClient, world: dict,
) -> None:
    """Read now (Р1): a per-event practice of an open school, its outcomes
    b2c; the school is closed -- the practice is a company event now,
    billable null for all, the snapshots still b2c."""
    school = await _school(world, closed=False)
    practice = await _practice(world, school_id=school, kind=EVENT_KIND)
    one = await _booking(world, practice, outcome="attended")
    two = await _booking(world, practice, outcome="not_billable")
    assert (await _detail(client, world, practice))["company_event"] is False
    async with get_session_factory()() as s:
        await s.execute(
            update(School).where(School.id == school).values(is_closed=True)
        )
        await s.commit()
    detail = await _detail(client, world, practice)
    assert detail["company_event"] is True
    assert [_new(_entry(detail, b))[:3] for b in (one, two)] == [
        (None, "b2c", None), (None, "b2c", None),
    ]
    assert detail["outcome_counts"]["billable"] is None


@pytest.mark.parametrize("how", ["opened", "kind-changed", "school-deleted"])
async def test_a_practice_that_stopped_being_a_company_event(
    client: AsyncClient, world: dict, how: str,
) -> None:
    """Read now (Р1): the school opened, the kind changed, the school
    deleted -- company_event false, billable by the outcome again; the
    snapshot keeps its company."""
    company = await _school(world, name="Acme Ltd")
    practice = await _practice(world, school_id=company, kind=EVENT_KIND)
    booking = await _booking(world, practice, outcome="attended", school_id=company)
    assert _entry(await _detail(client, world, practice), booking)["billable"] is None
    if how == "school-deleted":
        await _delete_company(world, company)
    else:
        async with get_session_factory()() as s:
            if how == "opened":
                await s.execute(
                    update(School).where(School.id == company).values(is_closed=False)
                )
            else:
                await s.execute(
                    update(Practice)
                    .where(Practice.id == practice)
                    .values(service_kind=SESSION_KIND)
                )
            await s.commit()
    detail = await _detail(client, world, practice)
    assert detail["company_event"] is False
    entry = _entry(detail, booking)
    assert entry["billable"] is True
    assert entry["segment"] == "b2b"
    assert entry["company_name"] == (None if how == "school-deleted" else "Acme Ltd")
    assert detail["outcome_counts"]["billable"] == 1


@pytest.mark.parametrize("price_cents", [0, 15000])
async def test_free_or_paid_billable_is_the_outcomes(
    client: AsyncClient, world: dict, price_cents: int,
) -> None:
    """The price plays no part: billable is the outcome's."""
    practice = await _practice(world, kind=SESSION_KIND, price_cents=price_cents)
    attended = await _booking(world, practice, outcome="attended")
    absent = await _booking(world, practice, outcome="not_billable")
    detail = await _detail(client, world, practice)
    assert _entry(detail, attended)["billable"] is True
    assert _entry(detail, absent)["billable"] is False


async def test_the_late_cancel_threshold_is_the_settings_now(
    client: AsyncClient, world: dict, instance_values: InstanceValues,
) -> None:
    """The instance's settings of THIS request (BE-360): the admin changes
    the deadline after the booking -- the next answer shows the new one."""
    practice = await _practice(world, days=3)
    await _booking(world, practice)
    await instance_values(cancellation_deadline_hours=5)
    assert (await _detail(client, world, practice))["late_cancel_threshold_hours"] == 5
    await instance_values(cancellation_deadline_hours=48)
    assert (await _detail(client, world, practice))["late_cancel_threshold_hours"] == 48
