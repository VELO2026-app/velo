"""BE-324 -- the person's roles in the comms snapshot (comms 4.6).

The snapshot (user_upserted) carries `roles`: the CAPABILITIES of the
person (owner, 12.12), `user` always, `master` while the master profile is
verified, `admin` while the admin capability is held. They live in
users.comms_roles, written by core/events/sync.py sync_membership_delta
alone, and the trigger of snapshot_version compares the column: every
change of roles reaches comms at a NEW version (an equal version with other
bytes is a conflict comms does not apply).

Held here, form by form of a change -- each gives a new version and a
snapshot with the new roles: the admin's approval, the self-approval, the
suspension (of a plain master and of a master with the admin marker), the
admin's "make master", setrole, the seed. And without a change of
capability -- the switch of the UI mode, a repeated setrole -- the same
version and no snapshot. The column's form (ck_users_comms_roles) and the
migration's fill of it are held at the end.

Band: 80100-80139.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from uuid import UUID

import pytest
from sqlalchemy import delete, or_, select, text, update
from sqlalchemy.exc import IntegrityError

from app.core.database import get_session_factory
from app.core.events import (
    EVENT_GROUP_CHANGED,
    EVENT_USER_UPSERTED,
    GROUP_MASTERS,
    OutboxEvent,
)
from app.modules.masters.models import MasterProfile
from app.modules.users.models import User, UserRole
from scripts import seed, set_role
from tests.helpers import auth_headers, cleanup_range, login_user, sent_data

pytestmark = pytest.mark.asyncio

BAND_MIN, BAND_MAX = 80100, 80139

TID_NEW = 80100
TID_VERIFY = 80101
TID_ADMIN = 80102
TID_SELF = 80103
TID_SUSPEND = 80104
TID_MARKER = 80105
TID_MAKE = 80106
TID_KEEPER = 80107
TID_CLI = 80108
TID_SEED = 80109
TID_SWITCH = 80110
TID_FORM = 80111
TID_FILL_PLAIN = 80112
TID_FILL_MASTER = 80113
TID_FILL_ADMIN = 80114
TID_FILL_MARKER = 80115
TID_FILL_PENDING = 80116

_MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "migrations"
    / "versions"
    / "2026_12_12_be324a1b2c3d_users_comms_roles.py"
)


def _apply_body(name: str) -> dict:
    return {
        "profile": {
            "display_name": name,
            "email": "roles@test.com",
            "phone": "+1234567890",
        },
        "experience": {
            "methods": ["meditation"],
            "experience_years": 5,
            "bio": "comms roles test master",
            "certifications": [],
        },
        "documents": [],
    }


async def _band_ids(session) -> list[UUID]:
    result = await session.execute(
        select(User.id).where(User.telegram_id.between(BAND_MIN, BAND_MAX))
    )
    return list(result.scalars().all())


@pytest.fixture(autouse=True)
async def _clean_band(db_session):
    """The band's capabilities, roles and outbox rows, before and after.

    cleanup_range resets the role and deletes the profiles; the roles of the
    snapshot follow the capabilities, so they are reset here too (a direct
    write: the band's state, not a change of a person).
    """

    async def _drain() -> None:
        ids = [str(uid) for uid in await _band_ids(db_session)]
        await cleanup_range(db_session, BAND_MIN, BAND_MAX)
        await db_session.execute(
            update(User)
            .where(User.telegram_id.between(BAND_MIN, BAND_MAX))
            .values(comms_roles=["user"], credentials={})
        )
        if ids:
            recipient = OutboxEvent.payload["recipient_id"].astext
            operator = OutboxEvent.payload["operator_id"].astext
            await db_session.execute(
                delete(OutboxEvent).where(
                    or_(recipient.in_(ids), operator.in_(ids))
                )
            )
        await db_session.commit()

    await _drain()
    yield
    await db_session.rollback()
    await _drain()


async def _events(uid: UUID | str) -> list[OutboxEvent]:
    async with get_session_factory()() as s:
        recipient = OutboxEvent.payload["recipient_id"].astext
        result = await s.execute(
            select(OutboxEvent)
            .where(recipient == str(uid))
            .order_by(OutboxEvent.id)
        )
        return list(result.scalars().all())


async def _snapshots(uid: UUID | str) -> list[dict]:
    return [
        sent_data(e)
        for e in await _events(uid)
        if e.event_type == EVENT_USER_UPSERTED
    ]


async def _row(uid: UUID | str) -> User:
    async with get_session_factory()() as s:
        return (
            await s.execute(select(User).where(User.id == UUID(str(uid))))
        ).scalar_one()


async def _login(client, tid: int) -> tuple[str, str]:
    auth = await login_user(client, telegram_id=tid, first_name="Roles")
    return auth["user"]["id"], auth["session_token"]


async def _admin(client, tid: int) -> str:
    """An admin through setrole (the capability's own path): its roles
    are written as a person's are, not poked into the row."""
    uid, token = await _login(client, tid)
    async with get_session_factory()() as s:
        user = await s.get(User, UUID(uid))
        await set_role.to_admin(s, user, assume_yes=True)
        await s.commit()
    return token


async def _verified_by_admin(client, tid: int, admin_token: str) -> tuple[str, str]:
    uid, token = await _login(client, tid)
    resp = await client.post(
        "/api/v1/masters/apply",
        headers=auth_headers(token),
        json=_apply_body("Roles Master"),
    )
    assert resp.status_code in (200, 201), resp.text
    resp = await client.post(
        f"/api/v1/admin/masters/{uid}/verify",
        headers=auth_headers(admin_token),
        json={"notes": "ok"},
    )
    assert resp.status_code == 200, resp.text
    return uid, token


def _assert_new_version(before: dict, after: dict) -> None:
    assert after["version"] > before["version"], (before, after)


# ---------------------------------------------------------------------------
# Every account
# ---------------------------------------------------------------------------


async def test_a_new_account_is_a_user_in_its_first_snapshot(client) -> None:
    """PUSTOTA: never [] -- comms reads [] as "no role"; every person has
    `user`."""
    uid, _ = await _login(client, TID_NEW)
    snapshots = await _snapshots(uid)
    assert snapshots and snapshots[-1]["roles"] == ["user"]
    assert (await _row(uid)).comms_roles == ["user"]


# ---------------------------------------------------------------------------
# Each form of a change: a new version, the new roles
# ---------------------------------------------------------------------------


async def test_the_admins_approval_gives_master(client) -> None:
    admin_token = await _admin(client, TID_ADMIN)
    uid, token = await _login(client, TID_VERIFY)
    resp = await client.post(
        "/api/v1/masters/apply",
        headers=auth_headers(token),
        json=_apply_body("Roles Master"),
    )
    assert resp.status_code in (200, 201), resp.text
    before = (await _snapshots(uid))[-1]
    assert before["roles"] == ["user"]  # pending is no capability

    resp = await client.post(
        f"/api/v1/admin/masters/{uid}/verify",
        headers=auth_headers(admin_token),
        json={"notes": "ok"},
    )
    assert resp.status_code == 200, resp.text
    after = (await _snapshots(uid))[-1]
    assert after["roles"] == ["master", "user"]
    _assert_new_version(before, after)
    assert (await _row(uid)).snapshot_version == after["version"]


async def test_the_self_approval_gives_master(client) -> None:
    """A role-master account with no profile applies and is verified at
    once (masters/service.py, self-provision)."""
    uid, token = await _login(client, TID_SELF)
    async with get_session_factory()() as s:
        await s.execute(
            update(User)
            .where(User.id == UUID(uid))
            .values(role=UserRole.MASTER.value)
        )
        await s.commit()
    before = (await _snapshots(uid))[-1]

    resp = await client.post(
        "/api/v1/masters/apply",
        headers=auth_headers(token),
        json=_apply_body("Self Master"),
    )
    assert resp.status_code in (200, 201), resp.text
    after = (await _snapshots(uid))[-1]
    assert after["roles"] == ["master", "user"]
    _assert_new_version(before, after)


async def test_the_suspension_takes_master_away_snapshot_first(client) -> None:
    """NEKHVATKA: the last capability gone leaves ["user"]. And the drop now
    sends a snapshot, BEFORE the membership: up to BE-324 a drop sent the
    membership alone."""
    admin_token = await _admin(client, TID_ADMIN)
    uid, _ = await _verified_by_admin(client, TID_SUSPEND, admin_token)
    before = (await _snapshots(uid))[-1]
    assert before["roles"] == ["master", "user"]

    resp = await client.post(
        f"/api/v1/admin/masters/{uid}/revoke",
        headers=auth_headers(admin_token),
    )
    assert resp.status_code == 200, resp.text
    events = await _events(uid)
    after = sent_data([e for e in events if e.event_type == EVENT_USER_UPSERTED][-1])
    assert after["roles"] == ["user"]
    _assert_new_version(before, after)
    leave = [
        e
        for e in events
        if e.event_type == EVENT_GROUP_CHANGED
        and e.payload["group_key"] == GROUP_MASTERS
        and e.payload["member"] is False
    ]
    assert len(leave) == 1
    drop_snapshot = max(
        e.id
        for e in events
        if e.event_type == EVENT_USER_UPSERTED and e.id < leave[0].id
    )
    assert sent_data(next(e for e in events if e.id == drop_snapshot))["roles"] == [
        "user"
    ]


async def test_suspending_a_master_with_the_admin_marker_takes_both(client) -> None:
    """An admin who switched into master mode and self-provisioned holds
    master and admin (the marker); the suspension clears the marker too --
    two drops, two new versions, ["user"] at the end."""
    keeper_token = await _admin(client, TID_KEEPER)  # the roster keeps a holder
    token = await _admin(client, TID_MARKER)
    uid = (await login_user(client, telegram_id=TID_MARKER))["user"]["id"]
    resp = await client.post(
        "/api/v1/users/me/role",
        headers=auth_headers(token),
        json={"role": "master"},
    )
    assert resp.status_code == 200, resp.text
    resp = await client.post(
        "/api/v1/masters/apply",
        headers=auth_headers(token),
        json=_apply_body("Marker Master"),
    )
    assert resp.status_code in (200, 201), resp.text
    before = (await _snapshots(uid))[-1]
    assert before["roles"] == ["admin", "master", "user"]

    resp = await client.post(
        f"/api/v1/admin/masters/{uid}/revoke",
        headers=auth_headers(keeper_token),
    )
    assert resp.status_code == 200, resp.text
    snapshots = await _snapshots(uid)
    dropped = snapshots[-2:]
    assert [s["roles"] for s in dropped] == [["admin", "user"], ["user"]]
    assert before["version"] < dropped[0]["version"] < dropped[1]["version"]


async def test_the_admins_make_master_gives_master_and_takes_admin(client) -> None:
    keeper_token = await _admin(client, TID_KEEPER)
    await _admin(client, TID_MAKE)
    uid = (await login_user(client, telegram_id=TID_MAKE))["user"]["id"]
    before = (await _snapshots(uid))[-1]
    assert before["roles"] == ["admin", "user"]

    resp = await client.post(
        f"/api/v1/admin/users/{uid}/make-master",
        headers=auth_headers(keeper_token),
    )
    assert resp.status_code == 200, resp.text
    snapshots = await _snapshots(uid)
    assert [s["roles"] for s in snapshots[-2:]] == [
        ["admin", "master", "user"],
        ["master", "user"],
    ]
    _assert_new_version(before, snapshots[-2])
    _assert_new_version(snapshots[-2], snapshots[-1])


async def test_setrole_round_trip(client, db_session) -> None:
    """to_admin, to_user: each a new version with its roles.

    The trip had a to_master step between them (admin, master, user, then
    master, user), right while setrole made masters. BE-384 took the master
    role out of setrole -- masters come from the console -- so the trip is
    the two steps the command has."""
    await _admin(client, TID_KEEPER)
    uid, _ = await _login(client, TID_CLI)
    user = (
        await db_session.execute(select(User).where(User.id == UUID(uid)))
    ).scalar_one()
    seen = [(await _snapshots(uid))[-1]]
    for step, roles in (
        (set_role.to_admin, [["admin", "user"]]),
        (set_role.to_user, [["user"]]),
    ):
        assert await step(db_session, user, assume_yes=True)
        await db_session.commit()
        new = (await _snapshots(uid))[len(seen) :]
        assert [s["roles"] for s in new] == roles, step.__name__
        for snapshot in new:
            _assert_new_version(seen[-1], snapshot)
            seen.append(snapshot)


async def test_setrole_repeated_is_the_same_version(client, db_session) -> None:
    """POVTOR: a second to_admin changes no capability -- no snapshot, the
    version where it was, admin once."""
    uid, _ = await _login(client, TID_CLI)
    user = (
        await db_session.execute(select(User).where(User.id == UUID(uid)))
    ).scalar_one()
    assert await set_role.to_admin(db_session, user, assume_yes=True)
    await db_session.commit()
    count = len(await _snapshots(uid))
    version = (await _row(uid)).snapshot_version

    assert not await set_role.to_admin(db_session, user, assume_yes=True)
    await db_session.commit()
    assert len(await _snapshots(uid)) == count
    row = await _row(uid)
    assert row.snapshot_version == version
    assert row.comms_roles == ["admin", "user"]


async def test_the_seed_gives_master(client) -> None:
    uid, _ = await _login(client, TID_SEED)
    before = (await _snapshots(uid))[-1]
    async with get_session_factory()() as s:
        await seed.ensure_master(
            s,
            {
                "key": "m",
                "telegram_id": TID_SEED,
                "display_name": "Seed Master",
                "bio": "bio",
                "methods": ["meditation — presence"],
                "experience_years": 1,
            },
        )
        await s.commit()
    after = (await _snapshots(uid))[-1]
    assert after["roles"] == ["master", "user"]
    _assert_new_version(before, after)


# ---------------------------------------------------------------------------
# No change of capability: the same version, no snapshot
# ---------------------------------------------------------------------------


async def test_the_switch_of_the_mode_changes_no_role(client) -> None:
    """The pair of the owner's ruling: roles are capabilities, the mode is
    the UI's -- master -> user -> master leaves the version and sends no
    snapshot."""
    admin_token = await _admin(client, TID_ADMIN)
    uid, token = await _verified_by_admin(client, TID_SWITCH, admin_token)
    count = len(await _snapshots(uid))
    version = (await _row(uid)).snapshot_version
    for mode in ("master", "user", "master"):
        resp = await client.post(
            "/api/v1/users/me/role",
            headers=auth_headers(token),
            json={"role": mode},
        )
        assert resp.status_code == 200, resp.text
    assert len(await _snapshots(uid)) == count
    row = await _row(uid)
    assert row.snapshot_version == version
    assert row.comms_roles == ["master", "user"]


# ---------------------------------------------------------------------------
# The column's form
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "roles",
    [
        pytest.param([], id="empty"),
        pytest.param(["admin"], id="without-user"),
        pytest.param(["owner", "user"], id="unknown-name"),
    ],
)
async def test_the_column_refuses_a_list_comms_must_not_get(client, roles) -> None:
    """ck_users_comms_roles: `user` always, no other name than the three --
    [] would read as "no role" in comms, and a name velo has no capability
    for is a right nobody granted."""
    uid, _ = await _login(client, TID_FORM)
    async with get_session_factory()() as s:
        with pytest.raises(IntegrityError):
            await s.execute(
                update(User)
                .where(User.id == UUID(uid))
                .values(comms_roles=roles)
            )
        await s.rollback()


# ---------------------------------------------------------------------------
# The migration's fill
# ---------------------------------------------------------------------------


def _migration_fill() -> str:
    spec = importlib.util.spec_from_file_location("be324_migration", _MIGRATION)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module._FILL


async def test_the_fill_reads_the_capabilities_and_raises_every_version(
    client,
) -> None:
    """be324a1b2c3d fills the column from the capabilities as the live code
    reads them, NULL -> a list on every row, so the trigger raises every
    version (an equal version with roles would be a conflict in comms).
    The column's form is lifted inside one transaction, rolled back."""
    ids: dict[str, str] = {}
    for key, tid in (
        ("plain", TID_FILL_PLAIN),
        ("master", TID_FILL_MASTER),
        ("admin", TID_FILL_ADMIN),
        ("marker", TID_FILL_MARKER),
        ("pending", TID_FILL_PENDING),
    ):
        ids[key] = (await _login(client, tid))[0]
    async with get_session_factory()() as s:
        await s.execute(
            update(User)
            .where(User.id == UUID(ids["admin"]))
            .values(role=UserRole.ADMIN.value)
        )
        await s.execute(
            update(User)
            .where(User.id == UUID(ids["marker"]))
            .values(credentials={"role_switch": {"home_role": "admin"}})
        )
        s.add(
            MasterProfile(
                user_id=UUID(ids["master"]),
                data={"account": {"status": "verified"}},
            )
        )
        s.add(
            MasterProfile(
                user_id=UUID(ids["pending"]),
                data={"account": {"status": "pending"}},
            )
        )
        await s.commit()

    async with get_session_factory()() as s:
        before = dict(
            (await s.execute(select(User.id, User.snapshot_version))).all()
        )
        await s.execute(text("ALTER TABLE users DROP CONSTRAINT ck_users_comms_roles"))
        await s.execute(text("ALTER TABLE users ALTER comms_roles DROP NOT NULL"))
        await s.execute(text("UPDATE users SET comms_roles = NULL"))
        version_null = dict(
            (await s.execute(select(User.id, User.snapshot_version))).all()
        )
        await s.execute(text(_migration_fill()))
        after = dict(
            (await s.execute(select(User.id, User.snapshot_version))).all()
        )
        roles = dict(
            (
                await s.execute(
                    select(User.id, User.comms_roles).where(
                        User.id.in_([UUID(v) for v in ids.values()])
                    )
                )
            ).all()
        )
        await s.rollback()

    assert {k: roles[UUID(v)] for k, v in ids.items()} == {
        "plain": ["user"],
        "master": ["master", "user"],
        "admin": ["admin", "user"],
        "marker": ["admin", "user"],
        "pending": ["user"],
    }
    assert after.keys() == before.keys()
    assert all(after[uid] > version_null[uid] for uid in after), "every version rose"
    assert (await _row(ids["plain"])).comms_roles == ["user"]  # rolled back
