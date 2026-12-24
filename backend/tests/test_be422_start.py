# =============================================================================
# BE-422 -- velo starts whatever the file of the stream connections holds
# =============================================================================
#
# The whole start, in a process of its own (the suite runs without the app's
# lifespan): main.lifespan over a file, /health asked while it runs, the
# shutdown. A wrong connection is a line of `warnings` and of the log; no value
# of the file is in either. Pair: the same process with the option off reads
# no file and warns of nothing.
#
# What each wrong file says -- tests/test_be422_connections.py.
# =============================================================================

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]
SECRET = "s3cret-" + "q" * 24

_RUN = """
import asyncio, json, sys
from pathlib import Path
import httpx
from app import main
from app.core.config import settings
main.CONNECTIONS_FILE = Path(sys.argv[1])
settings.option_stream = sys.argv[2] == "on"
for name in ("comms_relay", "practice_autofinalize", "support_spam_purge",
             "velpay_feed", "stream_worker", "attendance_worker"):
    setattr(settings, f"{name}_enabled", False)
settings.comms_redis_url = ""

async def run():
    async with main.app.router.lifespan_context(main.app):
        door = httpx.ASGITransport(app=main.app)
        async with httpx.AsyncClient(transport=door, base_url="http://x") as client:
            health = (await client.get("/health")).json()
    print("HEALTH " + json.dumps([health["status"], health["warnings"]]))

asyncio.run(run())
"""


def _start(file: Path, option: str) -> tuple[str, list[str], str]:
    """The status and the warnings of /health, and all the process said."""
    done = subprocess.run(
        [sys.executable, "-c", _RUN, str(file), option],
        cwd=BACKEND,
        env={**os.environ, "PYTHONPATH": str(BACKEND)},
        capture_output=True,
        text=True,
        timeout=60,
    )
    said = done.stdout + done.stderr
    assert done.returncode == 0, said[-3000:]
    (line,) = [x for x in done.stdout.splitlines() if x.startswith("HEALTH ")]
    status, warnings = json.loads(line.removeprefix("HEALTH "))
    return status, warnings, said


@pytest.mark.parametrize(
    ("text", "named"),
    [
        (
            json.dumps({"hall": {"connector": "nobody", "order": 1, "key": SECRET}}),
            "hall",
        ),
        (
            json.dumps(
                {
                    "hall": {
                        "connector": "meet",
                        "order": 1,
                        "api_url": "https://elsewhere.invalid",
                        "api_key": SECRET,
                        "calls_domain": "calls.test",
                    }
                }
            ),
            "hall",
        ),
        (SECRET, "not JSON"),
        (None, "not read"),
    ],
    ids=["unknown connector", "foreign host", "not JSON", "no file"],
)
def test_it_starts_warns_and_says_no_value(
    tmp_path: Path, text: str | None, named: str
) -> None:
    file = tmp_path / "stream-connections.json"
    if text is not None:
        file.write_text(text)
    status, (warning,), said = _start(file, "on")
    assert status == "ok"
    assert named in warning
    assert named in said
    assert SECRET not in said


def test_with_the_option_off_the_file_is_not_read(tmp_path: Path) -> None:
    file = tmp_path / "stream-connections.json"
    file.write_text(SECRET)
    assert _start(file, "off")[:2] == ("ok", [])
