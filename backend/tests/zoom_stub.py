"""A fake Zoom for the suite (BE-422): its REST API as the connector uses it,
served through httpx.MockTransport in place of the network
(app/modules/stream/connectors/zoom/client.py _transport)."""

import base64
import json
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import parse_qs

import httpx

from app.modules.stream.connections import Connection

SETTINGS = {
    "account_id": "an-invented-account",
    "client_id": "an-invented-client",
    "client_secret": "an-invented-secret",
    "sdk_client_id": "an-invented-sdk-client",
    "sdk_client_secret": "an-invented-sdk-secret",
}


def service(name: str = "reserve", limit: int | None = 1) -> Connection:
    """A connection of Zoom."""
    return Connection(
        name=name, order=2, connector="zoom", limit=limit, settings=SETTINGS
    )


@dataclass
class FakeZoom:
    """`answers[(method, path)]` -- a response, or a list handed out one by
    one, instead of the usual one; `calls` -- (method, path, body or query)."""

    calls: list[tuple[str, str, Any]] = field(default_factory=list)
    answers: dict[tuple[str, str], Any] = field(default_factory=dict)
    tokens: int = 0
    meetings: dict[str, dict[str, Any]] = field(default_factory=dict)
    registrants: dict[str, dict[str, dict[str, Any]]] = field(default_factory=dict)
    # The rows of a meeting's report; None -- it had no past instance.
    reports: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    live: list[dict[str, Any]] = field(default_factory=list)
    page: int = 300

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handle)

    def asked(self, method: str, end: str) -> list[Any]:
        return [what for m, p, what in self.calls if m == method and p.endswith(end)]

    def handle(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        query = {k: v[0] for k, v in parse_qs(request.url.query.decode()).items()}
        body = json.loads(request.content) if request.content else None
        self.calls.append((request.method, path, query if body is None else body))
        if request.url.host == "zoom.us":
            return self._oauth(request, query)
        assert request.url.host == "api.zoom.us", request.url.host
        if request.headers.get("authorization") != f"Bearer token-{self.tokens}":
            return httpx.Response(401, json={"code": 124})
        path = path.removeprefix("/v2")
        special = self.answers.get((request.method, path))
        if isinstance(special, list):
            special = special.pop(0) if special else None
        if special is not None:
            return special
        return self._api(request.method, path.strip("/").split("/"), body, query)

    def _oauth(self, request: httpx.Request, query: dict) -> httpx.Response:
        keys = f"{SETTINGS['client_id']}:{SETTINGS['client_secret']}".encode()
        wanted = f"Basic {base64.b64encode(keys).decode()}"
        if (
            request.headers.get("authorization") != wanted
            or query.get("account_id") != SETTINGS["account_id"]
        ):
            return httpx.Response(400, json={"reason": "invalid client"})
        self.tokens += 1
        return httpx.Response(
            200, json={"access_token": f"token-{self.tokens}", "expires_in": 3600}
        )

    def _pages(self, field_name: str, rows: list, query: dict) -> httpx.Response:
        start = int(query.get("next_page_token") or 0)
        size = min(int(query["page_size"]), self.page)
        more = start + size < len(rows)
        return httpx.Response(
            200,
            json={
                field_name: rows[start : start + size],
                "next_page_token": str(start + size) if more else "",
            },
        )

    def _api(
        self, method: str, path: list[str], body: Any, query: dict
    ) -> httpx.Response:
        if path == ["users", "me", "meetings"]:
            if method == "GET":
                return self._pages("meetings", self.live, query)
            meeting = str(8000000000 + len(self.meetings))
            self.meetings[meeting] = body
            self.registrants[meeting] = {}
            return httpx.Response(201, json={"id": int(meeting), "host_id": "host-1"})
        if path[0] == "users" and path[2] == "token":
            return httpx.Response(200, json={"token": f"zak-of-{path[1]}"})
        meeting = path[2] if path[0] == "report" else path[1]
        if meeting not in self.meetings:
            return httpx.Response(404, json={"code": 3001})
        match method, path[0], path[-1]:
            case "GET", "report", "participants":
                if meeting not in self.reports:
                    return httpx.Response(404, json={"code": 3001})
                return self._pages("participants", self.reports[meeting], query)
            case "GET", _, "recordings":
                return httpx.Response(404, json={"code": 3301})
            case "POST", _, "registrants":
                known = self.registrants[meeting].setdefault(
                    body["email"], {"id": f"reg-{len(self.registrants[meeting])}"}
                )
                known.setdefault("join_url", f"https://z.test/w/1?tk=tk-{known['id']}")
                return httpx.Response(
                    201,
                    json={
                        "registrant_id": known["id"],
                        "join_url": known["join_url"],
                    },
                )
            case "GET", _, "registrants":
                return self._pages(
                    "registrants", list(self.registrants[meeting].values()), query
                )
            case "PUT", _, "status":
                return httpx.Response(204)
            case "PATCH", _, _:
                self.meetings[meeting] |= body
                return httpx.Response(204)
            case "DELETE", _, _:
                del self.meetings[meeting]
                return httpx.Response(204)
            case "GET", _, _:
                return httpx.Response(
                    200, json={"id": int(meeting), "password": "123", "host_id": "h-2"}
                )
        raise AssertionError((method, path))
