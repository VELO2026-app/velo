# =============================================================================
# VELO Backend -- Tests: the service kind of a session (BE-318)
# =============================================================================
#
# - the catalog (practice_service_kinds): the admin's CRUD, retire without
#   delete, the active list a practice form reads;
# - the one rule of a practice's kind (practices/service_kinds.py), through
#   every writer: create_practice, update_practice, the admin's PATCH; the
#   series generator copies the root's at birth;
# - the snapshot at the outcome (record_session_outcome) and the admin's
#   detail and roster that show it.
#
# Doubles on the three axes: REPEAT (a value already in the catalog, the
# stored kind resent, a second outcome), EMPTINESS (an empty catalog, a
# catalog of retired kinds only, "" and null), SHORTAGE (an unknown kind, a
# retired kind, no kind where one is required).
#
# The catalog is global, not per user: every test starts and ends with it
# empty, so no other file ever meets an active kind (which would make their
# practices require one).
# =============================================================================
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditLog
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import SessionOutcome, SessionOutcomeRow
from app.modules.bookings.outcome_service import record_session_outcome
from app.modules.practices.models import Practice, PracticeStatus, PracticeType
from app.modules.practices.series_service import _build_child_occurrence
from app.modules.practices.service_kind_models import PracticeServiceKind
from app.modules.users.models import User, UserRole
from tests.helpers import (
    auth_headers,
    full_cleanup_range,
    login_user,
    switch_self_to_master,
)

BAND_MIN, BAND_MAX = 88880, 88899
_ADMIN = BAND_MIN
_MASTER = BAND_MIN + 1
_STUDENT = BAND_MIN + 2
_OTHER = BAND_MIN + 3

PRACTICES_URL = "/api/v1/practices"
KINDS_URL = "/api/v1/service-kinds"
ADMIN_KINDS_URL = "/api/v1/admin/service-kinds"
ADMIN_PRACTICE_URL = "/api/v1/admin/practices/{practice_id}"
ADMIN_SET_KIND_URL = "/api/v1/admin/practices/{practice_id}/service-kind"


async def _empty_catalog(db: AsyncSession) -> None:
    await db.execute(delete(PracticeServiceKind))


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await _empty_catalog(db_session)
    await db_session.commit()
    yield
    await db_session.rollback()
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await _empty_catalog(db_session)
    await db_session.commit()


# -- helpers ------------------------------------------------------------------


async def _admin(client: AsyncClient, db: AsyncSession) -> dict:
    await login_user(client, telegram_id=_ADMIN, first_name="Admin")
    await db.execute(
        update(User).where(User.telegram_id == _ADMIN).values(
            role=UserRole.ADMIN.value,
        )
    )
    await db.commit()
    auth = await login_user(client, telegram_id=_ADMIN, first_name="Admin")
    return auth_headers(auth["session_token"])


async def _master(client: AsyncClient, db: AsyncSession) -> tuple[UUID, dict]:
    """A verified master confirmed for "meditation" -- the real path."""
    auth = await login_user(client, telegram_id=_MASTER, first_name="Master")
    await client.post(
        "/api/v1/masters/apply",
        json={
            "profile": {"display_name": "Kind Master", "email": "k@test.com"},
            "experience": {
                "methods": ["meditation"], "experience_years": 5, "bio": "B",
            },
            "documents": [],
        },
        headers=auth_headers(auth["session_token"]),
    )
    admin = await _admin(client, db)
    verify = await client.post(
        f"/api/v1/admin/masters/{auth['user']['id']}/verify",
        json={}, headers=admin,
    )
    assert verify.status_code == 200, verify.text
    await switch_self_to_master(client, auth["session_token"])
    auth = await login_user(client, telegram_id=_MASTER, first_name="Master")
    return UUID(auth["user"]["id"]), auth_headers(auth["session_token"])


async def _kind(
    db: AsyncSession, value: str, *, active: bool = True, order: int = 0,
) -> None:
    db.add(
        PracticeServiceKind(
            value=value, label=value.title(), display_order=order,
            is_active=active,
        )
    )
    await db.commit()


async def _retire(db: AsyncSession, value: str) -> None:
    await db.execute(
        update(PracticeServiceKind)
        .where(PracticeServiceKind.value == value)
        .values(is_active=False)
    )
    await db.commit()


def _body(**overrides: object) -> dict:
    body: dict = {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": "Kind",
        "description": "Session",
        "scheduled_at": (datetime.now(UTC) + timedelta(days=7)).isoformat(),
        "duration_minutes": 60,
        "timezone": "Europe/Moscow",
        "max_participants": 20,
        "is_free": True,
        "price_cents": 0,
    }
    body.update(overrides)
    return body


async def _created(client: AsyncClient, headers: dict, **overrides) -> dict:
    resp = await client.post(PRACTICES_URL, json=_body(**overrides), headers=headers)
    assert resp.status_code == 201, resp.text
    return resp.json()


async def _stored_kind(db: AsyncSession, practice_id: str | UUID) -> str | None:
    db.expire_all()
    return await db.scalar(
        select(Practice.service_kind).where(Practice.id == UUID(str(practice_id)))
    )


async def _orm_practice(
    db: AsyncSession, master_id: UUID, service_kind: str | None,
) -> Practice:
    practice = Practice(
        master_id=master_id,
        title="T",
        description="x",
        practice_type=PracticeType.LIVE.value,
        status=PracticeStatus.SCHEDULED.value,
        scheduled_at=datetime.now(UTC) + timedelta(hours=2),
        duration_minutes=60,
        timezone="UTC",
        max_participants=10,
        current_participants=0,
        is_free=True,
        price_cents=0,
        service_kind=service_kind,
        data={"taxonomy": {"direction": "meditation"}},
    )
    db.add(practice)
    await db.flush()
    return practice


async def _student_booking(
    client: AsyncClient, db: AsyncSession, practice: Practice, tid: int,
) -> Booking:
    auth = await login_user(client, telegram_id=tid, first_name="S")
    booking = Booking(
        practice_id=practice.id,
        user_id=UUID(auth["user"]["id"]),
        status=BookingStatus.CONFIRMED.value,
    )
    db.add(booking)
    await db.flush()
    return booking


async def _fresh(db: AsyncSession, *rows: object) -> None:
    """Reload rows a commit expired: an async session cannot lazy-load."""
    for row in rows:
        await db.refresh(row)


async def _audits(db: AsyncSession, event: str, target_id: UUID) -> list[AuditLog]:
    return list(
        (
            await db.execute(
                select(AuditLog).where(
                    AuditLog.event == event, AuditLog.target_id == target_id,
                )
            )
        ).scalars().all()
    )


# -- the catalog ---------------------------------------------------------------


async def test_an_empty_catalog_lists_nothing_to_anyone(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    admin = await _admin(client, db_session)
    public = await client.get(KINDS_URL, headers=admin)
    full = await client.get(ADMIN_KINDS_URL, headers=admin)
    assert public.status_code == 200 and public.json() == {"service_kinds": []}
    assert full.status_code == 200 and full.json() == {"service_kinds": []}


async def test_the_admin_adds_retires_and_brings_back_a_kind(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    admin = await _admin(client, db_session)
    made = await client.post(
        ADMIN_KINDS_URL,
        json={"value": "webinar", "label": "Вебинар", "display_order": 2},
        headers=admin,
    )
    assert made.status_code == 201, made.text
    kind = made.json()
    assert kind["value"] == "webinar" and kind["is_active"] is True
    await client.post(
        ADMIN_KINDS_URL,
        json={"value": "consultation", "label": "Консультация", "display_order": 1},
        headers=admin,
    )

    listed = (await client.get(KINDS_URL, headers=admin)).json()["service_kinds"]
    assert [k["value"] for k in listed] == ["consultation", "webinar"]

    retired = await client.patch(
        f"{ADMIN_KINDS_URL}/{kind['id']}", json={"is_active": False}, headers=admin,
    )
    assert retired.status_code == 200 and retired.json()["is_active"] is False
    active = (await client.get(KINDS_URL, headers=admin)).json()["service_kinds"]
    every = (await client.get(ADMIN_KINDS_URL, headers=admin)).json()["service_kinds"]
    assert [k["value"] for k in active] == ["consultation"]
    assert {k["value"] for k in every} == {"consultation", "webinar"}

    back = await client.patch(
        f"{ADMIN_KINDS_URL}/{kind['id']}",
        json={"is_active": True, "label": "Webinar"},
        headers=admin,
    )
    assert back.status_code == 200
    assert back.json()["is_active"] is True and back.json()["label"] == "Webinar"
    audits = await _audits(db_session, "service_kind_updated", UUID(kind["id"]))
    assert len(audits) == 2
    assert len(await _audits(db_session, "service_kind_created", UUID(kind["id"]))) == 1


async def test_a_value_already_in_the_catalog_is_refused_retired_or_not(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """REPEAT: the unique value decides, and a retired row still holds it."""
    admin = await _admin(client, db_session)
    await _kind(db_session, "webinar")
    await _kind(db_session, "training", active=False)
    for value in ("webinar", "training"):
        resp = await client.post(
            ADMIN_KINDS_URL, json={"value": value, "label": "X"}, headers=admin,
        )
        assert resp.status_code == 400, resp.text
        assert resp.json()["error"] == "service_kind_exists"
    count = await db_session.scalar(select(func.count(PracticeServiceKind.id)))
    assert count == 2


async def test_a_patch_of_the_stored_values_writes_no_audit(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """REPEAT: an edit form resends what it shows; nothing changes."""
    admin = await _admin(client, db_session)
    await _kind(db_session, "webinar", order=3)
    kind_id = await db_session.scalar(select(PracticeServiceKind.id))
    resp = await client.patch(
        f"{ADMIN_KINDS_URL}/{kind_id}",
        json={"label": "Webinar", "display_order": 3, "is_active": True},
        headers=admin,
    )
    assert resp.status_code == 200, resp.text
    assert await _audits(db_session, "service_kind_updated", kind_id) == []


@pytest.mark.parametrize(
    "body",
    [
        {"value": "", "label": "X"},
        {"value": "Webinar", "label": "X"},
        {"value": "webinar", "label": ""},
        {"value": "webinar"},
        {"value": "webinar", "label": "X", "is_active": False},
    ],
)
async def test_a_malformed_new_kind_is_422(
    client: AsyncClient, db_session: AsyncSession, body: dict,
) -> None:
    """EMPTINESS / SHORTAGE: an empty or ill-formed value, no label, a field
    the creation does not take."""
    admin = await _admin(client, db_session)
    resp = await client.post(ADMIN_KINDS_URL, json=body, headers=admin)
    assert resp.status_code == 422, resp.text
    assert await db_session.scalar(select(func.count(PracticeServiceKind.id))) == 0


@pytest.mark.parametrize(
    "body",
    [{"label": None}, {"is_active": None}, {"display_order": None}, {"value": "x"}],
)
async def test_a_null_field_or_the_value_in_a_patch_is_422(
    client: AsyncClient, db_session: AsyncSession, body: dict,
) -> None:
    """EMPTINESS: null is not "leave it" (the columns are NOT NULL); the
    value is not editable -- practices and outcomes hold it."""
    admin = await _admin(client, db_session)
    await _kind(db_session, "webinar")
    kind_id = await db_session.scalar(select(PracticeServiceKind.id))
    resp = await client.patch(f"{ADMIN_KINDS_URL}/{kind_id}", json=body, headers=admin)
    assert resp.status_code == 422, resp.text
    db_session.expire_all()
    row = await db_session.get(PracticeServiceKind, kind_id)
    assert (row.value, row.label, row.is_active) == ("webinar", "Webinar", True)


async def test_an_unknown_kind_is_404(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    admin = await _admin(client, db_session)
    resp = await client.patch(
        f"{ADMIN_KINDS_URL}/{uuid4()}", json={"is_active": False}, headers=admin,
    )
    assert resp.status_code == 404


async def test_the_catalog_is_the_admins_and_its_list_needs_a_login(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    await _kind(db_session, "webinar")
    auth = await login_user(client, telegram_id=_OTHER, first_name="O")
    user = auth_headers(auth["session_token"])
    assert (await client.get(KINDS_URL)).status_code == 401
    listed = await client.get(KINDS_URL, headers=user)
    assert [k["value"] for k in listed.json()["service_kinds"]] == ["webinar"]
    assert (await client.get(ADMIN_KINDS_URL, headers=user)).status_code == 403
    made = await client.post(
        ADMIN_KINDS_URL, json={"value": "training", "label": "T"}, headers=user,
    )
    assert made.status_code == 403


# -- a practice takes a kind: create ------------------------------------------


async def test_an_empty_catalog_takes_no_kind_and_refuses_any(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """EMPTINESS: VELO -- no kinds; a practice carries none."""
    _, master = await _master(client, db_session)
    made = await _created(client, master)
    assert made["service_kind"] is None
    assert await _stored_kind(db_session, made["id"]) is None
    resp = await client.post(
        PRACTICES_URL, json=_body(title="K2", service_kind="webinar"),
        headers=master,
    )
    assert resp.status_code == 400
    assert resp.json()["error"] == "service_kind_not_active"


async def test_a_catalog_of_retired_kinds_only_is_an_empty_one(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """EMPTINESS: every kind retired -- nothing is required, nothing taken."""
    _, master = await _master(client, db_session)
    await _kind(db_session, "webinar", active=False)
    made = await _created(client, master)
    assert made["service_kind"] is None
    resp = await client.post(
        PRACTICES_URL, json=_body(title="K2", service_kind="webinar"),
        headers=master,
    )
    assert resp.status_code == 400
    assert resp.json()["error"] == "service_kind_not_active"


async def test_an_active_kind_is_taken_and_shown(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    _, master = await _master(client, db_session)
    await _kind(db_session, "webinar")
    made = await _created(client, master, service_kind="webinar")
    assert made["service_kind"] == "webinar"
    assert await _stored_kind(db_session, made["id"]) == "webinar"
    detail = await client.get(f"{PRACTICES_URL}/{made['id']}", headers=master)
    assert detail.status_code == 200 and detail.json()["service_kind"] == "webinar"


@pytest.mark.parametrize(
    ("extra", "code"),
    [
        ({}, "service_kind_required"),
        ({"service_kind": None}, "service_kind_required"),
        ({"service_kind": "masterclass"}, "service_kind_not_active"),
        ({"service_kind": "training"}, "service_kind_not_active"),
    ],
)
async def test_with_an_active_kind_a_new_practice_must_take_an_active_one(
    client: AsyncClient, db_session: AsyncSession, extra: dict, code: str,
) -> None:
    """SHORTAGE: no kind, an unknown kind, a retired kind -- 400, nothing
    created."""
    _, master = await _master(client, db_session)
    await _kind(db_session, "webinar")
    await _kind(db_session, "training", active=False)
    resp = await client.post(PRACTICES_URL, json=_body(**extra), headers=master)
    assert resp.status_code == 400, resp.text
    assert resp.json()["error"] == code
    count = await db_session.scalar(
        select(func.count(Practice.id)).where(Practice.title == "Kind")
    )
    assert count == 0


async def test_an_empty_string_kind_is_422(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    _, master = await _master(client, db_session)
    resp = await client.post(
        PRACTICES_URL, json=_body(service_kind=""), headers=master,
    )
    assert resp.status_code == 422


# -- a practice takes a kind: update ------------------------------------------


async def test_the_stored_kind_resent_passes_though_it_was_retired(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """REPEAT (T21-8): the form resends every field; a kind retired after
    the practice took it must not block a title edit."""
    _, master = await _master(client, db_session)
    await _kind(db_session, "webinar")
    await _kind(db_session, "consultation")
    made = await _created(client, master, service_kind="webinar")
    await _retire(db_session, "webinar")
    resp = await client.patch(
        f"{PRACTICES_URL}/{made['id']}",
        json={"title": "Renamed", "service_kind": "webinar"},
        headers=master,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["title"] == "Renamed"
    assert resp.json()["service_kind"] == "webinar"


async def test_an_older_practice_without_a_kind_stays_editable(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """REPEAT of null: a practice from before the catalog was filled; its
    stored null resent is no change, so it is not refused."""
    _, master = await _master(client, db_session)
    made = await _created(client, master)
    await _kind(db_session, "webinar")
    resp = await client.patch(
        f"{PRACTICES_URL}/{made['id']}",
        json={"title": "Renamed", "service_kind": None},
        headers=master,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["service_kind"] is None
    untouched = await client.patch(
        f"{PRACTICES_URL}/{made['id']}", json={"title": "Again"}, headers=master,
    )
    assert untouched.status_code == 200 and untouched.json()["service_kind"] is None


async def test_a_change_of_kind_is_checked(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    _, master = await _master(client, db_session)
    await _kind(db_session, "webinar")
    await _kind(db_session, "consultation")
    await _kind(db_session, "training", active=False)
    made = await _created(client, master, service_kind="webinar")
    url = f"{PRACTICES_URL}/{made['id']}"

    moved = await client.patch(url, json={"service_kind": "consultation"}, headers=master)
    assert moved.status_code == 200 and moved.json()["service_kind"] == "consultation"
    for value, code in (
        ("training", "service_kind_not_active"),
        ("masterclass", "service_kind_not_active"),
        (None, "service_kind_required"),
    ):
        resp = await client.patch(url, json={"service_kind": value}, headers=master)
        assert resp.status_code == 400, (value, resp.text)
        assert resp.json()["error"] == code
    assert await _stored_kind(db_session, made["id"]) == "consultation"


async def test_a_refused_kind_lands_nothing_of_the_request(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    _, master = await _master(client, db_session)
    await _kind(db_session, "webinar")
    made = await _created(client, master, service_kind="webinar")
    resp = await client.patch(
        f"{PRACTICES_URL}/{made['id']}",
        json={"title": "Renamed", "service_kind": "masterclass"},
        headers=master,
    )
    assert resp.status_code == 400
    db_session.expire_all()
    practice = await db_session.get(Practice, UUID(made["id"]))
    assert (practice.title, practice.service_kind) == ("Kind", "webinar")


async def test_with_no_active_kind_left_a_kind_may_be_dropped(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """EMPTINESS: the rule is "required while an active kind exists" -- once
    every kind is retired, none is required, and null is taken."""
    _, master = await _master(client, db_session)
    await _kind(db_session, "webinar")
    made = await _created(client, master, service_kind="webinar")
    await _retire(db_session, "webinar")
    resp = await client.patch(
        f"{PRACTICES_URL}/{made['id']}", json={"service_kind": None}, headers=master,
    )
    assert resp.status_code == 200, resp.text
    assert await _stored_kind(db_session, made["id"]) is None


# -- a series -----------------------------------------------------------------


async def test_the_children_of_a_series_are_born_with_the_roots_kind(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """Copied at birth; a later change of the root's kind does not reach a
    child already born (owner, BE-318 gate)."""
    _, master = await _master(client, db_session)
    await _kind(db_session, "webinar")
    await _kind(db_session, "training")
    root = await _created(
        client, master,
        practice_type="series",
        service_kind="webinar",
        recurrence={"period": "daily", "end": "after_count", "count": 3},
    )
    published = await client.patch(
        f"{PRACTICES_URL}/{root['id']}", json={"status": "scheduled"},
        headers=master,
    )
    assert published.status_code == 200, published.text
    db_session.expire_all()
    kinds = (
        await db_session.execute(
            select(Practice.service_kind).where(
                Practice.parent_practice_id == UUID(root["id"]),
            )
        )
    ).scalars().all()
    assert len(kinds) >= 1 and set(kinds) == {"webinar"}

    changed = await client.patch(
        f"{PRACTICES_URL}/{root['id']}", json={"service_kind": "training"},
        headers=master,
    )
    assert changed.status_code == 200, changed.text
    db_session.expire_all()
    kinds_after = (
        await db_session.execute(
            select(Practice.service_kind).where(
                Practice.parent_practice_id == UUID(root["id"]),
            )
        )
    ).scalars().all()
    assert set(kinds_after) == {"webinar"}


async def test_a_child_of_a_root_without_a_kind_is_born_without_one(
    db_session: AsyncSession, client: AsyncClient,
) -> None:
    master_id, _ = await _master(client, db_session)
    root = await _orm_practice(db_session, master_id, None)
    child = _build_child_occurrence(root, datetime.now(UTC) + timedelta(days=1))
    assert child.service_kind is None
    root.service_kind = "webinar"
    child = _build_child_occurrence(root, datetime.now(UTC) + timedelta(days=2))
    assert child.service_kind == "webinar"


# -- the admin sets the kind of a practice ------------------------------------


async def test_the_admin_sets_a_kind_with_an_audit_row_once(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """The old practice without a kind (gate, question 2): the admin closes
    it. The same kind sent again writes and audits nothing (REPEAT)."""
    master_id, _ = await _master(client, db_session)
    admin = await _admin(client, db_session)
    practice = await _orm_practice(db_session, master_id, None)
    await db_session.commit()
    await _kind(db_session, "webinar")
    await _fresh(db_session, practice)
    practice_id = practice.id
    url = ADMIN_SET_KIND_URL.format(practice_id=practice_id)

    for _ in range(2):
        resp = await client.patch(url, json={"service_kind": "webinar"}, headers=admin)
        assert resp.status_code == 200, resp.text
        assert resp.json() == {
            "practice_id": str(practice_id), "service_kind": "webinar",
        }
    assert await _stored_kind(db_session, practice_id) == "webinar"
    audits = await _audits(db_session, "practice_service_kind_set", practice_id)
    assert [a.data for a in audits] == [{"from": None, "to": "webinar"}]


async def test_the_admin_is_held_to_the_same_rule(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    master_id, _ = await _master(client, db_session)
    admin = await _admin(client, db_session)
    practice = await _orm_practice(db_session, master_id, "webinar")
    await db_session.commit()
    await _kind(db_session, "webinar")
    await _kind(db_session, "training", active=False)
    await _fresh(db_session, practice)
    practice_id = practice.id
    url = ADMIN_SET_KIND_URL.format(practice_id=practice_id)
    for value, code in (
        ("training", "service_kind_not_active"),
        ("masterclass", "service_kind_not_active"),
        (None, "service_kind_required"),
    ):
        resp = await client.patch(url, json={"service_kind": value}, headers=admin)
        assert resp.status_code == 400, (value, resp.text)
        assert resp.json()["error"] == code
    assert await _stored_kind(db_session, practice_id) == "webinar"
    assert await _audits(db_session, "practice_service_kind_set", practice_id) == []


@pytest.mark.parametrize(
    "body", [{}, {"service_kind": ""}, {"service_kind": "webinar", "title": "x"}],
)
async def test_the_admins_body_is_the_kind_alone(
    client: AsyncClient, db_session: AsyncSession, body: dict,
) -> None:
    """EMPTINESS / SHORTAGE: no key, an empty string, a field beside it."""
    master_id, _ = await _master(client, db_session)
    admin = await _admin(client, db_session)
    practice = await _orm_practice(db_session, master_id, None)
    await db_session.commit()
    await _kind(db_session, "webinar")
    await _fresh(db_session, practice)
    resp = await client.patch(
        ADMIN_SET_KIND_URL.format(practice_id=practice.id), json=body, headers=admin,
    )
    assert resp.status_code == 422, resp.text


async def test_the_admins_patch_of_a_missing_or_deleted_practice_is_404(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    master_id, master = await _master(client, db_session)
    admin = await _admin(client, db_session)
    await _kind(db_session, "webinar")
    practice = await _orm_practice(db_session, master_id, None)
    practice.status = PracticeStatus.DELETED.value
    await db_session.commit()
    await _fresh(db_session, practice)
    for practice_id in (practice.id, uuid4()):
        resp = await client.patch(
            ADMIN_SET_KIND_URL.format(practice_id=practice_id),
            json={"service_kind": "webinar"}, headers=admin,
        )
        assert resp.status_code == 404
    forbidden = await client.patch(
        ADMIN_SET_KIND_URL.format(practice_id=practice.id),
        json={"service_kind": "webinar"}, headers=master,
    )
    assert forbidden.status_code == 403


# -- the snapshot at the outcome ----------------------------------------------


async def test_the_outcome_snapshots_the_kind_the_practice_holds(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """With a kind, without one; and a kind retired before the outcome is
    snapshotted as the practice holds it -- the catalog is not asked."""
    master_id, _ = await _master(client, db_session)
    admin = await _admin(client, db_session)
    await _kind(db_session, "webinar")
    with_kind = await _orm_practice(db_session, master_id, "webinar")
    without = await _orm_practice(db_session, master_id, None)
    b1 = await _student_booking(client, db_session, with_kind, _STUDENT)
    b2 = await _student_booking(client, db_session, without, _STUDENT)
    await db_session.commit()
    await _retire(db_session, "webinar")
    await _fresh(db_session, with_kind, without, b1, b2)

    await record_session_outcome(db_session, b1, with_kind, SessionOutcome.ATTENDED)
    await record_session_outcome(db_session, b2, without, SessionOutcome.NO_SHOW)
    await db_session.commit()
    await _fresh(db_session, with_kind, b1, b2)
    snaps = dict(
        (
            await db_session.execute(
                select(SessionOutcomeRow.booking_id, SessionOutcomeRow.service_kind)
                .where(SessionOutcomeRow.booking_id.in_([b1.id, b2.id]))
            )
        ).all()
    )
    assert snaps == {b1.id: "webinar", b2.id: None}

    detail = await client.get(
        ADMIN_PRACTICE_URL.format(practice_id=with_kind.id), headers=admin,
    )
    assert detail.status_code == 200
    assert detail.json()["service_kind"] == "webinar"
    assert [r["outcome_service_kind"] for r in detail.json()["roster"]] == ["webinar"]


async def test_a_kind_changed_after_the_outcome_leaves_the_snapshot(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """REPEAT: the second writer of the same outcome moves nothing, and the
    practice's new kind does not reach the row (BE-245, never re-derived)."""
    master_id, _ = await _master(client, db_session)
    admin = await _admin(client, db_session)
    await _kind(db_session, "webinar")
    await _kind(db_session, "consultation")
    practice = await _orm_practice(db_session, master_id, "webinar")
    booking = await _student_booking(client, db_session, practice, _STUDENT)
    await db_session.commit()
    await _fresh(db_session, practice, booking)
    await record_session_outcome(db_session, booking, practice, SessionOutcome.ATTENDED)
    await db_session.commit()
    await _fresh(db_session, practice, booking)

    resp = await client.patch(
        ADMIN_SET_KIND_URL.format(practice_id=practice.id),
        json={"service_kind": "consultation"}, headers=admin,
    )
    assert resp.status_code == 200, resp.text
    await _fresh(db_session, practice)
    assert practice.service_kind == "consultation"
    await record_session_outcome(db_session, booking, practice, SessionOutcome.NO_SHOW)
    await db_session.commit()
    await _fresh(db_session, practice, booking)
    row = await db_session.scalar(
        select(SessionOutcomeRow).where(SessionOutcomeRow.booking_id == booking.id)
    )
    assert (row.outcome, row.service_kind) == ("attended", "webinar")
    detail = (
        await client.get(
            ADMIN_PRACTICE_URL.format(practice_id=practice.id), headers=admin,
        )
    ).json()
    assert detail["service_kind"] == "consultation"
    assert detail["roster"][0]["outcome_service_kind"] == "webinar"
