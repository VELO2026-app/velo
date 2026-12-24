# =============================================================================
# VELO Backend -- the connected stream services (BE-422)
# =============================================================================
#
# The passport connects the services: the secret STREAM_CONNECTIONS, one JSON
# object, which the machine puts into the container as a FILE. One member is
# one connection, its name the member's:
#
#   {"<name>": {"order": 1, "connector": "<package>", "limit": 1 | null,
#               "settings": {...the connector's own...}}}
#
#   order     -- the place in the list, 1 and up, unlike any other's: the
#                first is the main service, the rest are the reserve;
#   connector -- a package of app/modules/stream/connectors: the core knows
#                no name of its own, the list is the directory;
#   limit     -- meetings at once; null, written out, is "no limit";
#   settings  -- non-empty strings, exactly the names of the connector's spec.
#
# ONE READING, TWO USES:
#   - the check before a rollout (app/cli.py): any problem is red;
#   - the start (core of the stream): a connection with a problem is off, the
#     others work, each problem is a line of `warnings` in /health. The
#     backend never falls on this file, whatever is in it.
#
# NO VALUE EVER LEAVES. A problem names the connection, a field the contract
# itself names, or a host -- nothing the file holds besides: not a wrong
# value, not an unknown field (a key pasted in the wrong place is one), not a
# name of a wrong form (counted instead). The words of json and urllib are not
# passed on: they may quote their input. repr(Connection) hides the settings.
#
# NOTHING OF THE APPLICATION IS IMPORTED: the check's container has neither
# the settings of the instance nor its database.
# =============================================================================

import importlib
import json
import pkgutil
import re
from collections import Counter
from collections.abc import Collection, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from types import ModuleType
from typing import Any

import yaml

from app.modules.stream import connectors
from app.modules.stream.hosts import HostError

# primer.yaml of the build: in the image at / (backend/Dockerfile), as
# editions.json is; from the repository -- its root. The machine opens
# exactly its `egress`, and puts no copy into the container itself.
PRIMER_FILE = Path(__file__).resolve().parents[4] / "primer.yaml"

OPTION = "stream"

# `path` of the secret STREAM_CONNECTIONS in primer.yaml.
CONNECTIONS_FILE = Path("/run/primer/stream-connections.json")

_NAME = re.compile(r"[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?\Z")
_FIELDS = frozenset({"order", "connector", "limit", "settings"})


@dataclass(frozen=True)
class Connection:
    """One connected service."""

    name: str
    order: int
    connector: str
    limit: int | None
    settings: Mapping[str, str] = field(repr=False)


@dataclass(frozen=True)
class Reading:
    """What the file gave: the connections that work, in their order, and
    what is wrong with the rest, one line each."""

    connections: tuple[Connection, ...] = ()
    problems: tuple[str, ...] = ()


class _Pairs(list):
    """An object of the file as its pairs: a name written twice is seen."""


def connector_names() -> frozenset[str]:
    """The connectors of this build: the packages of the directory."""
    return frozenset(
        m.name for m in pkgutil.iter_modules(connectors.__path__) if m.ispkg
    )


def _spec(connector: str) -> ModuleType:
    return importlib.import_module(f"{connectors.__name__}.{connector}.spec")


def egress_hosts(path: Path = PRIMER_FILE) -> frozenset[str]:
    """The hosts the machine opens while the option is on."""
    document = yaml.safe_load(path.read_text(encoding="utf-8"))
    return frozenset(
        row["host"]
        for row in document.get("egress") or []
        if OPTION in row.get("when", [OPTION])
    )


def _object(value: Any) -> dict[str, Any] | None:
    """The pairs as a dict; None for anything else, and for a repeat."""
    if not isinstance(value, _Pairs) or len({k for k, _ in value}) != len(value):
        return None
    return dict(value)


def _positive(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 1


def _read_one(
    name: str, body: Any, known: Collection[str], allowed: Collection[str]
) -> Connection | str:
    """The connection, or what is wrong with it."""
    fields = _object(body)
    if fields is None:
        return "not an object, or a field is given twice"
    missing = sorted(_FIELDS - fields.keys())
    if missing:
        return f"no {', '.join(missing)}"
    if fields.keys() - _FIELDS:
        return "a field that is not order, connector, limit or settings"
    if not _positive(fields["order"]):
        return "order is not a whole number from 1"
    if fields["limit"] is not None and not _positive(fields["limit"]):
        return "limit is neither a whole number from 1 nor null"
    if not isinstance(fields["connector"], str) or fields["connector"] not in known:
        return f"connector is not one of: {', '.join(sorted(known))}"
    spec = _spec(fields["connector"])
    given = _object(fields["settings"])
    if given is None:
        return "settings is not an object, or a name in it is given twice"
    wanted = set(spec.SETTINGS)
    bad = sorted(
        s for s in wanted if not isinstance(given.get(s), str) or not given[s].strip()
    )
    if bad:
        return f"settings: no {', '.join(bad)}"
    if given.keys() - wanted:
        return f"settings has more than: {', '.join(sorted(wanted))}"
    try:
        called = spec.hosts(given)
    except HostError as error:
        return f"settings: {error}"
    foreign = sorted(set(called) - set(allowed))
    if foreign:
        return f"host {', '.join(foreign)} is not in egress of primer.yaml"
    return Connection(
        name=name,
        order=fields["order"],
        connector=fields["connector"],
        limit=fields["limit"],
        settings=given,
    )


def read_connections(text: str, *, allowed: Collection[str]) -> Reading:
    """The file's text -> the connections that work and the problems.
    Never raises on the text."""
    try:
        document = json.loads(text, object_pairs_hook=_Pairs)
    except (ValueError, RecursionError):
        return Reading(problems=("the stream connections are not JSON",))
    if not isinstance(document, _Pairs):
        return Reading(problems=("the stream connections are not a JSON object",))
    if not document:
        return Reading(problems=("no stream service is connected",))

    known = connector_names()
    counts = Counter(name for name, _ in document)
    good: list[Connection] = []
    problems: list[str] = []
    said: set[str] = set()
    for number, (name, body) in enumerate(document, start=1):
        if not _NAME.match(name):
            problems.append(
                f"stream connection number {number}: its name is not of "
                "a-z, 0-9, - and _, 64 at most"
            )
            continue
        if counts[name] > 1:
            if name not in said:
                said.add(name)
                problems.append(f"stream connection {name}: given twice")
            continue
        read = _read_one(name, body, known, allowed)
        if isinstance(read, str):
            problems.append(f"stream connection {name}: {read}")
        else:
            good.append(read)

    orders = Counter(c.order for c in good)
    for c in good:
        if orders[c.order] > 1:
            problems.append(
                f"stream connection {c.name}: its order is another one's too"
            )
    good = [c for c in good if orders[c.order] == 1]
    return Reading(
        connections=tuple(sorted(good, key=lambda c: c.order)),
        problems=tuple(problems),
    )


def read_connections_file(path: Path, *, primer: Path = PRIMER_FILE) -> Reading:
    """read_connections of the file at `path`. Never raises: a file that is
    not there, or not text, is a problem like the others."""
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return Reading(problems=("the file of the stream connections is not read",))
    try:
        allowed = egress_hosts(primer)
    except (OSError, yaml.YAMLError, AttributeError, KeyError, TypeError):
        return Reading(problems=("egress of primer.yaml is not read",))
    return read_connections(text, allowed=allowed)
