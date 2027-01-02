# =============================================================================
# VELO Backend -- Tests: comms' login module for the Telegram sign-in, faked
# =============================================================================
#
# BE-284: the browser sign-in, the link from the profile and the Telegram
# leg of MCP OAuth ask comms (app/modules/auth/comms_telegram.py). Here comms
# is FakeCommsLogin, in memory, behind the REAL comms_login_request: only
# core/comms.py's own reference to httpx is replaced (the test client of the
# app is an httpx.AsyncClient too, and stays the real one) -- the same seam
# as test_be271_email_login.install_fake_comms.
#
# It answers as comms deploy/contract/openapi.json describes /api/v1/login/*
# (v4.4 = v4.5 = v4.6 = v4.7), and the contract guard holds it to that file:
#   POST /api/v1/login/start    -> 200 {state (43 characters), authorize_url,
#                                  expires_at}; the attempt kept with its
#                                  redirect_uri and bot_access;
#   POST /api/v1/login/complete -> 200 {provider, subject, verified_at,
#                                  telegram: {id, first_name, last_name,
#                                  username, photo_url, bot_access_granted}}
#                                  -- or a refusal: login_unknown (404),
#                                  login_replayed (409), provider_refused
#                                  (422) for a code that is not "tg-<id>".
# A code "tg-<telegram id>" signs in as that Telegram (the convention of the
# OpenID provider these tests had before). `profile` bends the `telegram`
# object (DROP removes a key), `granted` its bot_access_granted, and
# `refuse_complete` / `refuse_start` / `complete_answer` the whole answer.
# Every request is kept: `starts`, `completes` (with the timeout each was
# sent with).
#
# Any other path goes to `other` -- the sign-in by code of
# test_be271_email_login.FakeComms, when a file needs both; without it,
# comms is unreachable there (a connection error), as when no comms is
# configured.
# =============================================================================

import json
import secrets
import types
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from urllib.parse import urlencode

import httpx
import pytest

from app.core import comms
from app.core.config import settings

START = "/api/v1/login/start"
COMPLETE = "/api/v1/login/complete"

# Removes a key from the `telegram` object of the answer.
DROP = object()

_REAL_CLIENT = httpx.AsyncClient



def _refused(status: int, error: dict, headers: dict | None = None) -> httpx.Response:
    """A refusal in comms' one form, {"error": {class, message, ...}}
    (openapi.json Refusal). BE-324: the fake answered without `message`,
    which comms always gives; velo reads the class."""
    return httpx.Response(
        status, json={"error": {"message": "refused", **error}}, headers=headers
    )

class FakeCommsLogin:
    """comms' login module for Telegram, in memory (module header)."""

    def __init__(self, other: Callable[[httpx.Request], httpx.Response] | None = None):
        self.other = other
        self.attempts: dict[str, dict] = {}
        self.starts: list[dict] = []
        self.completes: list[dict] = []
        self.complete_timeouts: list[dict] = []
        self.profile: dict = {}
        self.granted: bool | None = None
        self.refuse_start: tuple[int, dict] | None = None
        self.refuse_complete: tuple[int, dict] | None = None
        self.complete_answer: httpx.Response | None = None

    def state_of(self, url: str) -> str:
        """The state of the attempt whose authorize_url is `url`."""
        for state, attempt in self.attempts.items():
            if attempt["url"] == url:
                return state
        raise AssertionError("no attempt was started with that URL")

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == START:
            return self._start(json.loads(request.content))
        if request.url.path == COMPLETE:
            self.complete_timeouts.append(dict(request.extensions.get("timeout", {})))
            return self._complete(json.loads(request.content))
        if self.other is not None:
            return self.other(request)
        # Any other call of comms: unreachable, as with no comms configured.
        raise httpx.ConnectError("not a path of this fake", request=request)

    def _start(self, body: dict) -> httpx.Response:
        self.starts.append(body)
        if self.refuse_start is not None:
            status, error = self.refuse_start
            return _refused(status, error)
        state = secrets.token_urlsafe(32)
        # Shaped as comms' own (login/attempts.py): Telegram's authorize URL
        # with the client, the return, the scope, the state and PKCE.
        scope = "openid profile"
        if body.get("bot_access"):
            scope += " telegram:bot_access"
        url = "https://telegram-login.test/auth?" + urlencode(
            {
                "client_id": "123456",
                "response_type": "code",
                "redirect_uri": body["redirect_uri"],
                "scope": scope,
                "state": state,
                "code_challenge": "c" * 43,
                "code_challenge_method": "S256",
            }
        )
        self.attempts[state] = {
            "redirect_uri": body["redirect_uri"],
            "bot_access": body.get("bot_access", False),
            "url": url,
            "taken": False,
        }
        expires = datetime.now(UTC) + timedelta(minutes=10)
        return httpx.Response(
            200,
            json={
                "state": state,
                "authorize_url": url,
                "expires_at": expires.isoformat(),
            },
        )

    def _complete(self, body: dict) -> httpx.Response:
        self.completes.append(body)
        if self.refuse_complete is not None:
            status, error = self.refuse_complete
            return _refused(status, error)
        attempt = self.attempts.get(body["state"])
        if attempt is None:
            return _refused(404, {"class": "login_unknown"})
        if attempt["taken"]:
            return _refused(409, {"class": "login_replayed"})
        attempt["taken"] = True
        if self.complete_answer is not None:
            return self.complete_answer
        code = body["code"]
        if not code.startswith("tg-") or not code[3:].isdigit():
            return _refused(422, {"class": "provider_refused"})
        tid = int(code[3:])
        granted = attempt["bot_access"] if self.granted is None else self.granted
        telegram = {
            "id": tid,
            "first_name": "Ученик",
            "last_name": None,
            "username": None,
            "photo_url": None,
            "bot_access_granted": granted,
        } | self.profile
        telegram = {k: v for k, v in telegram.items() if v is not DROP}
        return httpx.Response(
            200,
            json={
                "provider": "telegram",
                "subject": str(tid),
                "verified_at": datetime.now(UTC).isoformat(),
                "telegram": telegram,
            },
        )


def install_fake_comms_login(
    monkeypatch: pytest.MonkeyPatch,
    other: Callable[[httpx.Request], httpx.Response] | None = None,
) -> FakeCommsLogin:
    """Put a FakeCommsLogin behind comms_login_request for the test."""
    fake = FakeCommsLogin(other)

    def client(**kw):
        # Late-bound: a test may wrap fake.handler after the install.
        transport = httpx.MockTransport(lambda request: fake.handler(request))
        return _REAL_CLIENT(transport=transport, **kw)

    proxy = types.SimpleNamespace(
        AsyncClient=client,
        Timeout=httpx.Timeout,
        TimeoutException=httpx.TimeoutException,
        HTTPError=httpx.HTTPError,
        Response=httpx.Response,
    )
    monkeypatch.setattr(comms, "httpx", proxy)
    monkeypatch.setattr(settings, "comms_api_url", "http://comms.test")
    monkeypatch.setattr(settings, "comms_service_token", "token")
    return fake
