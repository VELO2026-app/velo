# =============================================================================
# VELO -- BE-319: a late cancellation or move of a booked practice by its
# master needs "agreed with the client" and a reason
# =============================================================================
# telegram_id band: 83160-83199.
#
# The grid is the gate's (practices/late_changes.py): the rule on and off, the
# deadline from both sides and on it, with and without bookings, the move by
# its old and its new start, a series, who is asked, what is written and where
# the reason is not, the money of a late cancellation, the races.
# =============================================================================
import json
import logging
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditLog
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.modules.bookings import service as bookings_service
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import SessionOutcomeRow
from app.modules.company_limits.service import used_sessions
from app.modules.finance.accruals import master_accruals
from app.modules.payments.models import (
    CompanyLedger,
    MasterLedger,
    Purchase,
    UserLedger,
)
from app.modules.payments.service import record_user_ledger
from app.modules.practices import cancel_service, late_changes
from app.modules.practices import service as practices_service
from app.modules.practices.late_changes import (
    LateChangeConfirmation,
    LatePracticeChange,
)
from app.modules.practices.models import Practice
from app.modules.practices.schemas import UpdatePracticeRequest
from app.modules.schools.models import School, SchoolMember
from app.modules.users.models import User, UserRole
from app.modules.waitlist.models import Waitlist
from tests.be254_world import person
from tests.helpers import InstanceValues, full_cleanup_range
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 83160, 83199
MASTER, CLIENT, OTHER, CURATOR, ADMIN = range(83160, 83165)

PRACTICES = "/api/v1/practices"
REASON = "Захворіла, лежу з температурою"
WORD = {"agreed_with_client": True, "reason": REASON}
PRICE = 10_000


@pytest.fixture(autouse=True)
async def _cleanup(
    db_session: AsyncSession, instance_values: InstanceValues,
) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    await instance_values(
        late_master_change_requires_reason=True, cancellation_deadline_hours=24,
    )
    yield
    await _wipe()


@pytest.fixture
async def master(client: AsyncClient) -> dict:
    return await person(
        client, MASTER, "Account", role=UserRole.MASTER,
        profile={"display_name": "Анна Смирнова"},
    )


@pytest.fixture
async def buyer(client: AsyncClient) -> dict:
    who = await person(client, CLIENT, "Клиент")
    async with get_session_factory()() as s:
        await record_user_ledger(
            user_id=who["id"], amount_cents=100_000, reason="test:topup", session=s,
        )
        await s.commit()
    return who


@pytest.fixture
async def curator(client: AsyncClient) -> dict:
    return await person(
        client, CURATOR, "Куратор", role=UserRole.MASTER, profile={},
    )


@pytest.fixture
async def admin(client: AsyncClient) -> dict:
    return await person(client, ADMIN, "Админ", role=UserRole.ADMIN)


def _in(hours: float) -> datetime:
    return datetime.now(UTC) + timedelta(hours=hours)


async def _practice(
    master: dict,
    hours: float,
    *,
    status: str = "scheduled",
    school_id: UUID | None = None,
    audience: str = "public",
    parent: UUID | None = None,
    price: int = PRICE,
) -> UUID:
    async with get_session_factory()() as s:
        row = Practice(
            master_id=master["id"],
            title=f"BE-319 {uuid4().hex[:8]}",
            practice_type="live",
            status=status,
            scheduled_at=_in(hours),
            duration_minutes=60,
            timezone="UTC",
            is_free=price == 0,
            price_cents=price,
            audience_kind=audience,
            school_id=school_id,
            parent_practice_id=parent,
        )
        s.add(row)
        await s.commit()
        return row.id


async def _book(client: AsyncClient, who: dict, practice_id: UUID) -> UUID:
    resp = await client.post(
        "/api/v1/bookings", headers=who["h"], json={"practice_id": str(practice_id)},
    )
    assert resp.status_code == 201, resp.text
    return UUID(resp.json()["id"])


async def _put_at(practice_id: UUID, at: datetime, **values) -> None:
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice)
            .where(Practice.id == practice_id)
            .values(scheduled_at=at, **values)
        )
        await s.commit()


async def _booked(
    client: AsyncClient, master: dict, buyer: dict, hours: float, **shape,
) -> UUID:
    """A practice with a booking, `hours` from its start."""
    practice = await _practice(master, max(hours, 100), **shape)
    await _book(client, buyer, practice)
    await _put_at(practice, _in(hours))
    return practice


async def _cancel(client: AsyncClient, who: dict, practice_id: UUID, **body):
    return await client.post(
        f"{PRACTICES}/{practice_id}/cancel", headers=who["h"], json=body,
    )


async def _move(client: AsyncClient, who: dict, practice_id: UUID, at, **body):
    return await client.patch(
        f"{PRACTICES}/{practice_id}",
        headers=who["h"],
        json={"scheduled_at": at.isoformat(), **body},
    )


async def _row(practice_id: UUID) -> Practice:
    async with get_session_factory()() as s:
        return await s.get(Practice, practice_id)


async def _records(practice_id: UUID) -> list[LatePracticeChange]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(LatePracticeChange)
                    .where(LatePracticeChange.practice_id == practice_id)
                    .order_by(LatePracticeChange.created_at)
                )
            ).scalars()
        )


def _assert_asked(resp, hours: int = 24) -> None:
    assert resp.status_code == 409, resp.text
    body = resp.json()
    assert (body["error"], body["deadline_hours"]) == (
        "late_change_needs_reason", hours,
    )


# -- the cancellation ---------------------------------------------------------


async def test_a_late_cancellation_needs_the_word_and_a_reason(
    client: AsyncClient, master: dict, buyer: dict,
) -> None:
    practice = await _booked(client, master, buyer, 10)
    before = await _row(practice)
    _assert_asked(await _cancel(client, master, practice))
    # The same request without a body at all.
    _assert_asked(
        await client.post(f"{PRACTICES}/{practice}/cancel", headers=master["h"])
    )
    assert (await _row(practice)).status == "scheduled"
    assert await _records(practice) == []

    resp = await _cancel(client, master, practice, late_change=WORD)
    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == "cancelled"
    [record] = await _records(practice)
    assert (record.kind, record.actor_id, record.bookings, record.reason) == (
        "cancelled", master["id"], 1, REASON,
    )
    assert (record.starts_at, record.moved_to) == (before.scheduled_at, None)
    assert abs(record.created_at - datetime.now(UTC)) < timedelta(minutes=1)


@pytest.mark.parametrize("word", [None, WORD], ids=["bare", "word-not-needed"])
async def test_earlier_than_the_deadline_nothing_is_asked_or_kept(
    client: AsyncClient, master: dict, buyer: dict, word: dict | None,
) -> None:
    practice = await _booked(client, master, buyer, 25)
    resp = await _cancel(client, master, practice, late_change=word)
    assert resp.status_code == 200, resp.text
    assert await _records(practice) == []


@pytest.mark.parametrize("word", [None, WORD], ids=["bare", "word-not-needed"])
async def test_with_the_rule_off_all_is_as_it_was(
    client: AsyncClient,
    master: dict,
    buyer: dict,
    instance_values: InstanceValues,
    word: dict | None,
) -> None:
    await instance_values(late_master_change_requires_reason=False)
    moved = await _booked(client, master, buyer, 10)
    resp = await _move(client, master, moved, _in(50), late_change=word)
    assert resp.status_code == 200, resp.text
    cancelled = await _booked(client, master, buyer, 10)
    resp = await _cancel(client, master, cancelled, late_change=word)
    assert resp.status_code == 200, resp.text
    assert await _records(moved) == await _records(cancelled) == []


@pytest.mark.parametrize(
    "after,late", [(timedelta(0), True), (timedelta(microseconds=1), False)],
    ids=["on-the-deadline", "just-before-it"],
)
async def test_the_deadline_itself_is_late_as_the_clients(
    client: AsyncClient,
    master: dict,
    buyer: dict,
    monkeypatch: pytest.MonkeyPatch,
    after: timedelta,
    late: bool,
) -> None:
    practice = await _booked(client, master, buyer, 30)
    starts = (await _row(practice)).scheduled_at

    class _Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return starts - timedelta(hours=24) - after

    monkeypatch.setattr(late_changes, "datetime", _Clock)
    resp = await _cancel(client, master, practice)
    if late:
        _assert_asked(resp)
        # The client's own cancellation at this moment is late too.
        monkeypatch.setattr(bookings_service, "datetime", _Clock)
        async with get_session_factory()() as s:
            booking = (
                await s.execute(select(Booking).where(Booking.practice_id == practice))
            ).scalar_one()
        gone = await client.delete(
            f"/api/v1/bookings/{booking.id}", headers=buyer["h"],
        )
        assert gone.status_code in (200, 204), gone.text
        assert (await _outcomes(practice)) == ["late_cancel"]
    else:
        assert resp.status_code == 200, resp.text


async def test_the_threshold_is_the_instances(
    client: AsyncClient,
    master: dict,
    buyer: dict,
    instance_values: InstanceValues,
) -> None:
    practice = await _booked(client, master, buyer, 30)
    await instance_values(cancellation_deadline_hours=48)
    _assert_asked(await _cancel(client, master, practice), 48)
    await instance_values(cancellation_deadline_hours=0)
    assert (await _cancel(client, master, practice)).status_code == 200


async def test_a_practice_that_is_on_is_late(
    client: AsyncClient, master: dict, buyer: dict,
) -> None:
    practice = await _booked(client, master, buyer, -0.2)
    await _put_at(practice, _in(-0.2), status="live")
    _assert_asked(await _cancel(client, master, practice))
    resp = await _cancel(client, master, practice, late_change=WORD)
    assert resp.status_code == 200, resp.text
    assert len(await _records(practice)) == 1


async def test_without_a_booking_nothing_is_asked(
    client: AsyncClient, master: dict, buyer: dict,
) -> None:
    """Nobody booked; somebody waits; the only booking is cancelled."""
    empty = await _practice(master, 10)
    waited = await _practice(master, 11)
    left = await _booked(client, master, buyer, 12)
    async with get_session_factory()() as s:
        s.add(
            Waitlist(
                practice_id=waited,
                user_id=buyer["id"],
                status="waiting",
                position=1,
                joined_at=datetime.now(UTC),
            )
        )
        await s.execute(
            update(Booking)
            .where(Booking.practice_id == left)
            .values(status=BookingStatus.CANCELLED.value)
        )
        await s.commit()
    for practice in (empty, waited, left):
        resp = await _cancel(client, master, practice)
        assert resp.status_code == 200, resp.text
        assert await _records(practice) == []


@pytest.mark.parametrize(
    "word",
    [
        {}, {"reason": REASON}, {"agreed_with_client": True},
        {"agreed_with_client": False, "reason": REASON},
        {"agreed_with_client": None, "reason": REASON},
        {"agreed_with_client": True, "reason": ""},
        {"agreed_with_client": True, "reason": " \n "},
        {"agreed_with_client": True, "reason": None},
        {"agreed_with_client": True, "reason": "a" * 501},
        {"agreed_with_client": True, "reason": "a\x00b"},
        {**WORD, "more": 1},
    ],
)
async def test_a_word_of_another_form_is_refused(
    client: AsyncClient, master: dict, buyer: dict, word: dict,
) -> None:
    practice = await _booked(client, master, buyer, 10)
    at = _in(50)
    for resp in (
        await _cancel(client, master, practice, late_change=word),
        await _move(client, master, practice, at, late_change=word),
    ):
        assert resp.status_code == 422, resp.text
    row = await _row(practice)
    assert row.status == "scheduled" and row.scheduled_at != at
    assert await _records(practice) == []


async def test_a_reason_is_kept_without_its_edges(
    client: AsyncClient, master: dict, buyer: dict,
) -> None:
    practice = await _booked(client, master, buyer, 10)
    word = {"agreed_with_client": True, "reason": "  " + "я" * 500 + "\n"}
    resp = await _cancel(client, master, practice, late_change=word)
    assert resp.status_code == 200, resp.text
    assert (await _records(practice))[0].reason == "я" * 500


# -- the move -----------------------------------------------------------------


@pytest.mark.parametrize(
    "old,new,late",
    [(10, 100, True), (100, 3, True), (10, 12, True), (100, 50, False)],
    ids=["by-the-old", "by-the-new", "by-both", "neither"],
)
async def test_a_move_is_late_by_its_old_or_its_new_start(
    client: AsyncClient, master: dict, buyer: dict, old: int, new: int, late: bool,
) -> None:
    practice = await _booked(client, master, buyer, old)
    was = (await _row(practice)).scheduled_at
    at = _in(new)
    resp = await _move(client, master, practice, at, title="Новое")
    if not late:
        assert resp.status_code == 200, resp.text
        assert await _records(practice) == []
        return
    _assert_asked(resp)
    row = await _row(practice)
    assert (row.scheduled_at, row.title != "Новое") == (was, True)
    assert await _moved_words(practice) == 0

    resp = await _move(client, master, practice, at, late_change=WORD)
    assert resp.status_code == 200, resp.text
    [record] = await _records(practice)
    assert (record.kind, record.starts_at, record.moved_to, record.bookings) == (
        "moved", was, at, 1,
    )
    # The bookings stay, and the client hears of it as of any move.
    async with get_session_factory()() as s:
        statuses = (
            await s.execute(
                select(Booking.status).where(Booking.practice_id == practice)
            )
        ).scalars().all()
    assert statuses == ["confirmed"]
    assert await _moved_words(practice) == 1


async def _moved_words(practice_id: UUID) -> int:
    async with get_session_factory()() as s:
        return (
            await s.execute(
                select(func.count())
                .select_from(OutboxEvent)
                .where(
                    OutboxEvent.payload["type"].astext == "practice.rescheduled",
                    OutboxEvent.payload["correlation"].astext
                    == f"practice:{practice_id}",
                )
            )
        ).scalar_one()


async def test_an_edit_that_moves_nothing_is_not_asked(
    client: AsyncClient, master: dict, buyer: dict,
) -> None:
    practice = await _booked(client, master, buyer, 10)
    at = (await _row(practice)).scheduled_at
    title = await client.patch(
        f"{PRACTICES}/{practice}", headers=master["h"], json={"title": "Другое"},
    )
    assert title.status_code == 200, title.text
    # The edit form sends every field: the same time again is no move.
    same = await _move(client, master, practice, at)
    assert same.status_code == 200, same.text
    assert await _records(practice) == []


async def test_a_late_move_of_an_empty_practice_is_not_asked(
    client: AsyncClient, master: dict,
) -> None:
    practice = await _practice(master, 10)
    assert (await _move(client, master, practice, _in(3))).status_code == 200
    draft = await _practice(master, 10, status="draft")
    assert (await _move(client, master, draft, _in(4))).status_code == 200


# -- a series -----------------------------------------------------------------


async def test_a_series_is_asked_once_and_kept_per_late_practice(
    client: AsyncClient, master: dict, buyer: dict,
) -> None:
    root = await _practice(master, 100)
    second = await _practice(master, 110, parent=root)
    empty = await _practice(master, 120, parent=root)
    far = await _practice(master, 200, parent=root)
    for practice in (root, second, far):
        await _book(client, buyer, practice)
    for practice, hours in ((root, 5), (second, 8), (empty, 9)):
        await _put_at(practice, _in(hours))

    scope = {"scope": "this_and_future"}
    _assert_asked(await _cancel(client, master, root, **scope))
    assert (await _row(far)).status == "scheduled"
    resp = await _cancel(client, master, root, late_change=WORD, **scope)
    assert resp.status_code == 200, resp.text
    for practice, kept in ((root, 1), (second, 1), (empty, 0), (far, 0)):
        assert (await _row(practice)).status == "cancelled"
        assert len(await _records(practice)) == kept


async def test_a_later_occurrence_alone_makes_the_action_late(
    client: AsyncClient, master: dict, buyer: dict,
) -> None:
    """The addressed one is empty, the next one is booked: the word is
    needed for the cascade, not for the one alone."""
    root = await _practice(master, 5)
    second = await _booked(client, master, buyer, 8, parent=root)
    _assert_asked(await _cancel(client, master, root, scope="this_and_future"))
    assert (await _cancel(client, master, root)).status_code == 200
    assert (await _row(second)).status == "scheduled"


# -- who is asked -------------------------------------------------------------


async def _in_school(
    client: AsyncClient, curator: dict, master: dict, buyer: dict,
) -> UUID:
    async with get_session_factory()() as s:
        school = School(curator_user_id=curator["id"], name=f"S{uuid4().hex[:8]}")
        s.add(school)
        await s.flush()
        s.add(SchoolMember(school_id=school.id, user_id=master["id"], kind="master"))
        await s.commit()
        school_id = school.id
    return await _booked(client, master, buyer, 10, school_id=school_id)


async def test_the_curator_is_asked_as_the_master(
    client: AsyncClient, curator: dict, master: dict, buyer: dict,
) -> None:
    practice = await _in_school(client, curator, master, buyer)
    _assert_asked(await _move(client, curator, practice, _in(60)))
    _assert_asked(await _cancel(client, curator, practice))
    moved = await _move(client, curator, practice, _in(11), late_change=WORD)
    assert moved.status_code == 200, moved.text
    gone = await _cancel(client, curator, practice, late_change=WORD)
    assert gone.status_code == 200, gone.text
    assert [(r.kind, r.actor_id) for r in await _records(practice)] == [
        ("moved", curator["id"]), ("cancelled", curator["id"]),
    ]


async def test_an_admin_is_not_asked(
    client: AsyncClient, admin: dict, master: dict, buyer: dict,
) -> None:
    practice = await _booked(client, master, buyer, 10)
    url = f"/api/v1/admin/practices/{practice}"
    moved = await client.patch(
        url, headers=admin["h"], json={"scheduled_at": _in(12).isoformat()},
    )
    assert moved.status_code == 200, moved.text
    gone = await client.post(f"{url}/cancel", headers=admin["h"])
    assert gone.status_code == 200, gone.text
    assert await _records(practice) == []


# -- where the reason is, and where it is not ---------------------------------


async def test_the_admin_reads_the_late_changes_on_the_card(
    client: AsyncClient, admin: dict, master: dict, buyer: dict,
) -> None:
    practice = await _booked(client, master, buyer, 10)
    url = f"/api/v1/admin/practices/{practice}"
    card = (await client.get(url, headers=admin["h"])).json()
    assert card["late_changes"] == []

    at = _in(12)
    await _move(client, master, practice, at, late_change=WORD)
    await _cancel(client, master, practice, late_change={**WORD, "reason": "Друга"})
    card = (await client.get(url, headers=admin["h"])).json()
    moved, cancelled = card["late_changes"]
    assert (moved["kind"], moved["reason"], moved["bookings"]) == (
        "moved", REASON, 1,
    )
    assert datetime.fromisoformat(moved["moved_to"]) == at
    assert (moved["actor_id"], moved["actor_name"]) == (
        str(master["id"]), "Анна Смирнова",
    )
    assert (cancelled["kind"], cancelled["reason"], cancelled["moved_to"]) == (
        "cancelled", "Друга", None,
    )


async def test_the_reason_is_in_no_audit_log_word_or_answer(
    client: AsyncClient,
    master: dict,
    buyer: dict,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
) -> None:
    caplog.set_level(logging.DEBUG)
    practice = await _booked(client, master, buyer, 10)
    moved = await _move(client, master, practice, _in(12), late_change=WORD)
    gone = await _cancel(client, master, practice, late_change=WORD)
    seen = await client.get(f"{PRACTICES}/{practice}", headers=buyer["h"])
    assert len(await _records(practice)) == 2

    async with get_session_factory()() as s:
        audit = (
            await s.execute(
                select(AuditLog.data).where(AuditLog.target_id == practice)
            )
        ).scalars().all()
        sent = (
            await s.execute(
                select(OutboxEvent.payload).where(
                    OutboxEvent.payload["correlation"].astext
                    == f"practice:{practice}"
                )
            )
        ).scalars().all()
    assert audit and sent
    printed = capsys.readouterr()
    log = caplog.text + printed.out + printed.err
    assert "practice_changed_late" in log
    everything = log + json.dumps([audit, sent], ensure_ascii=False)
    everything += moved.text + gone.text + seen.text
    assert "температур" not in everything


# -- the money of a late cancellation -----------------------------------------


async def _outcomes(practice_id: UUID) -> list[str]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(SessionOutcomeRow.outcome).where(
                        SessionOutcomeRow.practice_id == practice_id
                    )
                )
            ).scalars()
        )


async def _balance(who: dict) -> int:
    async with get_session_factory()() as s:
        return (await s.get(User, who["id"])).balance_cents


async def test_a_late_cancellation_gives_the_money_back_and_pays_nobody(
    client: AsyncClient, master: dict, buyer: dict,
) -> None:
    """The gate's premise 1, held: late or not, the master's cancellation
    refunds the client and leaves nothing billable."""
    full = await _balance(buyer)
    practice = await _booked(client, master, buyer, 10)
    assert await _balance(buyer) == full - PRICE
    resp = await _cancel(client, master, practice, late_change=WORD)
    assert resp.status_code == 200, resp.text

    assert await _balance(buyer) == full
    assert await _outcomes(practice) == ["not_billable"]
    today = datetime.now(UTC).date()
    async with get_session_factory()() as s:
        purchase = (
            await s.execute(select(Purchase).where(Purchase.practice_id == practice))
        ).scalar_one()
        assert purchase.status == "refunded"
        total = 0
        for ledger in (UserLedger, MasterLedger, CompanyLedger):
            total += (
                await s.execute(
                    select(func.coalesce(func.sum(ledger.amount_cents), 0)).where(
                        ledger.reason.like(f"%practice={practice}%")
                    )
                )
            ).scalar_one()
        assert total == 0
        accruals = await master_accruals(
            s, today - timedelta(days=2), today + timedelta(days=3),
        )
    assert [a for a in accruals if a.master_id == master["id"]] == []


async def test_a_late_cancellation_frees_the_seat_of_the_companys_limit(
    client: AsyncClient, curator: dict, master: dict, buyer: dict,
) -> None:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=curator["id"],
            name=f"Co{uuid4().hex[:8]}",
            is_closed=True,
            session_limit=1,
            session_limit_period="year",
        )
        s.add(school)
        await s.flush()
        s.add(SchoolMember(school_id=school.id, user_id=buyer["id"], kind="student"))
        await s.commit()
        company = school.id
    practice = await _booked(client, master, buyer, 10, school_id=company)
    day = (await _row(practice)).scheduled_at.date()
    span = (day - timedelta(days=2), day + timedelta(days=2))

    async def _used() -> dict:
        async with get_session_factory()() as s:
            return await used_sessions(s, company, *span, [buyer["id"]])

    assert await _used() == {buyer["id"]: 1}
    resp = await _cancel(client, master, practice, late_change=WORD)
    assert resp.status_code == 200, resp.text
    assert (await _used()).get(buyer["id"], 0) == 0
    assert await _outcomes(practice) == ["not_billable"]


async def test_a_clients_own_late_cancellation_stays_what_it_was(
    client: AsyncClient, master: dict, buyer: dict,
) -> None:
    practice = await _practice(master, 100)
    booking = await _book(client, buyer, practice)
    await _put_at(practice, _in(10))
    await client.delete(f"/api/v1/bookings/{booking}", headers=buyer["h"])
    assert await _outcomes(practice) == ["late_cancel"]
    # Nobody is booked any more: the master is not asked.
    assert (await _cancel(client, master, practice)).status_code == 200
    assert await _outcomes(practice) == ["late_cancel"]


# -- the races ----------------------------------------------------------------


def _word() -> LateChangeConfirmation:
    return LateChangeConfirmation.model_validate(WORD)


def _cancelling(who: dict, practice: UUID, word: LateChangeConfirmation | None = None):
    async def run(s: AsyncSession) -> None:
        await cancel_service.cancel_practice(
            practice, await s.get(User, who["id"]), s, late_change=word,
        )

    return run


def _booking(who: dict, practice: UUID):
    async def run(s: AsyncSession) -> None:
        await bookings_service.create_booking(
            await s.get(User, who["id"]), practice, s,
        )

    return run


async def test_race_a_booking_first_makes_the_cancellation_late(
    master: dict, buyer: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The master saw an empty practice; the booking was a moment earlier."""
    practice = await _practice(master, 10)
    result = await race(
        monkeypatch,
        holder=_booking(buyer, practice),
        pause_in=(bookings_service, "recalculate_participants"),
        rival=_cancelling(master, practice),
    )
    assert_no_deadlock(result)
    assert result.rival_waited and result.holder.committed, result
    assert getattr(result.rival.error, "code", None) == "late_change_needs_reason"
    assert (await _row(practice)).status == "scheduled"


async def test_race_a_cancellation_first_leaves_no_booking(
    master: dict, buyer: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    practice = await _practice(master, 10)
    result = await race(
        monkeypatch,
        holder=_cancelling(master, practice),
        pause_in=(cancel_service, "_cancel_one"),
        rival=_booking(buyer, practice),
    )
    assert_no_deadlock(result)
    assert result.rival_waited and result.holder.committed, result
    assert result.rival.error is not None
    async with get_session_factory()() as s:
        assert (
            await s.scalar(
                select(func.count(Booking.id)).where(Booking.practice_id == practice)
            )
        ) == 0


async def test_race_two_late_cancellations_keep_one_record(
    client: AsyncClient,
    master: dict,
    buyer: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    practice = await _booked(client, master, buyer, 10)
    full = await _balance(buyer) + PRICE
    result = await race(
        monkeypatch,
        holder=_cancelling(master, practice, _word()),
        pause_in=(cancel_service, "_cancel_one"),
        rival=_cancelling(master, practice, _word()),
    )
    assert_no_deadlock(result)
    assert result.rival_waited and result.holder.committed, result
    assert getattr(result.rival.error, "status_code", None) == 400
    assert len(await _records(practice)) == 1
    assert await _balance(buyer) == full


async def test_race_a_move_out_of_the_deadline_against_a_cancellation(
    client: AsyncClient,
    master: dict,
    curator: dict,
    buyer: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The cancellation is judged by the start it finds under the lock, not
    by the one it read before."""
    practice = await _in_school(client, curator, master, buyer)
    at = _in(100)

    async def _moving(s: AsyncSession) -> None:
        await practices_service.update_practice(
            practice,
            await s.get(User, master["id"]),
            UpdatePracticeRequest.model_validate(
                {"scheduled_at": at, "late_change": WORD}
            ),
            s,
        )

    result = await race(
        monkeypatch,
        holder=_moving,
        pause_in=(practices_service, "check_late_changes"),
        rival=_cancelling(curator, practice),
    )
    assert_no_deadlock(result)
    assert result.rival_waited, result
    assert result.holder.committed and result.rival.committed, result
    assert (await _row(practice)).status == "cancelled"
    assert [r.kind for r in await _records(practice)] == ["moved"]


# -- the store ----------------------------------------------------------------


@pytest.mark.parametrize(
    "values",
    [{"kind": "x"}, {"kind": "moved"}, {"moved_to": "now"}, {"bookings": 0}],
)
async def test_the_database_refuses_an_impossible_record(
    master: dict, values: dict,
) -> None:
    practice = await _practice(master, 10)
    row = {
        "practice_id": practice, "actor_id": master["id"], "kind": "cancelled",
        "starts_at": _in(10), "moved_to": None, "bookings": 1, "reason": "r",
        **{k: _in(1) if v == "now" else v for k, v in values.items()},
    }
    async with get_session_factory()() as s:
        s.add(LatePracticeChange(**row))
        with pytest.raises(IntegrityError, match="ck_late_practice_changes"):
            await s.flush()
