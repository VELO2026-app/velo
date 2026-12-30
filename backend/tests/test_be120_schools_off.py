# =============================================================================
# VELO -- BE-120: schools switched off, outside the schools' own routers
# =============================================================================
#
# telegram_id band: 84440-84459.
#
# With the option `schools` off there are no schools on the instance (owner,
# 28.12). The routers of schools answer 404 (test_schools_killswitch.py), the
# curator's rights over practices are gone (test_schools_killswitch_offrouter
# .py); here is the rest of what spoke of schools past them. Every test is a
# pair -- off, then on -- over one fixture, so that nothing but the option
# changed the answer.
#
#   1. the offers of mastership at a verification and at a refusal;
#   2. a practice's analytics for its school;
#   3. a chat opened by a shared school alone;
#   4. the admin's endpoints of a school, and the two that stay.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.modules.chats.models import ChatThread
from app.modules.practices.models import Practice
from app.modules.schools.models import (
    School,
    SchoolBlock,
    SchoolInvite,
    SchoolMasterOffer,
    SchoolMember,
    SchoolMemberNote,
)
from app.modules.users.models import User, UserRole
from tests.be254_world import admin, person, practice, school
from tests.be314_world import apply_body
from tests.helpers import full_cleanup_range

BAND_MIN, BAND_MAX = 84440, 84459

ASKED, CLOSED = "school.master_offered", "school.master_offer_closed"
EMAIL = "be120@example.com"


def _off():
    return patch.object(settings, "option_schools", False)


def _on():
    return patch.object(settings, "option_schools", True)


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
    """A school with a curator, two masters and a student, and an admin."""
    curator, leader, peer = [
        await person(
            client, BAND_MIN + n, f"M{n}", role=UserRole.MASTER,
            profile={"bio": "m"},
        )
        for n in range(3)
    ]
    student = await person(client, BAND_MIN + 3, "Student")
    return {
        "curator": curator, "leader": leader, "peer": peer, "student": student,
        "admin": await admin(client, BAND_MIN + 4),
        "school": await school(
            curator, f"BE-120 {uuid4().hex[:8]}",
            masters=[leader, peer], students=[student],
        ),
    }


async def _all(query) -> list:
    async with get_session_factory()() as s:
        return list((await s.execute(query)).scalars().all())


async def _told(who: dict, kind: str) -> int:
    return len(
        await _all(
            select(OutboxEvent.id).where(
                OutboxEvent.payload["target_value"].astext == str(who["id"]),
                OutboxEvent.payload["type"].astext == kind,
            )
        )
    )


# -- 1. The offers of mastership ---------------------------------------------------


async def _candidate(client: AsyncClient, w: dict, n: int, *, offered: bool) -> dict:
    """A person who asked to be a master; `offered` by the school, too."""
    one = await person(
        client, BAND_MIN + n, "Candidate", profile={"bio": "m"}, status="pending",
    )
    if offered:
        async with get_session_factory()() as s:
            s.add(SchoolMasterOffer(school_id=w["school"], to_user_id=one["id"]))
            await s.commit()
    return one


async def _offer_of(who: dict) -> list:
    return await _all(
        select(SchoolMasterOffer.id).where(SchoolMasterOffer.to_user_id == who["id"])
    )


async def _decide(client: AsyncClient, w: dict, who: dict, act: str):
    url, body = {
        "verify": (f"/api/v1/admin/masters/{who['id']}/verify", {}),
        "make": (f"/api/v1/admin/users/{who['id']}/make-master", {}),
        "reject": (f"/api/v1/admin/masters/{who['id']}/reject", {"reason": "No"}),
    }[act]
    return await client.post(url, json=body, headers=w["admin"]["h"])


@pytest.mark.parametrize("act", ["verify", "make"])
async def test_an_approval_asks_nobody_while_schools_are_off(
    client: AsyncClient, w: dict, act: str,
) -> None:
    """The approval itself goes through both times; the question of the school
    is asked only in the second. The offer of the first is left as it was."""
    first = await _candidate(client, w, 5, offered=True)
    second = await _candidate(client, w, 6, offered=True)
    before = await _offer_of(first)

    with _off():
        done = await _decide(client, w, first, act)
        repeated = await _decide(client, w, first, act)
    assert done.status_code == 200, done.text
    assert repeated.status_code == 409, repeated.text
    assert await _told(first, "master.verified") == 1
    assert await _told(first, ASKED) == 0
    assert await _offer_of(first) == before and len(before) == 1

    with _on():
        assert (await _decide(client, w, second, act)).status_code == 200
    assert await _told(second, ASKED) == 1


async def test_an_application_approved_at_once_asks_nobody_either(
    client: AsyncClient, w: dict,
) -> None:
    """The third way to become a master: a master's mode without a profile,
    whose own application is approved as it comes."""
    for n, position, asked in ((5, _off, 0), (6, _on, 1)):
        one = await person(client, BAND_MIN + n, "Self", role=UserRole.MASTER)
        async with get_session_factory()() as s:
            s.add(SchoolMasterOffer(school_id=w["school"], to_user_id=one["id"]))
            await s.commit()
        with position():
            done = await client.post(
                "/api/v1/masters/apply", json=apply_body(), headers=one["h"],
            )
        assert done.status_code in (200, 201), done.text
        assert await _told(one, ASKED) == asked
        assert len(await _offer_of(one)) == 1


async def test_a_refusal_closes_no_offer_while_schools_are_off(
    client: AsyncClient, w: dict,
) -> None:
    first = await _candidate(client, w, 5, offered=True)
    second = await _candidate(client, w, 6, offered=True)

    with _off():
        done = await _decide(client, w, first, "reject")
    assert done.status_code == 200, done.text
    assert await _told(w["curator"], CLOSED) == 0
    assert len(await _offer_of(first)) == 1

    with _on():
        assert (await _decide(client, w, second, "reject")).status_code == 200
    assert await _told(w["curator"], CLOSED) == 1
    assert await _offer_of(second) == []


@pytest.mark.parametrize("act", ["verify", "reject"])
async def test_without_an_offer_the_option_changes_nothing(
    client: AsyncClient, w: dict, act: str,
) -> None:
    first = await _candidate(client, w, 5, offered=False)
    second = await _candidate(client, w, 6, offered=False)
    with _off():
        assert (await _decide(client, w, first, act)).status_code == 200
    with _on():
        assert (await _decide(client, w, second, act)).status_code == 200
    for one in (first, second):
        assert await _told(one, ASKED) == 0
    assert await _told(w["curator"], CLOSED) == 0


# -- 2. A practice's analytics -----------------------------------------------------


async def test_a_practices_analytics_is_its_masters_alone_while_schools_are_off(
    client: AsyncClient, w: dict,
) -> None:
    made = await practice(
        w["leader"], uuid4().hex, datetime.now(UTC) - timedelta(days=1),
        status="completed",
    )
    async with get_session_factory()() as s:
        (await s.get(Practice, made)).school_id = w["school"]
        await s.commit()

    async def _read(who: str) -> set[int]:
        return {
            (
                await client.get(
                    f"/api/v1/practices/{made}/analytics{part}", headers=w[who]["h"],
                )
            ).status_code
            for part in ("", "/pairs", "/reviews")
        }

    with _off():
        assert await _read("leader") == {200}
        assert await _read("curator") == {404}
        assert await _read("peer") == {404}
    with _on():
        for who in ("leader", "curator", "peer"):
            assert await _read(who) == {200}


# -- 3. A chat by a shared school --------------------------------------------------


@pytest.mark.parametrize("who", ["curator", "peer"])
async def test_a_shared_school_opens_no_chat_while_schools_are_off(
    client: AsyncClient, w: dict, monkeypatch: pytest.MonkeyPatch, who: str,
) -> None:
    """Refused as a stranger is; opened with schools on; and once it is there,
    the conversation is his with schools off again."""
    comms = AsyncMock(
        return_value={
            "id": str(uuid4()), "client": str(uuid4()), "operator_kind": "user",
            "operator_value": str(uuid4()), "assignee": None, "kind": "dm",
            "status": "open", "subject_type": None, "subject_id": None,
            "title": None, "priority": None, "last_message_at": None,
            "created_at": "2026-08-01T10:00:00+00:00", "revision": 1,
            "created": True,
        }
    )
    monkeypatch.setattr("app.modules.chats.router.comms_request", comms)

    async def _open():
        return await client.post(
            "/api/v1/chats/students",
            json={"student_id": str(w["student"]["id"])}, headers=w[who]["h"],
        )

    with _off():
        refused = await _open()
    assert refused.status_code == 404, refused.text
    comms.assert_not_awaited()

    with _on():
        assert (await _open()).status_code == 200
    with _off():
        again = await _open()
    assert again.status_code == 200, again.text
    threads = await _all(
        select(ChatThread.id).where(ChatThread.operator_user_id == w[who]["id"])
    )
    assert len(threads) == 1


# -- 4. The admin ------------------------------------------------------------------


async def _state(w: dict) -> tuple:
    """Whatever the admin's writes below could have changed."""
    async with get_session_factory()() as s:
        row = await s.get(School, w["school"])
        counts = [
            await s.scalar(
                select(func.count())
                .select_from(table)
                .where(table.school_id == w["school"])
            )
            for table in (SchoolMember, SchoolBlock, SchoolInvite, SchoolMemberNote)
        ]
        return (
            {c.key: getattr(row, c.key) for c in School.__table__.columns},
            counts,
        )


def _acts(w: dict) -> dict[str, tuple[str, str, dict | None]]:
    person_ = f"/employees/{w['student']['id']}"
    return {
        "read employees": ("GET", "/employees", None),
        "read limit": ("GET", "/session-limit", None),
        "kind": ("PATCH", "", {"is_closed": False}),
        "share": ("PUT", "/share", {"share_percent": 7}),
        "limit": ("PUT", "/session-limit", {"session_limit": 3, "period": "month"}),
        "requisites": (
            "PUT", "/requisites",
            {
                "contact_email": EMAIL, "contract_number": "7",
                "contract_date": "2026-12-01",
            },
        ),
        "link": ("POST", "/invite", None),
        "new link": ("POST", "/invite/rotate", None),
        "bind": ("POST", "/employees", {"email": EMAIL}),
        "note": ("PUT", f"{person_}/note", {"note": "n"}),
        "exclude": ("DELETE", person_, None),
    }


async def _act(client: AsyncClient, w: dict, name: str):
    method, path, body = _acts(w)[name]
    return await client.request(
        method, f"/api/v1/admin/schools/{w['school']}{path}",
        json=body, headers=w["admin"]["h"],
    )


@pytest.mark.parametrize("name", list(_acts({"student": {"id": 0}})))
async def test_the_admins_endpoints_of_a_school_go_with_the_option(
    client: AsyncClient, w: dict, monkeypatch: pytest.MonkeyPatch, name: str,
) -> None:
    """404 of an endpoint that is not there, and nothing written; the same
    request with schools on is answered."""
    monkeypatch.setattr(settings, "telegram_bot_url", "https://t.me/be120_bot")
    async with get_session_factory()() as s:
        await s.execute(
            update(School).where(School.id == w["school"]).values(is_closed=True)
        )
        if name == "bind":
            guest = await person(client, BAND_MIN + 7, "Guest")
            row = await s.get(User, guest["id"])
            row.email, row.email_verified_at = EMAIL, datetime.now(UTC)
        await s.commit()
    before = await _state(w)

    with _off():
        refused = await _act(client, w, name)
    assert refused.status_code == 404, refused.text
    assert refused.json()["error"] == "not_found"
    assert await _state(w) == before

    with _on():
        done = await _act(client, w, name)
    assert done.status_code in (200, 204), done.text


async def test_the_list_and_the_card_stay(client: AsyncClient, w: dict) -> None:
    answers = []
    for position in (_off, _on):
        with position():
            listed = await client.get(
                "/api/v1/admin/schools", params={"limit": 100},
                headers=w["admin"]["h"],
            )
            card = await client.get(
                f"/api/v1/admin/schools/{w['school']}", headers=w["admin"]["h"],
            )
        assert (listed.status_code, card.status_code) == (200, 200)
        assert str(w["school"]) in [row["id"] for row in listed.json()["items"]]
        answers.append(card.json())
    assert answers[0] == answers[1]
    assert answers[0]["id"] == str(w["school"])
