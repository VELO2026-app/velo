# =============================================================================
# VELO -- BE-404: the admin reads a practice's whole record without writing;
# the master's groups for him; the addressee's name to whoever runs a
# «Личная»; the drafts of every master in the console's list; the price
# refusal's own code
# =============================================================================
# telegram_id band: 82360-82399 (the plan's band for BE-404).
#
# The gate's grid, a test per cell:
#   - the record (GET /admin/practices/{id}/record): every status but
#     deleted, every audience, the admin outside it, a draft, the admin's
#     own practice (with its public link -- he is its owner); deleted and
#     unknown -> 404; a read with no lock, no row written; admins only;
#   - the addressee's name in every answer to whoever runs the practice:
#     the admin's create and acts, the master's create and his own edit;
#     null for a «Личная» with nobody chosen and for any other format;
#   - the master's groups for the admin: the master's very list; anybody
#     who is not a verified master -> 404 master_not_found;
#   - scope=draft: the drafts of every master, the admin's own too, newest
#     created first, status "draft"; the other scopes list none;
#   - the price refusal with an active booking: 400 active_bookings on the
#     master's and on the admin's route; the same price -> no refusal.
# Every assertion reads the route's answer or the rows in a fresh session.
# =============================================================================

import asyncio
from collections.abc import AsyncGenerator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.zoom.service as zoom_service
from app.core.audit import AuditLog
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.masters.groups_models import MasterGroup, MasterStudentJoin
from app.modules.masters.models import MasterProfile
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.schools.models import School, SchoolMember, SchoolMemberKind
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, fresh_execute, full_cleanup_range, login_user

_TID_MIN = 82360
_TID_MAX = 82399

ADMIN_URL = "/api/v1/admin/practices"
MASTER_URL = "/api/v1/practices"

_SLOT = datetime(2031, 7, 8, 10, 0, tzinfo=UTC)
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
    last: str | None = None,
    role: UserRole = UserRole.USER,
    profile: str | None = None,
) -> dict:
    """A signed-in person; a master profile of `profile` status unless None."""
    auth = await login_user(client, telegram_id=_TID_MIN + n, first_name=name)
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        user = await s.get(User, uid)
        user.role = role.value
        user.last_name = last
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
    pending: dict
    suspended: dict
    client1: dict
    client2: dict


@pytest.fixture
async def w(client: AsyncClient) -> _W:
    v = "verified"
    return _W(
        admin=await _person(client, 0, "Olena", role=UserRole.ADMIN),
        # An admin who is a verified master too.
        admin_master=await _person(
            client, 1, "Andriy", role=UserRole.ADMIN, profile=v,
        ),
        master=await _person(client, 2, "Tymur", role=UserRole.MASTER, profile=v),
        other_master=await _person(
            client, 3, "Olga", role=UserRole.MASTER, profile=v,
        ),
        pending=await _person(
            client, 4, "Ulyana", role=UserRole.MASTER, profile="pending",
        ),
        suspended=await _person(
            client, 5, "Vasyl", role=UserRole.MASTER, profile="suspended",
        ),
        client1=await _person(client, 6, "Kateryna", last="Bondar"),
        client2=await _person(client, 7, "Bohdan"),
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


def _personal(addressee) -> dict:
    return {
        "practice_type": "one_on_one",
        "audience_kind": "addressee",
        "max_participants": 1,
        "addressee_user_id": addressee,
    }


async def _published(client: AsyncClient, w: _W, master: dict, **over) -> dict:
    """A published practice of `master`, created by the admin (BE-373);
    the route's answer."""
    resp = await client.post(
        ADMIN_URL, json=_body(master_id=master["id"], **over), headers=w.admin["h"],
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


async def _draft(client: AsyncClient, master: dict, **over) -> dict:
    """A draft of `master`, created by himself; the route's answer."""
    resp = await client.post(MASTER_URL, json=_body(**over), headers=master["h"])
    assert resp.status_code == 201, resp.text
    assert resp.json()["status"] == PracticeStatus.DRAFT.value
    return resp.json()


async def _as_role(client: AsyncClient, who: dict, role: str) -> None:
    """The person switches his own mode (POST /users/me/role)."""
    resp = await client.post(
        "/api/v1/users/me/role", json={"role": role}, headers=who["h"],
    )
    assert resp.status_code == 200, resp.text


async def _student_of(master: dict, who: dict) -> None:
    """`who` joins the master's «Мои ученики» by his link (BE-370)."""
    async with get_session_factory()() as s:
        s.add(MasterStudentJoin(master_id=master["id"], student_user_id=who["id"]))
        await s.commit()


async def _school_of(curator: dict, master: dict) -> UUID:
    """A school curated by `curator`, `master` its member."""
    async with get_session_factory()() as s:
        school = School(curator_user_id=curator["id"], name="School A")
        s.add(school)
        await s.flush()
        s.add(
            SchoolMember(
                school_id=school.id,
                user_id=master["id"],
                kind=SchoolMemberKind.MASTER.value,
            )
        )
        await s.commit()
        return school.id


async def _group_of(master: dict, name: str) -> UUID:
    async with get_session_factory()() as s:
        group = MasterGroup(master_id=master["id"], name=name)
        s.add(group)
        await s.commit()
        return group.id


async def _set_status(practice_id: str, status: str) -> None:
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice)
            .where(Practice.id == UUID(practice_id))
            .values(status=status)
        )
        await s.commit()


async def _booking(practice_id: str, user: dict, status: BookingStatus) -> None:
    """A booking row in `status` -- the price rule counts rows, not money."""
    async with get_session_factory()() as s:
        s.add(
            Booking(
                practice_id=UUID(practice_id),
                user_id=user["id"],
                status=status.value,
            )
        )
        await s.commit()


async def _row_state(practice_id: str) -> tuple:
    """What a write would change: the row's updated_at, and the audit and
    outbox rows of the whole database."""
    updated_at = (
        await fresh_execute(
            select(Practice.updated_at).where(Practice.id == UUID(practice_id))
        )
    ).scalar_one()
    audits = (await fresh_execute(select(func.count(AuditLog.id)))).scalar_one()
    outbox = (await fresh_execute(select(func.count(OutboxEvent.id)))).scalar_one()
    return updated_at, audits, outbox


def _record_url(practice_id) -> str:
    return f"{ADMIN_URL}/{practice_id}/record"


def _refused(resp, status: int, code: str | None = None) -> None:
    assert resp.status_code == status, resp.text
    if code is not None:
        assert resp.json()["error"] == code


# ---------------------------------------------------------------------------
# The record (T1-T6)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "status",
    [
        PracticeStatus.SCHEDULED.value,
        PracticeStatus.LIVE.value,
        PracticeStatus.COMPLETED.value,
        PracticeStatus.CANCELLED.value,
    ],
)
async def test_t1_the_record_of_a_practice_the_admin_is_no_audience_of(
    client: AsyncClient, w: _W, status: str,
) -> None:
    """A practice for the master's students: the user's path answers the
    admin as anyone (404, owner ruling 57) -- the record answers it, in
    its real status, and writes nothing. ПОВТОР: two reads, one answer."""
    practice = await _published(client, w, w.master, audience_kind="students")
    pid = practice["id"]
    await _set_status(pid, status)
    seen = await client.get(f"{MASTER_URL}/{pid}", headers=w.admin["h"])
    assert seen.status_code == 404
    before = await _row_state(pid)

    first = await client.get(_record_url(pid), headers=w.admin["h"])
    second = await client.get(_record_url(pid), headers=w.admin["h"])

    assert first.status_code == second.status_code == 200, first.text
    data = first.json()
    assert data == second.json()
    assert (data["id"], data["status"]) == (pid, status)
    assert (data["master_id"], data["master_name"]) == (str(w.master["id"]), "Tymur")
    assert data["audience_kind"] == "students"
    # Not the owner: no public link; not per viewer: no booking flags.
    assert data["zoom_public_link"] is None
    assert (data["is_booked"], data["is_paid"], data["deduplicated"]) == (
        False, False, False,
    )
    # ПУСТОТА: no addressee, no groups, no school.
    assert data["addressee_name"] is None
    assert data["audience_group_names"] == []
    assert data["school_name"] is None
    assert await _row_state(pid) == before


async def test_t1_booking_flags_are_not_the_admins(
    client: AsyncClient, w: _W,
) -> None:
    """The record is the practice's, not a viewer's: an admin booked on it
    still reads is_booked and is_paid false."""
    pid = (await _published(client, w, w.master))["id"]
    await _booking(pid, w.admin, BookingStatus.CONFIRMED)

    data = (await client.get(_record_url(pid), headers=w.admin["h"])).json()

    assert (data["is_booked"], data["is_paid"]) == (False, False)


@pytest.mark.parametrize("audience", ["groups", "schools", "personal"])
async def test_t2_every_closed_audience_with_its_names(
    client: AsyncClient, w: _W, audience: str,
) -> None:
    if audience == "groups":
        g1 = await _group_of(w.master, "Morning")
        g2 = await _group_of(w.master, "Evening")
        over: dict = {"audience_kind": "groups", "group_ids": [g1, g2]}
    elif audience == "schools":
        school_id = await _school_of(w.other_master, w.master)
        over = {"audience_kind": "schools", "school_id": school_id}
    else:
        await _student_of(w.master, w.client1)
        over = _personal(w.client1["id"])
    pid = (await _published(client, w, w.master, **over))["id"]
    assert (
        await client.get(f"{MASTER_URL}/{pid}", headers=w.admin["h"])
    ).status_code == 404

    resp = await client.get(_record_url(pid), headers=w.admin["h"])

    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["status"] == PracticeStatus.SCHEDULED.value
    if audience == "groups":
        assert data["audience_group_names"] == ["Evening", "Morning"]
        assert data["addressee_name"] is None
    elif audience == "schools":
        assert data["school_name"] == "School A"
        assert data["school_id"] == str(school_id)
    else:
        assert data["practice_type"] == "one_on_one"
        assert data["addressee_user_id"] == str(w.client1["id"])
        assert data["addressee_name"] == "Kateryna Bondar"
        # A «Личная» has no public link for anybody (BE-368).
        assert data["zoom_public_link"] is None


async def test_t3_a_draft_and_the_admins_own_practice(
    client: AsyncClient, w: _W,
) -> None:
    """A master's draft -- 404 on the user's path -- and the admin's own
    draft: both read, the own one with its public link (he is its owner),
    the other without."""
    theirs = (await _draft(client, w.master))["id"]
    await _as_role(client, w.admin_master, "master")
    own = (await _draft(client, w.admin_master, title="Mine"))["id"]
    await _as_role(client, w.admin_master, "admin")
    assert (
        await client.get(f"{MASTER_URL}/{theirs}", headers=w.admin["h"])
    ).status_code == 404

    for pid, who, owner in (
        (theirs, w.admin, False),
        (theirs, w.admin_master, False),
        (own, w.admin_master, True),
    ):
        resp = await client.get(_record_url(pid), headers=who["h"])
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["status"] == PracticeStatus.DRAFT.value
        assert (data["zoom_public_link"] is not None) is owner, data


async def test_t4_deleted_and_unknown_are_not_found(
    client: AsyncClient, w: _W,
) -> None:
    """НЕХВАТКА: a deleted draft and an id nobody has -- the one 404 of the
    detail; a malformed id -- 422."""
    pid = (await _draft(client, w.master))["id"]
    gone = await client.delete(f"{MASTER_URL}/{pid}", headers=w.master["h"])
    assert gone.status_code == 200, gone.text
    assert gone.json()["status"] == PracticeStatus.DELETED.value

    for target in (pid, str(uuid4())):
        resp = await client.get(_record_url(target), headers=w.admin["h"])
        _refused(resp, 404)
        assert resp.json()["message"] == "Practice not found"
    _refused(await client.get(_record_url("not-an-id"), headers=w.admin["h"]), 422)


async def test_t5_the_read_waits_for_no_lock(
    client: AsyncClient, w: _W,
) -> None:
    """A neighbour transaction holds the practice's row FOR UPDATE (an
    edit, a booking in flight): the record is answered meanwhile."""
    pid = (await _published(client, w, w.master))["id"]
    async with get_session_factory()() as holder:
        await holder.execute(
            select(Practice.id)
            .where(Practice.id == UUID(pid))
            .with_for_update()
        )
        try:
            resp = await asyncio.wait_for(
                client.get(_record_url(pid), headers=w.admin["h"]), timeout=5,
            )
        finally:
            await holder.rollback()

    assert resp.status_code == 200, resp.text
    assert resp.json()["id"] == pid


@pytest.mark.parametrize("who", ["master", "client1", "admin_in_master_mode", "nobody"])
async def test_t6_only_an_admin_reads_it(
    client: AsyncClient, w: _W, who: str,
) -> None:
    pid = (await _published(client, w, w.master))["id"]
    if who == "nobody":
        _refused(await client.get(_record_url(pid)), 401)
        return
    if who == "admin_in_master_mode":
        await _as_role(client, w.admin_master, "master")
        headers = w.admin_master["h"]
    else:
        headers = getattr(w, who)["h"]

    _refused(await client.get(_record_url(pid), headers=headers), 403)


# ---------------------------------------------------------------------------
# The addressee's name to whoever runs the practice (T7)
# ---------------------------------------------------------------------------


async def test_t7_every_answer_to_whoever_runs_a_personal_one_names_him(
    client: AsyncClient, w: _W,
) -> None:
    """The admin's create, edit and cancel; the master's create of a draft,
    his own edit, and the admin's deletion of that draft. ПОВТОР: the same
    edit twice, the same name."""
    await _student_of(w.master, w.client1)
    name = "Kateryna Bondar"

    created = await _published(client, w, w.master, **_personal(w.client1["id"]))
    assert created["addressee_name"] == name
    pid = created["id"]
    for _ in range(2):
        edited = await client.patch(
            f"{ADMIN_URL}/{pid}", json={"title": "Just us"}, headers=w.admin["h"],
        )
        assert edited.status_code == 200, edited.text
        assert edited.json()["addressee_name"] == name
    cancelled = await client.post(f"{ADMIN_URL}/{pid}/cancel", headers=w.admin["h"])
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == PracticeStatus.CANCELLED.value
    assert cancelled.json()["addressee_name"] == name

    draft = await _draft(
        client, w.master, title="Our draft", **_personal(w.client1["id"]),
    )
    assert draft["addressee_name"] == name
    own_edit = await client.patch(
        f"{MASTER_URL}/{draft['id']}", json={"title": "Our draft 2"},
        headers=w.master["h"],
    )
    assert own_edit.status_code == 200, own_edit.text
    assert own_edit.json()["addressee_name"] == name
    deleted = await client.delete(f"{ADMIN_URL}/{draft['id']}", headers=w.admin["h"])
    assert deleted.status_code == 200, deleted.text
    assert deleted.json()["addressee_name"] == name


async def test_t7_no_name_where_nobody_is_chosen(
    client: AsyncClient, w: _W,
) -> None:
    """ПУСТОТА: a «Личная» whose addressee is not chosen yet (the one-time
    link's), and a practice of another format -- null everywhere."""
    personal = await _published(client, w, w.master, **_personal(None))
    public = await _published(client, w, w.master, title="Open one")

    for practice in (personal, public):
        assert practice["addressee_name"] is None
        edited = await client.patch(
            f"{ADMIN_URL}/{practice['id']}", json={"description": "y"},
            headers=w.admin["h"],
        )
        assert edited.status_code == 200, edited.text
        assert edited.json()["addressee_name"] is None
        record = await client.get(_record_url(practice["id"]), headers=w.admin["h"])
        assert record.json()["addressee_name"] is None


# ---------------------------------------------------------------------------
# The master's groups for the admin (T8)
# ---------------------------------------------------------------------------


async def test_t8_the_admin_reads_the_masters_own_groups(
    client: AsyncClient, w: _W,
) -> None:
    """The master's very list: «Ученики», his groups -- one of them named
    «Ученики» too, a name is his groups' alone (BE-404 gate, P2) --
    «Удалённые» last. ПОВТОР: two reads, one answer."""
    await _group_of(w.master, "Morning")
    await _group_of(w.master, "Ученики")
    await _student_of(w.master, w.client1)
    await _student_of(w.master, w.client2)
    blocked = await client.post(
        f"/api/v1/masters/me/students/{w.client2['id']}/block", headers=w.master["h"],
    )
    assert blocked.status_code == 200, blocked.text
    url = f"/api/v1/admin/masters/{w.master['id']}/groups"

    mine = await client.get("/api/v1/masters/me/groups", headers=w.master["h"])
    first = await client.get(url, headers=w.admin["h"])
    second = await client.get(url, headers=w.admin["h"])

    assert mine.status_code == first.status_code == second.status_code == 200
    assert first.json() == second.json() == mine.json()
    items = first.json()["items"]
    assert [(i["kind"], i["name"]) for i in items] == [
        ("students", "Ученики"),
        ("custom", "Morning"),
        ("custom", "Ученики"),
        ("deleted", "Удалённые"),
    ]


async def test_t8_a_master_with_no_groups_of_his_own(
    client: AsyncClient, w: _W,
) -> None:
    """ПУСТОТА: no group of his, nobody removed -- «Ученики» alone, and
    the admin who is a verified master reads his own."""
    for master in (w.other_master, w.admin_master):
        resp = await client.get(
            f"/api/v1/admin/masters/{master['id']}/groups", headers=w.admin["h"],
        )
        assert resp.status_code == 200, resp.text
        assert [(i["kind"], i["members_count"]) for i in resp.json()["items"]] == [
            ("students", 0),
        ]
    own = await client.get(
        f"/api/v1/admin/masters/{w.admin_master['id']}/groups",
        headers=w.admin_master["h"],
    )
    assert own.status_code == 200, own.text


@pytest.mark.parametrize("who", ["pending", "suspended", "client1", "nobody"])
async def test_t8_the_groups_of_one_who_is_no_verified_master(
    client: AsyncClient, w: _W, who: str,
) -> None:
    """НЕХВАТКА: a master not verified (pending, suspended), a person with
    no master profile, an id nobody has -- one 404."""
    target = uuid4() if who == "nobody" else getattr(w, who)["id"]
    resp = await client.get(
        f"/api/v1/admin/masters/{target}/groups", headers=w.admin["h"],
    )
    _refused(resp, 404, "master_not_found")


async def test_t8_only_an_admin_reads_the_groups(
    client: AsyncClient, w: _W,
) -> None:
    url = f"/api/v1/admin/masters/{w.master['id']}/groups"
    _refused(await client.get(url, headers=w.master["h"]), 403)
    _refused(await client.get(url), 401)


# ---------------------------------------------------------------------------
# The drafts in the console's list (T9, T10)
# ---------------------------------------------------------------------------


async def _every(client: AsyncClient, w: _W, scope: str, limit: int = 100) -> list:
    """Every item of `scope`, page by page (the list is platform-wide)."""
    items: list = []
    offset = 0
    while True:
        page = await client.get(
            ADMIN_URL,
            params={"scope": scope, "limit": limit, "offset": offset},
            headers=w.admin["h"],
        )
        assert page.status_code == 200, page.text
        items += page.json()["items"]
        offset += limit
        if offset >= page.json()["total"]:
            return items


async def test_t9_the_drafts_of_every_master_newest_created_first(
    client: AsyncClient, w: _W,
) -> None:
    """Drafts of two masters and the admin's own, created in an order the
    opposite of their time; a published, a cancelled and a deleted
    practice besides. scope=draft lists the three drafts alone, as drafts,
    by creation; all / upcoming / past list none of them."""
    early = (await _draft(
        client, w.master, title="First made",
        scheduled_at=(_SLOT + timedelta(days=9)).isoformat(),
    ))["id"]
    middle = (await _draft(
        client, w.other_master, title="Second made",
        scheduled_at=(_SLOT + timedelta(days=5)).isoformat(),
    ))["id"]
    await _as_role(client, w.admin_master, "master")
    late = (await _draft(
        client, w.admin_master, title="Third made",
        scheduled_at=(_SLOT + timedelta(days=1)).isoformat(),
    ))["id"]
    await _as_role(client, w.admin_master, "admin")
    published = (await _published(client, w, w.master, title="Out"))["id"]
    cancelled = (await _published(client, w, w.master, title="Off"))["id"]
    await _set_status(cancelled, PracticeStatus.CANCELLED.value)
    deleted = (await _draft(client, w.master, title="Gone"))["id"]
    assert (
        await client.delete(f"{MASTER_URL}/{deleted}", headers=w.master["h"])
    ).status_code == 200

    drafts = await _every(client, w, "draft")

    assert {i["status"] for i in drafts} == {"draft"}
    ids = [i["id"] for i in drafts]
    assert not {published, cancelled, deleted} & set(ids)
    assert [i for i in ids if i in {early, middle, late}] == [late, middle, early]
    mine = {i["id"]: i for i in drafts}
    assert mine[early]["master_name"] == "Tymur"
    assert mine[late]["master_name"] == "Andriy"
    assert mine[middle]["booked"] == 0

    for scope in ("all", "upcoming", "past"):
        listed = {i["id"] for i in await _every(client, w, scope)}
        assert not {early, middle, late} & listed, scope
    everything = {i["id"] for i in await _every(client, w, "all")}
    assert {published, cancelled} <= everything


async def test_t10_the_drafts_page_by_page(
    client: AsyncClient, w: _W,
) -> None:
    """ПОВТОР: pages do not overlap and add up to the one long read, two
    drafts written in one transaction (one created_at) included in a
    stable order. НЕХВАТКА: past the end -- no item, the same total."""
    seed = await _draft(client, w.master, title="Seed")
    async with get_session_factory()() as s:
        row = await s.get(Practice, UUID(seed["id"]))
        for title in ("Twin A", "Twin B"):
            s.add(
                Practice(
                    master_id=row.master_id,
                    practice_type=row.practice_type,
                    title=title,
                    scheduled_at=row.scheduled_at,
                    duration_minutes=row.duration_minutes,
                    timezone=row.timezone,
                    max_participants=row.max_participants,
                    is_free=True,
                    price_cents=0,
                    audience_kind=row.audience_kind,
                    status=PracticeStatus.DRAFT.value,
                )
            )
        await s.commit()
    await _draft(client, w.other_master, title="Later one")

    whole = [i["id"] for i in await _every(client, w, "draft")]
    paged = [i["id"] for i in await _every(client, w, "draft", limit=2)]
    assert paged == whole
    assert len(set(whole)) == len(whole)
    twins = (
        await fresh_execute(
            select(Practice.id, Practice.created_at)
            .where(Practice.title.in_(("Twin A", "Twin B")))
        )
    ).all()
    assert twins[0].created_at == twins[1].created_at
    expected = [str(i) for i in sorted((t.id for t in twins), reverse=True)]
    assert [i for i in whole if UUID(i) in {t.id for t in twins}] == expected

    total = (
        await client.get(
            ADMIN_URL, params={"scope": "draft", "limit": 1}, headers=w.admin["h"],
        )
    ).json()["total"]
    past_end = await client.get(
        ADMIN_URL,
        params={"scope": "draft", "limit": 5, "offset": total},
        headers=w.admin["h"],
    )
    assert past_end.status_code == 200
    assert (past_end.json()["items"], past_end.json()["total"]) == ([], total)
    _refused(
        await client.get(ADMIN_URL, params={"scope": "drafts"}, headers=w.admin["h"]),
        422,
    )


# ---------------------------------------------------------------------------
# The price refusal's own code (T11, T12)
# ---------------------------------------------------------------------------


async def _paid(client: AsyncClient, w: _W) -> str:
    return (
        await _published(client, w, w.master, is_free=False, price_cents=_PRICE)
    )["id"]


async def _set_price(client: AsyncClient, w: _W, path: str, pid: str, cents: int):
    if path == "master":
        return await client.patch(
            f"{MASTER_URL}/{pid}", json={"price_cents": cents}, headers=w.master["h"],
        )
    return await client.patch(
        f"{ADMIN_URL}/{pid}/price",
        json={"is_free": False, "price_cents": cents},
        headers=w.admin["h"],
    )


@pytest.mark.parametrize("path", ["master", "admin"])
@pytest.mark.parametrize("status", [BookingStatus.PENDING, BookingStatus.CONFIRMED])
async def test_t11_a_new_price_with_an_active_booking(
    client: AsyncClient, w: _W, path: str, status: BookingStatus,
) -> None:
    pid = await _paid(client, w)
    await _booking(pid, w.client1, status)

    resp = await _set_price(client, w, path, pid, _PRICE + 1000)

    _refused(resp, 400, "active_bookings")
    assert resp.json()["message"] == "Cannot change price with active bookings"
    assert (await fresh_execute(
        select(Practice.price_cents).where(Practice.id == UUID(pid))
    )).scalar_one() == _PRICE


@pytest.mark.parametrize("path", ["master", "admin"])
async def test_t11_a_cancelled_booking_holds_no_price(
    client: AsyncClient, w: _W, path: str,
) -> None:
    pid = await _paid(client, w)
    await _booking(pid, w.client1, BookingStatus.CANCELLED)

    resp = await _set_price(client, w, path, pid, _PRICE + 1000)

    assert resp.status_code == 200, resp.text
    assert resp.json()["price_cents"] == _PRICE + 1000


@pytest.mark.parametrize("path", ["master", "admin"])
async def test_t12_the_same_price_with_an_active_booking(
    client: AsyncClient, w: _W, path: str,
) -> None:
    """ПОВТОР: the stored price sent again changes nothing -- no refusal."""
    pid = await _paid(client, w)
    await _booking(pid, w.client1, BookingStatus.CONFIRMED)

    resp = await _set_price(client, w, path, pid, _PRICE)

    assert resp.status_code == 200, resp.text
    assert resp.json()["price_cents"] == _PRICE
