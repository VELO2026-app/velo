# =============================================================================
# VELO Backend -- comms 3.0.0: Idempotency-Key on the calls that create,
# refusals read by class (items 25-26); every refusal an object of its own
# (BE-426)
# =============================================================================
#
# telegram_id band: 88400-88499 (student 88401, other student 88402,
# master 88403, admin 88404). Declared module-level below as
# _TID_MIN/_TID_MAX, once. Checked free before it was claimed: no literal
# 884xx occurs in tests/, and 88300-88399 (test_comms_message_feeds.py)
# ends below it.
#
# THE DEFECT THIS PINS. comms 3.0.0 REQUIRES an Idempotency-Key on
# POST /threads and POST /threads/{id}/messages and refuses without one
# (422, class `validation`). comms_request sent no such header, so every
# send and every open failed on the stand -- and the person saw a generic
# "rejected", because core/comms.py looked for `detail` while comms puts
# its text in `error.message`.
#
# The keys are asserted AT THE WIRE (the header comms_request puts on the
# HTTP request), not on the arguments of a mocked comms_request -- the
# layer the claim lives on.
# =============================================================================

import ast
import builtins
import hashlib
import traceback
from collections.abc import AsyncGenerator, Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from unittest.mock import patch
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import HTTPException
from httpx import AsyncClient
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import comms
from app.core.comms import comms_login_request, comms_request
from app.core.config import settings
from app.core.events.models import OutboxEvent
from app.modules.auth.comms_telegram import COMPLETE_PATH
from app.modules.chats.models import ChatThread
from app.modules.masters.models import MasterProfile
from app.modules.support.models import SupportThread, SupportTicket
from app.modules.support.service import MESSAGE_RECEIVED_TYPE
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, login_user

_TID_MIN = 88400
_TID_MAX = 88499

_TID_STUDENT = 88401
_TID_OTHER = 88402
_TID_MASTER = 88403
_TID_ADMIN = 88404

_KEY = "Idempotency-Key"


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    # Committed each time: an open delete would hold the band's rows
    # locked, and the next login (another session) would wait on it.
    async def _clean() -> None:
        await full_cleanup_range(
            db_session, _TID_MIN, _TID_MAX, delete_users=True,
        )
        # BE-172: a support message here emits support.message_received to
        # group:admins; a group-targeted row names no user, so
        # full_cleanup_range cannot see it -- deleted by type.
        await db_session.execute(
            delete(OutboxEvent).where(
                OutboxEvent.payload["type"].astext == MESSAGE_RECEIVED_TYPE
            )
        )
        await db_session.commit()

    await _clean()
    yield
    await _clean()


# ===========================================================================
# A fake comms at the HTTP layer: records every request, answers by route.
# ===========================================================================


class _Wire:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.refusal: tuple[int, Any] | None = None

    def client_class(self):
        wire = self

        class _Client:
            def __init__(self, *args: object, **kwargs: object) -> None:
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *exc: object) -> None:
                return None

            async def request(self, method, url, *, params=None, json=None,
                              headers=None):
                wire.calls.append(
                    {"method": method, "url": url, "json": json,
                     "headers": dict(headers or {})}
                )
                if wire.refusal is not None:
                    status, body = wire.refusal
                    if isinstance(body, str):
                        return httpx.Response(status, text=body)
                    return httpx.Response(status, json=body)
                if url.endswith("/messages"):
                    return httpx.Response(200, json={
                        "id": str(uuid4()), "thread_id": str(uuid4()),
                        "sender": (json or {}).get("sender"),
                        "body": (json or {}).get("body"),
                        "created_at": "2026-09-28T10:00:00+00:00",
                    })
                if url.endswith("/api/v1/sections"):
                    return httpx.Response(200, json={
                        "id": str(uuid4()), "key": "support",
                        "label": "Support", "created_at": "2026-09-28T10:00:00+00:00",
                    })
                if url.endswith("/api/v1/threads"):
                    return httpx.Response(200, json={
                        "id": str(uuid4()), "client": (json or {}).get("client"),
                        "operator_kind": (json or {}).get("operator_kind"),
                        "operator_value": (json or {}).get("operator_value"),
                        "assignee": None, "kind": "dm", "status": "open",
                        "subject_type": None, "subject_id": None,
                        "title": (json or {}).get("title"), "priority": None,
                        "last_message_at": None,
                        "created_at": "2026-09-28T10:00:00+00:00",
                        "revision": 1,  # BE-324: comms 4.6 answers it (openapi.json)
                        "created": True,
                    })
                return httpx.Response(200, json={})

        return _Client

    def keys(self, suffix: str) -> list[str | None]:
        return [
            c["headers"].get(_KEY) for c in self.calls
            if c["method"] == "POST" and c["url"].endswith(suffix)
        ]



# BE-324: a route of comms, so the request is one comms takes and the
# contract guard judges only the answers. It was "/api/v1/x", a route comms
# does not have: velo's reading of a refusal does not depend on the route.
_ROUTE = "/api/v1/threads/00000000-0000-4000-8000-0000000000aa/messages"
_OFF = pytest.mark.comms_off_contract(
    "a refusal body comms never sends: the test holds that velo cannot read it"
)


@pytest.fixture
def wire():
    w = _Wire()
    with (
        patch.object(settings, "comms_api_url", "http://comms-test.invalid"),
        patch("app.core.comms.httpx.AsyncClient", w.client_class()),
        # support/service.py caches the section id per process.
        patch("app.modules.support.service._support_section_id", None),
    ):
        yield w


async def _login(client, db_session, telegram_id: int, role: str | None = None):
    auth = await login_user(client, telegram_id=telegram_id, first_name="Me")
    if role is None:
        return auth
    user_id = UUID(auth["user"]["id"])
    if role == UserRole.MASTER.value:
        db_session.add(
            MasterProfile(
                user_id=user_id,
                data={"account": {"status": "verified"}, "profile": {
                    "display_name": "Test Master",
                    "bio": "b",
                }},
            )
        )
    user = await db_session.get(User, user_id)
    user.role = role
    await db_session.commit()
    return await login_user(client, telegram_id=telegram_id, first_name="Me")


async def _chat_thread(client, db_session) -> tuple[dict, UUID, UUID]:
    """A student-master DM pointer: (student auth, master id, thread id)."""
    student = await _login(client, db_session, _TID_STUDENT)
    master = await _login(client, db_session, _TID_MASTER, UserRole.MASTER.value)
    thread_id = uuid4()
    db_session.add(
        ChatThread(
            comms_thread_id=thread_id,
            client_user_id=UUID(student["user"]["id"]),
            operator_user_id=UUID(master["user"]["id"]),
        )
    )
    await db_session.commit()
    return student, UUID(master["user"]["id"]), thread_id


def _expected(user_id: str, client_key: str) -> str:
    return f"msg:{user_id}:{hashlib.sha256(client_key.encode()).hexdigest()}"


# ===========================================================================
# 1. Keys on the wire
# ===========================================================================


@pytest.mark.asyncio
class TestMessageKeys:
    async def test_without_a_client_key_each_send_has_its_own(
        self, client: AsyncClient, db_session: AsyncSession, wire: _Wire,
    ) -> None:
        student, _master_id, thread_id = await _chat_thread(client, db_session)
        for _ in range(2):
            resp = await client.post(
                f"/api/v1/chats/{thread_id}/messages",
                json={"body": "ok"},
                headers=auth_headers(student["session_token"]),
            )
            assert resp.status_code == 200, resp.text
        first, second = wire.keys("/messages")
        assert first and second and first != second
        assert first.startswith("msg:")

    async def test_the_same_client_key_is_the_same_key_twice(
        self, client: AsyncClient, db_session: AsyncSession, wire: _Wire,
    ) -> None:
        """POVTOR: one intent, one key -- comms keeps one message for it."""
        student, _master_id, thread_id = await _chat_thread(client, db_session)
        for _ in range(2):
            resp = await client.post(
                f"/api/v1/chats/{thread_id}/messages",
                json={"body": "ok"},
                headers={
                    **auth_headers(student["session_token"]), _KEY: "tap-1",
                },
            )
            assert resp.status_code == 200, resp.text
        first, second = wire.keys("/messages")
        assert first == second == _expected(student["user"]["id"], "tap-1")
        assert len(first) == 105

    async def test_two_people_with_one_client_key_never_share_a_key(
        self, client: AsyncClient, db_session: AsyncSession, wire: _Wire,
    ) -> None:
        """comms' key index is global: the sender is part of the key."""
        student, master_id, thread_id = await _chat_thread(client, db_session)
        other = await _login(client, db_session, _TID_OTHER)
        other_thread = uuid4()
        db_session.add(
            ChatThread(
                comms_thread_id=other_thread,
                client_user_id=UUID(other["user"]["id"]),
                operator_user_id=master_id,
            )
        )
        await db_session.commit()
        for auth, tid in ((student, thread_id), (other, other_thread)):
            resp = await client.post(
                f"/api/v1/chats/{tid}/messages",
                json={"body": "ok"},
                headers={**auth_headers(auth["session_token"]), _KEY: "same"},
            )
            assert resp.status_code == 200, resp.text
        mine, theirs = wire.keys("/messages")
        assert mine != theirs
        assert mine == _expected(student["user"]["id"], "same")

    @pytest.mark.parametrize("bad", ["", "   ", "k" * 201])
    async def test_a_client_key_comms_would_refuse_is_refused_here(
        self, client: AsyncClient, db_session: AsyncSession, wire: _Wire,
        bad: str,
    ) -> None:
        """NEHVATKA / PUSTOTA, with the pair: 200 characters pass."""
        student, _master_id, thread_id = await _chat_thread(client, db_session)
        resp = await client.post(
            f"/api/v1/chats/{thread_id}/messages",
            json={"body": "ok"},
            headers={**auth_headers(student["session_token"]), _KEY: bad},
        )
        assert resp.status_code == 422
        assert wire.calls == []
        resp = await client.post(
            f"/api/v1/chats/{thread_id}/messages",
            json={"body": "ok"},
            headers={**auth_headers(student["session_token"]), _KEY: "k" * 200},
        )
        assert resp.status_code == 200, resp.text
        assert wire.keys("/messages") == [
            _expected(student["user"]["id"], "k" * 200)
        ]


@pytest.mark.asyncio
class TestOpenKeys:
    async def test_every_chat_open_gets_its_own_key(
        self, client: AsyncClient, db_session: AsyncSession, wire: _Wire,
    ) -> None:
        """A stable key would turn the second open into a replay that says
        `created: True` -- a second "conversation started" in the diary."""
        student = await _login(client, db_session, _TID_STUDENT)
        master = await _login(
            client, db_session, _TID_MASTER, UserRole.MASTER.value,
        )
        for _ in range(2):
            resp = await client.post(
                "/api/v1/chats",
                json={"master_id": master["user"]["id"]},
                headers=auth_headers(student["session_token"]),
            )
            assert resp.status_code in (200, 201), resp.text
        first, second = wire.keys("/api/v1/threads")
        assert first and second and first != second
        assert first.startswith("thread-open:")

    async def test_a_support_ticket_is_keyed_by_the_clients_key(
        self, client: AsyncClient, db_session: AsyncSession, wire: _Wire,
    ) -> None:
        """REPLACES test_support_open_and_send_follow_their_two_rules: the
        open took a fresh key per request (one eternal `dm` thread, deduped
        by comms on the pair) and the message the client's key. BE-162
        made every appeal a `ticket` thread -- a fresh thread per call -- so
        a fresh open key would make a retried submit a second ticket. Now
        ONE rule: the client's key names the appeal, and both the thread
        (`ticket:` + the message key) and the message are keyed by it; a
        submit without one gets fresh keys, its own appeal."""
        student = await _login(client, db_session, _TID_STUDENT)
        headers = auth_headers(student["session_token"])
        for _ in range(2):
            resp = await client.post(
                "/api/v1/support/tickets",
                json={"topic": "technical", "body": "help"},
                headers={**headers, _KEY: "form-1"},
            )
            assert resp.status_code == 200, resp.text
        resp = await client.post(
            "/api/v1/support/tickets",
            json={"topic": "technical", "body": "help"},
            headers=headers,
        )
        assert resp.status_code == 200, resp.text
        message_key = _expected(student["user"]["id"], "form-1")
        opens = wire.keys("/api/v1/threads")
        assert opens[:2] == [f"ticket:{message_key}"] * 2
        assert opens[2] not in (None, f"ticket:{message_key}")
        assert opens[2].startswith("ticket:msg:")
        sends = wire.keys("/messages")
        assert sends[:2] == [message_key] * 2
        assert sends[2] not in (None, message_key)

    async def test_an_admin_reply_carries_the_admins_key(
        self, client: AsyncClient, db_session: AsyncSession, wire: _Wire,
    ) -> None:
        admin = await _login(client, db_session, _TID_ADMIN, UserRole.ADMIN.value)
        opener = await _login(client, db_session, _TID_STUDENT)
        thread_id = uuid4()
        pointer = SupportThread(
            comms_thread_id=thread_id,
            client_user_id=UUID(opener["user"]["id"]),
        )
        db_session.add(pointer)
        await db_session.flush()
        # A ticket since BE-162: an admin replies in tickets only (a pointer
        # without one is a person's read-only history).
        db_session.add(
            SupportTicket(
                support_thread_id=pointer.id,
                topic="technical",
                category="tech",
                status="open",
                status_changed_at=datetime.now(UTC),
                version=1,
            )
        )
        await db_session.commit()
        resp = await client.post(
            f"/api/v1/support/threads/{thread_id}/messages",
            json={"body": "on it"},
            headers={**auth_headers(admin["session_token"]), _KEY: "r-1"},
        )
        assert resp.status_code == 200, resp.text
        assert wire.keys("/messages") == [_expected(admin["user"]["id"], "r-1")]


# ===========================================================================
# 2. Refusals read by class
# ===========================================================================


def _refusal(cls: str, message: str = "comms says") -> dict:
    return {"error": {"class": cls, "message": message}}


@pytest.mark.asyncio
class TestRefusals:
    @pytest.mark.parametrize(
        ("status", "cls"),
        [(422, "validation"), (404, "not_found"), (409, "conflict")],
    )
    async def test_a_client_meaningful_class_is_forwarded_with_its_text(
        self, wire: _Wire, status: int, cls: str,
    ) -> None:
        wire.refusal = (status, _refusal(cls, "the reason"))
        with pytest.raises(HTTPException) as caught:
            await comms_request("GET", _ROUTE)
        assert caught.value.status_code == status
        assert caught.value.detail == "the reason"

    async def test_forbidden_is_ours_unless_the_call_opted_in(
        self, wire: _Wire,
    ) -> None:
        wire.refusal = (403, _refusal("forbidden", "claim it first"))
        with pytest.raises(HTTPException) as default:
            await comms_request("GET", _ROUTE)
        with pytest.raises(HTTPException) as opted:
            await comms_request("GET", _ROUTE, forward_403=True)
        assert default.value.status_code == 502
        assert (opted.value.status_code, opted.value.detail) == (
            403, "claim it first",
        )

    @pytest.mark.parametrize(
        ("status", "body"),
        [
            (401, _refusal("unauthorized")),  # our token -- never a logout
            (405, _refusal("method_not_allowed")),
            (409, _refusal("stale_snapshot")),  # a sync-event class
            (409, _refusal("recipient_deleted")),
            (404, _refusal("conflict")),  # class and status disagree
            # BE-324: the four below are bodies comms never sends -- a class
            # it does not have, no envelope, no object, no JSON: the test
            # holds velo's reading of each, so the contract guard records
            # them and does not fail it.
            pytest.param(422, _refusal("no_such_class"), marks=_OFF),
            pytest.param(422, {"detail": "comms 2.0.0 form"}, marks=_OFF),
            pytest.param(422, {"error": "a string"}, marks=_OFF),
            pytest.param(422, "not json at all", marks=_OFF),
        ],
    )
    async def test_a_refusal_we_cannot_read_is_a_502(
        self, wire: _Wire, status: int, body: Any,
    ) -> None:
        wire.refusal = (status, body)
        with pytest.raises(HTTPException) as caught:
            await comms_request("GET", _ROUTE)
        assert caught.value.status_code == 502

    async def test_the_unreadable_refusal_logs_class_and_status_not_text(
        self, wire: _Wire,
    ) -> None:
        wire.refusal = (404, _refusal("conflict", "secret text"))
        with patch("app.core.comms.logger") as log, pytest.raises(HTTPException):
            await comms_request("GET", _ROUTE)
        log.error.assert_called_once()
        assert log.error.call_args.args == ("comms_refusal_shape_unexpected",)
        assert log.error.call_args.kwargs == {
            "path": _ROUTE, "status": 404, "error_class": "conflict",
            "body_type": "dict",
        }
        assert "secret text" not in repr(log.error.call_args)

    async def test_a_missing_key_refusal_now_reaches_the_person_as_text(
        self, client: AsyncClient, db_session: AsyncSession, wire: _Wire,
    ) -> None:
        """The stand's symptom, end to end: comms' 422 with its message is
        a 422 with THAT message, not "Notification service rejected"."""
        student, _master_id, thread_id = await _chat_thread(client, db_session)
        wire.refusal = (
            422, _refusal("validation", "the Idempotency-Key header is required"),
        )
        resp = await client.post(
            f"/api/v1/chats/{thread_id}/messages",
            json={"body": "ok"},
            headers=auth_headers(student["session_token"]),
        )
        assert resp.status_code == 422
        assert "Idempotency-Key" in resp.text


# ===========================================================================
# 3. Every refusal is an object of its own (BE-426)
# ===========================================================================


class _Fails:
    """httpx.AsyncClient whose every request ends in `error`."""

    def __init__(self, error: type[httpx.TransportError]) -> None:
        self.error = error

    def __call__(self, **_: Any) -> "_Fails":
        return self

    async def __aenter__(self) -> "_Fails":
        return self

    async def __aexit__(self, *exc: object) -> None:
        return None

    async def request(self, *_: Any, **__: Any) -> None:
        raise self.error("no answer")

    post = request


def _frames(error: BaseException) -> int:
    return len(traceback.extract_tb(error.__traceback__))


async def _refused(call: Callable[[], Awaitable[Any]]) -> HTTPException:
    with pytest.raises(HTTPException) as caught:
        await call()
    return caught.value


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("error", "status", "detail"),
    [
        (httpx.ConnectError, 502, "Notification service is unavailable"),
        (httpx.ReadTimeout, 504, "Notification service timed out"),
    ],
)
@pytest.mark.parametrize(
    "call",
    [
        lambda: comms_request("GET", _ROUTE),
        lambda: comms_login_request(COMPLETE_PATH, {"state": "s" * 43, "code": "c"}),
    ],
    ids=["comms_request", "comms_login_request"],
)
async def test_two_failures_are_two_objects(
    call: Callable[[], Awaitable[Any]],
    error: type[httpx.TransportError],
    status: int,
    detail: str,
) -> None:
    """One object raised by every request kept the frames of all of them, and
    the last one's error as its cause."""
    with (
        patch.object(settings, "comms_api_url", "http://comms-test.invalid"),
        patch("app.core.comms.httpx.AsyncClient", _Fails(error)),
    ):
        first = await _refused(call)
        frames, cause = _frames(first), first.__cause__
        second = await _refused(call)
    assert (first.status_code, first.detail) == (status, detail)
    assert (second.status_code, second.detail) == (status, detail)
    assert first is not second
    assert 0 < _frames(second) <= frames
    assert _frames(first) == frames
    assert isinstance(cause, error)
    assert first.__cause__ is cause
    assert second.__cause__ is not cause


@pytest.mark.asyncio
async def test_two_unreadable_refusals_are_two_objects(wire: _Wire) -> None:
    """The refusals `_refusal` returns and its caller raises."""
    wire.refusal = (401, _refusal("unauthorized"))
    first = await _refused(lambda: comms_request("GET", _ROUTE))
    frames = _frames(first)
    second = await _refused(lambda: comms_request("GET", _ROUTE))
    assert first.status_code == second.status_code == 502
    assert first is not second
    assert 0 < _frames(second) <= frames


def _name(node: ast.expr) -> str | None:
    if isinstance(node, ast.Attribute):
        return node.attr
    return node.id if isinstance(node, ast.Name) else None


def _shared_exceptions(sources: dict[str, str]) -> list[str]:
    """Where `sources` make an exception outside a function body -- at the
    level of a module or a class, or as a default of an argument: one object
    for every raise."""
    trees = {path: ast.parse(source) for path, source in sources.items()}
    exceptions = {"HTTPException"} | {
        name
        for name, value in vars(builtins).items()
        if isinstance(value, type) and issubclass(value, BaseException)
    }
    classes = [
        node
        for tree in trees.values()
        for node in ast.walk(tree)
        if isinstance(node, ast.ClassDef)
    ]
    known = 0
    while known != len(exceptions):
        known = len(exceptions)
        exceptions |= {
            node.name
            for node in classes
            if any(_name(base) in exceptions for base in node.bases)
        }
    found = []
    for path, tree in trees.items():
        per_call: set[ast.AST] = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef):
                per_call.update(n for part in node.body for n in ast.walk(part))
            elif isinstance(node, ast.Lambda):
                per_call.update(ast.walk(node.body))
        found += [
            f"{path}:{node.lineno}"
            for node in ast.walk(tree)
            if isinstance(node, ast.Call)
            and _name(node.func) in exceptions
            and node not in per_call
        ]
    return found


def test_no_exception_of_the_app_is_shared_between_raises() -> None:
    app = Path(comms.__file__).parents[1]
    sources = {
        str(path.relative_to(app)): path.read_text(encoding="utf-8")
        for path in app.rglob("*.py")
    }
    assert "core/comms.py" in sources
    assert _shared_exceptions(sources) == []
    # The pair: what it looks for, it finds.
    assert _shared_exceptions(
        {
            "own.py": "class Own(ValueError): ...\nGONE = Own()\n",
            "default.py": "def f(e=HTTPException(502)):\n    raise e\n",
            "fresh.py": "def f():\n    raise HTTPException(502)\n",
        }
    ) == ["own.py:2", "default.py:1"]
