# =============================================================================
# VELO Backend -- Zoom: the client of its REST API (E21, BE-422)
# =============================================================================
#
# CREDENTIALS are the connection's (spec.py). Never logged, never stored,
# never returned: an error carries the HTTP status and Zoom's numeric code,
# not its text -- a body may name people or repeat what was sent (BE-190).
#
# TOKEN: Server-to-Server OAuth, kept in memory only, one per account and
# app, fetched again a minute before it expires.
#
# There is no Zoom sandbox. Tests put a fake Zoom into _transport
# (httpx.MockTransport); the code under test is this one.
# =============================================================================

import time
from typing import Any

import httpx
import structlog

from app.modules.stream.connections import Connection

logger = structlog.get_logger()

OAUTH_URL = "https://zoom.us/oauth/token"
API_BASE = "https://api.zoom.us/v2"

OAUTH_TIMEOUT_SECONDS = 10.0
HTTP_TIMEOUT_SECONDS = 15.0
PAGE_SIZE = 300
# Pages of one list read at most: a cursor that never ends must not spin.
MAX_PAGES = 200

_transport: httpx.AsyncBaseTransport | None = None

# (account, app) -> (token, when it is to be fetched again, monotonic).
_tokens: dict[tuple[str, str], tuple[str, float]] = {}


class ZoomAPIError(Exception):
    """A non-2xx answer, no answer (status None), or an answer not of the
    form. `reason` is safe for a log and for the row."""

    def __init__(
        self, reason: str, status: int | None = None, code: int | None = None
    ) -> None:
        self.status = status
        self.code = code
        if status is not None:
            reason = f"{reason}: {status}" + (f" code {code}" if code else "")
        self.reason = reason
        super().__init__(reason)


def _code(response: httpx.Response) -> int | None:
    try:
        body = response.json()
    except ValueError:
        return None
    code = body.get("code") if isinstance(body, dict) else None
    return code if type(code) is int else None


async def _send(what: str, seconds: float, *args: Any, **kwargs: Any) -> httpx.Response:
    async with httpx.AsyncClient(timeout=seconds, transport=_transport) as client:
        try:
            response = await client.request(*args, **kwargs)
        except httpx.HTTPError as exc:
            # The class only: the text may carry the address with its query.
            raise ZoomAPIError(f"{what}: {type(exc).__name__}") from None
    if response.status_code >= 300:
        raise ZoomAPIError(what, response.status_code, _code(response))
    return response


async def _access_token(service: Connection) -> str:
    keys = service.settings
    owner = (keys["account_id"], keys["client_id"])
    held = _tokens.get(owner)
    if held is not None and time.monotonic() < held[1]:
        return held[0]
    response = await _send(
        "oauth",
        OAUTH_TIMEOUT_SECONDS,
        "POST",
        OAUTH_URL,
        params={
            "grant_type": "account_credentials",
            "account_id": keys["account_id"],
        },
        auth=httpx.BasicAuth(keys["client_id"], keys["client_secret"]),
    )
    body = _body("oauth", response)
    token = body.get("access_token")
    if not isinstance(token, str) or not token:
        raise ZoomAPIError("oauth: no token in the answer")
    lifetime = body.get("expires_in", 3600)
    _tokens[owner] = (token, time.monotonic() + max(lifetime - 60, 0))
    return token


def _body(what: str, response: httpx.Response) -> dict[str, Any]:
    if response.status_code == 204 or not response.content:
        return {}
    try:
        body = response.json()
    except ValueError:
        body = None
    if not isinstance(body, dict):
        raise ZoomAPIError(f"{what}: not of the form")
    return body


async def _request(
    service: Connection,
    what: str,
    method: str,
    path: str,
    *,
    json: dict | None = None,
    params: dict | None = None,
) -> dict[str, Any]:
    """One authenticated call. `what` names it in an error."""
    token = await _access_token(service)
    response = await _send(
        what,
        HTTP_TIMEOUT_SECONDS,
        method,
        f"{API_BASE}{path}",
        json=json,
        params=params,
        headers={"Authorization": f"Bearer {token}"},
    )
    return _body(what, response)


async def _all_pages(
    service: Connection, what: str, path: str, field: str, **params: Any
) -> list[dict]:
    """Every page of a list (BE-41). A list read in part is worse than none:
    a cursor that repeats, or one still pending at the cap, raises."""
    rows: list[dict] = []
    token: str | None = None
    seen: set[str] = set()
    for _ in range(MAX_PAGES):
        page = {"page_size": PAGE_SIZE, **params}
        if token:
            page["next_page_token"] = token
        body = await _request(service, what, "GET", path, params=page)
        rows.extend(r for r in body.get(field) or [] if isinstance(r, dict))
        token = body.get("next_page_token") or None
        if token is None:
            return rows
        if token in seen:
            raise ZoomAPIError(f"{what}: its page cursor repeats")
        seen.add(token)
    raise ZoomAPIError(f"{what}: more pages than {MAX_PAGES}")


async def create_meeting(
    service: Connection,
    *,
    topic: str,
    start_time: str,
    duration_minutes: int,
    timezone: str,
) -> dict:
    """A scheduled meeting of the app's own user. People enter registered;
    the recording is the account's setting too, and said here so that it does
    not hang on a console nobody reading this sees."""
    return await _request(
        service,
        "create a meeting",
        "POST",
        "/users/me/meetings",
        json={
            "topic": topic,
            "type": 2,
            "start_time": start_time,
            "duration": duration_minutes,
            "timezone": timezone,
            "settings": {
                "approval_type": 0,
                "registrants_email_notification": True,
                "join_before_host": False,
                "auto_recording": "cloud",
                # Meant to let more than one guest use the shared
                # registration (T24-38). Whether it does is not confirmed:
                # Zoom's own answers disagree.
                "allow_multiple_devices": True,
            },
        },
    )


async def list_live_meetings(service: Connection) -> list[dict]:
    """The meetings of the app's user running now, whoever made them. Zoom's
    own caveat (its forum): one with only its host in it, and an instant one,
    may be missing."""
    return await _all_pages(
        service, "list live meetings", "/users/me/meetings", "meetings", type="live"
    )


async def patch_meeting(
    service: Connection, meeting_id: str, *, start_time: str, duration_minutes: int
) -> None:
    await _request(
        service,
        "change a meeting",
        "PATCH",
        f"/meetings/{meeting_id}",
        json={"start_time": start_time, "duration": duration_minutes},
    )


async def get_meeting(service: Connection, meeting_id: str) -> dict:
    """The meeting's passcode and host, read at the moment of entering. The
    answer is a bag of credentials: never stored, never logged."""
    return await _request(service, "read a meeting", "GET", f"/meetings/{meeting_id}")


async def get_user_zak(service: Connection, user_id: str, *, ttl_seconds: int) -> dict:
    """The key the host's meeting is started with (scope
    user:read:token:admin). It makes its holder the host of EVERY meeting of
    that Zoom user while it lives: never stored, never logged."""
    return await _request(
        service,
        "read the host's key",
        "GET",
        f"/users/{user_id}/token",
        params={"type": "zak", "ttl": ttl_seconds},
    )


async def delete_meeting(service: Connection, meeting_id: str) -> None:
    await _request(service, "delete a meeting", "DELETE", f"/meetings/{meeting_id}")


async def get_recordings(service: Connection, meeting_id: str) -> dict:
    """404 -- there is none: never made, still being made, or deleted by
    Zoom's own term."""
    return await _request(
        service, "read the recording", "GET", f"/meetings/{meeting_id}/recordings"
    )


async def create_registrant(
    service: Connection, meeting_id: str, *, email: str, first_name: str, last_name: str
) -> dict:
    """Register one person. The same address again is the same registrant.
    The answer may lack join_url."""
    return await _request(
        service,
        "register a person",
        "POST",
        f"/meetings/{meeting_id}/registrants",
        json={"email": email, "first_name": first_name, "last_name": last_name},
    )


async def list_registrants(service: Connection, meeting_id: str) -> list[dict]:
    return await _all_pages(
        service,
        "list the registered",
        f"/meetings/{meeting_id}/registrants",
        "registrants",
    )


async def cancel_registrant(
    service: Connection, meeting_id: str, *, registrant_id: str, email: str
) -> None:
    await _request(
        service,
        "cancel a registration",
        "PUT",
        f"/meetings/{meeting_id}/registrants/status",
        json={
            "action": "cancel",
            "registrants": [{"id": registrant_id, "email": email}],
        },
    )


async def participants_report(
    service: Connection, meeting_id: str, *, with_registrant_id: bool
) -> list[dict]:
    """The report of who was there, every page. Whether include_fields
    changes anything is not established: the connector reads both ways."""
    extra = {"include_fields": "registrant_id"} if with_registrant_id else {}
    return await _all_pages(
        service,
        "read the report",
        f"/report/meetings/{meeting_id}/participants",
        "participants",
        **extra,
    )
