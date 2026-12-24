# =============================================================================
# VELO Backend -- meet: the client of its API (BE-308, BE-422)
# =============================================================================
#
# Contract MEET API v1 (1.4): https://<api>/v1/..., `Authorization: Bearer
# <key>` on every request, JSON, time in RFC 3339 UTC with `Z`. The base and
# the key are the connection's; the version is velo's, here.
#
#   POST  /v1/meetings                 -> 201 new | 200 the same (creation_key)
#   PATCH /v1/meetings/{id}            -> 200
#   POST  /v1/meetings/{id}/close      -> 200 (idempotent)
#   POST  /v1/meetings/{id}/entries    -> 201 the entry
#   GET   /v1/events?after&limit&wait  -> 200 {events, cursor}
#
# What comes back is a body of the contract's form (fields velo does not know
# are ignored, §1 and §8), or one of two refusals:
#   - MeetRefusalError: meet answered with its error {"error": {"code", ...}};
#   - MeetUnavailableError: 503, no answer, or an answer not of the form.
# GET /v1/meetings/{id} is not here: velo never reads a meeting back.
#
# The key and the token are never logged, nor is a body: an entry carries the
# token.
# =============================================================================

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx
import structlog

from app.modules.stream.connections import Connection

logger = structlog.get_logger()

API_VERSION = "/v1"
MEETINGS_PATH = f"{API_VERSION}/meetings"
EVENTS_PATH = f"{API_VERSION}/events"

HTTP_TIMEOUT_SECONDS = 10.0

# Tests put a fake meet here (httpx.MockTransport); None -- the network.
_transport: httpx.AsyncBaseTransport | None = None


class MeetUnavailableError(Exception):
    """meet did not give what was asked now. `reason` names why, for the log;
    `status` is its HTTP status where that decided the outcome."""

    def __init__(self, path: str, reason: str, status: int | None = None) -> None:
        super().__init__(f"{path}: {reason}")
        self.reason = reason
        self.status = status

    @property
    def is_down(self) -> bool:
        """No answer, 503 or another 5xx. An answer out of the contract's form
        below 500 is not: meet answered, and may have made the meeting."""
        if self.reason == "unreachable":
            return True
        return self.status is not None and self.status >= 500


class MeetRefusalError(Exception):
    """meet's error (contract §2): its HTTP status, its code, its facts."""

    def __init__(
        self, path: str, status: int, code: str, facts: dict[str, Any]
    ) -> None:
        super().__init__(f"{path}: {status} {code}")
        self.status = status
        self.code = code
        self.facts = facts


@dataclass(frozen=True)
class FeedPage:
    """One read of the feed: the events as they came, and the cursor."""

    events: list[Any]
    cursor: str


def rfc3339(moment: datetime) -> str:
    """A moment as the contract writes it: UTC, whole seconds, `Z`."""
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _route(path: str) -> str:
    """The route of a path, its meeting's id taken out: /v1/meetings/{id}/..."""
    parts = path.split("/")
    if len(parts) > 3 and parts[1:3] == ["v1", "meetings"]:
        parts[3] = "{id}"
    return "/".join(parts)


async def _request(
    service: Connection,
    method: str,
    path: str,
    *,
    ok: tuple[int, ...],
    wait: float = 0,
    **kwargs: Any,
) -> Any:
    """One call: the body for a status in `ok`, else one of the refusals."""
    route = _route(path)
    async with httpx.AsyncClient(
        base_url=service.settings["api_url"],
        headers={"Authorization": f"Bearer {service.settings['api_key']}"},
        timeout=httpx.Timeout(HTTP_TIMEOUT_SECONDS, read=HTTP_TIMEOUT_SECONDS + wait),
        transport=_transport,
    ) as client:
        try:
            response = await client.request(method, path, **kwargs)
        except httpx.HTTPError as exc:
            # The class only: an exception's text may carry the request.
            logger.warning(
                "meet_unreachable",
                connection=service.name,
                path=route,
                error=type(exc).__name__,
            )
            raise MeetUnavailableError(route, "unreachable") from None
    try:
        body = response.json()
    except ValueError:
        body = None
    status = response.status_code
    if status in ok:
        if body is None:
            logger.error("meet_body_not_json", path=route, status=status)
            raise MeetUnavailableError(route, "not_json", status)
        return body
    error = body.get("error") if isinstance(body, dict) else None
    code = error.get("code") if isinstance(error, dict) else None
    if status == 503:
        logger.warning("meet_not_ready", connection=service.name, path=route)
        raise MeetUnavailableError(route, "unavailable", status)
    if not isinstance(code, str) or not code:
        logger.error("meet_error_not_of_form", path=route, status=status)
        raise MeetUnavailableError(route, "error_not_of_form", status)
    facts = {k: v for k, v in error.items() if k != "code"}
    raise MeetRefusalError(route, status, code, facts)


async def create_meeting(
    service: Connection,
    *,
    closes_at: datetime,
    max_participants: int,
    creation_key: str,
) -> str:
    """POST /v1/meetings with wait_for_host true (owner decision 7, never
    changed afterwards): the meeting's id. 201 and 200 -- a repeat of the key
    -- are one outcome."""
    body = await _request(
        service,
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
    meeting_id = body.get("id") if isinstance(body, dict) else None
    if not isinstance(meeting_id, str) or not meeting_id or len(meeting_id) > 128:
        logger.error("meet_meeting_not_of_form", path=MEETINGS_PATH)
        raise MeetUnavailableError(MEETINGS_PATH, "not_of_form")
    return meeting_id


async def patch_meeting(
    service: Connection,
    meeting_id: str,
    *,
    closes_at: datetime,
    max_participants: int,
) -> None:
    """The meeting's time and places; wait_for_host is never sent."""
    await _request(
        service,
        "PATCH",
        f"{MEETINGS_PATH}/{meeting_id}",
        ok=(200,),
        json={"closes_at": rfc3339(closes_at), "max_participants": max_participants},
    )


async def close_meeting(service: Connection, meeting_id: str) -> None:
    """POST .../close; 200 also when someone closed it before (§3.4)."""
    await _request(service, "POST", f"{MEETINGS_PATH}/{meeting_id}/close", ok=(200,))


async def create_entry(
    service: Connection,
    meeting_id: str,
    *,
    participant_id: str,
    role: str,
    display_name: str,
) -> dict[str, Any]:
    """POST .../entries -> the entry as meet gave it. Its fields are checked
    by the connector: the frontend gets it whole."""
    path = f"{MEETINGS_PATH}/{meeting_id}/entries"
    body = await _request(
        service,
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
        raise MeetUnavailableError(_route(path), "not_of_form")
    return body


async def read_events(
    service: Connection, *, after: str | None, limit: int, wait: int
) -> FeedPage:
    """GET /v1/events: one page of the feed, held up to `wait` seconds when
    there is nothing new."""
    params: dict[str, Any] = {"limit": limit, "wait": wait}
    if after is not None:
        params["after"] = after
    body = await _request(
        service, "GET", EVENTS_PATH, ok=(200,), wait=wait, params=params
    )
    events = body.get("events") if isinstance(body, dict) else None
    cursor = body.get("cursor") if isinstance(body, dict) else None
    if not isinstance(events, list) or not isinstance(cursor, str) or not cursor:
        logger.error("meet_feed_not_of_form", path=EVENTS_PATH)
        raise MeetUnavailableError(EVENTS_PATH, "not_of_form")
    return FeedPage(events=events, cursor=cursor)
