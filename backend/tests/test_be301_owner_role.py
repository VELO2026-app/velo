"""BE-301 -- the owner: everything an admin may, plus the money.

Owner ruling 07.12: two operator roles. `admin` and `owner` both hold the
admin capability (get_current_admin, group:admins, the support roster);
the money -- the routes behind get_current_owner and the fields listed in
admin/owner_money.py -- is the owner's alone. The role is the current
mode: an owner switched to user or master sees no money and no console.
The owner's role is changed only by the setrole verb.

States (the gate's table): owner, admin, master, student, owner in user
mode, owner in master mode, nobody -- on a financial and on a
non-financial operator route, plus the money inside the shared answers;
and the owner where velo asks "is this an operator" outside the operator
routes: the support roster, the chat list, the closed-school isolation.

The doubles, by input:
  role + marker  -- REPEAT: owner -> user -> owner -> master -> owner, the
                    marker after each step; setrole O twice.
                    EMPTY: no marker; no role_switch block.
                    WRONG FORM: a marker "OWNER", "superadmin", a non-dict
                    role_switch -- no home; a marker sent through
                    PATCH /users/me grants nothing.
  routes         -- the owner-only set is exactly the six money routes; no
                    operator route answers a money field outside the list,
                    and every listed field exists and is nullable.

Band: telegram_id 88880-88899 (tests/telegram_id_bands.py).
"""

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.routing import APIRoute
from httpx import AsyncClient
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.main import app
from app.modules.admin.owner_money import OWNER_MONEY_FIELDS
from app.modules.auth.dependencies import get_current_admin, get_current_owner
from app.modules.chats.models import ChatThread
from app.modules.masters.models import MasterProfile
from app.modules.payments.service import record_master_ledger, record_user_ledger
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.schools.models import School, SchoolMember, SchoolMemberKind
from app.modules.support.models import TOPICS, SupportThread, SupportTicket
from app.modules.users.models import OPERATOR_ROLES, User, UserRole
from app.modules.users.schemas import (
    derive_allowed_roles,
    has_admin_capability,
    has_owner_role,
    operator_home,
)
from app.modules.users.service import admin_capability_clause
from scripts import set_role
from tests.helpers import auth_headers, full_cleanup_range, login_user

BAND_MIN, BAND_MAX = 88880, 88899

_OWNER = BAND_MIN
_ADMIN = BAND_MIN + 1
_MASTER = BAND_MIN + 2
_STUDENT = BAND_MIN + 3
_OWNER_AWAY = BAND_MIN + 4  # an owner switched to user mode
_OWNER_MASTER = BAND_MIN + 5  # an owner switched to master mode
_CLI = BAND_MIN + 6
_CURATOR = BAND_MIN + 7
_OUTSIDER = BAND_MIN + 8
_PEER = BAND_MIN + 9

ROLE_URL = "/api/v1/users/me/role"
ME_URL = "/api/v1/users/me"

# The money routes: owner-only as a whole (gate answer 08.12).
OWNER_ROUTES = {
    ("GET", "/api/v1/admin/withdrawals"),
    ("POST", "/api/v1/admin/withdrawals/{withdrawal_id}/approve"),
    ("POST", "/api/v1/admin/withdrawals/{withdrawal_id}/reject"),
    ("GET", "/api/v1/admin/promos"),
    ("POST", "/api/v1/admin/promos"),
    ("PATCH", "/api/v1/admin/promos/{promo_id}/deactivate"),
    ("GET", "/api/v1/admin/revenue"),
}

# The names a money field goes by (the gate's search), word by word of the
# snake_case name: `fee` and `paid` whole (feedback_rate_pct is no money),
# the rest as stems (pending_withdrawals, earned_cents). `rate` is not
# money: the engagement rates are percentages of people.
_MONEY_WORDS = frozenset({"fee", "fees", "paid"})
_MONEY_STEMS = (
    "cents", "price", "revenue", "commission", "balance", "amount", "payout",
    "withdraw", "wallet", "income", "earn", "money", "refund", "ledger",
    "promo", "discount", "currency", "purchase", "invoice",
)


def _is_money(field: str) -> bool:
    words = field.lower().split("_")
    return any(w in _MONEY_WORDS or w.startswith(_MONEY_STEMS) for w in words)


@pytest.fixture(autouse=True)
async def _clean(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


async def _person(
    client: AsyncClient,
    tid: int,
    role: UserRole,
    *,
    home: UserRole | None = None,
    verified_master: bool = False,
) -> tuple[UUID, str]:
    """A signed-in account of `role`, with the round-trip marker `home`."""
    auth = await login_user(client, telegram_id=tid, first_name=f"P{tid}")
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        credentials = (
            {"role_switch": {"home_role": home.value}} if home is not None else {}
        )
        await s.execute(
            update(User)
            .where(User.id == uid)
            .values(role=role.value, credentials=credentials)
        )
        if verified_master:
            s.add(
                MasterProfile(
                    user_id=uid,
                    data={
                        "account": {"status": "verified"},
                        "profile": {"display_name": f"Master {tid}"},
                        "availability": {"is_accepting": True},
                    },
                )
            )
        await s.commit()
    return uid, auth["session_token"]


async def _row(uid: UUID) -> User:
    async with get_session_factory()() as s:
        return (await s.execute(select(User).where(User.id == uid))).scalar_one()


async def _everyone(client: AsyncClient) -> dict[str, str]:
    """A token per state of the gate's table."""
    return {
        "owner": (await _person(client, _OWNER, UserRole.OWNER))[1],
        "admin": (await _person(client, _ADMIN, UserRole.ADMIN))[1],
        "master": (
            await _person(client, _MASTER, UserRole.MASTER, verified_master=True)
        )[1],
        "student": (await _person(client, _STUDENT, UserRole.USER))[1],
        "owner_as_user": (
            await _person(client, _OWNER_AWAY, UserRole.USER, home=UserRole.OWNER)
        )[1],
        "owner_as_master": (
            await _person(
                client, _OWNER_MASTER, UserRole.MASTER,
                home=UserRole.OWNER, verified_master=True,
            )
        )[1],
    }


def _routes() -> list[tuple[str, APIRoute]]:
    """Every APIRoute of the app with its full path, through the included
    routers (FastAPI keeps an included router whole, behind a wrapper)."""
    found: list[tuple[str, APIRoute]] = []

    def walk(routes, prefix: str) -> None:
        for r in routes:
            if isinstance(r, APIRoute):
                found.append((prefix + r.path, r))
                continue
            original = getattr(r, "original_router", None)
            if original is not None:
                context = getattr(r, "include_context", None)
                walk(original.routes, prefix + (getattr(context, "prefix", "") or ""))

    walk(app.routes, "")
    return found


def _calls(dependant) -> set:
    calls = set()
    for d in dependant.dependencies:
        calls.add(d.call)
        calls |= _calls(d)
    return calls


def _guarded_by(dependency) -> set[tuple[str, str]]:
    return {
        (method, path)
        for path, r in _routes()
        if dependency in _calls(r.dependant)
        for method in r.methods - {"HEAD"}
    }


# ---------------------------------------------------------------------------
# 1. The role and its capabilities (no database)
# ---------------------------------------------------------------------------


def test_the_operator_roles_are_admin_and_owner() -> None:
    assert frozenset({UserRole.ADMIN, UserRole.OWNER}) == OPERATOR_ROLES
    assert UserRole("owner") is UserRole.OWNER


@pytest.mark.parametrize(
    ("credentials", "home"),
    [
        (None, None),
        ({}, None),
        ({"role_switch": "owner"}, None),
        ({"role_switch": {}}, None),
        ({"role_switch": {"home_role": "owner"}}, UserRole.OWNER),
        ({"role_switch": {"home_role": "admin"}}, UserRole.ADMIN),
        ({"role_switch": {"home_role": "OWNER"}}, None),
        ({"role_switch": {"home_role": "superadmin"}}, None),
        ({"role_switch": {"home_role": "master"}}, None),
    ],
)
def test_the_home_is_an_operator_role_or_nothing(credentials, home) -> None:
    assert operator_home(credentials) == home


@pytest.mark.parametrize(
    ("role", "credentials", "admin_capability", "owner_role"),
    [
        ("owner", {}, True, True),
        ("admin", {}, True, False),
        ("user", {"role_switch": {"home_role": "owner"}}, True, True),
        ("master", {"role_switch": {"home_role": "owner"}}, True, True),
        ("user", {"role_switch": {"home_role": "admin"}}, True, False),
        ("master", {}, False, False),
        ("user", {}, False, False),
        ("user", {"role_switch": {"home_role": "superadmin"}}, False, False),
    ],
)
def test_capabilities(role, credentials, admin_capability, owner_role) -> None:
    assert has_admin_capability(role, credentials) is admin_capability
    assert has_owner_role(role, credentials) is owner_role


@pytest.mark.parametrize(
    ("role", "master", "home", "allowed"),
    [
        ("owner", False, None, ["user", "master", "owner"]),
        ("user", False, UserRole.OWNER, ["user", "master", "owner"]),
        ("master", True, UserRole.OWNER, ["user", "master", "owner"]),
        ("admin", False, None, ["user", "master", "admin"]),
        ("user", False, UserRole.ADMIN, ["user", "master", "admin"]),
        ("master", True, None, ["user", "master"]),
        ("user", False, None, ["user"]),
    ],
)
def test_an_operator_comes_home_and_reaches_no_other_operator_role(
    role, master, home, allowed,
) -> None:
    """OPERATOR-NEVER-TARGET: the owner never switches to admin, nor an
    admin to owner -- each comes back only to its own role."""
    got = derive_allowed_roles(role, master, home=home)
    assert [r.value for r in got] == allowed


@pytest.mark.parametrize("raw", ["O", "o", "owner", " Owner "])
def test_setrole_spells_the_owner_o(raw: str) -> None:
    assert set_role.normalize_role(raw) is UserRole.OWNER


def test_setrole_refuses_an_unknown_letter() -> None:
    with pytest.raises(ValueError, match="O/A/M/U"):
        set_role.normalize_role("X")


# ---------------------------------------------------------------------------
# 2. The routes (no database)
# ---------------------------------------------------------------------------


def test_the_owner_only_routes_are_exactly_the_money_routes() -> None:
    assert _guarded_by(get_current_owner) == OWNER_ROUTES


def test_no_operator_route_answers_money_outside_the_list() -> None:
    """Every route an admin reaches (get_current_admin, not the owner's):
    each field of its 2xx answer named like money is in OWNER_MONEY_FIELDS
    for its schema -- and so answered null to an admin."""
    spec = app.openapi()
    components = spec["components"]["schemas"]

    def refs(node):
        if isinstance(node, dict):
            if "$ref" in node:
                yield node["$ref"].split("/")[-1]
            for value in node.values():
                yield from refs(value)
        elif isinstance(node, list):
            for value in node:
                yield from refs(value)

    def money_fields(name: str, seen: set[str]):
        if name in seen:
            return
        seen.add(name)
        for field, schema in (components[name].get("properties") or {}).items():
            if _is_money(field):
                yield name, field
            for sub in refs(schema):
                yield from money_fields(sub, seen)

    admin_routes = _guarded_by(get_current_admin) - _guarded_by(get_current_owner)
    assert len(admin_routes) > 40, "the walk found the operator routes"
    leaks = []
    for method, path in sorted(admin_routes):
        operation = spec["paths"][path][method.lower()]
        for code, answer in operation["responses"].items():
            if not code.startswith("2"):
                continue
            for root in refs(answer):
                for schema, field in money_fields(root, set()):
                    if field not in OWNER_MONEY_FIELDS.get(schema, ()):
                        leaks.append(f"{method} {path}: {schema}.{field}")
    assert leaks == []


def test_every_listed_money_field_exists_and_is_nullable() -> None:
    """The pair of the test above: the list names real fields that can
    carry the null."""
    components = app.openapi()["components"]["schemas"]
    assert OWNER_MONEY_FIELDS
    for schema, fields in OWNER_MONEY_FIELDS.items():
        properties = components[schema]["properties"]
        for field in fields:
            types = {t.get("type") for t in properties[field].get("anyOf", [])}
            assert {"integer", "null"} <= types, f"{schema}.{field}"


def test_the_overview_carries_no_money() -> None:
    fields = app.openapi()["components"]["schemas"]["AdminStatsOverviewResponse"][
        "properties"
    ]
    assert [f for f in fields if _is_money(f)] == []
    assert "practices_count" in fields


# ---------------------------------------------------------------------------
# 3. Who reaches what
# ---------------------------------------------------------------------------

_MONEY_READS = [
    "/api/v1/admin/withdrawals",
    "/api/v1/admin/promos",
    "/api/v1/admin/revenue",
]

_STATUS = {
    "owner": 200,
    "admin": 403,
    "master": 403,
    "student": 403,
    "owner_as_user": 403,
    "owner_as_master": 403,
}


async def test_the_money_routes_answer_the_owner_alone(client: AsyncClient) -> None:
    tokens = await _everyone(client)
    for url in _MONEY_READS:
        for who, token in tokens.items():
            resp = await client.get(url, headers=auth_headers(token))
            assert resp.status_code == _STATUS[who], (url, who, resp.text)
            if who == "admin":
                assert resp.json()["error"] == "owner_access_required"
        assert (await client.get(url)).status_code == 401


async def test_an_admin_creates_no_promo_and_approves_no_payout(
    client: AsyncClient,
) -> None:
    _, admin = await _person(client, _ADMIN, UserRole.ADMIN)
    created = await client.post(
        "/api/v1/admin/promos",
        json={"code": "BE301ADMIN", "discount_percent": 10},
        headers=auth_headers(admin),
    )
    assert created.status_code == 403
    assert created.json()["error"] == "owner_access_required"
    approved = await client.post(
        "/api/v1/admin/withdrawals/00000000-0000-0000-0000-000000000000/approve",
        json={},
        headers=auth_headers(admin),
    )
    assert approved.status_code == 403


async def test_an_operator_route_answers_owner_and_admin_alike(
    client: AsyncClient,
) -> None:
    tokens = await _everyone(client)
    expected = {
        "owner": 200,
        "admin": 200,
        "master": 403,
        "student": 403,
        "owner_as_user": 403,
        "owner_as_master": 403,
    }
    for who, token in tokens.items():
        resp = await client.get(
            "/api/v1/admin/stats/overview", headers=auth_headers(token),
        )
        assert resp.status_code == expected[who], (who, resp.text)


# ---------------------------------------------------------------------------
# 4. The money inside the shared answers
# ---------------------------------------------------------------------------


async def _master_with_money(client: AsyncClient) -> UUID:
    uid, _ = await _person(client, _MASTER, UserRole.MASTER, verified_master=True)
    async with get_session_factory()() as s:
        await record_master_ledger(
            user_id=uid, amount_cents=7000, reason="test_credit",
            is_frozen=False, session=s,
        )
        await record_master_ledger(
            user_id=uid, amount_cents=3000, reason="test_credit",
            is_frozen=True, session=s,
        )
        await record_user_ledger(
            user_id=uid, amount_cents=1200, reason="test:credit", session=s,
        )
        await s.commit()
    return uid


async def test_the_owner_sees_the_sums_an_admin_gets_null(
    client: AsyncClient,
) -> None:
    master = await _master_with_money(client)
    _, owner = await _person(client, _OWNER, UserRole.OWNER)
    _, admin = await _person(client, _ADMIN, UserRole.ADMIN)

    async def read(token: str) -> dict:
        detail = await client.get(
            f"/api/v1/admin/masters/{master}", headers=auth_headers(token),
        )
        listed = await client.get(
            "/api/v1/admin/masters/list?limit=100", headers=auth_headers(token),
        )
        preview = await client.get(
            f"/api/v1/admin/masters/{master}/revoke-preview",
            headers=auth_headers(token),
        )
        users = await client.get(
            "/api/v1/admin/users?limit=100", headers=auth_headers(token),
        )
        for resp in (detail, listed, preview, users):
            assert resp.status_code == 200, resp.text
        item = next(i for i in listed.json()["items"] if i["id"] == str(master))
        account = next(i for i in users.json()["items"] if i["id"] == str(master))
        return {
            "detail": detail.json()["available_cents"],
            "list": item["available_cents"],
            "preview": {
                k: preview.json()[k]
                for k in ("available_cents", "frozen_cents", "pending_withdrawals",
                          "has_warnings")
            },
            "balance": account["balance_cents"],
        }

    assert await read(owner) == {
        # The detail never filled the field (get_master_by_id leaves it to
        # the list); it is listed because the schema carries it.
        "detail": None,
        "list": 7000,
        "preview": {
            "available_cents": 7000, "frozen_cents": 3000,
            "pending_withdrawals": 0, "has_warnings": True,
        },
        "balance": 1200,
    }
    assert await read(admin) == {
        "detail": None,
        "list": None,
        # has_warnings still counts the money: the admin knows there is
        # something, without the sums (owner ruling 08.12).
        "preview": {
            "available_cents": None, "frozen_cents": None,
            "pending_withdrawals": None, "has_warnings": True,
        },
        "balance": None,
    }


async def test_the_person_s_own_balance_is_not_touched(client: AsyncClient) -> None:
    """/users/me keeps UserResponse: an admin's own balance is a number."""
    uid, admin = await _person(client, _ADMIN, UserRole.ADMIN)
    async with get_session_factory()() as s:
        await record_user_ledger(
            user_id=uid, amount_cents=500, reason="test:credit", session=s,
        )
        await s.commit()
    me = await client.get(ME_URL, headers=auth_headers(admin))
    assert me.json()["balance_cents"] == 500


# ---------------------------------------------------------------------------
# 5. The switch, the marker and who may change the owner's role
# ---------------------------------------------------------------------------


async def test_the_owner_goes_round_and_comes_home(client: AsyncClient) -> None:
    uid, owner = await _person(client, _OWNER, UserRole.OWNER)

    for target, home in [
        ("user", "owner"),
        ("owner", None),
        ("master", "owner"),
        ("owner", None),
        ("user", "owner"),
        ("owner", None),
    ]:
        resp = await client.post(
            ROLE_URL, json={"role": target}, headers=auth_headers(owner),
        )
        assert resp.status_code == 200, (target, resp.text)
        assert resp.json()["role_switch"]["allowed_roles"] == [
            "user", "master", "owner",
        ]
        row = await _row(uid)
        assert row.role == target
        assert (row.credentials.get("role_switch") or {}).get("home_role") == home

    to_admin = await client.post(
        ROLE_URL, json={"role": "admin"}, headers=auth_headers(owner),
    )
    assert to_admin.status_code == 403
    assert (await _row(uid)).role == "owner"


async def test_nobody_switches_into_the_owner(client: AsyncClient) -> None:
    for tid, role, home in [
        (_ADMIN, UserRole.ADMIN, None),
        (_OWNER_AWAY, UserRole.USER, UserRole.ADMIN),
        (_STUDENT, UserRole.USER, None),
    ]:
        uid, token = await _person(client, tid, role, home=home)
        resp = await client.post(
            ROLE_URL, json={"role": "owner"}, headers=auth_headers(token),
        )
        assert resp.status_code == 403, (tid, resp.text)
        assert (await _row(uid)).role == role.value


async def test_a_marker_sent_by_the_client_grants_nothing(
    client: AsyncClient,
) -> None:
    uid, token = await _person(client, _STUDENT, UserRole.USER)
    patched = await client.patch(
        ME_URL,
        json={"role_switch": {"home_role": "owner"}, "bio": "x"},
        headers=auth_headers(token),
    )
    assert patched.status_code == 200
    assert operator_home((await _row(uid)).credentials) is None
    resp = await client.post(
        ROLE_URL, json={"role": "owner"}, headers=auth_headers(token),
    )
    assert resp.status_code == 403


@pytest.mark.parametrize(
    ("role", "home"),
    [(UserRole.OWNER, None), (UserRole.USER, UserRole.OWNER)],
)
async def test_an_admin_cannot_make_the_owner_a_master(
    client: AsyncClient, role: UserRole, home: UserRole | None,
) -> None:
    target, _ = await _person(client, _OWNER, role, home=home)
    _, admin = await _person(client, _ADMIN, UserRole.ADMIN)
    resp = await client.post(
        f"/api/v1/admin/users/{target}/make-master", headers=auth_headers(admin),
    )
    assert resp.status_code == 403
    assert resp.json()["error"] == "owner_account"
    row = await _row(target)
    assert (row.role, operator_home(row.credentials)) == (role.value, home)


async def test_a_revoke_of_the_owner_s_master_side_keeps_the_owner(
    client: AsyncClient,
) -> None:
    owner, owner_token = await _person(
        client, _OWNER_MASTER, UserRole.MASTER,
        home=UserRole.OWNER, verified_master=True,
    )
    _, admin = await _person(client, _ADMIN, UserRole.ADMIN)
    resp = await client.post(
        f"/api/v1/admin/masters/{owner}/revoke", headers=auth_headers(admin),
    )
    assert resp.status_code == 200, resp.text
    row = await _row(owner)
    assert row.role == "user"
    assert operator_home(row.credentials) is UserRole.OWNER
    back = await client.post(
        ROLE_URL, json={"role": "owner"}, headers=auth_headers(owner_token),
    )
    assert back.status_code == 200
    assert (await _row(owner)).role == "owner"


# ---------------------------------------------------------------------------
# 6. The setrole verb and the roster's SQL twin
# ---------------------------------------------------------------------------


async def test_setrole_makes_and_unmakes_the_owner(client: AsyncClient) -> None:
    uid, _ = await _person(
        client, _CLI, UserRole.USER, home=UserRole.ADMIN,
    )
    factory = get_session_factory()

    async with factory() as s:
        user = await set_role._find_user(s, ("telegram_id", _CLI))
        assert await set_role.to_owner(s, user, True) is True
        await s.commit()
    row = await _row(uid)
    assert (row.role, operator_home(row.credentials)) == ("owner", None)

    async with factory() as s:
        user = await set_role._find_user(s, ("telegram_id", _CLI))
        assert await set_role.to_owner(s, user, True) is False
        await s.commit()

    async with factory() as s:
        user = await set_role._find_user(s, ("telegram_id", _CLI))
        assert await set_role.to_admin(s, user, True) is True
        await s.commit()
    row = await _row(uid)
    assert row.role == "admin"
    assert has_admin_capability(row.role, row.credentials)


async def test_the_roster_clause_reads_the_owner_as_the_predicate_does(
    client: AsyncClient,
) -> None:
    cases = [
        (_OWNER, UserRole.OWNER, None),
        (_OWNER_AWAY, UserRole.USER, UserRole.OWNER),
        (_ADMIN, UserRole.ADMIN, None),
        (_STUDENT, UserRole.USER, None),
    ]
    ids = {}
    for tid, role, home in cases:
        ids[(await _person(client, tid, role, home=home))[0]] = (role, home)
    async with get_session_factory()() as s:
        held = set(
            (
                await s.execute(
                    select(User.id).where(
                        admin_capability_clause(), User.id.in_(list(ids)),
                    )
                )
            ).scalars()
        )
    for uid, (role, home) in ids.items():
        credentials = {"role_switch": {"home_role": home.value}} if home else {}
        assert (uid in held) is has_admin_capability(role.value, credentials)
    assert len(held) == 3


# ---------------------------------------------------------------------------
# 7. The support roster: the owner serves it as an admin does
# ---------------------------------------------------------------------------


async def test_a_ticket_is_handed_to_the_owner_not_to_a_master(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """support assign: "the assignee must be an admin" reads the operator
    roles -- the owner is on the roster (admin capability)."""
    calls: list[str] = []

    async def comms(method: str, path: str, **kw: Any) -> Any:
        calls.append(path)
        return {"id": path.split("/")[4], "assignee": kw["json"]["assignee"]}

    monkeypatch.setattr("app.modules.support.service.comms_request", comms)
    admin, admin_token = await _person(client, _ADMIN, UserRole.ADMIN)
    owner, _ = await _person(client, _OWNER, UserRole.OWNER)
    master, _ = await _person(client, _MASTER, UserRole.MASTER, verified_master=True)
    student, _ = await _person(client, _STUDENT, UserRole.USER)
    thread = uuid4()
    async with get_session_factory()() as s:
        pointer = SupportThread(comms_thread_id=thread, client_user_id=student)
        s.add(pointer)
        await s.flush()
        now = datetime.now(UTC)
        s.add(
            SupportTicket(
                support_thread_id=pointer.id,
                topic="technical",
                category=TOPICS["technical"].category,
                status="open",
                created_at=now,
                status_changed_at=now,
                claimed_by_user_id=admin,
                version=1,
            )
        )
        await s.commit()
    url = f"/api/v1/support/tickets/{thread}/assign"

    refused = await client.post(
        url, json={"assignee": str(master)}, headers=auth_headers(admin_token),
    )
    assert refused.status_code == 422
    assert calls == []

    handed = await client.post(
        url, json={"assignee": str(owner)}, headers=auth_headers(admin_token),
    )
    assert handed.status_code == 200, handed.text
    assert calls == [f"/api/v1/threads/{thread}/assign"]


# ---------------------------------------------------------------------------
# 8. The chat list: an operator's own threads, the owner's too
# ---------------------------------------------------------------------------


async def test_the_owner_lists_their_threads_as_an_operator(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """chats list_chats: an operator's list is the local threads on either
    side of the pair, read without comms' client list. The owner is an
    operator; read as a client, comms' (empty) client list would show none."""
    calls: list[tuple[str, str]] = []

    async def comms(method: str, path: str, **kw: Any) -> Any:
        calls.append((method, path))
        if method == "GET" and path == "/api/v1/threads":
            return {"items": [], "next_cursor": None}
        raise RuntimeError("comms is not up in this test")  # unread: skipped

    monkeypatch.setattr("app.modules.chats.router.comms_request", comms)
    owner, owner_token = await _person(client, _OWNER, UserRole.OWNER)
    peer, _ = await _person(client, _PEER, UserRole.USER)
    thread = uuid4()
    async with get_session_factory()() as s:
        s.add(
            ChatThread(
                comms_thread_id=thread, client_user_id=peer, operator_user_id=owner,
            )
        )
        await s.commit()

    resp = await client.get("/api/v1/chats", headers=auth_headers(owner_token))
    assert resp.status_code == 200, resp.text
    assert [t["id"] for t in resp.json()["threads"]] == [str(thread)]
    assert ("GET", "/api/v1/threads") not in calls


# ---------------------------------------------------------------------------
# 9. A closed school does not hold the owner
# ---------------------------------------------------------------------------


async def _practice(master: UUID, school: UUID | None) -> UUID:
    async with get_session_factory()() as s:
        practice = Practice(
            master_id=master,
            practice_type="live",
            status=PracticeStatus.SCHEDULED.value,
            title="BE301",
            scheduled_at=datetime.now(UTC) + timedelta(days=3),
            duration_minutes=60,
            timezone="UTC",
            is_free=True,
            price_cents=0,
            audience_kind="public",
            school_id=school,
            data={},
        )
        s.add(practice)
        await s.commit()
        return practice.id


async def test_a_closed_school_holds_its_students_but_not_the_owner(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """audience viewer_is_admin: an operator who is a student of a closed
    school still sees every practice -- the owner as the admin. A plain
    student of the same school is held in it (the isolation is live)."""
    monkeypatch.setattr(settings, "option_schools", True)
    curator, _ = await _person(client, _CURATOR, UserRole.MASTER, verified_master=True)
    outsider, _ = await _person(
        client, _OUTSIDER, UserRole.MASTER, verified_master=True,
    )
    owner, owner_token = await _person(client, _OWNER, UserRole.OWNER)
    student, student_token = await _person(client, _PEER, UserRole.USER)
    async with get_session_factory()() as s:
        school = School(curator_user_id=curator, name="BE301 closed", is_closed=True)
        s.add(school)
        await s.flush()
        for uid, kind in [
            (curator, SchoolMemberKind.MASTER),
            (owner, SchoolMemberKind.STUDENT),
            (student, SchoolMemberKind.STUDENT),
        ]:
            s.add(SchoolMember(school_id=school.id, user_id=uid, kind=kind.value))
        await s.commit()
        school_id = school.id
    inside = await _practice(curator, school_id)
    outside = await _practice(outsider, None)

    async def feed(token: str) -> set[UUID]:
        resp = await client.get(
            "/api/v1/practices", params={"limit": 100}, headers=auth_headers(token),
        )
        assert resp.status_code == 200, resp.text
        return {UUID(p["id"]) for p in resp.json()["items"]}

    assert {inside, outside} <= await feed(owner_token)
    held = await feed(student_token)
    assert inside in held and outside not in held
