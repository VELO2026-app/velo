"""The stream services connected on this instance (BE-422).

Read once, at the start of the process, from the secret's file
(connections.py). The start never fails on it: what is wrong is a line of
`warnings` in /health, and the good connections work.
"""

from pathlib import Path

import structlog

from app.modules.stream.connections import (
    Connection,
    Reading,
    read_connections_file,
)

logger = structlog.get_logger()

_reading = Reading()


def connect(path: Path | None) -> None:
    """Read the file; None -- the option `stream` is off: nothing is
    connected, and nothing is wrong."""
    global _reading
    _reading = Reading() if path is None else read_connections_file(path)
    for problem in _reading.problems:
        logger.warning("stream_connection_off", problem=problem)


def connections() -> tuple[Connection, ...]:
    """The list, the main service first."""
    return _reading.connections


def connection(name: str | None) -> Connection | None:
    """One by its name; None when it is not connected (any more)."""
    return next((c for c in connections() if c.name == name), None)


def problems() -> tuple[str, ...]:
    """What is wrong with the rest, for /health."""
    return _reading.problems
