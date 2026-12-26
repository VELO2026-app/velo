# =============================================================================
# VELO -- BE-373: an admin creates a practice for any master; a curator for
# a master of the school
# =============================================================================
# telegram_id band: 80860-80899 (the plan's band for BE-373).
#
# What a master may create, an admin may create for any verified master,
# and a curator for a master of the school (owner, 15.12, ruling 51). The
# grid of the BE-373 gate, a test per cell (the report maps them):
#   - the admin's column: who (the admin; an admin who is the master; not
#     an admin) x for whom (a verified master, in his student mode too; not
#     verified, no profile, nobody) x what (each practice type, a series
#     root, free and paid, a service kind, the master's methods, each
#     audience, in a school -- a member, the school's curator -- and out of
#     one; an occurrence of a series) x a repeat;
#   - the curator's cells beyond BE-102's grid (test_practice_create_on_
#     behalf.py): each type, `schools`, a series root opened, a paid one,
#     and the owner's refusals;
#   - what it writes: born published, the audit row of the admin, ONE
#     message to the master -- none on a duplicate -- revoked by a
#     cancellation;
#   - the races: a verification taken away, a removal from the school, a
#     transfer of it -- each either waits for the create or commits first
#     and the create refuses (tests/school_race_harness.py);
#   - the master's link into his students, for the admin (BE-370's
#     function): the master's own url, made if he has none.
# Every assertion reads the rows in a fresh session or the route's answer.
# =============================================================================

from collections.abc import AsyncGenerator
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditLog
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.core.events.reminders import CANCELLATION_REVOKES
from app.modules.admin.masters.service import revoke_master
from app.modules.admin.practices.schemas import AdminCreatePracticeRequest
from app.modules.masters.groups_models import MasterGroup, MasterStudentInvite
from app.modules.masters.models import MasterProfile
from app.modules.practices import service as practice_service
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.practices.service_kind_models import PracticeServiceKind
from app.modules.schools import service as school_service
from app.modules.schools.models import School, SchoolMember, SchoolMemberKind
from app.modules.stream.models import PracticeMeeting
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, fresh_execute, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 80860, 80899

ADMIN_URL = "/api/v1/admin/practices"
MASTER_URL = "/api/v1/practices"
OWN_INVITE_URL = "/api/v1/masters/me/students/invite"
_BOT_URL = "https://t.me/be373_bot"

ADMIN_EVENT = "practice_created_by_admin"
ADMIN_TYPE = "practice.created_by_admin"
CURATOR_TYPE = "school.practice_created_for_master"

# Next year's, whenever the suite runs: a practice still to come (BE-447).
_SLOT = datetime(datetime.now(UTC).year + 1, 5, 6, 10, 0, tzinfo=UTC)
_KIND = "be373_consultation"


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.execute(
            delete(PracticeServiceKind).where(
                PracticeServiceKind.value.like("be373_%")
            )
        )
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


async def _person(
    client: AsyncClient,
    n: int,
    name: str,
    *,
    role: UserRole = UserRole.USER,
    profile: str | None = None,
    methods: list[str] | None = None,
) -> dict:
    """A signed-in person; a master profile of `profile` status unless None."""
    auth = await login_user(client, telegram_id=BAND_MIN + n, first_name=name)
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        (await s.get(User, uid)).role = role.value
        if profile is not None:
            data: dict = {"display_name": f"{name} Profile", "bio": "m"}
            if methods is not None:
                data["methods"] = methods
            s.add(
                MasterProfile(
                    user_id=uid,
                    data={"account": {"status": profile}, "profile": data},
                )
            )
        await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


@dataclass
class _W:
    admin: dict
    admin2: dict
    admin_master: dict
    target: dict
    student_mode: dict
    unverified: dict
    no_profile: dict
    curator: dict
    school_master: dict
    other: dict
    dark_curator: dict
    school: UUID
    dark_school: UUID
    other_group: UUID
    own_group: UUID


@pytest.fixture
async def w(client: AsyncClient) -> _W:
    """Admins, masters, a school with its curator and a master member, a
    school whose curator lost his verification (not active), and a group
    of the target and one of another master.

    The target has a confirmed method ("yoga"), so a test can tell whose
    methods the create read."""
    v = "verified"
    world = {
        "admin": await _person(client, 0, "Olena", role=UserRole.ADMIN),
        "admin2": await _person(client, 1, "Oksana", role=UserRole.ADMIN),
        "admin_master": await _person(
            client, 2, "Andriy", role=UserRole.ADMIN, profile=v,
        ),
        "target": await _person(
            client, 3, "Tymur", role=UserRole.MASTER, profile=v, methods=["yoga"],
        ),
        "student_mode": await _person(client, 4, "Stepan", profile=v),
        "unverified": await _person(
            client, 5, "Ulyana", role=UserRole.MASTER, profile="pending",
        ),
        "no_profile": await _person(client, 6, "Nina"),
        "curator": await _person(client, 7, "Kira", role=UserRole.MASTER, profile=v),
        "school_master": await _person(
            client, 8, "Mark", role=UserRole.MASTER, profile=v,
        ),
        "other": await _person(client, 9, "Olga", role=UserRole.MASTER, profile=v),
        "dark_curator": await _person(
            client, 10, "Dana", role=UserRole.MASTER, profile="suspended",
        ),
    }
    async with get_session_factory()() as s:
        school = School(curator_user_id=world["curator"]["id"], name="School A")
        dark = School(curator_user_id=world["dark_curator"]["id"], name="School B")
        own_group = MasterGroup(master_id=world["target"]["id"], name="Mine")
        other_group = MasterGroup(master_id=world["other"]["id"], name="Theirs")
        s.add_all([school, dark, own_group, other_group])
        await s.flush()
        for who, at in (
            ("target", school.id),
            ("school_master", school.id),
            ("target", dark.id),
        ):
            s.add(
                SchoolMember(
                    school_id=at,
                    user_id=world[who]["id"],
                    kind=SchoolMemberKind.MASTER.value,
                )
            )
        await s.commit()
        return _W(
            **world,
            school=school.id,
            dark_school=dark.id,
            own_group=own_group.id,
            other_group=other_group.id,
        )


def _body(**over) -> dict:
    base: dict = {
        "practice_type": "live",
        "direction": "yoga",
        "difficulty": "beginner",
        "title": "Morning practice",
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
    return {k: (str(v) if isinstance(v, UUID) else v) for k, v in base.items()}


async def _admin_post(client: AsyncClient, who: dict, master: dict | UUID, **over):
    master_id = master["id"] if isinstance(master, dict) else master
    return await client.post(
        ADMIN_URL, json=_body(master_id=master_id, **over), headers=who["h"],
    )


async def _practices_of(master: dict) -> list[Practice]:
    return list(
        (
            await fresh_execute(
                select(Practice)
                .where(Practice.master_id == master["id"])
                .order_by(Practice.scheduled_at)
            )
        ).scalars()
    )


async def _audits(practice_id: str, event: str = ADMIN_EVENT) -> list[AuditLog]:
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


async def _notices(master: dict, type_: str = ADMIN_TYPE) -> list[OutboxEvent]:
    return list(
        (
            await fresh_execute(
                select(OutboxEvent)
                .where(
                    OutboxEvent.event_type != "reminder_cancel",
                    OutboxEvent.payload["type"].astext == type_,
                    OutboxEvent.payload["target_value"].astext == str(master["id"]),
                )
                .order_by(OutboxEvent.id)
            )
        ).scalars()
    )


def _ok(resp) -> dict:
    assert resp.status_code == 201, resp.text
    return resp.json()


def _refused(resp, status: int, code: str) -> None:
    assert resp.status_code == status, resp.text
    assert resp.json()["error"] == code


# ---------------------------------------------------------------------------
# The admin: the one success, and what it writes
# ---------------------------------------------------------------------------


async def test_the_admin_creates_a_published_practice_of_the_master(
    client: AsyncClient, w: _W,
) -> None:
    data = _ok(await _admin_post(client, w.admin, w.target))
    assert (data["master_id"], data["master_name"], data["status"]) == (
        str(w.target["id"]), "Tymur Profile", PracticeStatus.SCHEDULED.value,
    )
    assert data["deduplicated"] is False
    # Not the owner: no public link in the admin's answer.
    assert data.get("public_link") is None

    [practice] = await _practices_of(w.target)
    assert (str(practice.id), practice.status, practice.school_id) == (
        data["id"], PracticeStatus.SCHEDULED.value, None,
    )
    # The publication's effects ran: the meeting is wanted, once.
    async with get_session_factory()() as session:
        meetings = list(
            await session.scalars(
                select(PracticeMeeting.status).where(
                    PracticeMeeting.practice_id == practice.id
                )
            )
        )
    assert meetings == ["pending_creation"]

    [audit] = await _audits(data["id"])
    assert (audit.actor_id, audit.actor_type, audit.target_type) == (
        w.admin["id"], "admin", "practice",
    )
    assert audit.data == {"school_id": None, "master_id": str(w.target["id"])}

    [notice] = await _notices(w.target)
    action = notice.payload["action_data"]
    assert action["action"] == "open_practice"
    assert action["params"] == {"practice_id": data["id"]}
    assert action["practice_title"] == "Morning practice"
    assert action["scheduled_at"]
    # No school, no curator: the admin's words name neither.
    assert "school_name" not in action and "actor_name" not in action
    assert await _notices(w.target, CURATOR_TYPE) == []


async def test_a_repeat_returns_the_practice_and_tells_nobody(
    client: AsyncClient, w: _W,
) -> None:
    first = _ok(await _admin_post(client, w.admin, w.target))
    again = _ok(await _admin_post(client, w.admin2, w.target))
    assert (again["id"], again["deduplicated"]) == (first["id"], True)
    assert len(await _practices_of(w.target)) == 1
    assert len(await _audits(first["id"])) == 1
    assert len(await _notices(w.target)) == 1


async def test_a_cancellation_revokes_the_undelivered_message(
    client: AsyncClient, w: _W,
) -> None:
    data = _ok(await _admin_post(client, w.admin, w.target))
    [notice] = await _notices(w.target)
    cancelled = await client.post(
        f"{MASTER_URL}/{data['id']}/cancel", json={}, headers=w.target["h"],
    )
    assert cancelled.status_code in (200, 204), cancelled.text
    revokes = (
        await fresh_execute(
            select(OutboxEvent).where(
                OutboxEvent.event_type == "reminder_cancel",
                OutboxEvent.id > notice.id,
            )
        )
    ).scalars()
    assert [
        r.payload["types"] for r in revokes if ADMIN_TYPE in r.payload["types"]
    ] == [CANCELLATION_REVOKES]


# ---------------------------------------------------------------------------
# The admin: for whom
# ---------------------------------------------------------------------------


async def test_a_verified_master_in_his_student_mode_is_a_master(
    client: AsyncClient, w: _W,
) -> None:
    """By the profile, not by users.role -- the mode he browses in."""
    data = _ok(await _admin_post(client, w.admin, w.student_mode))
    assert data["master_id"] == str(w.student_mode["id"])


@pytest.mark.parametrize("who", ["unverified", "no_profile", "admin2", "nobody"])
async def test_who_is_no_verified_master_is_refused(
    client: AsyncClient, w: _W, who: str,
) -> None:
    target = {"id": uuid4()} if who == "nobody" else getattr(w, who)
    _refused(
        await _admin_post(client, w.admin, target), 400, "master_not_verified",
    )
    assert await _practices_of(target) == []


async def test_an_admin_who_is_a_master_goes_by_the_masters_path(
    client: AsyncClient, w: _W,
) -> None:
    _refused(
        await _admin_post(client, w.admin_master, w.admin_master),
        400,
        "admin_own_practice",
    )
    assert await _practices_of(w.admin_master) == []


async def test_the_master_id_is_required(client: AsyncClient, w: _W) -> None:
    resp = await client.post(ADMIN_URL, json=_body(), headers=w.admin["h"])
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# The admin: what
# ---------------------------------------------------------------------------


# BE-368: a «Личная» (one_on_one) is for one person -- its audience is
# 'addressee' and its one seat; the body's public audience and 20 seats
# are refused for it (422), so its cell sends the format's own.
_TYPE_BODIES = {
    "live": {},
    "one_on_one": {"audience_kind": "addressee", "max_participants": 1},
    "replay": {},
}


@pytest.mark.parametrize("practice_type", ["live", "one_on_one", "replay"])
async def test_each_type_of_practice(
    client: AsyncClient, w: _W, practice_type: str,
) -> None:
    """Each type is created. BE-368: the one_on_one cell sent the body's
    public audience and 20 seats, right while the format was a plain one;
    BE-368 made it one person's (owner's ruling 49), so the cell sends
    its audience and its seat, and says it got them."""
    data = _ok(
        await _admin_post(
            client, w.admin, w.target,
            practice_type=practice_type, **_TYPE_BODIES[practice_type],
        )
    )
    [practice] = await _practices_of(w.target)
    assert (practice.practice_type, data["status"]) == (practice_type, "scheduled")
    if practice_type == "one_on_one":
        assert (practice.audience_kind, practice.max_participants) == (
            "addressee", 1,
        )


async def test_a_series_root_is_born_published_and_opened(
    client: AsyncClient, w: _W,
) -> None:
    data = _ok(
        await _admin_post(
            client,
            w.admin,
            w.target,
            practice_type="series",
            recurrence={"period": "daily", "end": "after_count", "count": 3},
        )
    )
    practices = await _practices_of(w.target)
    root = next(p for p in practices if str(p.id) == data["id"])
    children = [p for p in practices if p.parent_practice_id == root.id]
    assert root.status == PracticeStatus.SCHEDULED.value
    assert children and all(
        c.status == PracticeStatus.SCHEDULED.value for c in children
    )


async def test_an_occurrence_of_a_series_is_refused(
    client: AsyncClient, w: _W,
) -> None:
    """The owner's rule of 3 October holds for an admin as for a curator."""
    root = _ok(
        await _admin_post(
            client,
            w.admin,
            w.target,
            practice_type="series",
            recurrence={"period": "daily", "end": "after_count", "count": 2},
        )
    )
    _refused(
        await _admin_post(
            client,
            w.admin,
            w.target,
            practice_type="series",
            parent_practice_id=root["id"],
            title="One more",
        ),
        400,
        "curator_cannot_add_occurrence",
    )


async def test_a_paid_practice(client: AsyncClient, w: _W) -> None:
    _ok(
        await _admin_post(
            client, w.admin, w.target, is_free=False, price_cents=50000,
        )
    )
    [practice] = await _practices_of(w.target)
    assert (practice.is_free, practice.price_cents) == (False, 50000)


async def test_a_paid_practice_without_payments_is_refused_as_the_masters(
    client: AsyncClient, w: _W, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "option_payments", False)
    admins = await _admin_post(
        client, w.admin, w.target, is_free=False, price_cents=50000,
    )
    masters = await client.post(
        MASTER_URL, json=_body(is_free=False, price_cents=50000, title="Own"),
        headers=w.target["h"],
    )
    assert admins.status_code == masters.status_code != 201
    assert admins.json()["error"] == masters.json()["error"]
    assert await _practices_of(w.target) == []


async def test_a_service_kind_by_the_catalog(client: AsyncClient, w: _W) -> None:
    async with get_session_factory()() as s:
        s.add(PracticeServiceKind(value=_KIND, label="Consultation"))
        await s.commit()
    without = await _admin_post(client, w.admin, w.target)
    assert without.status_code == 400, without.text
    _ok(await _admin_post(client, w.admin, w.target, service_kind=_KIND))
    [practice] = await _practices_of(w.target)
    assert practice.service_kind == _KIND


async def test_the_masters_methods_not_the_admins(
    client: AsyncClient, w: _W,
) -> None:
    refused = await _admin_post(client, w.admin, w.target, direction="breathwork")
    assert refused.status_code == 400, refused.text
    assert "this master's" in refused.json()["message"]
    _ok(await _admin_post(client, w.admin, w.target, direction="yoga"))


@pytest.mark.parametrize("audience", ["public", "students"])
async def test_an_audience_out_of_a_school(
    client: AsyncClient, w: _W, audience: str,
) -> None:
    _ok(await _admin_post(client, w.admin, w.target, audience_kind=audience))
    [practice] = await _practices_of(w.target)
    assert (practice.audience_kind, practice.school_id) == (audience, None)


async def test_the_masters_groups_and_not_anothers(
    client: AsyncClient, w: _W,
) -> None:
    theirs = await _admin_post(
        client, w.admin, w.target,
        audience_kind="groups", group_ids=[str(w.other_group)],
    )
    assert theirs.status_code == 400, theirs.text
    assert await _practices_of(w.target) == []
    _ok(
        await _admin_post(
            client, w.admin, w.target,
            audience_kind="groups", group_ids=[str(w.own_group)],
        )
    )


@pytest.mark.parametrize("audience", ["public", "schools"])
async def test_in_a_school_for_a_master_member(
    client: AsyncClient, w: _W, audience: str,
) -> None:
    data = _ok(
        await _admin_post(
            client, w.admin, w.target, school_id=w.school, audience_kind=audience,
        )
    )
    [practice] = await _practices_of(w.target)
    assert (practice.school_id, practice.audience_kind) == (w.school, audience)
    [audit] = await _audits(data["id"])
    assert audit.data["school_id"] == str(w.school)
    # The admin's words do not name the school, the curator's type is not sent.
    [notice] = await _notices(w.target)
    assert "school_name" not in notice.payload["action_data"]
    assert await _notices(w.target, CURATOR_TYPE) == []


async def test_in_a_school_for_its_curator(client: AsyncClient, w: _W) -> None:
    """The curator creates in his school himself -- so may the admin for
    him; he has no member row (I-2)."""
    _ok(await _admin_post(client, w.admin, w.curator, school_id=w.school))
    [practice] = await _practices_of(w.curator)
    assert practice.school_id == w.school


@pytest.mark.parametrize("audience", ["students", "groups"])
async def test_a_school_practice_is_for_all_or_for_the_school(
    client: AsyncClient, w: _W, audience: str,
) -> None:
    extra = {"group_ids": [str(w.own_group)]} if audience == "groups" else {}
    resp = await _admin_post(
        client, w.admin, w.target, school_id=w.school, audience_kind=audience, **extra,
    )
    assert resp.status_code == 422


@pytest.mark.parametrize(
    "case", ["not_a_member", "school_not_active", "schools_off"],
)
async def test_a_school_the_master_could_not_use_himself(
    client: AsyncClient, w: _W, monkeypatch: pytest.MonkeyPatch, case: str,
) -> None:
    master, school = {
        "not_a_member": (w.other, w.school),
        "school_not_active": (w.target, w.dark_school),
        "schools_off": (w.target, w.school),
    }[case]
    if case == "schools_off":
        monkeypatch.setattr(settings, "option_schools", False)
    _refused(
        await _admin_post(client, w.admin, master, school_id=school),
        400,
        "school_not_usable",
    )
    assert await _practices_of(master) == []


async def test_out_of_a_school_with_schools_off(
    client: AsyncClient, w: _W, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "option_schools", False)
    _ok(await _admin_post(client, w.admin, w.target))


async def test_a_member_whose_profile_is_not_verified_is_no_master_of_it(
    client: AsyncClient, w: _W,
) -> None:
    async with get_session_factory()() as s:
        s.add(
            SchoolMember(
                school_id=w.school,
                user_id=w.unverified["id"],
                kind=SchoolMemberKind.MASTER.value,
            )
        )
        await s.commit()
    _refused(
        await _admin_post(client, w.admin, w.unverified, school_id=w.school),
        400,
        "master_not_in_school",
    )


# ---------------------------------------------------------------------------
# The admin's route: who may call it
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("who", ["curator", "target", "no_profile"])
async def test_who_is_no_admin_is_refused(client: AsyncClient, w: _W, who: str) -> None:
    resp = await _admin_post(client, getattr(w, who), w.target)
    assert resp.status_code == 403
    assert await _practices_of(w.target) == []


async def test_nobody_signed_in_is_refused(client: AsyncClient, w: _W) -> None:
    resp = await client.post(ADMIN_URL, json=_body(master_id=w.target["id"]))
    assert resp.status_code == 401


# ---------------------------------------------------------------------------
# The curator: the cells beyond BE-102's grid
# ---------------------------------------------------------------------------


async def _curator_post(client: AsyncClient, w: _W, **over):
    return await client.post(
        MASTER_URL,
        json=_body(master_id=w.school_master["id"], school_id=w.school, **over),
        headers=w.curator["h"],
    )


@pytest.mark.parametrize("practice_type", ["live", "one_on_one", "replay"])
async def test_the_curator_creates_each_type(
    client: AsyncClient, w: _W, practice_type: str,
) -> None:
    """As test_each_type_of_practice, for the curator -- the one_on_one
    cell changed by BE-368 for the same reason."""
    data = _ok(
        await _curator_post(
            client, w, practice_type=practice_type, **_TYPE_BODIES[practice_type],
        )
    )
    [practice] = await _practices_of(w.school_master)
    assert (practice.practice_type, data["status"]) == (practice_type, "scheduled")
    if practice_type == "one_on_one":
        assert (practice.audience_kind, practice.max_participants) == (
            "addressee", 1,
        )
    # The curator's own message, not the admin's.
    assert len(await _notices(w.school_master, CURATOR_TYPE)) == 1
    assert await _notices(w.school_master) == []


async def test_the_curator_opens_a_series_root(client: AsyncClient, w: _W) -> None:
    data = _ok(
        await _curator_post(
            client, w,
            practice_type="series",
            recurrence={"period": "daily", "end": "after_count", "count": 3},
        )
    )
    practices = await _practices_of(w.school_master)
    assert any(str(p.parent_practice_id) == data["id"] for p in practices)


async def test_the_curator_creates_for_the_school_audience_and_paid(
    client: AsyncClient, w: _W,
) -> None:
    _ok(
        await _curator_post(
            client, w, audience_kind="schools", is_free=False, price_cents=30000,
        )
    )
    [practice] = await _practices_of(w.school_master)
    assert (practice.audience_kind, practice.is_free) == ("schools", False)


async def test_the_curators_refusals_by_the_owners_rules(
    client: AsyncClient, w: _W,
) -> None:
    """Out of a school -- «Кураторы только в рамках Школ» (ruling 51); an
    occurrence of a series -- 3 October."""
    out = await client.post(
        MASTER_URL,
        json=_body(master_id=w.school_master["id"]),
        headers=w.curator["h"],
    )
    _refused(out, 400, "master_id_requires_school")
    root = _ok(
        await _curator_post(
            client, w,
            practice_type="series",
            recurrence={"period": "daily", "end": "after_count", "count": 2},
        )
    )
    _refused(
        await _curator_post(
            client, w,
            practice_type="series", parent_practice_id=root["id"], title="More",
        ),
        400,
        "curator_cannot_add_occurrence",
    )


# ---------------------------------------------------------------------------
# The races
# ---------------------------------------------------------------------------


def _admin_create(w: _W, master: dict, **over):
    body = AdminCreatePracticeRequest(**_body(master_id=master["id"], **over))

    async def call(session: AsyncSession):
        admin = await session.get(User, w.admin["id"])
        return await practice_service.create_practice(
            admin, body, session, as_admin=True,
        )

    return call


def _revoke(w: _W, master: dict):
    async def call(session: AsyncSession):
        admin = await session.get(User, w.admin2["id"])
        await revoke_master(master["id"], admin, session)

    return call


def _remove(w: _W, master: dict):
    async def call(session: AsyncSession):
        await school_service.remove_school_member(
            w.curator["id"], w.school, master["id"], session,
            actor=await session.get(User, w.curator["id"]),
        )

    return call


async def _offer(w: _W) -> None:
    async with get_session_factory()() as s:
        await school_service.offer_school_transfer(
            w.curator["id"], w.school, w.school_master["id"], s,
            actor=await s.get(User, w.curator["id"]),
        )
        await s.commit()


def _accept(w: _W):
    async def call(session: AsyncSession):
        await school_service.accept_school_transfer(
            w.school, w.school_master["id"], session,
            actor=await session.get(User, w.school_master["id"]),
        )

    return call


async def _verified(master: dict) -> bool:
    status = (
        await fresh_execute(
            select(MasterProfile.data["account"]["status"].as_string()).where(
                MasterProfile.user_id == master["id"]
            )
        )
    ).scalar_one()
    return status == "verified"


async def test_a_verification_taken_away_waits_for_the_create(
    w: _W, monkeypatch: pytest.MonkeyPatch,
) -> None:
    result = await race(
        monkeypatch,
        holder=_admin_create(w, w.target),
        pause_in=(practice_service, "_find_recent_duplicate_practice"),
        rival=_revoke(w, w.target),
    )
    assert_no_deadlock(result)
    assert result.rival_waited is True
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error
    assert len(await _practices_of(w.target)) == 1
    assert not await _verified(w.target)


async def test_a_verification_taken_away_first_refuses_the_create(
    client: AsyncClient, w: _W,
) -> None:
    async with get_session_factory()() as s:
        await _revoke(w, w.target)(s)
        await s.commit()
    _refused(await _admin_post(client, w.admin, w.target), 400, "master_not_verified")
    assert await _practices_of(w.target) == []


async def test_a_removal_from_the_school_waits_for_the_create(
    w: _W, monkeypatch: pytest.MonkeyPatch,
) -> None:
    result = await race(
        monkeypatch,
        holder=_admin_create(w, w.target, school_id=w.school),
        pause_in=(practice_service, "_find_recent_duplicate_practice"),
        rival=_remove(w, w.target),
    )
    assert_no_deadlock(result)
    assert result.rival_waited is True
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error
    [practice] = await _practices_of(w.target)
    assert practice.school_id == w.school


async def test_a_removal_before_the_lock_refuses_the_create(
    w: _W, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The member was there when read, gone when taken: the curator's own
    refusal, master_not_in_school."""
    result = await race(
        monkeypatch,
        holder=_admin_create(w, w.target, school_id=w.school),
        pause_in=(practice_service, "_lock_school_master_or_400"),
        rival=_remove(w, w.target),
    )
    assert_no_deadlock(result)
    assert result.rival_waited is False
    assert result.rival.committed, result.rival.error
    assert not result.holder.committed
    assert getattr(result.holder.error, "code", None) == "master_not_in_school"
    assert await _practices_of(w.target) == []


async def test_a_transfer_of_the_school_waits_for_the_create(
    w: _W, monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _offer(w)
    result = await race(
        monkeypatch,
        holder=_admin_create(w, w.curator, school_id=w.school),
        pause_in=(practice_service, "_find_recent_duplicate_practice"),
        rival=_accept(w),
    )
    assert_no_deadlock(result)
    assert result.rival_waited is True
    assert result.holder.committed, result.holder.error
    assert result.rival.committed, result.rival.error
    [practice] = await _practices_of(w.curator)
    assert practice.school_id == w.school


async def test_a_transfer_before_the_schools_row_refuses_the_create(
    w: _W, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The curator read as the school's, the school handed over before its
    row is taken: not his any more -- school_not_usable."""
    await _offer(w)
    result = await race(
        monkeypatch,
        holder=_admin_create(w, w.curator, school_id=w.school),
        pause_in=(practice_service, "_lock_verified_master_or_400"),
        rival=_accept(w),
    )
    assert_no_deadlock(result)
    assert result.rival_waited is False
    assert result.rival.committed, result.rival.error
    assert not result.holder.committed
    assert getattr(result.holder.error, "code", None) == "school_not_usable"
    assert await _practices_of(w.curator) == []


# ---------------------------------------------------------------------------
# The master's link into his students, for the admin
# ---------------------------------------------------------------------------


def _invite_url(master: dict | UUID) -> str:
    master_id = master["id"] if isinstance(master, dict) else master
    return f"/api/v1/admin/masters/{master_id}/students-invite"


async def _invites_of(master: dict) -> list[MasterStudentInvite]:
    return list(
        (
            await fresh_execute(
                select(MasterStudentInvite).where(
                    MasterStudentInvite.master_id == master["id"]
                )
            )
        ).scalars()
    )


@pytest.fixture
def _bot(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "telegram_bot_url", _BOT_URL)


async def test_the_admin_gets_the_masters_own_link_made_if_none(
    client: AsyncClient, w: _W, _bot: None,
) -> None:
    assert await _invites_of(w.target) == []
    resp = await client.post(_invite_url(w.target), headers=w.admin["h"])
    assert resp.status_code == 200, resp.text
    url = resp.json()["invite_url"]
    assert url
    [row] = await _invites_of(w.target)
    assert row.token in url
    # The very url the master gets himself, and the same again.
    own = await client.post(OWN_INVITE_URL, headers=w.target["h"])
    assert own.status_code == 200, own.text
    again = await client.post(_invite_url(w.target), headers=w.admin2["h"])
    assert own.json()["invite_url"] == again.json()["invite_url"] == url
    assert len(await _invites_of(w.target)) == 1


async def test_a_master_in_his_student_mode_has_his_link(
    client: AsyncClient, w: _W, _bot: None,
) -> None:
    resp = await client.post(_invite_url(w.student_mode), headers=w.admin["h"])
    assert resp.status_code == 200, resp.text


@pytest.mark.parametrize("who", ["unverified", "no_profile", "nobody"])
async def test_no_verified_master_no_link(
    client: AsyncClient, w: _W, _bot: None, who: str,
) -> None:
    target = {"id": uuid4()} if who == "nobody" else getattr(w, who)
    refused = await client.post(_invite_url(target), headers=w.admin["h"])
    assert refused.status_code == 404, refused.text
    assert refused.json()["error"] == "master_not_found"
    assert await _invites_of(target) == []


@pytest.mark.parametrize("who", ["target", "curator", "no_profile"])
async def test_the_link_is_for_an_admin_alone(
    client: AsyncClient, w: _W, _bot: None, who: str,
) -> None:
    resp = await client.post(
        _invite_url(w.school_master), headers=getattr(w, who)["h"],
    )
    assert resp.status_code == 403
    assert await _invites_of(w.school_master) == []
    assert (await client.post(_invite_url(w.school_master))).status_code == 401


async def test_no_bot_no_link(
    client: AsyncClient, w: _W, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "telegram_bot_url", "")
    _refused(
        await client.post(_invite_url(w.target), headers=w.admin["h"]),
        503,
        "bot_url_not_configured",
    )
