# =============================================================================
# VELO -- BE-365: the requisites of a company -- its contact, its contract
# =============================================================================
# telegram_id band: 82240-82279 (the plan's band for BE-398 + BE-365, its
# second half; test_be398_admin_acts_for_master.py has the first).
#
# PUT /api/v1/admin/schools/{id}/requisites writes the three at once; the
# school's row (GET /admin/schools, GET /admin/schools/{id}, the answers of
# the writes) carries them. The gate's cells, a test each:
#   - all three written and read back; null clears; empty and blank -> null;
#     the address by the account's rule (check_address: trimmed,
#     lower-cased, 422 address_invalid);
#   - the body's form: each key required, nothing else, the number at most
#     100 after trimming, the day YYYY-MM-DD only;
#   - the same requisites again write no audit row; a change writes one;
#   - any school: an open one, a frozen one; opening or closing a company
#     keeps them (ruling B9);
#   - no such school -> 404 school_not_found; not an admin -> 403.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import date
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditLog
from app.core.database import get_session_factory
from app.modules.masters.models import MasterProfile
from app.modules.schools.models import School
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, fresh_execute, full_cleanup_range, login_user

_TID_MIN = 82240
_TID_MAX = 82279

SCHOOLS = "/api/v1/admin/schools"
EVENT = "school_requisites_set"

FULL = {
    "contact_email": "hr@acme.test",
    "contract_number": "14/2026",
    "contract_date": "2026-06-01",
}
NONE = {"contact_email": None, "contract_number": None, "contract_date": None}


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


async def _person(
    client: AsyncClient, n: int, name: str, *, role: UserRole, profile: str | None,
) -> dict:
    auth = await login_user(client, telegram_id=_TID_MIN + n, first_name=name)
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        (await s.get(User, uid)).role = role.value
        if profile is not None:
            s.add(MasterProfile(user_id=uid, data={
                "account": {"status": profile},
                "profile": {"display_name": "Test Master"},
            }))
        await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


async def _school(curator: dict, name: str, *, closed: bool) -> UUID:
    async with get_session_factory()() as s:
        school = School(curator_user_id=curator["id"], name=name, is_closed=closed)
        s.add(school)
        await s.commit()
        return school.id


@pytest.fixture
async def admin(client: AsyncClient) -> dict:
    return await _person(client, 0, "Olena", role=UserRole.ADMIN, profile=None)


@pytest.fixture
async def curator(client: AsyncClient) -> dict:
    return await _person(client, 1, "Kira", role=UserRole.MASTER, profile="verified")


@pytest.fixture
async def company(curator: dict) -> UUID:
    return await _school(curator, "Acme", closed=True)


async def _put(client: AsyncClient, who: dict, school_id: UUID, body: dict):
    return await client.put(
        f"{SCHOOLS}/{school_id}/requisites", json=body, headers=who["h"],
    )


async def _audits(school_id: UUID) -> list[AuditLog]:
    return list(
        (
            await fresh_execute(
                select(AuditLog)
                .where(AuditLog.event == EVENT, AuditLog.target_id == school_id)
                .order_by(AuditLog.created_at)
            )
        ).scalars()
    )


async def _row(school_id: UUID) -> School:
    return (
        await fresh_execute(select(School).where(School.id == school_id))
    ).scalar_one()


def _requisites(item: dict) -> dict:
    return {k: item[k] for k in FULL}


async def test_all_three_are_written_and_read_back(
    client: AsyncClient, admin: dict, company: UUID,
) -> None:
    resp = await _put(client, admin, company, FULL)
    assert resp.status_code == 200, resp.text
    assert resp.json()["id"] == str(company)
    assert resp.json()["is_closed"] is True
    assert _requisites(resp.json()) == FULL

    row = await _row(company)
    assert (row.contact_email, row.contract_number, row.contract_date) == (
        "hr@acme.test", "14/2026", date(2026, 6, 1),
    )
    card = (await client.get(f"{SCHOOLS}/{company}", headers=admin["h"])).json()
    assert _requisites(card) == FULL
    page = (await client.get(f"{SCHOOLS}?kind=company", headers=admin["h"])).json()
    [listed] = [i for i in page["items"] if i["id"] == str(company)]
    assert _requisites(listed) == FULL

    [audit] = await _audits(company)
    assert (audit.actor_id, audit.actor_type, audit.target_type) == (
        admin["id"], "admin", "school",
    )
    assert audit.data == {"requisites": FULL, "was": NONE}


async def test_a_school_without_requisites_reads_nulls(
    client: AsyncClient, admin: dict, company: UUID,
) -> None:
    card = (await client.get(f"{SCHOOLS}/{company}", headers=admin["h"])).json()
    assert _requisites(card) == NONE


async def test_null_clears_and_empty_or_blank_is_null(
    client: AsyncClient, admin: dict, company: UUID,
) -> None:
    assert (await _put(client, admin, company, FULL)).status_code == 200
    resp = await _put(
        client,
        admin,
        company,
        {"contact_email": "   ", "contract_number": "", "contract_date": None},
    )
    assert resp.status_code == 200, resp.text
    assert _requisites(resp.json()) == NONE
    row = await _row(company)
    assert (row.contact_email, row.contract_number, row.contract_date) == (
        None, None, None,
    )
    assert (await _put(client, admin, company, NONE)).json() == resp.json()


async def test_the_address_is_the_accounts_rule_and_the_number_is_trimmed(
    client: AsyncClient, admin: dict, company: UUID,
) -> None:
    resp = await _put(
        client,
        admin,
        company,
        {**FULL, "contact_email": "  HR@Acme.TEST ", "contract_number": "  7/A  "},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["contact_email"] == "hr@acme.test"
    assert resp.json()["contract_number"] == "7/A"


@pytest.mark.parametrize(
    "address", ["not-an-email", "a b@c.d", "@acme.test", "hr@", "a@b.c, d@e.f"],
)
async def test_an_address_that_is_no_address(
    client: AsyncClient, admin: dict, company: UUID, address: str,
) -> None:
    resp = await _put(client, admin, company, {**FULL, "contact_email": address})
    assert resp.status_code == 422, resp.text
    assert resp.json()["error"] == "address_invalid"
    assert _requisites((await client.get(
        f"{SCHOOLS}/{company}", headers=admin["h"],
    )).json()) == NONE
    assert await _audits(company) == []


@pytest.mark.parametrize(
    "body",
    [
        {**FULL, "contract_date": "01.06.2026"},
        {**FULL, "contract_date": "2026-06-01T00:00:00"},
        {**FULL, "contract_date": 1780272000},
        {**FULL, "contract_date": "2026-02-30"},
        {**FULL, "contract_number": "x" * 101},
        {**FULL, "contact_email": "a" * 321},
        {k: v for k, v in FULL.items() if k != "contract_date"},
        {k: v for k, v in FULL.items() if k != "contact_email"},
        {**FULL, "company_name": "Acme"},
    ],
)
async def test_a_body_not_of_the_form(
    client: AsyncClient, admin: dict, company: UUID, body: dict,
) -> None:
    resp = await _put(client, admin, company, body)
    assert resp.status_code == 422, resp.text
    assert await _audits(company) == []


async def test_a_number_of_one_hundred_after_trimming_is_taken(
    client: AsyncClient, admin: dict, company: UUID,
) -> None:
    resp = await _put(
        client, admin, company, {**FULL, "contract_number": f"  {'x' * 100}  "},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["contract_number"] == "x" * 100


async def test_the_same_requisites_again_write_no_audit(
    client: AsyncClient, admin: dict, company: UUID,
) -> None:
    for _ in range(2):
        assert (await _put(client, admin, company, FULL)).status_code == 200
    assert len(await _audits(company)) == 1
    changed = {**FULL, "contract_number": "15/2026"}
    assert (await _put(client, admin, company, changed)).status_code == 200
    _first, second = await _audits(company)
    assert second.data == {"requisites": changed, "was": FULL}


async def test_any_school_and_the_change_of_type_keeps_them(
    client: AsyncClient, admin: dict, curator: dict, company: UUID,
) -> None:
    """Ruling B9: an open school may hold them, and a contract does not end
    because the company was opened."""
    school = await _school(curator, "Open school", closed=False)
    resp = await _put(client, admin, school, FULL)
    assert resp.status_code == 200, resp.text
    assert resp.json()["is_closed"] is False

    assert (await _put(client, admin, company, FULL)).status_code == 200
    opened = await client.patch(
        f"{SCHOOLS}/{company}", json={"is_closed": False}, headers=admin["h"],
    )
    assert opened.status_code == 200, opened.text
    assert _requisites(opened.json()["school"]) == FULL
    closed = await client.patch(
        f"{SCHOOLS}/{company}", json={"is_closed": True}, headers=admin["h"],
    )
    assert _requisites(closed.json()["school"]) == FULL
    assert (await _row(company)).contract_number == "14/2026"


async def test_a_frozen_school_is_written_too(
    client: AsyncClient, admin: dict,
) -> None:
    dark = await _person(
        client, 2, "Dana", role=UserRole.MASTER, profile="suspended",
    )
    school = await _school(dark, "Frozen", closed=True)
    resp = await _put(client, admin, school, FULL)
    assert resp.status_code == 200, resp.text
    assert resp.json()["is_active"] is False
    assert _requisites(resp.json()) == FULL


async def test_no_such_school_and_not_an_admin(
    client: AsyncClient, admin: dict, curator: dict, company: UUID,
) -> None:
    resp = await _put(client, admin, uuid4(), FULL)
    assert resp.status_code == 404, resp.text
    assert resp.json()["error"] == "school_not_found"
    resp = await _put(client, curator, company, FULL)
    assert resp.status_code == 403, resp.text
    assert _requisites(
        (await client.get(f"{SCHOOLS}/{company}", headers=admin["h"])).json()
    ) == NONE
