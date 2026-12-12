# =============================================================================
# VELO -- the comms contract guard (BE-324)
# =============================================================================
# comms publishes the form of everything a product exchanges with it as
# files, deploy/contract/ of its release:
#
#   events.schema.json -- what velo writes into the stream comms:events;
#   openapi.json       -- comms' HTTP API, requests and answers;
#   push.schema.json   -- what comms writes into comms:events:changes.
#
# The suite holds velo to them at the tag primer.lock names. Four places
# are watched, each at the point every path of its kind passes:
#
#   1. EVENTS -- an ORM `before_insert` listener on OutboxEvent, like the
#      notification guard: every outbox row is born in emit_event, so the
#      listener sees each one. It checks the entry as the relay puts it on
#      the wire (relay.build_envelope): `event` a kind of the file, `data`
#      the schema of that kind.
#   2. FAKES OF comms AT THE SEAM -- a test replaces comms_request (or
#      _comms_request, comms_login_request) where a module imported it, by
#      monkeypatch or by mock.patch. Every app module holding one of those
#      names gets a module class whose __setattr__ wraps whatever is put
#      there: the request the fake receives (method, path, query, body,
#      Idempotency-Key) and the answer it returns are checked against the
#      operation of openapi.json. Putting the real function back is not
#      wrapped, so the undo restores what was there.
#   3. FAKES OF comms ON THE WIRE -- a test replaces the HTTP client under
#      app.core.comms (a MockTransport behind a proxy of httpx, a client
#      class of its own). app.core.comms' `httpx` is a facade whose
#      AsyncClient wraps the client the call builds: the request and the
#      response -- its status, its body, a refusal's body included -- are
#      checked against openapi.json.
#   4. PUSHES -- comms_listener.process_entries is wrapped: every entry a
#      test hands it, and every entry the listener reads, against
#      push.schema.json.
#
# A finding does not raise -- an emit or a call inside a try/except would
# swallow it -- it is recorded; conftest.py fails the test at its teardown.
#
# OFF-CONTRACT ON PURPOSE: @pytest.mark.comms_off_contract(reason) on a
# test whose fake answers what comms never answers, or that hands velo an
# event or a push of a form comms never sends -- to test velo's own
# resistance to it. The reason is required; the findings of a marked test
# are not failures, but a marked test that produced NONE fails: a mark
# that hides nothing is removed, not kept.
#
# WHERE THE FILES COME FROM: the directory COMMS_CONTRACT_DIR names. CI
# (backend-tests.yml) clones comms at the tag and commit of primer.lock and
# mounts deploy/contract there, with VELO_TESTS_COMMS_CONTRACT=required: no
# files -> the run stops. Elsewhere (a laptop, the deploy machine's test
# run) no files -> the guard is off and the run says so at its end.
#
# BLIND SPOTS, said out loud: a test that replaces a caller of comms_request
# (a service function) rather than the seam talks to no fake of comms; the
# e2e stack's stub (frontend/e2e/stack/comms-stub.py) is another CI's and
# is not checked here.
# =============================================================================
from __future__ import annotations

import inspect
import json
import os
import re
import sys
import types
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlsplit

from jsonschema import Draft202012Validator
from jsonschema.exceptions import ValidationError, best_match
from referencing import Registry
from referencing.jsonschema import DRAFT202012
from sqlalchemy import event

from app.core import comms as comms_module
from app.core import comms_listener
from app.core.events.models import OutboxEvent
from app.core.events.relay import build_envelope

CONTRACT_DIR = "COMMS_CONTRACT_DIR"
CONTRACT_MODE = "VELO_TESTS_COMMS_CONTRACT"
OFF_CONTRACT_MARK = "comms_off_contract"
FILES = ("events.schema.json", "openapi.json", "push.schema.json")

# The files are registered under one made-up base, so the relative $ref of
# push.schema.json ("events.schema.json#/...") resolves to its neighbour.
_BASE = "https://comms-contract.invalid/"

# The seam functions of app/core/comms.py and the method each one sends.
_SEAMS = ("comms_request", "_comms_request", "comms_login_request")
_METHODS = ("get", "post", "put", "patch", "delete")


def contract_gate(directory: str | None, required: bool) -> tuple[str, str]:
    """("run", dir) | ("skip", why) | ("exit", why) for a run's environment."""
    if not directory:
        why = f"{CONTRACT_DIR} is not set"
    elif missing := [name for name in FILES if not (Path(directory) / name).is_file()]:
        why = f"{CONTRACT_DIR}={directory} lacks {', '.join(missing)}"
    else:
        return "run", directory
    return ("exit" if required else "skip"), why


def verdict(found: list[str], *, marked: bool) -> str | None:
    """What a test's teardown says of its findings: None is a pass.

    Unmarked: any finding fails. Marked comms_off_contract: the findings
    are the point of the test, and none at all fails -- the mark hides
    nothing and goes.
    """
    if marked:
        if found:
            return None
        return (
            f"@pytest.mark.{OFF_CONTRACT_MARK}: nothing out of the comms "
            "contract happened -- the mark hides nothing, remove it"
        )
    if found:
        return (
            "comms contract (BE-324) -- out of deploy/contract at the tag of "
            "primer.lock:\n  " + "\n  ".join(found)
        )
    return None


def _finding(error: ValidationError) -> str:
    """Where and why. An instance that fits none of an anyOf says, from the
    branch that came closest, what is wrong inside it -- not the whole
    instance, which may be long."""
    where = "/".join(str(p) for p in error.absolute_path) or "(whole)"
    if error.context:
        inner = best_match(error.context)
        inside = "/".join(str(p) for p in inner.absolute_path) or "(whole)"
        return f"{inside}: {inner.message}"
    return f"{where}: {error.message}"


def _pointer(*parts: str) -> str:
    """A JSON pointer as a URI fragment: ~ and / escaped, then quoted."""
    escaped = "/" + "/".join(p.replace("~", "~0").replace("/", "~1") for p in parts)
    return quote(escaped, safe="/~")


@dataclass
class Operation:
    method: str
    template: str
    spec: dict[str, Any]


class Contract:
    """The three files of one comms release, ready to check against."""

    def __init__(self, directory: str | Path) -> None:
        root = Path(directory)
        docs = {name: json.loads((root / name).read_text("utf-8")) for name in FILES}
        self.events = docs["events.schema.json"]
        self.openapi = docs["openapi.json"]
        self._registry = Registry().with_resources(
            (_BASE + name, DRAFT202012.create_resource(doc))
            for name, doc in docs.items()
        )
        self._validators: dict[str, Draft202012Validator] = {}
        self._routes = [
            (self._route(template), template, method, spec)
            for template, ops in self.openapi["paths"].items()
            for method, spec in ops.items()
            if method in _METHODS
        ]

    @staticmethod
    def _route(template: str) -> tuple[re.Pattern[str], int]:
        """The template's regex and how many literal segments it has."""
        segments = template.strip("/").split("/")
        literal = sum(1 for s in segments if not s.startswith("{"))
        pattern = "/".join(
            rf"(?P<{s[1:-1]}>[^/]+)" if s.startswith("{") else re.escape(s)
            for s in segments
        )
        return re.compile("/" + pattern), literal

    def _check(self, ref: str, instance: Any) -> list[str]:
        validator = self._validators.get(ref)
        if validator is None:
            validator = Draft202012Validator(
                {"$ref": ref},
                registry=self._registry,
                format_checker=Draft202012Validator.FORMAT_CHECKER,
            )
            self._validators[ref] = validator
        return [_finding(e) for e in sorted(validator.iter_errors(instance), key=str)]

    # -- events ---------------------------------------------------------------

    def event_findings(self, kind: str, data: Any) -> list[str]:
        """An entry of comms:events: `kind` names its schema, `data` is it."""
        if kind not in self.events["$defs"]["events"]:
            return [f"event {kind!r}: not a kind of events.schema.json"]
        ref = _BASE + "events.schema.json#" + _pointer("$defs", "events", kind)
        return [f"event {kind}: {m}" for m in self._check(ref, data)]

    # -- pushes ---------------------------------------------------------------

    def push_findings(self, fields: dict[str, Any]) -> list[str]:
        return [f"push: {m}" for m in self._check(_BASE + "push.schema.json", fields)]

    # -- the API --------------------------------------------------------------

    def operation(
        self, method: str, path: str
    ) -> tuple[Operation, dict[str, str]] | None:
        """The operation `method path` calls, the most literal match first."""
        found = [
            (literal, template, spec, match.groupdict())
            for (pattern, literal), template, op_method, spec in self._routes
            if op_method == method.lower() and (match := pattern.fullmatch(path))
        ]
        if not found:
            return None
        _, template, spec, params = max(found, key=lambda f: f[0])
        return Operation(method.lower(), template, spec), params

    def _op_ref(self, op: Operation, *parts: str) -> str:
        return (
            _BASE + "openapi.json#" + _pointer("paths", op.template, op.method, *parts)
        )

    def request_findings(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None,
        body: Any,
        headers: dict[str, str],
    ) -> list[str]:
        """The request velo sends, against its operation."""
        where = f"{method.upper()} {path}"
        found = self.operation(method, path)
        if found is None:
            return [f"{where}: no operation of openapi.json"]
        op, path_values = found
        findings: list[str] = []
        declared = {
            (p["in"], p["name"].lower() if p["in"] == "header" else p["name"]): (i, p)
            for i, p in enumerate(op.spec.get("parameters", []))
        }

        def check_param(kind: str, name: str, value: Any) -> None:
            key = (kind, name.lower() if kind == "header" else name)
            if key not in declared:
                findings.append(f"{where}: {kind} parameter {name!r} is not declared")
                return
            index, _ = declared[key]
            ref = self._op_ref(op, "parameters", str(index), "schema")
            findings.extend(
                f"{where}: {kind} {name}: {m}" for m in self._check(ref, value)
            )

        for name, value in path_values.items():
            check_param("path", name, value)
        for name, value in (params or {}).items():
            if value is not None:
                check_param("query", name, value)
        sent_headers = {name.lower() for name in headers}
        for (kind, name), (_, spec) in declared.items():
            if kind == "header" and spec.get("required") and name not in sent_headers:
                findings.append(
                    f"{where}: required header {spec['name']!r} is not sent"
                )
            if kind == "header" and name in sent_headers:
                value = next(v for k, v in headers.items() if k.lower() == name)
                check_param("header", spec["name"], value)

        request_body = op.spec.get("requestBody")
        if request_body is None:
            if body is not None:
                findings.append(f"{where}: sends a body, the operation takes none")
        elif body is None:
            if request_body.get("required"):
                findings.append(f"{where}: the required body is not sent")
        else:
            ref = self._op_ref(
                op, "requestBody", "content", "application/json", "schema"
            )
            findings.extend(f"{where}: body: {m}" for m in self._check(ref, body))
        return findings

    def _response(self, op: Operation, status: int) -> tuple[list[str], dict | None]:
        """The pointer parts to a response's object, and the object."""
        responses = op.spec["responses"]
        key = str(status) if str(status) in responses else "default"
        spec = responses.get(key)
        if spec is None:
            return [], None
        parts = ["paths", op.template, op.method, "responses", key]
        if "$ref" in spec:
            parts = spec["$ref"].lstrip("#/").split("/")
            spec = self.openapi
            for part in parts:
                spec = spec[part]
        return parts, spec

    def answer_findings(
        self, method: str, path: str, status: int, body: Any
    ) -> list[str]:
        """An answer with its status: `body` parsed, or `NOT_JSON`."""
        where = f"{method.upper()} {path} -> {status}"
        found = self.operation(method, path)
        if found is None:
            return []  # the request's finding names it
        op, _ = found
        if 200 <= status < 300 and str(status) not in op.spec["responses"]:
            declared = sorted(k for k in op.spec["responses"] if k.startswith("2"))
            return [f"{where}: the operation answers {', '.join(declared)}"]
        parts, spec = self._response(op, status)
        if spec is None:
            return [f"{where}: the operation declares no such answer"]
        if "application/json" not in (spec.get("content") or {}):
            if body is not None and body is not NOT_JSON:
                return [f"{where}: a body where the operation declares none"]
            return []
        if body is NOT_JSON or body is None:
            return [f"{where}: the body is not JSON"]
        ref = (
            _BASE
            + "openapi.json#"
            + _pointer(*parts, "content", "application/json", "schema")
        )
        return [f"{where}: {m}" for m in self._check(ref, body)]

    def seam_answer_findings(self, method: str, path: str, result: Any) -> list[str]:
        """What a fake of the seam returned: the body of a success.

        The seam returns the parsed body of a 2xx (None for a 204); which
        2xx is not said, so the result must fit one the operation declares.
        """
        found = self.operation(method, path)
        if found is None:
            return []
        op, _ = found
        statuses = sorted(int(k) for k in op.spec["responses"] if k.startswith("2"))
        if result is None:
            if 204 in statuses:
                return []
            return [
                f"{method.upper()} {path}: the fake answers nothing, the operation "
                f"answers {', '.join(map(str, statuses))} with a body"
            ]
        if not _is_json(result):
            return [
                f"{method.upper()} {path}: the fake answers a "
                f"{type(result).__name__}, not JSON"
            ]
        tries = [self.answer_findings(method, path, s, result) for s in statuses]
        return [] if any(not t for t in tries) else tries[0]


NOT_JSON = object()


def _is_json(value: Any) -> bool:
    if value is None or isinstance(value, (bool, int, float, str)):
        return True
    if isinstance(value, list):
        return all(_is_json(v) for v in value)
    if isinstance(value, dict):
        return all(isinstance(k, str) and _is_json(v) for k, v in value.items())
    return False


# =============================================================================
# The guard: where it listens, what it recorded
# =============================================================================


@dataclass
class ContractGuard:
    contract: Contract | None = None
    findings: list[str] = field(default_factory=list)
    off_contract: bool = False
    _real: dict[str, Callable[..., Any]] = field(default_factory=dict)
    _process_entries: Callable[..., Any] | None = None

    def record(self, found: Iterable[str]) -> None:
        self.findings.extend(found)

    # -- 1. events --------------------------------------------------------------

    def on_insert(self, _mapper, _connection, target: OutboxEvent) -> None:
        if self.contract is None:
            return
        envelope = build_envelope(target)
        self.record(
            self.contract.event_findings(
                envelope["event"], json.loads(envelope["data"])
            )
        )

    # -- 2. the seam ------------------------------------------------------------

    def wrap_seam(self, name: str, value: Any) -> Any:
        if isinstance(value, CheckedSeam) or value is self._real.get(name):
            return value
        return CheckedSeam(value, name, self)

    def seam_request(self, name: str, args: tuple, kwargs: dict) -> dict[str, Any]:
        if name == "comms_login_request":
            bound = inspect.signature(self._real[name]).bind(*args, **kwargs)
            return {
                "method": "POST",
                "path": bound.arguments["path"],
                "params": None,
                "body": bound.arguments.get("json"),
                "headers": {},
            }
        bound = inspect.signature(self._real[name]).bind_partial(*args, **kwargs)
        arguments = bound.arguments
        key = arguments.get("idempotency_key")
        return {
            "method": arguments["method"],
            "path": arguments["path"],
            "params": arguments.get("params"),
            "body": arguments.get("json"),
            "headers": {} if key is None else {"Idempotency-Key": key},
        }

    # -- 3. the wire ------------------------------------------------------------

    def check_wire_request(self, method: str, url: str, params, body, headers) -> str:
        path = urlsplit(str(url)).path
        if self.contract is not None:
            self.record(
                self.contract.request_findings(
                    method,
                    path,
                    params=params,
                    body=body,
                    headers=dict(headers or {}),
                )
            )
        return path

    def check_wire_answer(self, method: str, path: str, response: Any) -> None:
        if self.contract is None:
            return
        try:
            body = response.json() if response.content else None
        except ValueError:
            body = NOT_JSON
        self.record(
            self.contract.answer_findings(method, path, response.status_code, body)
        )

    # -- 4. pushes --------------------------------------------------------------

    async def process_entries(self, redis, entries) -> None:
        if self.contract is not None:
            for _entry_id, fields in entries:
                decoded = {
                    (k.decode() if isinstance(k, bytes) else k): (
                        v.decode() if isinstance(v, bytes) else v
                    )
                    for k, v in fields.items()
                }
                self.record(self.contract.push_findings(decoded))
        assert self._process_entries is not None
        await self._process_entries(redis, entries)

    # -- installing -------------------------------------------------------------

    def install(self, contract: Contract) -> None:
        self.contract = contract
        self._real = {name: getattr(comms_module, name) for name in _SEAMS}
        event.listen(OutboxEvent, "before_insert", self.on_insert)
        self._process_entries = comms_listener.process_entries
        comms_listener.process_entries = self.process_entries
        comms_module.httpx = HttpxFacade(comms_module.httpx, self)
        self.cover_modules()

    def cover_modules(self) -> None:
        """Give every app module that holds a seam the watching class."""
        for name, module in list(sys.modules.items()):
            if (
                isinstance(module, types.ModuleType)
                and not isinstance(module, WatchedModule)
                and (name == "app" or name.startswith("app."))
                and any(hasattr(module, seam) for seam in _SEAMS)
            ):
                module.__class__ = WatchedModule


GUARD = ContractGuard()


class CheckedSeam:
    """A fake of a comms seam, checked on the way in and on the way out.

    Everything but the call goes to the fake, so a test that reads its
    mock back through the module (call_args, assert_awaited...) reads the
    mock.
    """

    def __init__(self, fake: Any, name: str, guard: ContractGuard) -> None:
        self._fake = fake
        self._name = name
        self._guard = guard

    async def __call__(self, *args: Any, **kwargs: Any) -> Any:
        guard = self._guard
        request = (
            guard.seam_request(self._name, args, kwargs) if guard.contract else None
        )
        if request is not None:
            guard.record(
                guard.contract.request_findings(
                    request["method"],
                    request["path"],
                    params=request["params"],
                    body=request["body"],
                    headers=request["headers"],
                )
            )
        result = self._fake(*args, **kwargs)
        if inspect.isawaitable(result):
            result = await result
        if request is not None:
            guard.record(
                guard.contract.seam_answer_findings(
                    request["method"],
                    request["path"],
                    result,
                )
            )
        return result

    def __getattr__(self, name: str) -> Any:
        return getattr(self._fake, name)


class WatchedModule(types.ModuleType):
    """A module whose seam names and `httpx` are wrapped when replaced."""

    def __setattr__(self, name: str, value: Any) -> None:
        if name in _SEAMS:
            value = GUARD.wrap_seam(name, value)
        elif (
            name == "httpx"
            and self is comms_module
            and not isinstance(value, HttpxFacade)
        ):
            value = HttpxFacade(value, GUARD)
        super().__setattr__(name, value)


class HttpxFacade:
    """app.core.comms' `httpx`: the clients it builds are checked.

    Everything else is the target's -- the httpx module, or the stand-in a
    test put in its place. A test that replaces AsyncClient here (mock.patch
    of "app.core.comms.httpx.AsyncClient") replaces it for comms only.
    """

    def __init__(self, target: Any, guard: ContractGuard) -> None:
        object.__setattr__(self, "_target", target)
        object.__setattr__(self, "_guard", guard)
        object.__setattr__(self, "_client", None)

    def __getattr__(self, name: str) -> Any:
        if name == "AsyncClient":
            return self._build
        return getattr(self._target, name)

    def __setattr__(self, name: str, value: Any) -> None:
        if name != "AsyncClient":
            raise AttributeError(f"the httpx facade holds only AsyncClient, not {name}")
        object.__setattr__(self, "_client", None if value == self._build else value)

    def __delattr__(self, name: str) -> None:
        if name != "AsyncClient":
            raise AttributeError(name)
        object.__setattr__(self, "_client", None)

    def _build(self, *args: Any, **kwargs: Any) -> CheckedClient:
        cls = self._client or self._target.AsyncClient
        return CheckedClient(cls(*args, **kwargs), self._guard)


class CheckedClient:
    """An HTTP client of a comms call, checked request by request."""

    def __init__(self, client: Any, guard: ContractGuard) -> None:
        self._client = client
        self._open = client
        self._guard = guard

    async def __aenter__(self) -> CheckedClient:
        self._open = await self._client.__aenter__()
        return self

    async def __aexit__(self, *exc: object) -> Any:
        return await self._client.__aexit__(*exc)

    async def request(self, method: str, url: Any, **kwargs: Any) -> Any:
        path = self._guard.check_wire_request(
            method,
            url,
            kwargs.get("params"),
            kwargs.get("json"),
            kwargs.get("headers"),
        )
        response = await self._open.request(method, url, **kwargs)
        self._guard.check_wire_answer(method, path, response)
        return response

    async def post(self, url: Any, **kwargs: Any) -> Any:
        path = self._guard.check_wire_request(
            "POST",
            url,
            kwargs.get("params"),
            kwargs.get("json"),
            kwargs.get("headers"),
        )
        response = await self._open.post(url, **kwargs)
        self._guard.check_wire_answer("POST", path, response)
        return response

    def __getattr__(self, name: str) -> Any:
        return getattr(self._open, name)


def contract_environment() -> tuple[str, str]:
    """The gate of this run, from its environment."""
    return contract_gate(
        os.environ.get(CONTRACT_DIR),
        os.environ.get(CONTRACT_MODE) == "required",
    )
