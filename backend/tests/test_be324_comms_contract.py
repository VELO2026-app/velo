"""BE-324 -- the suite against comms' deploy/contract (tests/comms_contract.py).

Every hook of the guard is held by a planted defect and its pair: a form
comms never takes or never gives is RECORDED (the test that did it fails at
its teardown), the same thing in the contract's form is not. Planted here
on purpose, the findings are taken out of the guard before the teardown
and asserted on.

The gate of the run and the CI step that gives the files are held without
the files; everything else needs them and is skipped, saying so, where the
run has none (a laptop, the deploy machine's test run).
"""

from __future__ import annotations

import contextlib
import re
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx
import pytest
import yaml

from app.core import comms as comms_module
from app.core import comms_listener
from app.core.config import settings
from app.core.events import EVENT_GROUP_CHANGED, EVENT_USER_UPSERTED, emit_event
from tests.comms_contract import (
    CONTRACT_DIR,
    CONTRACT_MODE,
    FILES,
    GUARD,
    OFF_CONTRACT_MARK,
    CheckedSeam,
    HttpxFacade,
    contract_gate,
    verdict,
)

pytestmark = pytest.mark.asyncio

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github" / "workflows" / "backend-tests.yml"
LOCK = ROOT / "primer.lock"

_CHATS_SEAM = "app.modules.chats.router.comms_request"
_THREAD = "00000000-0000-4000-8000-000000000001"
_PERSON = "00000000-0000-4000-8000-000000000002"

needs_contract = pytest.mark.skipif(
    GUARD.contract is None,
    reason=f"no comms contract in this run ({CONTRACT_DIR} unset or incomplete)",
)


@contextmanager
def planted() -> Iterator[list[str]]:
    """The guard's findings made inside the block, taken out of it."""
    kept = list(GUARD.findings)
    GUARD.findings.clear()
    found: list[str] = []
    try:
        yield found
    finally:
        found.extend(GUARD.findings)
        GUARD.findings[:] = kept


def _snapshot(**changes) -> dict:
    data = {
        "recipient_id": _PERSON,
        "version": 7,
        "telegram_id": None,
        "email": None,
        "locale": "en",
        "timezone": None,
        "active": True,
        "roles": ["user"],
    }
    data.update(changes)
    return data


# ---------------------------------------------------------------------------
# The gate of a run, and the verdict at a teardown (no files needed)
# ---------------------------------------------------------------------------


def _complete(tmp_path: Path) -> Path:
    for name in FILES:
        (tmp_path / name).write_text("{}", encoding="utf-8")
    return tmp_path


async def test_without_files_the_run_skips_or_stops_as_it_is_told(tmp_path) -> None:
    assert contract_gate(None, False)[0] == "skip"
    assert contract_gate(None, True)[0] == "exit"
    (tmp_path / "openapi.json").write_text("{}", encoding="utf-8")
    gate, why = contract_gate(str(tmp_path), True)
    assert gate == "exit"
    assert "events.schema.json" in why and "push.schema.json" in why
    # The pair: the three files there -> the run checks.
    assert contract_gate(str(_complete(tmp_path)), True) == ("run", str(tmp_path))


async def test_the_verdict_of_a_teardown() -> None:
    assert verdict([], marked=False) is None
    assert "x is wrong" in (verdict(["x is wrong"], marked=False) or "")
    # A marked test is judged the other way round: its findings are its
    # point, and a mark that hides nothing fails.
    assert verdict(["x is wrong"], marked=True) is None
    assert OFF_CONTRACT_MARK in (verdict([], marked=True) or "")


async def test_ci_gives_the_suite_comms_files_of_the_lock() -> None:
    """backend-tests.yml: comms cloned at the tag of primer.lock and checked
    against its commit, its deploy/contract mounted and named, and the run
    told it must have them."""
    steps = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]["pytest"][
        "steps"
    ]
    clone = [s for s in steps if "deploy/contract" in (s.get("run") or "")]
    assert len(clone) == 1, "one step fetches comms' contract"
    run = clone[0]["run"]
    assert "/primer.lock" in run and '["dependencies"]["comms"]' in run
    assert '--branch "$tag"' in run and "aivis-one/comms.git" in run
    assert 'if [ "$got" != "$commit" ]' in run
    [suite] = [s for s in steps if "python -m pytest" in (s.get("run") or "")]
    assert f"-e {CONTRACT_MODE}=required" in suite["run"]
    mount = re.search(r'-v "\$RUNNER_TEMP/comms-contract:(/[^:"]+):ro"', suite["run"])
    assert mount, "the files are mounted read-only"
    assert f"-e {CONTRACT_DIR}={mount.group(1)}" in suite["run"]
    assert steps.index(clone[0]) < steps.index(suite)
    lock = yaml.safe_load(LOCK.read_text(encoding="utf-8"))["dependencies"]["comms"]
    assert lock["tag"] == "v4.6.0"


# ---------------------------------------------------------------------------
# 1. Events, at the outbox
# ---------------------------------------------------------------------------


@needs_contract
@pytest.mark.parametrize(
    ("changes", "named"),
    [
        pytest.param({"roles": ["Admin", "user"]}, "roles/0", id="role-not-a-name"),
        pytest.param({"roles": ["user", "user"]}, "non-unique", id="role-twice"),
        pytest.param({"roles": [f"r{n}" for n in range(17)]}, "roles", id="17-roles"),
        pytest.param({"roles": "user"}, "roles", id="roles-not-a-list"),
        pytest.param({"owner": True}, "Additional properties", id="unknown-field"),
        pytest.param({"telegram_id": 0}, "telegram_id", id="telegram-id-zero"),
    ],
)
async def test_an_event_out_of_its_schema_is_found(db_session, changes, named) -> None:
    with planted() as found:
        await emit_event(db_session, EVENT_USER_UPSERTED, _snapshot(**changes))
    await db_session.rollback()
    assert found and all(f.startswith("event user_upserted:") for f in found)
    assert any(named in f for f in found), found


@needs_contract
@pytest.mark.parametrize(
    "roles",
    [
        pytest.param(None, id="without-roles"),
        pytest.param([], id="no-role"),
        pytest.param(["admin", "master", "user"], id="all-three"),
    ],
)
async def test_an_event_in_its_schema_is_not(db_session, roles) -> None:
    data = _snapshot(roles=roles)
    if roles is None:
        del data["roles"]
    with planted() as found:
        await emit_event(db_session, EVENT_USER_UPSERTED, data)
        await emit_event(
            db_session,
            EVENT_GROUP_CHANGED,
            {"group_key": "masters", "recipient_id": _PERSON, "member": True},
        )
    await db_session.rollback()
    assert found == []


# ---------------------------------------------------------------------------
# 2. A fake of comms at the seam
# ---------------------------------------------------------------------------


@needs_contract
async def test_a_fake_seam_answering_out_of_the_api_is_found(monkeypatch) -> None:
    from app.modules.chats import router as chats

    monkeypatch.setattr(_CHATS_SEAM, AsyncMock(return_value={"items": []}))
    assert isinstance(chats.comms_request, CheckedSeam)
    with planted() as found:
        await chats.comms_request("GET", f"/api/v1/threads/{_THREAD}/messages")
    assert any("next_cursor" in f for f in found), found


@needs_contract
async def test_a_fake_seam_in_the_api_is_not_and_the_undo_restores(
    monkeypatch,
) -> None:
    from app.modules.chats import router as chats

    real = chats.comms_request
    fake = AsyncMock(return_value={"items": [], "next_cursor": None})
    monkeypatch.setattr(_CHATS_SEAM, fake)
    with planted() as found:
        await chats.comms_request(
            "GET", f"/api/v1/threads/{_THREAD}/messages", params={"limit": 20}
        )
    assert found == []
    # Through the module the test still reads its own mock.
    assert chats.comms_request.await_count == 1
    monkeypatch.undo()
    assert chats.comms_request is real


@needs_contract
async def test_a_request_out_of_the_api_is_found_through_mock_patch() -> None:
    from app.modules.chats import router as chats

    with patch(_CHATS_SEAM) as fake:
        fake.return_value = {"items": [], "next_cursor": None}
        with planted() as found:
            await chats.comms_request(
                "GET",
                "/api/v1/threads/not-a-thread/messages",
                params={"limit": 500, "colour": "red"},
            )
    assert any("thread_id" in f and "uuid" in f for f in found), found
    assert any("limit" in f and "maximum" in f for f in found), found
    assert any("'colour' is not declared" in f for f in found), found
    assert not isinstance(chats.comms_request, CheckedSeam)


@needs_contract
async def test_a_post_without_its_idempotency_key_is_found(monkeypatch) -> None:
    from app.modules.chats import router as chats

    answer = {
        "id": str(uuid4()),
        "thread_id": _THREAD,
        "sender": _PERSON,
        "body": "hi",
        "created_at": None,
    }
    monkeypatch.setattr(_CHATS_SEAM, AsyncMock(return_value=answer))
    body = {"sender": _PERSON, "body": "hi"}
    path = f"/api/v1/threads/{_THREAD}/messages"
    with planted() as found:
        await chats.comms_request("POST", path, json=body)
    assert any("Idempotency-Key" in f for f in found), found
    with planted() as found:
        await chats.comms_request("POST", path, json=body, idempotency_key="k-1")
    assert found == []


# ---------------------------------------------------------------------------
# 3. A fake of comms on the wire
# ---------------------------------------------------------------------------


def _wire(handler):
    real = httpx.AsyncClient

    def client(**kw):
        return real(transport=httpx.MockTransport(handler), **kw)

    return client


@needs_contract
@pytest.mark.parametrize(
    ("status", "body", "named"),
    [
        pytest.param(200, {"items": []}, "next_cursor", id="answer-short"),
        pytest.param(201, {"items": [], "next_cursor": None}, "answers 200", id="201"),
        pytest.param(404, {"detail": "nope"}, "error", id="refusal-not-comms"),
        pytest.param(404, "not json", "not JSON", id="refusal-not-json"),
    ],
)
async def test_a_fake_on_the_wire_out_of_the_api_is_found(
    monkeypatch, status, body, named
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if isinstance(body, str):
            return httpx.Response(status, text=body)
        return httpx.Response(status, json=body)

    assert isinstance(comms_module.httpx, HttpxFacade)
    monkeypatch.setattr(settings, "comms_api_url", "http://comms.test")
    # velo's own reading of the answer is not the point here: suppressed.
    with (
        patch("app.core.comms.httpx.AsyncClient", _wire(handler)),
        planted() as found,
        contextlib.suppress(Exception),
    ):
        await comms_module.comms_request("GET", f"/api/v1/threads/{_THREAD}/messages")
    assert any(named in f for f in found), found
    # The patch was the facade's, comms' alone, and it is undone.
    assert comms_module.httpx._client is None


@needs_contract
@pytest.mark.parametrize(
    ("status", "body"),
    [
        pytest.param(200, {"items": [], "next_cursor": None}, id="answer"),
        pytest.param(
            404,
            {"error": {"class": "not_found", "message": "no such thread"}},
            id="refusal",
        ),
    ],
)
async def test_a_fake_on_the_wire_in_the_api_is_not(monkeypatch, status, body) -> None:
    monkeypatch.setattr(settings, "comms_api_url", "http://comms.test")
    handler = _wire(lambda request: httpx.Response(status, json=body))
    with (
        patch("app.core.comms.httpx.AsyncClient", handler),
        planted() as found,
        contextlib.suppress(Exception),
    ):
        await comms_module.comms_request("GET", f"/api/v1/threads/{_THREAD}/messages")
    assert found == []


# ---------------------------------------------------------------------------
# 4. A push
# ---------------------------------------------------------------------------


class _Acks:
    def __init__(self) -> None:
        self.acked: list = []

    async def xack(self, _stream, _group, entry_id) -> None:
        self.acked.append(entry_id)


@needs_contract
async def test_a_push_out_of_its_schema_is_found(monkeypatch) -> None:
    monkeypatch.setattr(comms_listener, "handle_key", AsyncMock(return_value=True))
    redis = _Acks()
    with planted() as found:
        await comms_listener.process_entries(
            redis, [(b"1-0", {b"v": b"1", b"idempotency_key": b"k", b"status": b"x"})]
        )
    assert any("status" in f for f in found), found
    with planted() as found:
        await comms_listener.process_entries(
            redis, [(b"2-0", {b"v": b"1", b"idempotency_key": b"k"})]
        )
    assert found == []
    assert redis.acked == [b"1-0", b"2-0"]
