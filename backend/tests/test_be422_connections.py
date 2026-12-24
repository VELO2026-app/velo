# =============================================================================
# BE-422 -- the connected stream services: the secret's file, its check before
# a rollout, and the refusals that carry no value
# =============================================================================
#
# What is pinned here:
#   1. every state of the file: the check's exit code and what the start
#      gets -- one bad connection never takes the good ones with it;
#   2. the order of the file is not the order of the list;
#   3. a host outside `egress` is red in the check, by name and host;
#   4. NO VALUE of a connection leaves: not in the check's output, not in a
#      problem (a line of /health `warnings`), not in repr -- wherever in the
#      connection the invented key stands; the connection's name does;
#   5. the check runs with no settings of the instance;
#   6. Settings: a refused start names the variable and the reason, and
#      nothing of the input.
# =============================================================================

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from app import cli
from app.core.config import Settings
from app.modules.stream.connections import (
    Reading,
    connector_names,
    egress_hosts,
    read_connections,
    read_connections_file,
)

SECRET = "invented-key-8f3a1c77d0"
CALLED = "api.calls.invalid"
MAIN = {
    "order": 1,
    "connector": "meet",
    "limit": None,
    "settings": {
        "api_url": f"https://{CALLED}",
        "calls_domain": "calls.invalid",
        "api_key": SECRET,
    },
}


def _spare_connector() -> str:
    """The build's other connector, by the directory -- the core names none."""
    (name,) = connector_names() - {"meet"}
    return name


def _spare(**over: object) -> dict:
    from app.modules.stream.connections import _spec

    spec = _spec(_spare_connector())
    return {
        "order": 2,
        "connector": _spare_connector(),
        "limit": 1,
        "settings": dict.fromkeys(spec.SETTINGS, SECRET),
    } | over


def _allowed() -> set[str]:
    from app.modules.stream.connections import _spec

    return {CALLED, *_spec(_spare_connector()).hosts({})}


def _read(document: object) -> Reading:
    text = document if isinstance(document, str) else json.dumps(document)
    return read_connections(text, allowed=_allowed())


def _without(body: dict, name: str) -> dict:
    return {k: v for k, v in body.items() if k != name}


def _settings(**over: object) -> dict:
    return MAIN | {"settings": MAIN["settings"] | over}


GOOD = {
    "the main one": ({"a": MAIN}, ["a"]),
    "both, the reserve written first": ({"b": _spare(), "a": MAIN}, ["a", "b"]),
    "the reserve alone": ({"b": _spare()}, ["b"]),
    "two of one connector": ({"a": MAIN, "c": MAIN | {"order": 7}}, ["a", "c"]),
}


@pytest.mark.parametrize("case", GOOD)
def test_a_good_file_is_read_in_its_order(case: str) -> None:
    document, names = GOOD[case]
    reading = _read(document)
    assert reading.problems == ()
    assert [c.name for c in reading.connections] == names


# What is wrong with connection "bad", and a word its problem must say.
BAD = {
    "no order": (_without(MAIN, "order"), "no order"),
    "order zero": (MAIN | {"order": 0}, "order"),
    "order a string": (MAIN | {"order": "1"}, "order"),
    "order true": (MAIN | {"order": True}, "order"),
    "no limit field": (_without(MAIN, "limit"), "no limit"),
    "limit zero": (MAIN | {"limit": 0}, "limit"),
    "limit negative": (MAIN | {"limit": -1}, "limit"),
    "limit a fraction": (MAIN | {"limit": 1.5}, "limit"),
    "limit a key": (MAIN | {"limit": SECRET}, "limit"),
    "an unknown connector": (MAIN | {"connector": SECRET}, "connector"),
    "a connector that is a path": (MAIN | {"connector": "../meet"}, "connector"),
    "no settings": (_without(MAIN, "settings"), "no settings"),
    "settings a string": (MAIN | {"settings": SECRET}, "settings"),
    "a setting missing": (
        MAIN | {"settings": _without(MAIN["settings"], "calls_domain")},
        "calls_domain",
    ),
    "a setting blank": (_settings(calls_domain="  "), "calls_domain"),
    "a setting a number": (_settings(calls_domain=5), "calls_domain"),
    "a setting too many, the key its name": (_settings(**{SECRET: "x"}), "settings"),
    "a field too many, the key its name": (MAIN | {SECRET: 1}, "field"),
    "the key in the address": (
        _settings(api_url=f"https://{SECRET}@{CALLED}"),
        "api_url",
    ),
    "the address broken": (_settings(api_url=f"https://[{SECRET}"), "api_url"),
    "an address with a path": (_settings(api_url=f"https://{CALLED}/v1"), "api_url"),
    "the calls domain an address": (
        _settings(calls_domain=f"https://{SECRET}"),
        "calls_domain",
    ),
    "a host outside egress": (
        _settings(api_url="https://elsewhere.invalid"),
        "elsewhere.invalid",
    ),
    "not an object": (SECRET, "object"),
    "null": (None, "object"),
}


@pytest.mark.parametrize("case", BAD)
def test_a_bad_connection_is_off_the_other_works_and_no_value_is_said(
    case: str,
) -> None:
    body, word = BAD[case]
    reading = _read({"bad": body, "good": _spare()})
    assert [c.name for c in reading.connections] == ["good"]
    (problem,) = reading.problems
    assert problem.startswith("stream connection bad: ")
    assert word in problem
    assert SECRET not in problem
    assert len(problem) <= 300  # a line of /health `warnings` (protocol 1.19)


@pytest.mark.parametrize(
    "text",
    ["", "   ", "not json", f'{{"a": "{SECRET}', "[" * 100_000, "[]", "5", "null"],
)
def test_a_file_that_is_no_object_connects_nothing(text: str) -> None:
    reading = _read(text)
    assert reading.connections == ()
    (problem,) = reading.problems
    assert "JSON" in problem
    assert SECRET not in problem


def test_an_empty_object_connects_nothing_and_says_so() -> None:
    assert _read({}) == Reading(problems=("no stream service is connected",))


def test_one_order_for_two_turns_both_off_and_leaves_the_third() -> None:
    reading = _read({"a": MAIN, "b": _spare(order=1), "c": MAIN | {"order": 3}})
    assert [c.name for c in reading.connections] == ["c"]
    assert [p.split(":")[0] for p in reading.problems] == [
        "stream connection a",
        "stream connection b",
    ]


def test_a_name_given_twice_is_not_guessed() -> None:
    one = json.dumps(MAIN)
    reading = _read(f'{{"a": {one}, "a": {one}, "b": {json.dumps(_spare())}}}')
    assert [c.name for c in reading.connections] == ["b"]
    assert reading.problems == ("stream connection a: given twice",)


def test_a_setting_given_twice_is_not_guessed() -> None:
    text = json.dumps({"a": MAIN}).replace(
        '"api_key"', f'"api_key": "{SECRET}2", "api_key"'
    )
    (problem,) = _read(text).problems
    assert problem.startswith("stream connection a: ") and SECRET not in problem


def test_a_name_of_a_wrong_form_is_counted_not_said() -> None:
    reading = _read({"b": _spare(), f"{SECRET} !": MAIN})
    assert [c.name for c in reading.connections] == ["b"]
    (problem,) = reading.problems
    assert "number 2" in problem and SECRET not in problem


def test_a_connection_does_not_show_its_settings() -> None:
    (connection,) = _read({"a": MAIN}).connections
    assert connection.settings["api_key"] == SECRET
    assert SECRET not in repr(connection) and "'a'" in repr(connection)


# -- The files -----------------------------------------------------------------


@pytest.fixture
def primer(tmp_path: Path) -> Path:
    rows = [{"host": h, "when": ["stream"]} for h in sorted(_allowed())]
    rows.append({"host": "other.invalid", "when": ["payments"]})
    path = tmp_path / "primer.yaml"
    path.write_text(json.dumps({"egress": rows}))  # JSON is YAML
    return path


def test_egress_is_the_rows_of_the_option(primer: Path) -> None:
    assert egress_hosts(primer) == _allowed()


@pytest.mark.parametrize("content", [None, b"\xff\xfe\x00", b""])
def test_a_file_not_read_is_a_problem_not_a_crash(
    content: bytes | None, tmp_path: Path, primer: Path
) -> None:
    path = tmp_path / "connections.json"
    if content is not None:
        path.write_bytes(content)
    reading = read_connections_file(path, primer=primer)
    assert reading.connections == () and len(reading.problems) == 1


def test_an_egress_not_read_is_a_problem_not_a_crash(tmp_path: Path) -> None:
    path = tmp_path / "connections.json"
    path.write_text(json.dumps({"a": MAIN}))
    for content in (None, "egress: [", "egress: [{when: [stream]}]", "[]"):
        primer = tmp_path / "p.yaml"
        if content is not None:
            primer.write_text(content)
        reading = read_connections_file(path, primer=primer)
        assert reading.problems == ("egress of primer.yaml is not read",)


# -- The check -----------------------------------------------------------------


def _check(
    document: object, tmp_path: Path, primer: Path, capsys: pytest.CaptureFixture
) -> tuple[int, str]:
    path = tmp_path / "connections.json"
    path.write_text(json.dumps(document))
    code = cli.check_stream_connections(path, primer)
    captured = capsys.readouterr()
    return code, captured.out + captured.err


def test_the_check_is_green_on_good_connections(
    tmp_path: Path, primer: Path, capsys: pytest.CaptureFixture
) -> None:
    code, said = _check({"a": MAIN, "b": _spare()}, tmp_path, primer, capsys)
    assert code == 0
    assert "stream connection a: number 1, no limit" in said
    assert "stream connection b: number 2, 1 at once" in said
    assert SECRET not in said


@pytest.mark.parametrize("case", BAD)
def test_the_check_is_red_names_the_connection_and_says_no_value(
    case: str, tmp_path: Path, primer: Path, capsys: pytest.CaptureFixture
) -> None:
    code, said = _check(
        {"bad": BAD[case][0], "good": _spare()}, tmp_path, primer, capsys
    )
    assert code == 1
    assert "stream connection bad: " in said
    assert SECRET not in said


def test_the_check_is_red_on_an_empty_object(
    tmp_path: Path, primer: Path, capsys: pytest.CaptureFixture
) -> None:
    assert _check({}, tmp_path, primer, capsys)[0] == 1


def test_the_command_runs_with_no_settings_of_the_instance() -> None:
    """The machine's container of the check: the file is not here, so it is
    red -- by its own words, not by Settings refusing to load."""
    done = subprocess.run(
        [sys.executable, "-m", "app.cli", "check-stream-connections"],
        cwd=Path(cli.__file__).resolve().parents[1],
        env={"PATH": os.environ["PATH"]},
        capture_output=True,
        text=True,
        check=False,
    )
    assert (done.returncode, done.stderr) == (1, "")
    assert done.stdout == "the file of the stream connections is not read\n"


def test_an_unknown_command_is_refused() -> None:
    assert cli.main([]) == cli.main(["check"]) == 2


# -- Settings (item 12) ----------------------------------------------------------


def test_a_refused_start_names_the_variable_and_shows_no_input(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """In a process of its own, as at a start. The invented secret is the
    LAST field given: pydantic prints the tail of its input, and a secret
    anywhere else would be missed by the probe whatever the setting says."""
    probe = (
        "import json, sys\n"
        "from app.core.config import Settings, settings\n"
        "given = {n: getattr(settings, n) for n in Settings.model_fields}\n"
        "del given['database_url']\n"
        "last = given.pop('telegram_bot_token')\n"
        "given['telegram_bot_token'] = sys.argv[1]\n"
        "import os\n"
        "os.environ.pop('DATABASE_URL')\n"
        "try:\n"
        "    Settings(**given)\n"
        "except ValueError as error:\n"
        "    print(error)\n"
    )
    done = subprocess.run(
        [sys.executable, "-c", probe, SECRET],
        cwd=Path(cli.__file__).resolve().parents[1],
        env={**os.environ, "PYTHONPATH": "."},
        capture_output=True,
        text=True,
        check=True,
    )
    said = done.stdout
    assert "database_url" in said.lower() and "Field required" in said
    assert "input_value" not in said
    assert SECRET not in said and SECRET[-8:] not in said


def test_a_bad_value_of_one_field_is_not_shown() -> None:
    from app.core.config import settings

    given = {n: getattr(settings, n) for n in Settings.model_fields}
    with pytest.raises(ValueError) as refused:
        Settings(**{**given, "option_llm": SECRET})
    said = str(refused.value)
    assert "option_llm" in said.lower() and "true" in said
    assert "input_value" not in said and SECRET not in said
