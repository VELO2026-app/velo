# =============================================================================
# VELO -- BE-243: the client's Idempotency-Key on a withdrawal, an external
# activity and a diary entry
# =============================================================================
# telegram_id band: 82930-82959.
#
# One rule (core/idempotency.py), three writes: WRITES describes each by its
# path, a body, another body and what it leaves behind, and the grid runs over
# the three. What a withdrawal has of its own -- the money, the lock, the
# decision an admin took meanwhile -- stands apart. The races run on
# tests/school_race_harness.py.
# =============================================================================
import copy
import hashlib
import re
from collections.abc import AsyncGenerator
from dataclasses import dataclass

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditLog
from app.core.database import get_session_factory
from app.core.exceptions import BadRequestError
from app.core.instance_settings import read_instance_settings
from app.modules.diary import external_activity_service
from app.modules.diary import service as diary_service
from app.modules.diary.external_activity_service import (
    create_or_repeat_external_activity,
)
from app.modules.diary.models import (
    DiaryEntry,
    DiaryEntrySource,
    DiaryEvent,
    ExternalActivity,
)
from app.modules.diary.schemas import CreateExternalActivityRequest
from app.modules.diary.service import (
    app_request_id,
    create_diary_entry,
    create_or_repeat_diary_entry,
)
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import MasterLedger
from app.modules.payments.service import record_master_ledger
from app.modules.users.models import User, UserRole
from app.modules.withdrawals import service as withdrawals_service
from app.modules.withdrawals.models import Withdrawal
from app.modules.withdrawals.service import create_withdrawal
from tests.be254_world import admin, person
from tests.helpers import fresh_execute, full_cleanup_range
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 82930, 82959

WITHDRAW = "/api/v1/masters/me/withdraw"
ACTIVITY = "/api/v1/diary/external-activities"
DIARY = "/api/v1/diary"
KEY = "3f0a5a0e-press-one"


@dataclass(frozen=True)
class Write:
    url: str
    model: type
    body: dict
    other: dict


WRITES = {
    "withdrawal": Write(
        WITHDRAW, Withdrawal, {"amount_cents": 10_000}, {"amount_cents": 12_000},
    ),
    "activity": Write(
        ACTIVITY, ExternalActivity,
        {"occurred_at": "2026-12-01T10:00:00+02:00", "activity_type": "yoga",
         "mood": 7, "thoughts": " Fine. "},
        {"occurred_at": "2026-12-01T10:00:00+02:00", "activity_type": "yoga",
         "mood": 8, "thoughts": " Fine. "},
    ),
    "diary": Write(
        DIARY, DiaryEntry, {"content": "Today.", "mood": 5}, {"content": "Tomorrow."},
    ),
}


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


async def _master(client: AsyncClient, n: int, cents: int = 30_000) -> dict:
    who = await person(
        client, BAND_MIN + n, "Ira", role=UserRole.MASTER, profile={"methods": []},
    )
    async with get_session_factory()() as s:
        profile = await s.get(MasterProfile, who["id"])
        data = copy.deepcopy(profile.data)
        data["payout"] = {"method": "bank", "details": {"iban": "UA1"}}
        profile.set_jsonb("data", data)
        await record_master_ledger(
            user_id=who["id"], amount_cents=cents, reason="test:credit",
            is_frozen=False, session=s,
        )
        minimum = (await read_instance_settings(s)).min_withdrawal_cents
        await s.commit()
    assert minimum <= 10_000, "the bodies of WRITES are below the minimum"
    return who


@pytest.fixture
async def ira(client: AsyncClient) -> dict:
    return await _master(client, 1)


@pytest.fixture(params=list(WRITES))
def write(request: pytest.FixtureRequest) -> Write:
    return WRITES[request.param]


async def _send(client: AsyncClient, who: dict, w: Write, body=None, key=None):
    headers = dict(who["h"])
    if key is not None:
        headers["Idempotency-Key"] = key
    return await client.post(w.url, headers=headers, json=body or w.body)


async def _count(model, who: dict, column: str = "user_id") -> int:
    return (
        await fresh_execute(
            select(func.count())
            .select_from(model)
            .where(getattr(model, column) == who["id"])
        )
    ).scalar_one()


# -- the grid ----------------------------------------------------------------


async def test_the_same_press_is_one_row(
    client: AsyncClient, ira: dict, write: Write,
) -> None:
    first = await _send(client, ira, write, key=KEY)
    events = await _count(DiaryEvent, ira)
    audits = await _count(AuditLog, ira, "actor_id")
    again = [await _send(client, ira, write, key=KEY) for _ in range(2)]
    assert first.status_code == 201, first.text
    assert [r.status_code for r in again] == [200, 200]
    assert all(r.json() == first.json() for r in again)
    # Nothing written again: no row, no line of the feed, no audit.
    assert await _count(write.model, ira) == 1
    assert await _count(DiaryEvent, ira) == events
    assert await _count(AuditLog, ira, "actor_id") == audits


async def test_the_key_of_another_body_is_409(
    client: AsyncClient, ira: dict, write: Write,
) -> None:
    await _send(client, ira, write, key=KEY)
    resp = await _send(client, ira, write, write.other, key=KEY)
    assert (resp.status_code, resp.json()["error"]) == (409, "idempotency_conflict")
    assert await _count(write.model, ira) == 1
    fresh = await _send(client, ira, write, write.other, key=KEY + "2")
    assert fresh.status_code == 201


async def test_without_a_key_every_request_is_its_own(
    client: AsyncClient, ira: dict, write: Write,
) -> None:
    for key in (None, None, KEY):
        assert (await _send(client, ira, write, key=key)).status_code == 201
    assert await _count(write.model, ira) == 3


@pytest.mark.parametrize("key", ["", "   ", "k" * 201])
async def test_a_key_that_is_none_is_422(
    client: AsyncClient, ira: dict, write: Write, key: str,
) -> None:
    resp = await _send(client, ira, write, key=key)
    assert (resp.status_code, resp.json()["error"]) == (422, "idempotency_key_invalid")
    assert await _count(write.model, ira) == 0


async def test_the_longest_key_is_a_key(
    client: AsyncClient, ira: dict, write: Write,
) -> None:
    """200 characters; two that differ in the last one are two."""
    keys = ["k" * 199 + end for end in "ab"]
    codes = [(await _send(client, ira, write, key=k)).status_code for k in keys * 2]
    assert codes == [201, 201, 200, 200]


async def test_the_key_of_another_person_is_another_key(
    client: AsyncClient, ira: dict, write: Write,
) -> None:
    other = await _master(client, 2)
    mine = await _send(client, ira, write, key=KEY)
    theirs = await _send(client, other, write, key=KEY)
    assert mine.status_code == theirs.status_code == 201
    assert mine.json()["id"] != theirs.json()["id"]


REFUSED = {
    "withdrawal": {"amount_cents": 40_000},
    "activity": {**WRITES["activity"].body, "mood": 11},
    "diary": {"content": "x", "practice_id": "00000000-0000-4000-8000-000000000000"},
}


@pytest.mark.parametrize("name", list(WRITES))
async def test_a_refused_request_keeps_no_key(
    client: AsyncClient, ira: dict, name: str,
) -> None:
    w = WRITES[name]
    refused = await _send(client, ira, w, REFUSED[name], key=KEY)
    assert 400 <= refused.status_code < 500, refused.text
    assert (await _send(client, ira, w, key=KEY)).status_code == 201


# -- the activity and the entry ----------------------------------------------


async def test_one_moment_written_in_two_zones_is_one_body(
    client: AsyncClient, ira: dict,
) -> None:
    w = WRITES["activity"]
    await _send(client, ira, w, key=KEY)
    same = {**w.body, "occurred_at": "2026-12-01T08:00:00Z", "thoughts": "Fine."}
    assert (await _send(client, ira, w, same, key=KEY)).status_code == 200


async def test_the_two_writers_of_request_id_never_meet(
    client: AsyncClient, ira: dict,
) -> None:
    """/mcp stores its client's id as it came; the app stores "app/" and a
    digest. An AI client that sent the very digest still is another key."""
    from app.modules.mcp.server import RequestId

    stored = app_request_id(KEY)
    assert stored == "app/" + hashlib.sha256(KEY.encode()).hexdigest()
    assert len(stored) <= DiaryEntry.__table__.c.request_id.type.length
    pattern = RequestId.__metadata__[0].metadata[0].pattern
    assert re.match(pattern, stored.removeprefix("app/"))
    assert not re.match(pattern, stored)

    for theirs in (KEY, stored.removeprefix("app/")):
        async with get_session_factory()() as s:
            await create_diary_entry(
                await s.get(User, ira["id"]), "Today.", s, mood=5,
                created_via=DiaryEntrySource.MCP.value, request_id=theirs,
            )
            await s.commit()
    resp = await _send(client, ira, WRITES["diary"], key=KEY)
    assert resp.status_code == 201, resp.text
    assert await _count(DiaryEntry, ira) == 3


# -- the withdrawal: the money -----------------------------------------------


async def _money(who: dict) -> tuple[int, int, int]:
    """(available, frozen, ledger rows)."""
    profile = (
        await fresh_execute(
            select(MasterProfile).where(MasterProfile.user_id == who["id"])
        )
    ).scalar_one()
    return (
        profile.available_cents,
        profile.frozen_cents,
        await _count(MasterLedger, who),
    )


async def test_the_repeat_freezes_nothing_and_needs_no_money(
    client: AsyncClient,
) -> None:
    """The first press took everything: the repeat finds an empty balance and
    is answered with the request, not refused for want of money."""
    ira = await _master(client, 1, cents=10_000)
    w = WRITES["withdrawal"]
    assert (await _send(client, ira, w, key=KEY)).status_code == 201
    after = await _money(ira)
    assert after == (0, 10_000, 3)
    assert (await _send(client, ira, w, key=KEY)).status_code == 200
    assert await _money(ira) == after
    assert (await _send(client, ira, w, key="next")).status_code == 400


async def test_the_repeat_after_the_details_are_gone(
    client: AsyncClient, ira: dict,
) -> None:
    w = WRITES["withdrawal"]
    first = await _send(client, ira, w, key=KEY)
    gone = await client.delete("/api/v1/masters/me/payout", headers=ira["h"])
    assert gone.status_code == 204
    again = await _send(client, ira, w, key=KEY)
    assert (again.status_code, again.json()) == (200, first.json())


async def test_the_repeat_after_the_admins_decision(
    client: AsyncClient, ira: dict,
) -> None:
    """The request as it stands now."""
    boss = await admin(client, BAND_MIN)
    w = WRITES["withdrawal"]
    first = (await _send(client, ira, w, key=KEY)).json()
    done = await client.post(
        f"/api/v1/admin/withdrawals/{first['id']}/approve", headers=boss["h"], json={},
    )
    assert done.status_code == 200, done.text
    again = await _send(client, ira, w, key=KEY)
    assert (again.status_code, again.json()["id"], again.json()["status"]) == (
        200, first["id"], "approved",
    )


async def test_a_revoked_master_is_refused_his_repeat_too(
    client: AsyncClient, ira: dict,
) -> None:
    w = WRITES["withdrawal"]
    await _send(client, ira, w, key=KEY)
    async with get_session_factory()() as s:
        profile = await s.get(MasterProfile, ira["id"])
        data = copy.deepcopy(profile.data)
        data["account"]["status"] = "suspended"
        profile.set_jsonb("data", data)
        await s.commit()
    resp = await _send(client, ira, w, key=KEY)
    assert (resp.status_code, resp.json()["error"]) == (
        403, "master_profile_not_verified",
    )


# -- the races ---------------------------------------------------------------


def _withdrawing(who: dict, cents: int, key: str | None):
    async def call(session: AsyncSession):
        row, created = await create_withdrawal(
            await session.get(User, who["id"]), cents, session, idempotency_key=key,
        )
        return row.id, created
    return call


WINDOW = {"pause_in": (withdrawals_service, "record_audit")}


async def test_two_withdrawals_of_one_press(
    client: AsyncClient, ira: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    result = await race(
        monkeypatch, holder=_withdrawing(ira, 10_000, KEY),
        rival=_withdrawing(ira, 10_000, KEY), **WINDOW,
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    (first, made), (second, made_again) = result.holder.result, result.rival.result
    assert (first == second, made, made_again) == (True, True, False)
    assert await _money(ira) == (20_000, 10_000, 3)


@pytest.mark.parametrize("keyed_first", [True, False])
async def test_a_keyed_withdrawal_against_one_without(
    client: AsyncClient, ira: dict, monkeypatch: pytest.MonkeyPatch,
    keyed_first: bool,
) -> None:
    """Two requests: both freeze while the money lasts."""
    keys = [KEY, None] if keyed_first else [None, KEY]
    result = await race(
        monkeypatch, holder=_withdrawing(ira, 10_000, keys[0]),
        rival=_withdrawing(ira, 10_000, keys[1]), **WINDOW,
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.result[0] != result.rival.result[0]
    assert await _money(ira) == (10_000, 20_000, 5)


async def test_a_keyed_withdrawal_against_one_without_and_money_for_one(
    client: AsyncClient, ira: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    result = await race(
        monkeypatch, holder=_withdrawing(ira, 20_000, KEY),
        rival=_withdrawing(ira, 20_000, None), **WINDOW,
    )
    assert_no_deadlock(result)
    assert isinstance(result.rival.error, BadRequestError)
    assert await _money(ira) == (10_000, 20_000, 3)


def _acting(who: dict):
    fields = CreateExternalActivityRequest(**WRITES["activity"].body)

    async def call(session: AsyncSession):
        row, created = await create_or_repeat_external_activity(
            await session.get(User, who["id"]), session,
            occurred_at=fields.occurred_at, activity_type=fields.activity_type.value,
            mood=fields.mood, custom_activity_name=None, thoughts=fields.thoughts,
            idempotency_key=KEY,
        )
        return row.id, created
    return call


def _writing(who: dict):
    async def call(session: AsyncSession):
        row, created = await create_or_repeat_diary_entry(
            await session.get(User, who["id"]), session, content="Today.", title=None,
            mood=5, practice_id=None, entry_type="note", practice_phase=None,
            idempotency_key=KEY,
        )
        return row.id, created
    return call


@pytest.mark.parametrize(
    ("call", "module", "model"),
    [
        (_acting, external_activity_service, ExternalActivity),
        (_writing, diary_service, DiaryEntry),
    ],
    ids=["activity", "diary"],
)
async def test_two_of_one_press_at_once(
    client: AsyncClient, ira: dict, monkeypatch: pytest.MonkeyPatch,
    call, module, model,
) -> None:
    """The second INSERT waits on the unique key, fails, and the first's row
    is read under the savepoint."""
    result = await race(
        monkeypatch, holder=call(ira), rival=call(ira),
        pause_in=(module, "record_audit"),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    (first, made), (second, made_again) = result.holder.result, result.rival.result
    assert (first == second, made, made_again) == (True, True, False)
    assert await _count(model, ira) == 1
    assert await _count(DiaryEvent, ira) == 1
