# =============================================================================
# VELO Backend -- the client of the instance's meet (BE-308)
# =============================================================================
#
# Contract MEET API v1 (1.4): https://<api>/v1/..., `Authorization: Bearer
# <MEET_API_KEY>` on every request, JSON, time in RFC 3339 UTC with `Z`.
# The base (MEET_API_URL) is the passport's; the version is velo's, here.
#
#   POST  /v1/meetings                 -> 201 new | 200 the same (creation_key)
#   PATCH /v1/meetings/{id}            -> 200
#   POST  /v1/meetings/{id}/close      -> 200 (idempotent)
#   POST  /v1/meetings/{id}/entries    -> 201 the entry
#   GET   /v1/events?after&limit&wait  -> 200 {events, cursor}
#
# What comes back is one of three outcomes for the caller:
#   - a body of the contract's form (fields velo does not know are ignored,
#     contract §1 and §8);
#   - MeetRefusalError -- meet answered with its error {"error": {"code", ...}}:
#     the HTTP status, the machine-readable code and the facts beside it;
#   - MeetUnavailableError -- 503, or no answer at all (a broken connection, a
#     timeout), or an answer not of the contract's form: meet could not give
#     what was asked now.
# GET /v1/meetings/{id} is not here: velo never reads a meeting back (the
# answer to a refusal of the meet call is a new entry, owner decision 10).
#
# Never called with the option `meet` off: every call refuses before any
# HTTP (MeetOffError) -- the backstop of the callers' own checks, as the
# Zoom client's. The key and the token are never logged; a body is never
# logged either -- an entry carries the token.
# =============================================================================

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx
import structlog

from app.core.config import settings

logger = structlog.get_logger()

API_VERSION = "/v1"
MEETINGS_PATH = f"{API_VERSION}/meetings"
EVENTS_PATH = f"{API_VERSION}/events"

# Tests put a fake meet here (httpx.MockTransport); None -- the network.
_transport: httpx.AsyncBaseTransport | None = None


class MeetOffError(RuntimeError):
    """The option `meet` is off: nothing is sent."""


class MeetUnavailableError(Exception):
    """meet did not give what was asked now: 503, no answer, or an answer
    not of the contract's form. `reason` names which, for the log; `status`
    is meet's HTTP status where the answer's status decided the outcome
    (None: no answer, or a 2xx answer whose body is not of the form).
    """

    def __init__(self, path: str, reason: str, status: int | None = None) -> None:
        super().__init__(f"{path}: {reason}")
        self.path = path
        self.reason = reason
        self.status = status

    @property
    def meet_is_down(self) -> bool:
        """Whether this is meet not answering, the case a creation falls
        back to the next platform on (plan decision 73): no answer, 503, or
        another 5xx -- not an answer of meet's out of the contract's form
        with a status below 500 (meet answered; it may have made the
        meeting)."""
        if self.reason == "unreachable":
            return True
        return self.status is not None and self.status >= 500


class MeetRefusalError(Exception):
    """meet's error (contract §2): its HTTP status, its code, its facts."""

    def __init__(
        self, path: str, status: int, code: str, facts: dict[str, Any]
    ) -> None:
        super().__init__(f"{path}: {status} {code}")
        self.path = path
        self.status = status
        self.code = code
        self.facts = facts


@dataclass(frozen=True)
class Meeting:
    """The fields of a meeting velo reads (contract §3)."""

    id: str
    closes_at: str | None
    max_participants: int | None


@dataclass(frozen=True)
class FeedPage:
    """One read of the feed: the events as they came, and the cursor."""

    events: list[Any]
    cursor: str


def rfc3339(moment: datetime) -> str:
    """A moment as the contract writes it: UTC, whole seconds, `Z`."""
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _client(read_timeout: float) -> httpx.AsyncClient:
    if not settings.option_meet:
        raise MeetOffError("the option meet is off")
    return httpx.AsyncClient(
        base_url=settings.meet_api_url,
        headers={"Authorization": f"Bearer {settings.meet_api_key}"},
        timeout=httpx.Timeout(settings.meet_http_timeout_seconds, read=read_timeout),
        transport=_transport,
    )


async def _request(
    method: str,
    path: str,
    *,
    ok: tuple[int, ...],
    read_timeout: float | None = None,
    **kwargs: Any,
) -> tuple[int, Any]:
    """One call; returns (status, body) for a status in `ok`, raises the
    other two outcomes otherwise. `path` in the log is the route's form,
    never a meeting's id with a body."""
    async with _client(read_timeout or settings.meet_http_timeout_seconds) as client:
        try:
            response = await client.request(method, path, **kwargs)
        except httpx.HTTPError as exc:
            # The class only: an exception's text may carry the request.
            logger.warning(
                "meet_unreachable", path=_route(path), error=type(exc).__name__
            )
            raise MeetUnavailableError(path, "unreachable") from None
    try:
        body = response.json()
    except ValueError:
        body = None
    status = response.status_code
    if status in ok:
        if body is None:
            logger.error("meet_body_not_json", path=_route(path), status=status)
            raise MeetUnavailableError(path, "not_json", status)
        return status, body
    error = body.get("error") if isinstance(body, dict) else None
    code = error.get("code") if isinstance(error, dict) else None
    if status == 503:
        logger.warning("meet_not_ready", path=_route(path))
        raise MeetUnavailableError(path, "unavailable", status)
    if not isinstance(code, str) or not code:
        logger.error("meet_error_not_of_form", path=_route(path), status=status)
        raise MeetUnavailableError(path, "error_not_of_form", status)
    facts = {k: v for k, v in error.items() if k != "code"}
    raise MeetRefusalError(path, status, code, facts)


def _route(path: str) -> str:
    """The route of a path, its meeting's id taken out: /v1/meetings/{id}/..."""
    parts = path.split("/")
    if len(parts) > 3 and parts[1:3] == ["v1", "meetings"]:
        parts[3] = "{id}"
    return "/".join(parts)


def _meeting(body: Any, path: str) -> Meeting:
    meeting_id = body.get("id") if isinstance(body, dict) else None
    if not isinstance(meeting_id, str) or not meeting_id or len(meeting_id) > 128:
        logger.error("meet_meeting_not_of_form", path=_route(path))
        raise MeetUnavailableError(path, "not_of_form")
    closes_at = body.get("closes_at")
    places = body.get("max_participants")
    return Meeting(
        id=meeting_id,
        closes_at=closes_at if isinstance(closes_at, str) else None,
        max_participants=places if type(places) is int else None,
    )


async def create_meeting(
    *,
    closes_at: datetime,
    max_participants: int,
    creation_key: str,
) -> Meeting:
    """POST /v1/meetings with wait_for_host true (owner decision 7, never
    changed afterwards). 201 and 200 (the same meeting, a repeat of the key)
    are one outcome to velo."""
    _status, body = await _request(
        "POST",
        MEETINGS_PATH,
        ok=(200, 201),
        json={
            "closes_at": rfc3339(closes_at),
            "max_participants": max_participants,
            "wait_for_host": True,
            "creation_key": creation_key,
        },
    )
    return _meeting(body, MEETINGS_PATH)


async def patch_meeting(
    meeting_id: str,
    *,
    closes_at: datetime,
    max_participants: int,
) -> Meeting:
    """PATCH the meeting's time and places; wait_for_host is never sent."""
    path = f"{MEETINGS_PATH}/{meeting_id}"
    _status, body = await _request(
        "PATCH",
        path,
        ok=(200,),
        json={"closes_at": rfc3339(closes_at), "max_participants": max_participants},
    )
    return _meeting(body, path)


async def close_meeting(meeting_id: str) -> None:
    """POST .../close; 200 also when someone closed it before (§3.4)."""
    path = f"{MEETINGS_PATH}/{meeting_id}/close"
    await _request("POST", path, ok=(200,))


async def create_entry(
    meeting_id: str,
    *,
    participant_id: str,
    role: str,
    display_name: str,
) -> dict[str, Any]:
    """POST .../entries -> the entry as meet gave it (a dict). Its fields
    are checked by the caller (meet/entry.py): the frontend gets it whole."""
    path = f"{MEETINGS_PATH}/{meeting_id}/entries"
    _status, body = await _request(
        "POST",
        path,
        ok=(201,),
        json={
            "participant_id": participant_id,
            "role": role,
            "display_name": display_name,
        },
    )
    if not isinstance(body, dict):
        logger.error("meet_entry_not_of_form", path=_route(path))
        raise MeetUnavailableError(path, "not_of_form")
    return body


async def read_events(*, after: str | None, limit: int, wait: int) -> FeedPage:
    """GET /v1/events: one page of the feed, held up to `wait` seconds when
    there is nothing new. The read timeout is the wait plus the timeout of
    one call."""
    params: dict[str, Any] = {"limit": limit, "wait": wait}
    if after is not None:
        params["after"] = after
    _status, body = await _request(
        "GET",
        EVENTS_PATH,
        ok=(200,),
        read_timeout=wait + settings.meet_http_timeout_seconds,
        params=params,
    )
    events = body.get("events") if isinstance(body, dict) else None
    cursor = body.get("cursor") if isinstance(body, dict) else None
    if not isinstance(events, list) or not isinstance(cursor, str) or not cursor:
        logger.error("meet_feed_not_of_form", path=EVENTS_PATH)
        raise MeetUnavailableError(EVENTS_PATH, "not_of_form")
    return FeedPage(events=events, cursor=cursor)
