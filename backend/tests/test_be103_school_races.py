# =============================================================================
# VELO -- BE-103: a school that goes or changes hands under a practice
# =============================================================================
#
# telegram_id band: 84515-84539.
#
# The orders that had no race of their own. The deletion first, against a
# publication, a creation and a cancellation, is in
# test_school_lock_order_500.py; the deletion against a cascade -- in
# test_practice_row_order.py. Here:
#
#   1. a publication and a creation first, the deletion of the school second;
#   2. the curator's cancellation against the hand-over of the school, both
#      orders;
#   3. the cells of BE-74's grid that no other file held: whom the
#      publication of a public practice of a school tells, and what the
#      deletion of a school leaves alone.
# =============================================================================

import sys
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.practices.cancel_service as cancels
import app.modules.practices.service as practices
import app.modules.schools.service as schools_module
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.core.exceptions import NotFoundError
from app.modules.bookings.models import Booking
from app.modules.bookings.service import create_booking
from app.modules.practices.models import Practice
from app.modules.practices.schemas import (
    CreatePracticeRequest,
    UpdatePracticeRequest,
)
from app.modules.schools.models import School, SchoolEvent, SchoolTransfer
from app.modules.users.models import User, UserRole
from tests.be254_world import person, school
from tests.helpers import full_cleanup_range
from tests.school_race_harness import Race, assert_no_deadlock, race

BAND_MIN, BAND_MAX = 84515, 84539

ANNOUNCED = "school.practice_published"
_THIS = sys.modules[__name__]


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


@pytest.fixture
async def w(client: AsyncClient) -> dict:
    """A school: its curator, a master, the heir (a master too), a student."""
    curator, master, heir = [
        await person(
            client, BAND_MIN + n, f"M{n}", role=UserRole.MASTER,
            profile={"bio": "m"},
        )
        for n in range(3)
    ]
    student = await person(client, BAND_MIN + 3, "Student")
    return {
        "curator": curator, "master": master, "heir": heir, "student": student,
        "school": await school(
            curator, f"BE-103 {uuid4().hex[:8]}",
            masters=[master, heir], students=[student],
        ),
    }


async def _made(
    w: dict, *, status: str = "scheduled", audience: str = "schools",
    at: UUID | None = None,
) -> UUID:
    async with get_session_factory()() as s:
        row = Practice(
            master_id=w["master"]["id"], practice_type="live", status=status,
            title=uuid4().hex, scheduled_at=datetime.now(UTC) + timedelta(days=5),
            duration_minutes=60, timezone="UTC", max_participants=5, is_free=True,
            price_cents=0, audience_kind=audience, school_id=at or w["school"],
        )
        s.add(row)
        await s.commit()
        return row.id


async def _state(practice_id: UUID) -> tuple:
    async with get_session_factory()() as s:
        row = await s.get(Practice, practice_id)
        return row.status, row.audience_kind, row.school_id


async def _school(w: dict) -> School | None:
    async with get_session_factory()() as s:
        return await s.get(School, w["school"])


async def _told(who: dict, kind: str) -> int:
    async with get_session_factory()() as s:
        return len(
            (
                await s.execute(
                    select(OutboxEvent.id).where(
                        OutboxEvent.payload["target_value"].astext == str(who["id"]),
                        OutboxEvent.payload["type"].astext == kind,
                    )
                )
            ).all()
        )


def _by(who: dict, act):
    async def call(session: AsyncSession):
        return await act(await session.get(User, who["id"]), session)

    return call


async def _hold() -> None:
    """Where a side that has done everything but commit is stopped."""


def _done(call):
    async def held(session: AsyncSession):
        result = await call(session)
        await _THIS._hold()
        return result

    return held


def _deletes(w: dict):
    return _by(
        w["curator"], lambda u, s: schools_module.delete_school(u.id, w["school"], s),
    )


def _publishes(w: dict, practice_id: UUID):
    return _by(
        w["master"],
        lambda u, s: practices.update_practice(
            practice_id, u, UpdatePracticeRequest(status="scheduled"), s,
        ),
    )


def _creates(w: dict, by: str, audience: str):
    body = {
        "practice_type": "live", "direction": "yoga", "difficulty": "beginner",
        "title": "BE-103", "scheduled_at": datetime.now(UTC) + timedelta(days=3),
        "duration_minutes": 60, "timezone": "UTC", "audience_kind": audience,
        "school_id": w["school"],
    }
    if by == "curator":
        body["master_id"] = w["master"]["id"]

    async def act(user: User, session: AsyncSession) -> UUID:
        made, _ = await practices.create_practice(
            user, CreatePracticeRequest(**body), session,
        )
        return made.id

    return _by(w[by], act)


# -- 1. The deletion of the school second ------------------------------------------


@pytest.mark.parametrize("audience", ["schools", "public"])
@pytest.mark.parametrize("window", ["announcing", "done"])
async def test_a_publication_and_the_deletion_of_its_school(
    w: dict, monkeypatch: pytest.MonkeyPatch, window: str, audience: str,
) -> None:
    """The publication holds the practice and goes on to the school; the
    deletion waits at the practice. Both go through: the student was told of
    the publication, and the deletion left the practice published, public and
    without a school."""
    made = await _made(w, status="draft", audience=audience)
    result = await race(
        monkeypatch,
        holder=_done(_publishes(w, made)),
        pause_in=(
            (schools_module, "announce_published_practice")
            if window == "announcing"
            else (_THIS, "_hold")
        ),
        rival=_deletes(w),
    )
    _both(result)
    assert await _state(made) == ("scheduled", "public", None)
    assert await _school(w) is None
    assert await _told(w["student"], ANNOUNCED) == 1


@pytest.mark.parametrize("audience", ["schools", "public"])
@pytest.mark.parametrize("by", ["master", "curator"])
async def test_a_creation_and_the_deletion_of_its_school(
    w: dict, monkeypatch: pytest.MonkeyPatch, by: str, audience: str,
) -> None:
    """The practice is born, not committed; the deletion does not see it among
    the school's practices and waits further on. The practice stays, public
    and without a school -- by the FK and the trigger of the base when the
    master created it (nothing else stood between them), and there is no third
    end: 'schools' without a school fails the CHECK."""
    result = await race(
        monkeypatch,
        holder=_done(_creates(w, by, audience)),
        pause_in=(_THIS, "_hold"),
        rival=_deletes(w),
    )
    _both(result)
    status = "draft" if by == "master" else "scheduled"
    assert await _state(result.holder.result) == (status, "public", None)
    assert await _school(w) is None


async def test_without_the_trigger_the_deletion_fails_the_check(w: dict) -> None:
    """The mutation of the test above, kept: the trigger is what turns the
    practice public, and the base refuses the state it prevents. Taken off in
    the deletion's own transaction, which its failure rolls back."""

    async def delete_without(session: AsyncSession):
        await session.execute(
            text("DROP TRIGGER trg_practices_school_lost_goes_public ON practices")
        )
        await _deletes(w)(session)

    made = await _made(w)
    await _raises_the_check(delete_without)
    assert await _state(made) == ("scheduled", "schools", w["school"])
    assert (await _school(w)).id == w["school"]
    async with get_session_factory()() as s:
        assert await s.scalar(
            text(
                "SELECT count(*) FROM pg_trigger "
                "WHERE tgname = 'trg_practices_school_lost_goes_public'"
            )
        ) == 1


async def _raises_the_check(call) -> None:
    async with get_session_factory()() as s:
        with pytest.raises(Exception, match="ck_practices_school_audience_has_school"):
            await call(s)
        await s.rollback()


def _both(result: Race) -> None:
    assert_no_deadlock(result)
    assert result.rival_waited, "the two never met"
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error


# -- 2. The curator's cancellation and the hand-over -------------------------------


async def _booked(w: dict) -> UUID:
    """A practice of the school with the student's booking, and the school
    offered to the heir."""
    made = await _made(w, audience="public")
    async with get_session_factory()() as s:
        await create_booking(await s.get(User, w["student"]["id"]), made, s)
        s.add(SchoolTransfer(school_id=w["school"], to_user_id=w["heir"]["id"]))
        await s.commit()
    return made


def _cancels(w: dict, practice_id: UUID):
    return _by(
        w["curator"], lambda u, s: cancels.cancel_practice(practice_id, u, s),
    )


def _accepts(w: dict):
    return _by(
        w["heir"],
        lambda u, s: schools_module.accept_school_transfer(
            w["school"], u.id, s, actor=u,
        ),
    )


async def _bookings(practice_id: UUID) -> list[str]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(Booking.status).where(Booking.practice_id == practice_id)
                )
            ).scalars()
        )


async def _journal(w: dict) -> list[str]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(SchoolEvent.event)
                    .where(SchoolEvent.school_id == w["school"])
                    .order_by(SchoolEvent.seq)
                )
            ).scalars()
        )


@pytest.mark.parametrize("window", ["the school taken", "done"])
async def test_a_cancellation_and_then_the_hand_over(
    w: dict, monkeypatch: pytest.MonkeyPatch, window: str,
) -> None:
    """The cancellation holds the school: the heir waits, then has it. The
    practice was cancelled by whoever was its curator at that moment."""
    made = await _booked(w)
    result = await race(
        monkeypatch,
        holder=_done(_cancels(w, made)),
        pause_in=(
            (cancels, "_cancel_one") if window != "done" else (_THIS, "_hold")
        ),
        rival=_accepts(w),
    )
    _both(result)
    assert (await _state(made))[0] == "cancelled"
    assert await _bookings(made) == ["cancelled"]
    assert (await _school(w)).curator_user_id == w["heir"]["id"]
    assert await _journal(w) == ["practice_cancelled", "transfer_accepted"]


async def test_a_hand_over_and_then_the_cancellation(
    w: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The heir has the school, not committed; the former curator still reads
    himself as its curator, comes to the school and waits. Under its lock he
    is nobody there: the stranger's 404, and the practice, its booking and the
    journal are as the hand-over left them."""
    made = await _booked(w)
    result = await race(
        monkeypatch,
        holder=_done(_accepts(w)),
        pause_in=(_THIS, "_hold"),
        rival=_cancels(w, made),
    )
    assert_no_deadlock(result)
    assert result.rival_waited, "the two never met"
    assert result.holder.committed, result.holder.error
    assert isinstance(result.rival.error, NotFoundError), result.rival
    assert await _state(made) == ("scheduled", "public", w["school"])
    assert await _bookings(made) == ["confirmed"]
    assert (await _school(w)).curator_user_id == w["heir"]["id"]
    assert await _journal(w) == ["transfer_accepted"]
    assert await _told(w["master"], "practice.cancelled_by_curator") == 0


async def test_a_cancellation_before_the_school_meets_no_cycle(
    w: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The cancellation holds the practice and the money's rows and has not
    come to the school: the hand-over takes none of them and is through; the
    cancellation then finds the school another's."""
    made = await _booked(w)
    result = await race(
        monkeypatch,
        holder=_cancels(w, made),
        pause_in=(schools_module, "_lock_school_as_owner"),
        rival=_accepts(w),
    )
    assert_no_deadlock(result)
    assert not result.rival_waited
    assert result.rival.committed, result.rival.error
    assert isinstance(result.holder.error, NotFoundError), result.holder
    assert await _state(made) == ("scheduled", "public", w["school"])
    assert await _bookings(made) == ["confirmed"]
    assert await _journal(w) == ["transfer_accepted"]


# -- 3. The grid of BE-74 ----------------------------------------------------------


@pytest.mark.parametrize("audience", ["schools", "public"])
async def test_a_practice_of_a_school_is_announced_to_it_whomever_it_is_for(
    client: AsyncClient, w: dict, audience: str,
) -> None:
    made = await _made(w, status="draft", audience=audience)
    done = await client.patch(
        f"/api/v1/practices/{made}", json={"status": "scheduled"},
        headers=w["master"]["h"],
    )
    assert done.status_code == 200, done.text
    told = {who: await _told(w[who], ANNOUNCED) for who in (
        "curator", "heir", "student", "master",
    )}
    assert told == {"curator": 1, "heir": 1, "student": 1, "master": 0}
    assert await _journal(w) == ["practice_published"]


async def test_the_deletion_of_a_school_leaves_the_rest_as_it_was(
    client: AsyncClient, w: dict,
) -> None:
    """Its own: for its students -- public now; public -- public still; both
    without a school. Another school's and none's: not touched. Every one that
    is public is in the general feed, without a school's name."""
    other = await school(
        w["curator"], f"BE-103 {uuid4().hex[:8]}", masters=[w["master"]],
    )
    closed, public = await _made(w), await _made(w, audience="public")
    theirs = await _made(w, at=other)
    done = await client.delete(
        f"/api/v1/masters/me/schools/{w['school']}", headers=w["curator"]["h"],
    )
    assert done.status_code == 204, done.text
    for practice_id in (closed, public):
        assert await _state(practice_id) == ("scheduled", "public", None)
    assert await _state(theirs) == ("scheduled", "schools", other)
    feed = await client.get(
        "/api/v1/practices",
        params={"master_id": str(w["master"]["id"]), "limit": 100},
        headers=w["student"]["h"],
    )
    shown = {i["id"]: i.get("school_name") for i in feed.json()["items"]}
    assert shown == {str(closed): None, str(public): None}


async def test_the_deletion_of_a_school_without_practices(
    client: AsyncClient, w: dict,
) -> None:
    done = await client.delete(
        f"/api/v1/masters/me/schools/{w['school']}", headers=w["curator"]["h"],
    )
    assert done.status_code == 204, done.text
    assert await _school(w) is None
