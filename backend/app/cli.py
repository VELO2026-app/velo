"""Commands the deploy machine runs in the backend's image (BE-422).

    python -m app.cli check-stream-connections

The check of the secret file STREAM_CONNECTIONS (primer.yaml, `file.check`):
the machine runs it on a new value, in a container of the new image with no
network, no settings and no database, before anything is migrated or stopped.
0 -- every connection is good; 1 -- the lines say which is not, and why, by
the connection's name and the host alone.

app.core is not imported here: Settings would refuse to load there.
"""

import sys
from collections.abc import Sequence
from pathlib import Path

from app.modules.stream.connections import (
    CONNECTIONS_FILE,
    PRIMER_FILE,
    read_connections_file,
)


def check_stream_connections(
    path: Path = CONNECTIONS_FILE, primer: Path = PRIMER_FILE
) -> int:
    """Say what is wrong, or what is connected."""
    reading = read_connections_file(path, primer=primer)
    for problem in reading.problems:
        print(problem)
    if reading.problems:
        return 1
    for c in reading.connections:
        limit = "no limit" if c.limit is None else f"{c.limit} at once"
        print(f"stream connection {c.name}: number {c.order}, {limit}")
    return 0


def main(argv: Sequence[str]) -> int:
    if list(argv) == ["check-stream-connections"]:
        return check_stream_connections()
    print("usage: python -m app.cli check-stream-connections", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
