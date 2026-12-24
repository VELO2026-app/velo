"""A fake meet for the suite, by contract MEET API v1 (1.4) and meet's letter
№12 (BE-308, BE-400, BE-401).

Served through httpx.MockTransport in place of the network
(app/modules/stream/connectors/meet/client.py _transport): the client under test sends real
requests -- method, path, headers, JSON body, query -- and this answers them
the way the contract says meet does:

  - every request without `Authorization: Bearer <the connection's key>` ->
    401 unauthorized;
  - POST /v1/meetings: 422 invalid (field) for a body not of the form --
    closes_at not RFC 3339 UTC with Z, or not later than now;
    max_participants not an integer > 0; a creation_key outside 1-128 --;
    201 and a new meeting; 200 and the SAME meeting on a repeat of the key
    with the same parameters; 409 creation_key_reused with other ones; 503
    unavailable while `call_down` -- meet cannot hold a call now (nothing
    created);
  - PATCH /v1/meetings/{id}: 404, 409 closed, 422, 200;
  - POST /v1/meetings/{id}/close: idempotent 200 with the first closed_at /
    closed_by; 404;
  - POST /v1/meetings/{id}/entries: 404, 409 closed, role_mismatch,
    too_early, full (participant only), 201 with the entry;
  - GET /v1/events: the feed from `after` (no after -- from the start),
    `limit` events, the cursor; an `after` named in `lost_cursors` -> 410
    cursor_lost; one named in `spoiled_cursors` -> 422 invalid, field after.

What the contract leaves to meet's own state is set by the test: `gone`
(meetings meet no longer has -- 404 on every call), `call_down`, `opens`
(too_early with opens_at), `entry_override` (fields of every entry replaced,
to send an entry not of the form or on another host), `queued` (whole
responses handed out before any rule, for 503 and the like).
"""

import json
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import httpx

from app.modules.stream.connections import Connection

API = "https://api.meet.test"
CALLS = "calls.meet.test"
KEY = "an-invented-key-of-meet"


def service(name: str = "main", limit: int | None = None) -> Connection:
    """A connection of meet."""
    return Connection(
        name=name,
        order=1,
        connector="meet",
        limit=limit,
        settings={"api_url": API, "calls_domain": CALLS, "api_key": KEY},
    )


def _error(status: int, code: str, **facts: Any) -> httpx.Response:
    return httpx.Response(status, json={"error": {"code": code, **facts}})


def _moment(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value.endswith("Z"):
        return None
    try:
        return datetime.fromisoformat(value[:-1] + "+00:00")
    except ValueError:
        return None


@dataclass
class FakeMeet:
    meetings: dict[str, dict[str, Any]] = field(default_factory=dict)
    keys: dict[str, tuple[tuple[Any, ...], str]] = field(default_factory=dict)
    events: list[dict[str, Any]] = field(default_factory=list)
    calls: list[tuple[str, str, Any]] = field(default_factory=list)
    gone: set[str] = field(default_factory=set)
    call_down: bool = False
    opens: dict[str, str] = field(default_factory=dict)
    entry_override: dict[str, Any] = field(default_factory=dict)
    queued: list[httpx.Response] = field(default_factory=list)
    lost_cursors: set[str] = field(default_factory=set)
    spoiled_cursors: set[str] = field(default_factory=set)
    roles: dict[tuple[str, str], str] = field(default_factory=dict)
    present: dict[str, set[str]] = field(default_factory=dict)
    # The key meet knows for this consumer.
    key: str = KEY

    # -- what a test reads -------------------------------------------------

    def calls_to(self, method: str, prefix: str) -> list[tuple[str, str, Any]]:
        return [c for c in self.calls if c[0] == method and c[1].startswith(prefix)]

    def created(self) -> list[tuple[str, str, Any]]:
        """Every POST /v1/meetings, in order."""
        return [c for c in self.calls if c[0] == "POST" and c[1] == "/v1/meetings"]

    # -- what a test makes happen --------------------------------------------

    def event(
        self,
        kind: str,
        meeting_id: str,
        *,
        participant: str | None = None,
        at: str,
        closed_by: str | None = None,
        event_id: str | None = None,
    ) -> str:
        """One event appended to the feed, as meet would commit it."""
        eid = event_id or f"g1-{len(self.events) + 1}"
        self.events.append(
            {
                "event_id": eid,
                "kind": kind,
                "meeting_id": meeting_id,
                "room_id": None if kind == "closed" else str(uuid.uuid4()),
                "participant_id": None if kind == "closed" else participant,
                "at": at,
                "closed_by": closed_by if kind == "closed" else None,
            }
        )
        return eid

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handle)

    # -- the contract ------------------------------------------------------------

    def handle(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else None
        path = request.url.path
        self.calls.append(
            (
                request.method,
                path,
                body if body is not None else dict(request.url.params),
            )
        )
        if request.headers.get("authorization") != f"Bearer {self.key}":
            return _error(401, "unauthorized")
        if self.queued:
            return self.queued.pop(0)
        parts = path.strip("/").split("/")
        if parts[:2] == ["v1", "meetings"]:
            if len(parts) == 2 and request.method == "POST":
                return self._create(body)
            meeting_id = parts[2]
            meeting = self.meetings.get(meeting_id)
            if meeting is None or meeting_id in self.gone:
                return _error(404, "not_found")
            if len(parts) == 3 and request.method == "PATCH":
                return self._patch(meeting, body)
            if len(parts) == 4 and parts[3] == "close":
                return self._close(meeting)
            if len(parts) == 4 and parts[3] == "entries":
                return self._entry(meeting_id, meeting, body)
        if parts == ["v1", "events"] and request.method == "GET":
            return self._events(dict(request.url.params))
        return httpx.Response(405)

    def _create(self, body: Any) -> httpx.Response:
        closes_at = _moment(body.get("closes_at") if isinstance(body, dict) else None)
        if closes_at is None or closes_at <= datetime.now(UTC):
            return _error(422, "invalid", field="closes_at")
        places = body.get("max_participants")
        if type(places) is not int or places <= 0:
            return _error(422, "invalid", field="max_participants")
        key = body.get("creation_key")
        if key is not None and (not isinstance(key, str) or not 1 <= len(key) <= 128):
            return _error(422, "invalid", field="creation_key")
        params = (body["closes_at"], places, body.get("wait_for_host", True))
        if key in self.keys:
            known, meeting_id = self.keys[key]
            if known != params:
                return _error(409, "creation_key_reused")
            return httpx.Response(200, json=self._view(meeting_id))
        if self.call_down:
            return _error(503, "unavailable")
        meeting_id = str(uuid.uuid4())
        self.meetings[meeting_id] = {
            "closes_at": body["closes_at"],
            "max_participants": places,
            "wait_for_host": body.get("wait_for_host", True),
            "closed_at": None,
            "closed_by": None,
        }
        if key is not None:
            self.keys[key] = (params, meeting_id)
        return httpx.Response(201, json=self._view(meeting_id))

    def _view(self, meeting_id: str) -> dict[str, Any]:
        m = self.meetings[meeting_id]
        return {
            "id": meeting_id,
            "created_at": "2026-12-22T10:00:00Z",
            "closes_at": m["closes_at"],
            "max_participants": m["max_participants"],
            "wait_for_host": m["wait_for_host"],
            "host_entry_from": None,
            "participant_entry_from": None,
            "closed_at": m["closed_at"],
            "closed_by": m["closed_by"],
            "main_room_id": str(uuid.uuid5(uuid.NAMESPACE_URL, meeting_id)),
            "a_field_velo_does_not_know": {"ignored": True},
        }

    def _patch(self, meeting: dict[str, Any], body: Any) -> httpx.Response:
        if meeting["closed_at"] is not None:
            return _error(
                409,
                "closed",
                closed_at=meeting["closed_at"],
                closed_by=meeting["closed_by"],
            )
        if "closes_at" in body:
            closes_at = _moment(body["closes_at"])
            if closes_at is None or closes_at <= datetime.now(UTC):
                return _error(422, "invalid", field="closes_at")
            meeting["closes_at"] = body["closes_at"]
        if "max_participants" in body:
            if (
                type(body["max_participants"]) is not int
                or body["max_participants"] <= 0
            ):
                return _error(422, "invalid", field="max_participants")
            meeting["max_participants"] = body["max_participants"]
        meeting_id = next(k for k, v in self.meetings.items() if v is meeting)
        return httpx.Response(200, json=self._view(meeting_id))

    def _close(self, meeting: dict[str, Any]) -> httpx.Response:
        if meeting["closed_at"] is None:
            meeting["closed_at"] = "2026-12-22T11:00:00Z"
            meeting["closed_by"] = "consumer"
        meeting_id = next(k for k, v in self.meetings.items() if v is meeting)
        return httpx.Response(200, json=self._view(meeting_id))

    def close_by(self, meeting_id: str, by: str, at: str) -> None:
        """meet closes the meeting itself (host or term) -- and the feed says so."""
        self.meetings[meeting_id]["closed_at"] = at
        self.meetings[meeting_id]["closed_by"] = by
        self.event("closed", meeting_id, at=at, closed_by=by)

    def _entry(
        self, meeting_id: str, meeting: dict[str, Any], body: Any
    ) -> httpx.Response:
        if meeting["closed_at"] is not None:
            return _error(
                409,
                "closed",
                closed_at=meeting["closed_at"],
                closed_by=meeting["closed_by"],
            )
        person, role = body["participant_id"], body["role"]
        known = self.roles.get((meeting_id, person))
        if known is not None and known != role:
            return _error(409, "role_mismatch", role=known)
        if meeting_id in self.opens:
            return _error(409, "too_early", opens_at=self.opens[meeting_id])
        here = self.present.setdefault(meeting_id, set())
        if (
            role == "participant"
            and person not in here
            and len(here) >= meeting["max_participants"]
        ):
            return _error(409, "full", max_participants=meeting["max_participants"])
        self.roles[(meeting_id, person)] = role
        if role == "participant":
            here.add(person)
        room = f"r{meeting_id[:8]}"
        entry = {
            "token": f"token-{uuid.uuid4()}",
            "expires_at": "2026-12-22T12:00:00Z",
            "room": room,
            "service_url": f"https://{CALLS}/http-bind?room={room}",
            "xmpp_domain": CALLS,
            "muc_domain": f"conference.{CALLS}",
            "stun_urls": [f"stun:{CALLS}:3478"],
            "a_field_velo_does_not_know": 1,
        }
        entry.update(self.entry_override)
        for name, value in list(entry.items()):
            if value is _DROP:
                del entry[name]
        return httpx.Response(201, json=entry)

    def _events(self, params: dict[str, str]) -> httpx.Response:
        after = params.get("after")
        if after in self.lost_cursors:
            return _error(410, "cursor_lost")
        if after in self.spoiled_cursors:
            return _error(422, "invalid", field="after")
        start = int(after.removeprefix("c")) if after is not None else 0
        limit = int(params.get("limit", "100"))
        page = self.events[start : start + limit]
        return httpx.Response(
            200, json={"events": page, "cursor": f"c{start + len(page)}"}
        )


# entry_override value: the field is taken out of the entry.
_DROP = object()
DROP = _DROP
