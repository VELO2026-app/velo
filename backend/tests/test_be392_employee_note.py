# =============================================================================
# VELO -- BE-392: an admin's note about a person of a company
# =============================================================================
# Band 82960-82989 (the BE-375 handoff).
#
# The note stands by the pair (company, person), so the swap of the membership
# for a block and back leaves it alone; only an admin is ever shown it, and
# neither the audit nor the school's journal holds its text.
# =============================================================================
import json
from collections.abc import AsyncGenerator
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.admin.schools.service as admin_schools
from app.core.database import get_session_factory
from app.main import app
from app.modules.admin.schools.service import set_employee_note
from app.modules.schools.models import MEMBER_NOTE_LENGTH, School, SchoolMemberNote
from tests.be375_world import (
    ADMIN_SCHOOLS,
    World,
    add_member,
    as_user,
    audits,
    build,
    give_email,
    journal,
    new_school,
)
from tests.helpers import full_cleanup_range
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 82960, 82989
NOTE = "Близкий — Иван Петров"


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


@pytest.fixture
async def w(client: AsyncClient) -> World:
    return await build(client, BAND_MIN)


def _url(w: World, who: dict | None = None, school_id=None) -> str:
    base = f"{ADMIN_SCHOOLS}/{school_id or w.company}/employees"
    return base if who is None else f"{base}/{who['id']}/note"


async def _put(client: AsyncClient, w: World, who: dict, note, school_id=None):
    return await client.put(
        _url(w, who, school_id), headers=w.boss["h"], json={"note": note},
    )


async def _list(client: AsyncClient, w: World, school_id=None, **params) -> dict:
    resp = await client.get(
        _url(w, school_id=school_id), headers=w.boss["h"], params=params,
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _notes(client: AsyncClient, w: World, **params) -> dict:
    """Who is in the list, and with what note."""
    body = await _list(client, w, **params)
    assert body["total"] == len(body["items"])
    return {item["display_name"]: item["note"] for item in body["items"]}


async def _row(w: World, who: dict) -> SchoolMemberNote | None:
    async with get_session_factory()() as s:
        return await s.get(SchoolMemberNote, (w.company, who["id"]))


# -- writing ------------------------------------------------------------------


async def test_a_note_is_written_changed_and_erased(
    client: AsyncClient, w: World,
) -> None:
    assert await _notes(client, w) == {"Ihor Bondar": None, "Marta Lysenko": None}

    written = await _put(client, w, w.marta, f"  {NOTE}\n")
    assert written.status_code == 200, written.text
    listed = await _list(client, w)
    [marta] = [i for i in listed["items"] if i["display_name"] == "Marta Lysenko"]
    assert written.json() == marta
    assert marta["note"] == NOTE
    row = await _row(w, w.marta)
    assert (row.note, row.updated_by_user_id) == (NOTE, w.boss["id"])

    changed = await _put(client, w, w.marta, "Уволен")
    assert changed.json()["note"] == "Уволен"
    assert await _notes(client, w) == {"Ihor Bondar": None, "Marta Lysenko": "Уволен"}

    erased = await _put(client, w, w.marta, None)
    assert (erased.status_code, erased.json()["note"]) == (200, None)
    assert await _row(w, w.marta) is None
    assert [a.event for a in await audits(w.boss)] == [
        "company_employee_note_set",
        "company_employee_note_set",
        "company_employee_note_erased",
    ]


@pytest.mark.parametrize("empty", [None, "", "   \n\t "])
async def test_nothing_left_of_the_text_erases(
    client: AsyncClient, w: World, empty: str | None,
) -> None:
    await _put(client, w, w.ihor, NOTE)
    assert (await _put(client, w, w.ihor, empty)).json()["note"] is None
    assert await _row(w, w.ihor) is None
    # Nothing to erase: the answer is the same, and nothing is written.
    again = await _put(client, w, w.ihor, empty)
    assert (again.status_code, again.json()["note"]) == (200, None)
    assert [a.event for a in await audits(w.boss)] == [
        "company_employee_note_set", "company_employee_note_erased",
    ]


async def test_the_same_note_again_writes_nothing(
    client: AsyncClient, w: World,
) -> None:
    await _put(client, w, w.ihor, NOTE)
    before = (await _row(w, w.ihor)).updated_at
    assert (await _put(client, w, w.ihor, f" {NOTE} ")).json()["note"] == NOTE
    assert (await _row(w, w.ihor)).updated_at == before
    assert len(await audits(w.boss)) == 1


async def test_the_bounds_of_the_text(client: AsyncClient, w: World) -> None:
    whole = "я" * MEMBER_NOTE_LENGTH
    assert (await _put(client, w, w.ihor, f" {whole} ")).json()["note"] == whole
    for body in (
        {"note": whole + "я"},
        {"note": "a\x00b"},
        {"note": 5},
        {},
        {"note": "x", "text": "x"},
    ):
        resp = await client.put(_url(w, w.ihor), headers=w.boss["h"], json=body)
        assert resp.status_code == 422, body
    assert (await _row(w, w.ihor)).note == whole


# -- about whom ---------------------------------------------------------------


async def test_a_note_is_about_an_employee_only(client: AsyncClient, w: World) -> None:
    for who in (w.master, w.curator, w.boss, {"id": uuid4()}):
        resp = await _put(client, w, who, NOTE)
        assert (resp.status_code, resp.json()["error"]) == (404, "employee_not_found")
    open_school = await new_school(w.curator, closed=False)
    await add_member(open_school, w.ihor)
    for school_id, want in (
        (open_school, (409, "school_not_closed")),
        (uuid4(), (404, "school_not_found")),
    ):
        resp = await _put(client, w, w.ihor, NOTE, school_id)
        assert (resp.status_code, resp.json()["error"]) == want
    async with get_session_factory()() as s:
        assert (
            await s.execute(
                select(SchoolMemberNote).where(
                    SchoolMemberNote.updated_by_user_id == w.boss["id"]
                )
            )
        ).all() == []
    assert await audits(w.boss) == []


async def test_a_person_of_two_companies_has_a_note_in_each(
    client: AsyncClient, w: World,
) -> None:
    other = await new_school(w.curator)
    await add_member(other, w.ihor)
    await _put(client, w, w.ihor, NOTE)
    assert [i["note"] for i in (await _list(client, w, other))["items"]] == [None]
    assert (await _list(client, w, other, search="Петров"))["total"] == 0
    await _put(client, w, w.ihor, "Другая", other)
    assert (await _notes(client, w))["Ihor Bondar"] == NOTE
    assert (await _list(client, w, other))["total"] == 1


# -- it outlives the membership -----------------------------------------------


async def test_the_note_outlives_an_exclusion_and_a_return(
    client: AsyncClient, w: World,
) -> None:
    await give_email(w.marta, "marta@be392.test")
    await _put(client, w, w.marta, NOTE)
    gone = await client.delete(f"{_url(w)}/{w.marta['id']}", headers=w.boss["h"])
    assert gone.status_code == 204
    assert await _notes(client, w, status="excluded") == {"Marta Lysenko": NOTE}
    # An excluded one is written about too.
    assert (await _put(client, w, w.marta, NOTE + "!")).status_code == 200
    back = await client.post(
        _url(w), headers=w.boss["h"], json={"email": "marta@be392.test"},
    )
    assert back.json()["outcome"] == "restored"
    assert back.json()["employee"]["note"] == NOTE + "!"
    assert (await _notes(client, w, status="member"))["Marta Lysenko"] == NOTE + "!"


async def test_the_note_waits_for_who_left(client: AsyncClient, w: World) -> None:
    """KNOWN CEILING (admin/schools/service.py): shown to nobody and out of
    reach while the person is away, back with him."""
    await _put(client, w, w.marta, NOTE)
    left = await client.delete(
        f"/api/v1/schools/{w.company}/membership", headers=w.marta["h"],
    )
    assert left.status_code == 204, left.text
    assert await _notes(client, w) == {"Ihor Bondar": None}
    assert (await _list(client, w, search="Петров"))["total"] == 0
    assert (await _put(client, w, w.marta, None)).status_code == 404
    await add_member(w.company, w.marta)
    assert (await _notes(client, w))["Marta Lysenko"] == NOTE


async def test_the_note_outlives_an_opening(client: AsyncClient, w: World) -> None:
    await _put(client, w, w.marta, NOTE)
    for closed in (False, True):
        resp = await client.patch(
            f"{ADMIN_SCHOOLS}/{w.company}",
            headers=w.boss["h"],
            json={"is_closed": closed},
        )
        assert resp.status_code == 200, resp.text
    assert (await _notes(client, w))["Marta Lysenko"] == NOTE


# -- the search ---------------------------------------------------------------


async def test_the_search_reads_the_note(client: AsyncClient, w: World) -> None:
    await _put(client, w, w.marta, NOTE)
    await _put(client, w, w.ihor, "скидка 50% до_мая")
    assert set(await _notes(client, w, search="петров")) == {"Marta Lysenko"}
    assert set(await _notes(client, w, search="0% д")) == {"Ihor Bondar"}
    assert set(await _notes(client, w, search="до_м")) == {"Ihor Bondar"}
    # Not wildcards.
    assert await _notes(client, w, search="п%в") == {}
    assert await _notes(client, w, search="П_тров") == {}
    # The name still finds, with a note and without one.
    assert set(await _notes(client, w, search="lysenko")) == {"Marta Lysenko"}
    await _put(client, w, w.ihor, None)
    assert set(await _notes(client, w, search="bondar")) == {"Ihor Bondar"}
    assert await _notes(client, w, search="Петров", status="excluded") == {}


async def test_a_nul_in_the_search_is_422(client: AsyncClient, w: World) -> None:
    resp = await client.get(
        _url(w), headers=w.boss["h"], params={"search": "a\x00b"},
    )
    assert resp.status_code == 422


# -- nobody else sees it ------------------------------------------------------


async def test_only_an_admin_reads_and_writes_it(
    client: AsyncClient, w: World,
) -> None:
    await _put(client, w, w.marta, NOTE)
    for who in (w.curator, w.master, w.marta):
        for resp in (
            await client.get(_url(w), headers=who["h"]),
            await client.put(_url(w, w.marta), headers=who["h"], json={"note": "x"}),
        ):
            assert resp.status_code == 403
    mine = f"/api/v1/masters/me/schools/{w.company}"
    seen = {}
    for who, url in (
        (w.curator, f"{mine}/members"),
        (w.curator, f"{mine}/journal"),
        (w.curator, f"{mine}/blocks"),
        (w.master, f"/api/v1/schools/{w.company}"),
        (w.marta, f"/api/v1/schools/{w.company}"),
    ):
        resp = await client.get(url, headers=who["h"])
        seen[url] = resp.status_code
        assert "Петров" not in resp.text and '"note"' not in resp.text
    assert set(seen.values()) == {200}, seen


def test_no_answer_outside_the_admins_has_a_note() -> None:
    """Pair: the admin's row has it."""
    schema = app.openapi()
    parts = schema["components"]["schemas"]
    assert "note" in parts["AdminCompanyEmployee"]["properties"]

    def names(node) -> set[str]:
        found: set[str] = set()
        todo = [node]
        while todo:
            text = json.dumps(todo.pop())
            for name in parts:
                if f'schemas/{name}"' in text and name not in found:
                    found.add(name)
                    todo.append(parts[name])
        return found

    outside = {
        path for path in schema["paths"]
        if "schools" in path and not path.startswith("/api/v1/admin/")
    }
    assert outside
    for path in outside:
        assert "AdminCompanyEmployee" not in names(schema["paths"][path]), path


async def test_the_audit_has_the_fact_and_the_journal_nothing(
    client: AsyncClient, w: World,
) -> None:
    await _put(client, w, w.marta, NOTE)
    await _put(client, w, w.marta, None)
    for line in await audits(w.boss):
        assert line.data == {"user_id": str(w.marta["id"])}
        assert (line.target_type, line.target_id) == ("school", w.company)
    assert await journal(w.company) == []


# -- two at once --------------------------------------------------------------


def _write(w: World, note: str | None):
    async def call(session: AsyncSession) -> None:
        await set_employee_note(
            w.company, w.marta["id"], note, await as_user(session, w.boss), session,
        )

    return call


@pytest.mark.parametrize(
    ("was", "first", "second", "left"),
    [
        (None, "one", "two", "two"),
        ("old", "one", "two", "two"),
        ("old", None, "two", "two"),
        ("old", "one", None, None),
    ],
)
async def test_two_writes_at_once_both_stand_in_the_audit(
    client: AsyncClient, w: World, monkeypatch: pytest.MonkeyPatch,
    was: str | None, first: str | None, second: str | None, left: str | None,
) -> None:
    """The second waits on the row and stands last."""
    if was is not None:
        await _put(client, w, w.marta, was)
    before = len(await audits(w.boss))
    result = await race(
        monkeypatch,
        holder=_write(w, first),
        pause_in=(admin_schools, "record_audit"),
        rival=_write(w, second),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed, result
    row = await _row(w, w.marta)
    assert (None if row is None else row.note) == left
    assert len(await audits(w.boss)) == before + 2


async def test_a_note_against_the_exclusion(
    client: AsyncClient, w: World, monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def exclude(session: AsyncSession) -> None:
        await admin_schools.exclude_company_employee(
            w.company, w.marta["id"], await as_user(session, w.boss), session,
        )

    result = await race(
        monkeypatch,
        holder=_write(w, NOTE),
        pause_in=(admin_schools, "record_audit"),
        rival=exclude,
    )
    assert_no_deadlock(result)
    assert result.holder.committed and result.rival.committed, result
    assert await _notes(client, w, status="excluded") == {"Marta Lysenko": NOTE}


async def test_the_note_goes_with_the_school(client: AsyncClient, w: World) -> None:
    await _put(client, w, w.marta, NOTE)
    async with get_session_factory()() as s:
        await s.delete(await s.get(School, w.company))
        await s.commit()
    assert await _row(w, w.marta) is None
