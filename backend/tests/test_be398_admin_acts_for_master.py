# =============================================================================
# VELO -- BE-398: an admin edits, cancels and deletes a master's practice;
# a «Личная» for the master's client; the master's «Мои ученики» for him
# =============================================================================
# telegram_id band: 82200-82239 (the plan's band for BE-398 + BE-365, its
# first half; test_be365_company_requisites.py has the second).
#
# What a master may do with his practice, an admin may do with any
# master's (owner, 15.12, ruling 51). The admin's routes run the master's
# own functions with as_admin=True; the gate's grid, a test per cell:
#   - the edit: the participants told as at the master's edit (a move),
#     the master told once (practice.edited_by_admin) when the edit wrote
#     something -- columns or the set of target groups -- never for one
#     that wrote nothing; the body without the status, the price and the
#     service kind (422); the master blocked in his school does not stop
#     an admin;
#   - the preview of an audience change, as the master's, read-only;
#   - the cancellation: the master's refund (journals compared with a
#     cancellation by the master), the participants' words, the series
#     cascade over every occurrence, the master told once per action
#     (practice.cancelled_by_admin), never revoked by its own cancellation;
#   - the deletion of a draft: the master told, the button his practices;
#     a published practice refused, nothing written;
#   - the admin's acts revoke each other's undelivered words (BE-171);
#   - the admin's own practice refused on every route (admin_own_practice);
#   - a «Личная» for the master's client by the path of BE-373: the client
#     told, the master told, the client books himself; the refusals of
#     check_addressee as at the master's;
#   - the master's «Мои ученики» for the admin: the master's very list.
# Every assertion reads the rows in a fresh session or the route's answer.
# =============================================================================

import re
from collections.abc import AsyncGenerator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.zoom.service as zoom_service
from app.core.audit import AuditLog
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.core.events.reminders import ADMIN_ACT_TYPES, practice_correlation
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.diary.models import DiaryEvent
from app.modules.masters.groups_models import MasterGroup, MasterStudentJoin
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import MasterLedger, UserLedger
from app.modules.payments.service import record_user_ledger
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.schools.models import (
    School,
    SchoolBlock,
    SchoolMember,
    SchoolMemberKind,
)
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, fresh_execute, full_cleanup_range, login_user

_TID_MIN = 82200
_TID_MAX = 82239

ADMIN_URL = "/api/v1/admin/practices"
MASTER_URL = "/api/v1/practices"
BOOKINGS_URL = "/api/v1/bookings"

EDITED = "practice.edited_by_admin"
CANCELLED = "practice.cancelled_by_admin"
DELETED = "practice.deleted_by_admin"
CREATED = "practice.created_by_admin"

_SLOT = datetime(2031, 6, 3, 10, 0, tzinfo=UTC)
_PRICE = 4000


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


@pytest.fixture(autouse=True)
def _zoom(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    """No network: the publication's Zoom meeting is stubbed."""
    stub = AsyncMock()
    monkeypatch.setattr(zoom_service, "create_meeting_for_practice", stub)
    return stub


async def _person(
    client: AsyncClient,
    n: int,
    name: str,
    *,
    role: UserRole = UserRole.USER,
    profile: str | None = None,
) -> dict:
    """A signed-in person; a master profile of `profile` status unless None."""
    auth = await login_user(client, telegram_id=_TID_MIN + n, first_name=name)
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        (await s.get(User, uid)).role = role.value
        if profile is not None:
            s.add(
                MasterProfile(
                    user_id=uid,
                    data={"account": {"status": profile}, "profile": {"bio": "m"}},
                )
            )
        await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


@dataclass
class _W:
    admin: dict
    admin_master: dict
    master: dict
    other_master: dict
    unverified: dict
    client1: dict
    client2: dict
    stranger: dict


@pytest.fixture
async def w(client: AsyncClient) -> _W:
    v = "verified"
    return _W(
        admin=await _person(client, 0, "Olena", role=UserRole.ADMIN),
        # An admin who is a verified master too, acting in his admin mode.
        admin_master=await _person(
            client, 1, "Andriy", role=UserRole.ADMIN, profile=v,
        ),
        master=await _person(client, 2, "Tymur", role=UserRole.MASTER, profile=v),
        other_master=await _person(
            client, 3, "Olga", role=UserRole.MASTER, profile=v,
        ),
        unverified=await _person(
            client, 4, "Ulyana", role=UserRole.MASTER, profile="pending",
        ),
        client1=await _person(client, 5, "Kateryna"),
        client2=await _person(client, 6, "Bohdan"),
        stranger=await _person(client, 7, "Stepan"),
    )


def _body(**over) -> dict:
    base: dict = {
        "practice_type": "live",
        "direction": "yoga",
        "difficulty": "beginner",
        "title": "Evening practice",
        "description": "x",
        "scheduled_at": _SLOT.isoformat(),
        "duration_minutes": 60,
        "timezone": "UTC",
        "max_participants": 20,
        "is_free": True,
        "price_cents": 0,
        "audience_kind": "public",
    }
    base.update(over)
    return {
        k: (
            str(v) if isinstance(v, UUID)
            else [str(i) for i in v] if isinstance(v, list)
            else v
        )
        for k, v in base.items()
    }


async def _published(client: AsyncClient, w: _W, master: dict, **over) -> str:
    """A published practice of `master`, created by the admin (BE-373)."""
    resp = await client.post(
        ADMIN_URL,
        json=_body(master_id=master["id"], **over),
        headers=w.admin["h"],
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


async def _draft(client: AsyncClient, master: dict, **over) -> str:
    """A draft of `master`, created by himself (the master's create makes
    a draft; his form publishes it by a second request)."""
    resp = await client.post(MASTER_URL, json=_body(**over), headers=master["h"])
    assert resp.status_code == 201, resp.text
    assert resp.json()["status"] == PracticeStatus.DRAFT.value
    return resp.json()["id"]


async def _topup(user: dict, amount: int) -> None:
    async with get_session_factory()() as s:
        await record_user_ledger(
            user_id=user["id"], amount_cents=amount, reason="test:topup", session=s,
        )
        await s.commit()


async def _book(client: AsyncClient, user: dict, practice_id: str) -> str:
    resp = await client.post(
        BOOKINGS_URL, json={"practice_id": practice_id}, headers=user["h"],
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


async def _practice(practice_id: str) -> Practice:
    return (
        await fresh_execute(select(Practice).where(Practice.id == UUID(practice_id)))
    ).scalar_one()


async def _outbox(practice_id: str) -> list[OutboxEvent]:
    """Every outbox row under the practice's correlation, in id order."""
    return list(
        (
            await fresh_execute(
                select(OutboxEvent)
                .where(
                    OutboxEvent.payload["correlation"].astext
                    == practice_correlation(practice_id)
                )
                .order_by(OutboxEvent.id)
            )
        ).scalars()
    )


def _notices(rows: list[OutboxEvent], type_: str, to: dict | None = None) -> list:
    return [
        r
        for r in rows
        if r.event_type != "reminder_cancel"
        and r.payload["type"] == type_
        and (to is None or r.payload["target_value"] == str(to["id"]))
    ]


async def _audits(practice_id: str, event: str) -> list[AuditLog]:
    return list(
        (
            await fresh_execute(
                select(AuditLog).where(
                    AuditLog.event == event,
                    AuditLog.target_id == UUID(practice_id),
                )
            )
        ).scalars()
    )


async def _balance(user: dict) -> int:
    return (
        await fresh_execute(select(User.balance_cents).where(User.id == user["id"]))
    ).scalar_one()


def _refused(resp, status: int, code: str | None = None) -> None:
    assert resp.status_code == status, resp.text
    if code is not None:
        assert resp.json()["error"] == code


# ---------------------------------------------------------------------------
# The edit
# ---------------------------------------------------------------------------


async def test_a_move_tells_the_participants_and_the_master_once(
    client: AsyncClient, w: _W,
) -> None:
    pid = await _published(client, w, w.master)
    await _book(client, w.client1, pid)
    later = (_SLOT + timedelta(days=1)).isoformat()

    resp = await client.patch(
        f"{ADMIN_URL}/{pid}", json={"scheduled_at": later}, headers=w.admin["h"],
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    # The master's practice, in the master's answer form; not the owner.
    assert (data["master_id"], data["master_name"]) == (str(w.master["id"]), "Tymur")
    assert data.get("zoom_public_link") is None

    practice = await _practice(pid)
    assert practice.scheduled_at == _SLOT + timedelta(days=1)
    rows = await _outbox(pid)
    # The participant hears of the move as at the master's own edit.
    assert len(_notices(rows, "practice.rescheduled", w.client1)) == 1
    [notice] = _notices(rows, EDITED, w.master)
    action = notice.payload["action_data"]
    assert action["action"] == "open_practice"
    assert action["params"] == {"practice_id": pid}
    assert action["practice_title"] == "Evening practice"
    assert action["scheduled_at"]
    assert "school_name" not in action and "actor_name" not in action

    [audit] = await _audits(pid, "practice_updated_by_admin")
    assert (audit.actor_id, audit.actor_type) == (w.admin["id"], "admin")
    assert audit.data == {"school_id": None, "master_id": str(w.master["id"])}


async def test_an_edit_that_writes_nothing_tells_nobody(
    client: AsyncClient, w: _W,
) -> None:
    """Empty body, the stored values sent again, the same move twice: one
    act at most, from the one edit that wrote something."""
    pid = await _published(client, w, w.master)
    for body in ({}, {"title": "Evening practice", "max_participants": 20}):
        resp = await client.patch(f"{ADMIN_URL}/{pid}", json=body, headers=w.admin["h"])
        assert resp.status_code == 200, resp.text
    assert _notices(await _outbox(pid), EDITED) == []
    assert await _audits(pid, "practice_updated_by_admin") == []

    for _ in range(2):
        resp = await client.patch(
            f"{ADMIN_URL}/{pid}", json={"title": "Renamed"}, headers=w.admin["h"],
        )
        assert resp.status_code == 200, resp.text
    assert len(_notices(await _outbox(pid), EDITED)) == 1
    assert len(await _audits(pid, "practice_updated_by_admin")) == 1


async def test_a_change_of_the_groups_alone_is_an_edit(
    client: AsyncClient, w: _W,
) -> None:
    """The practice has no school, so it may be for the master's groups; a
    change of the set alone writes no column of the practice -- and is
    still an edit the master is told of (BE-398 gate, P4)."""
    async with get_session_factory()() as s:
        g1 = MasterGroup(master_id=w.master["id"], name="Morning")
        g2 = MasterGroup(master_id=w.master["id"], name="Evening")
        s.add_all([g1, g2])
        await s.commit()
        g1_id, g2_id = g1.id, g2.id
    pid = await _published(
        client, w, w.master, audience_kind="groups", group_ids=[g1_id],
    )

    for _ in range(2):
        resp = await client.patch(
            f"{ADMIN_URL}/{pid}",
            json={"audience_kind": "groups", "group_ids": [str(g2_id)]},
            headers=w.admin["h"],
        )
        assert resp.status_code == 200, resp.text
    assert len(_notices(await _outbox(pid), EDITED, w.master)) == 1


@pytest.mark.parametrize(
    "field",
    [
        {"status": "deleted"},
        {"is_free": False},
        {"price_cents": 5000},
        {"service_kind": "consultation"},
        {"parent_practice_id": str(uuid4())},
    ],
)
async def test_the_fields_of_other_routes_are_refused(
    client: AsyncClient, w: _W, field: dict,
) -> None:
    """The status, the price and the service kind are not the admin's edit
    (B2): 422, not dropped -- and nothing of the request is written."""
    pid = await _published(client, w, w.master)
    resp = await client.patch(
        f"{ADMIN_URL}/{pid}",
        json={"title": "Changed", **field},
        headers=w.admin["h"],
    )
    assert resp.status_code == 422, resp.text
    assert (await _practice(pid)).title == "Evening practice"
    assert _notices(await _outbox(pid), EDITED) == []


async def test_a_master_blocked_in_his_school_does_not_stop_the_admin(
    client: AsyncClient, w: _W,
) -> None:
    """The block refuses the master his own edit (BE-79) -- not an admin,
    who is nobody's member."""
    async with get_session_factory()() as s:
        school = School(curator_user_id=w.other_master["id"], name="School A")
        s.add(school)
        await s.flush()
        s.add(
            SchoolMember(
                school_id=school.id,
                user_id=w.master["id"],
                kind=SchoolMemberKind.MASTER.value,
            )
        )
        await s.commit()
        school_id = school.id
    pid = await _published(
        client, w, w.master, school_id=school_id, audience_kind="schools",
    )
    async with get_session_factory()() as s:
        await s.execute(
            delete(SchoolMember).where(
                SchoolMember.school_id == school_id,
                SchoolMember.user_id == w.master["id"],
            )
        )
        s.add(
            SchoolBlock(
                school_id=school_id,
                user_id=w.master["id"],
                kind=SchoolMemberKind.MASTER.value,
                joined_at=datetime.now(UTC),
            )
        )
        await s.commit()

    own = await client.patch(
        f"{MASTER_URL}/{pid}", json={"title": "Mine"}, headers=w.master["h"],
    )
    _refused(own, 403, "blocked_in_school")
    resp = await client.patch(
        f"{ADMIN_URL}/{pid}", json={"title": "By the admin"}, headers=w.admin["h"],
    )
    assert resp.status_code == 200, resp.text
    assert (await _practice(pid)).title == "By the admin"


async def test_the_edit_of_a_missing_or_deleted_practice(
    client: AsyncClient, w: _W,
) -> None:
    _refused(
        await client.patch(
            f"{ADMIN_URL}/{uuid4()}", json={"title": "x"}, headers=w.admin["h"],
        ),
        404,
    )
    pid = await _draft(client, w.master)
    resp = await client.delete(f"{ADMIN_URL}/{pid}", headers=w.admin["h"])
    assert resp.status_code == 200, resp.text
    _refused(
        await client.patch(
            f"{ADMIN_URL}/{pid}", json={"title": "x"}, headers=w.admin["h"],
        ),
        400,
    )


async def test_the_admin_acts_revoke_each_other_before_the_new_word(
    client: AsyncClient, w: _W,
) -> None:
    """BE-171: an admin's act is the practice's current state for the
    master -- the earlier undelivered acts of an admin are revoked first,
    in the outbox before the new word, so the revocation never reaches it."""
    pid = await _published(client, w, w.master)
    resp = await client.patch(
        f"{ADMIN_URL}/{pid}", json={"title": "Renamed"}, headers=w.admin["h"],
    )
    assert resp.status_code == 200, resp.text
    rows = await _outbox(pid)
    [edited] = _notices(rows, EDITED)
    revokes = [
        r
        for r in rows
        if r.event_type == "reminder_cancel"
        and r.payload["types"] == ADMIN_ACT_TYPES
        and r.id < edited.id
    ]
    assert revokes
    # The newest revocation of the admin's acts is still before the word.
    last_revoke = max(
        r.id
        for r in rows
        if r.event_type == "reminder_cancel" and r.payload["types"] == ADMIN_ACT_TYPES
    )
    assert last_revoke < edited.id


# ---------------------------------------------------------------------------
# The admin's own practice; not an admin
# ---------------------------------------------------------------------------


async def test_the_admins_own_practice_is_refused_on_every_route(
    client: AsyncClient, w: _W,
) -> None:
    """One act, one path: his own practice goes by the master's path."""
    async with get_session_factory()() as s:
        (await s.get(User, w.admin_master["id"])).role = UserRole.MASTER.value
        await s.commit()
    pid = await _draft(client, w.admin_master)
    async with get_session_factory()() as s:
        (await s.get(User, w.admin_master["id"])).role = UserRole.ADMIN.value
        await s.commit()

    for resp in (
        await client.patch(
            f"{ADMIN_URL}/{pid}", json={"title": "x"}, headers=w.admin_master["h"],
        ),
        await client.post(
            f"{ADMIN_URL}/{pid}/audience-preview",
            json={"audience_kind": "public"},
            headers=w.admin_master["h"],
        ),
        await client.post(f"{ADMIN_URL}/{pid}/cancel", headers=w.admin_master["h"]),
        await client.delete(f"{ADMIN_URL}/{pid}", headers=w.admin_master["h"]),
    ):
        _refused(resp, 400, "admin_own_practice")
    practice = await _practice(pid)
    assert (practice.title, practice.status) == ("Evening practice", "draft")


async def test_not_an_admin_is_refused(client: AsyncClient, w: _W) -> None:
    pid = await _published(client, w, w.master)
    for resp in (
        await client.patch(
            f"{ADMIN_URL}/{pid}", json={"title": "x"}, headers=w.master["h"],
        ),
        await client.post(f"{ADMIN_URL}/{pid}/cancel", headers=w.master["h"]),
        await client.delete(f"{ADMIN_URL}/{pid}", headers=w.master["h"]),
        await client.post(
            f"{ADMIN_URL}/{pid}/audience-preview",
            json={"audience_kind": "public"},
            headers=w.master["h"],
        ),
        await client.get(
            f"/api/v1/admin/masters/{w.master['id']}/students", headers=w.master["h"],
        ),
    ):
        _refused(resp, 403)
    assert (await _practice(pid)).status == PracticeStatus.SCHEDULED.value


# ---------------------------------------------------------------------------
# The preview of an audience change
# ---------------------------------------------------------------------------


async def test_the_preview_counts_who_would_lose_the_practice(
    client: AsyncClient, w: _W,
) -> None:
    async with get_session_factory()() as s:
        group = MasterGroup(master_id=w.master["id"], name="Inner")
        theirs = MasterGroup(master_id=w.other_master["id"], name="Theirs")
        s.add_all([group, theirs])
        await s.commit()
        group_id, theirs_id = group.id, theirs.id
    pid = await _published(client, w, w.master)
    await _book(client, w.client1, pid)

    url = f"{ADMIN_URL}/{pid}/audience-preview"
    proposal = {"audience_kind": "groups", "group_ids": [str(group_id)]}
    for _ in range(2):
        resp = await client.post(url, json=proposal, headers=w.admin["h"])
        assert resp.status_code == 200, resp.text
        assert resp.json() == {"stranded_count": 1}
    resp = await client.post(
        url, json={"audience_kind": "public"}, headers=w.admin["h"],
    )
    assert resp.json() == {"stranded_count": 0}
    # Read-only: the audience stands.
    assert (await _practice(pid)).audience_kind == "public"
    # The groups are the master's.
    _refused(
        await client.post(
            url,
            json={"audience_kind": "groups", "group_ids": [str(theirs_id)]},
            headers=w.admin["h"],
        ),
        400,
    )
    _refused(
        await client.post(
            f"{ADMIN_URL}/{uuid4()}/audience-preview",
            json={"audience_kind": "public"},
            headers=w.admin["h"],
        ),
        404,
    )


# ---------------------------------------------------------------------------
# The cancellation
# ---------------------------------------------------------------------------


async def test_the_admin_cancels_a_paid_practice_with_its_bookings(
    client: AsyncClient, w: _W,
) -> None:
    pid = await _published(client, w, w.master, is_free=False, price_cents=_PRICE)
    for who in (w.client1, w.client2):
        await _topup(who, _PRICE)
        await _book(client, who, pid)
        assert await _balance(who) == 0

    resp = await client.post(f"{ADMIN_URL}/{pid}/cancel", headers=w.admin["h"])
    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == PracticeStatus.CANCELLED.value

    for who in (w.client1, w.client2):
        assert await _balance(who) == _PRICE
    bookings = (
        await fresh_execute(select(Booking).where(Booking.practice_id == UUID(pid)))
    ).scalars().all()
    assert {b.status for b in bookings} == {BookingStatus.CANCELLED.value}

    rows = await _outbox(pid)
    for who in (w.client1, w.client2):
        assert len(_notices(rows, "practice.cancelled", who)) == 1
    [notice] = _notices(rows, CANCELLED, w.master)
    action = notice.payload["action_data"]
    assert action["action"] == "open_practice"
    assert action["params"] == {"practice_id": pid}
    assert action["cancelled_count"] == 1
    assert "school_name" not in action and "actor_name" not in action
    # Never revoked by its own cancellation (it is not among the revoked).
    assert not any(
        r.event_type == "reminder_cancel" and CANCELLED in r.payload["types"]
        for r in rows
    )

    [audit] = await _audits(pid, "practice_cancelled_by_admin")
    assert (audit.actor_id, audit.actor_type) == (w.admin["id"], "admin")
    assert audit.data == {
        "refunded_bookings": 2,
        "school_id": None,
        "master_id": str(w.master["id"]),
    }
    assert await _audits(pid, "practice_cancelled_by_master") == []
    events = (
        await fresh_execute(
            select(DiaryEvent).where(DiaryEvent.source_id == UUID(pid))
        )
    ).scalars().all()
    assert events and {e.snapshot["cancelled_by"] for e in events} == {"admin"}


def _shape(rows, ids: list[str]) -> list[tuple]:
    """Ledger rows as a comparison sees them: every id written out."""

    def bare(text: str | None) -> str | None:
        if text is None:
            return None
        for i in ids:
            text = text.replace(i, "<id>")
        return re.sub(r"[0-9a-f-]{36}", "<id>", text)

    return sorted(
        (
            r.amount_cents,
            r.status,
            getattr(r, "is_frozen", None),
            bare(r.reason),
            bare(getattr(r, "title", None)),
        )
        for r in rows
    )


async def test_the_refund_is_the_masters_journal_for_journal(
    client: AsyncClient, w: _W,
) -> None:
    """Two identical paid practices of one master, one booker each: one
    cancelled by the master, one by an admin. The money moves the same --
    the same rows in the client's and in the master's journal."""
    by_master = await _published(
        client, w, w.master, is_free=False, price_cents=_PRICE, title="A",
    )
    by_admin = await _published(
        client, w, w.master, is_free=False, price_cents=_PRICE, title="B",
    )
    for who, pid in ((w.client1, by_master), (w.client2, by_admin)):
        await _topup(who, _PRICE)
        await _book(client, who, pid)

    resp = await client.post(f"{MASTER_URL}/{by_master}/cancel", headers=w.master["h"])
    assert resp.status_code == 200, resp.text
    resp = await client.post(f"{ADMIN_URL}/{by_admin}/cancel", headers=w.admin["h"])
    assert resp.status_code == 200, resp.text

    async def journals(who: dict, pid: str) -> tuple[list, list]:
        user_rows = (
            await fresh_execute(
                select(UserLedger).where(
                    UserLedger.user_id == who["id"],
                    UserLedger.reason != "test:topup",
                )
            )
        ).scalars().all()
        master_rows = (
            await fresh_execute(
                select(MasterLedger).where(MasterLedger.practice_id == UUID(pid))
            )
        ).scalars().all()
        ids = [pid, str(who["id"])]
        return _shape(user_rows, ids), _shape(master_rows, ids)

    master_way = await journals(w.client1, by_master)
    admin_way = await journals(w.client2, by_admin)
    assert master_way[0] and master_way[1]
    assert admin_way == master_way
    assert await _balance(w.client1) == await _balance(w.client2) == _PRICE


async def test_the_series_this_and_future_counts_what_it_cancelled(
    client: AsyncClient, w: _W,
) -> None:
    """Every occurrence of the series is the admin's to cancel (B4); one
    word to the master for the action, the count as it happened."""
    root = await _published(
        client,
        w,
        w.master,
        practice_type="series",
        recurrence={"period": "daily", "end": "after_count", "count": 4},
    )
    occurrences = (
        await fresh_execute(
            select(Practice)
            .where(
                (Practice.parent_practice_id == UUID(root))
                | (Practice.id == UUID(root))
            )
            .order_by(Practice.scheduled_at)
        )
    ).scalars().all()
    assert len(occurrences) >= 3
    middle = occurrences[1]
    later = [p for p in occurrences if p.scheduled_at >= middle.scheduled_at]

    resp = await client.post(
        f"{ADMIN_URL}/{middle.id}/cancel",
        json={"scope": "this_and_future"},
        headers=w.admin["h"],
    )
    assert resp.status_code == 200, resp.text
    statuses = {
        p.id: p.status
        for p in (
            await fresh_execute(
                select(Practice).where(Practice.id.in_([p.id for p in occurrences]))
            )
        ).scalars()
    }
    assert {statuses[p.id] for p in later} == {PracticeStatus.CANCELLED.value}
    assert statuses[occurrences[0].id] == PracticeStatus.SCHEDULED.value
    [notice] = _notices(await _outbox(str(middle.id)), CANCELLED, w.master)
    assert notice.payload["action_data"]["cancelled_count"] == len(later)

    # The repeat: refused, no second word.
    again = await client.post(
        f"{ADMIN_URL}/{middle.id}/cancel",
        json={"scope": "this_and_future"},
        headers=w.admin["h"],
    )
    _refused(again, 400)
    assert len(_notices(await _outbox(str(middle.id)), CANCELLED)) == 1


async def test_a_draft_or_a_missing_practice_is_not_cancelled(
    client: AsyncClient, w: _W,
) -> None:
    pid = await _draft(client, w.master)
    _refused(await client.post(f"{ADMIN_URL}/{pid}/cancel", headers=w.admin["h"]), 400)
    assert (await _practice(pid)).status == PracticeStatus.DRAFT.value
    _refused(
        await client.post(f"{ADMIN_URL}/{uuid4()}/cancel", headers=w.admin["h"]), 404,
    )
    assert _notices(await _outbox(pid), CANCELLED) == []


# ---------------------------------------------------------------------------
# The deletion of a draft
# ---------------------------------------------------------------------------


async def test_the_admin_deletes_the_masters_draft(
    client: AsyncClient, w: _W,
) -> None:
    pid = await _draft(client, w.master)
    resp = await client.delete(f"{ADMIN_URL}/{pid}", headers=w.admin["h"])
    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == PracticeStatus.DELETED.value
    assert (await _practice(pid)).status == PracticeStatus.DELETED.value

    [notice] = _notices(await _outbox(pid), DELETED, w.master)
    action = notice.payload["action_data"]
    # Nothing left to open: the button opens the master's practices.
    assert action["action"] == "open_master_practices"
    assert action["params"] == {}
    assert action["practice_title"] == "Evening practice"
    [audit] = await _audits(pid, "practice_deleted_by_admin")
    assert (audit.actor_id, audit.actor_type) == (w.admin["id"], "admin")

    # The repeat: refused (no longer a draft), no second word.
    _refused(await client.delete(f"{ADMIN_URL}/{pid}", headers=w.admin["h"]), 400)
    assert len(_notices(await _outbox(pid), DELETED)) == 1


async def test_a_published_practice_is_not_deleted(
    client: AsyncClient, w: _W,
) -> None:
    pid = await _published(client, w, w.master)
    _refused(await client.delete(f"{ADMIN_URL}/{pid}", headers=w.admin["h"]), 400)
    assert (await _practice(pid)).status == PracticeStatus.SCHEDULED.value
    assert _notices(await _outbox(pid), DELETED) == []
    assert await _audits(pid, "practice_deleted_by_admin") == []
    _refused(await client.delete(f"{ADMIN_URL}/{uuid4()}", headers=w.admin["h"]), 404)


# ---------------------------------------------------------------------------
# A «Личная» for the master's client (the path of BE-373)
# ---------------------------------------------------------------------------


async def _student_of(master: dict, who: dict) -> None:
    """`who` joins the master's «Мои ученики» by his link (BE-370)."""
    async with get_session_factory()() as s:
        s.add(MasterStudentJoin(master_id=master["id"], student_user_id=who["id"]))
        await s.commit()


def _personal(addressee) -> dict:
    return {
        "practice_type": "one_on_one",
        "audience_kind": "addressee",
        "max_participants": 1,
        "addressee_user_id": addressee,
    }


async def test_a_personal_session_for_the_masters_client(
    client: AsyncClient, w: _W,
) -> None:
    await _student_of(w.master, w.client1)
    pid = await _published(client, w, w.master, **_personal(w.client1["id"]))

    rows = await _outbox(pid)
    [assigned] = _notices(rows, "practice.one_on_one_assigned", w.client1)
    assert assigned.payload["action_data"]["params"] == {"practice_id": pid}
    assert len(_notices(rows, CREATED, w.master)) == 1
    # Nobody is booked for him: he sees it, and books himself.
    assert (
        await fresh_execute(select(Booking).where(Booking.practice_id == UUID(pid)))
    ).scalars().all() == []
    seen = await client.get(f"{MASTER_URL}/{pid}", headers=w.client1["h"])
    assert seen.status_code == 200, seen.text
    await _book(client, w.client1, pid)
    # Somebody else does not see it.
    hidden = await client.get(f"{MASTER_URL}/{pid}", headers=w.client2["h"])
    assert hidden.status_code == 404


@pytest.mark.parametrize(
    ("who", "code"),
    [
        ("client2", "addressee_not_student"),
        ("master", "addressee_is_master"),
        ("nobody", "addressee_not_student"),
    ],
)
async def test_the_addressee_is_refused_as_at_the_masters(
    client: AsyncClient, w: _W, who: str, code: str,
) -> None:
    addressee = uuid4() if who == "nobody" else getattr(w, who)["id"]
    resp = await client.post(
        ADMIN_URL,
        json=_body(master_id=w.master["id"], **_personal(addressee)),
        headers=w.admin["h"],
    )
    _refused(resp, 400, code)
    practices = (
        await fresh_execute(
            select(Practice).where(Practice.master_id == w.master["id"])
        )
    ).scalars().all()
    assert practices == []


# ---------------------------------------------------------------------------
# The master's «Мои ученики» for the admin
# ---------------------------------------------------------------------------


async def test_the_admin_reads_the_masters_own_list(
    client: AsyncClient, w: _W,
) -> None:
    for who in (w.client1, w.client2, w.stranger):
        await _student_of(w.master, who)
    url = f"/api/v1/admin/masters/{w.master['id']}/students"

    for query in ("", "?search=Bohd", "?limit=2&offset=0", "?limit=2&offset=2"):
        mine = await client.get(
            f"/api/v1/masters/me/students{query}", headers=w.master["h"],
        )
        theirs = await client.get(f"{url}{query}", headers=w.admin["h"])
        assert mine.status_code == theirs.status_code == 200, theirs.text
        assert theirs.json() == mine.json()
    everyone = (await client.get(url, headers=w.admin["h"])).json()
    assert everyone["total"] == 3
    first = (await client.get(f"{url}?limit=2&offset=0", headers=w.admin["h"])).json()
    second = (await client.get(f"{url}?limit=2&offset=2", headers=w.admin["h"])).json()
    paged = [i["id"] for i in first["items"] + second["items"]]
    assert sorted(paged) == sorted(i["id"] for i in everyone["items"])
    assert len(set(paged)) == 3

    nobody = await client.get(
        f"/api/v1/admin/masters/{w.other_master['id']}/students", headers=w.admin["h"],
    )
    assert nobody.status_code == 200
    assert (nobody.json()["items"], nobody.json()["total"]) == ([], 0)
    _refused(await client.get(f"{url}?search=", headers=w.admin["h"]), 422)


@pytest.mark.parametrize("who", ["unverified", "client1", "nobody"])
async def test_the_list_of_one_who_is_no_verified_master(
    client: AsyncClient, w: _W, who: str,
) -> None:
    target = uuid4() if who == "nobody" else getattr(w, who)["id"]
    resp = await client.get(
        f"/api/v1/admin/masters/{target}/students", headers=w.admin["h"],
    )
    _refused(resp, 404, "master_not_found")
