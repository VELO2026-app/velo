# =============================================================================
# VELO Backend -- the seeds package and its check (BE-232)
# =============================================================================
#
# The sets of the seed (scripts/seed.py) live in the brands' packages: the
# slot `seeds` of primer.yaml (apply: runtime) puts the package the
# instance's passport names -- the seeds/ directory of the brand's
# repository, by the passport's `subpath` -- at /srv/seeds of the app. This
# module is the check the machine runs before it switches to a package --
# `validate` of the slot, `python scripts/seed.py --validate <dir>`, in a
# one-off container of the new app image with no network: a red check stops
# the rollout.
#
# IT IMPORTS NOTHING OF THE APPLICATION: the check needs no database, no
# settings, no environment, and seed.py hands `--validate` to it before its
# own imports of the application (seed.py, the top).
#
# THE PACKAGE (contract "1.x" of the VELO seeds slot):
#   primer-package.yaml   `schema: 1`, `contract: "1.0"` -- a quoted POINT
#                         "X.Y"; the range lives only in the product's slot
#   <set>.json            one file, one set; the file's name is the set's
#                         name, the name of the profile that seeds it
#                         (`pridem seed velo --profile <set>`): lower case
#                         letters, digits, hyphens
#   README.md, LICENSE    read past
# Nothing else: no directory, no symlink, no executable file, no other file
# -- a package is data.
#
# A SET is the form seed.py has always read (seed.py, PROFILES): the keys of
# SET_KEYS and nothing else at the top; inside, what seed.py reads by index
# is required and of its type, and every reference names something of the
# same set -- a master, a student, a school. Fields seed.py reads with a
# default (a practice's style, a master's bio, ...) are not listed here:
# seed.py's own validation (the practice schemas) refuses a wrong one when
# the set is seeded. The package-wide rules: a title prefix is the set's
# own (the reset finds its practices by it), and a student is synthetic
# (SYNTH_MIN..SYNTH_MAX -- the only people the reset deletes).
# =============================================================================

import json
import re
import stat
import sys
from pathlib import Path
from typing import Any

import yaml

# The major of the seeds contract this product reads (primer.yaml packages.
# seeds.contract ">=1,<2"; tests/test_primer_env.py holds the two equal).
SEEDS_CONTRACT_MAJOR = 1

MANIFEST = "primer-package.yaml"
READ_PAST = frozenset({"README.md", "LICENSE"})
SET_NAME = re.compile(r"^[a-z0-9][a-z0-9-]*$")

# Synthetic students live here and nowhere else (seed.py takes these).
SYNTH_MIN = 600001
SYNTH_MAX = 699999

SET_KEYS = frozenset(
    {
        "title_prefix",
        "description",
        "masters",
        "students",
        "schools",
        "practices",
        "_notes",
        "_verify",
    }
)


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _need(
    problems: list[str], where: str, item: Any, key: str, kind: type, what: str
) -> Any:
    """item[key] of the kind, or a problem named by place and key."""
    if not isinstance(item, dict):
        problems.append(f"{where}: not an object")
        return None
    value = item.get(key)
    ok = _is_int(value) if kind is int else isinstance(value, kind)
    if not ok or (kind is str and not value.strip()):
        problems.append(f"{where}: `{key}` must be {what}")
        return None
    return value


def _list(problems: list[str], name: str, data: dict, key: str) -> list:
    value = data.get(key, [])
    if not isinstance(value, list):
        problems.append(f"{name}: `{key}` must be a list")
        return []
    return value


def check_set(name: str, data: Any) -> list[str]:
    """The problems of one set -- [] is clean."""
    problems: list[str] = []
    if not isinstance(data, dict):
        return [f"{name}: a set is a JSON object"]
    for key in sorted(set(data) - SET_KEYS):
        problems.append(f"{name}: unknown key `{key}`")
    _need(problems, name, data, "title_prefix", str, "a non-empty string")
    if "description" in data and not isinstance(data["description"], str):
        problems.append(f"{name}: `description` must be a string")

    keys: dict[str, str] = {}  # person key -> "master" | "student"
    masters: set[str] = set()
    for i, m in enumerate(_list(problems, name, data, "masters")):
        where = f"{name}: masters[{i}]"
        key = _need(problems, where, m, "key", str, "a non-empty string")
        _need(problems, where, m, "telegram_id", int, "an integer")
        _need(problems, where, m, "display_name", str, "a non-empty string")
        if key is not None:
            if key in keys:
                problems.append(f"{where}: key `{key}` is used twice")
            keys[key] = "master"
            masters.add(key)
    students: set[str] = set()
    for i, s in enumerate(_list(problems, name, data, "students")):
        where = f"{name}: students[{i}]"
        key = _need(problems, where, s, "key", str, "a non-empty string")
        tid = _need(problems, where, s, "telegram_id", int, "an integer")
        _need(problems, where, s, "first_name", str, "a non-empty string")
        if tid is not None and not SYNTH_MIN <= tid <= SYNTH_MAX:
            problems.append(
                f"{where}: telegram_id {tid} is not synthetic "
                f"({SYNTH_MIN}..{SYNTH_MAX}) -- a reset deletes only those"
            )
        if key is not None:
            if key in keys:
                problems.append(f"{where}: key `{key}` is used twice")
            keys[key] = "student"
            students.add(key)

    schools: set[str] = set()
    for i, g in enumerate(_list(problems, name, data, "schools")):
        where = f"{name}: schools[{i}]"
        school = _need(problems, where, g, "name", str, "a non-empty string")
        curator = _need(problems, where, g, "curator", str, "a master's key")
        if curator is not None and curator not in masters:
            problems.append(f"{where}: curator `{curator}` is no master of the set")
        if school is not None:
            schools.add(school)
        if not isinstance(g, dict):
            continue
        for role in ("masters", "students"):
            members = g.get(role, [])
            if not isinstance(members, list):
                problems.append(f"{where}: `{role}` must be a list")
                continue
            for member in members:
                if member not in keys:
                    problems.append(
                        f"{where}: {role} `{member}` is nobody of the set"
                    )

    for i, p in enumerate(_list(problems, name, data, "practices")):
        where = f"{name}: practices[{i}]"
        master = _need(problems, where, p, "master", str, "a master's key")
        if master is not None and master not in masters:
            problems.append(f"{where}: master `{master}` is no master of the set")
        _need(problems, where, p, "title", str, "a non-empty string")
        _need(problems, where, p, "day_offset", int, "an integer")
        _need(problems, where, p, "duration_minutes", int, "an integer")
        _need(problems, where, p, "direction", str, "a non-empty string")
        if not isinstance(p, dict):
            continue
        # BE-295: a practice's price is in the instance's currency, a param
        # of the passport -- a set names none. A key seed.py would silently
        # skip is refused here, so a set cannot carry a currency it thinks
        # it sets.
        if "currency" in p:
            problems.append(
                f"{where}: `currency` -- the currency is the instance's, from "
                "the passport (CURRENCY), not a set's"
            )
        audience = p.get("audience") or {}
        school = audience.get("school") if isinstance(audience, dict) else None
        if school is not None and school not in schools:
            problems.append(f"{where}: school `{school}` is no school of the set")
        attendees = p.get("attendees", [])
        if not isinstance(attendees, list):
            problems.append(f"{where}: `attendees` must be a list")
            continue
        for j, att in enumerate(attendees):
            at = f"{where}.attendees[{j}]"
            student = _need(problems, at, att, "student", str, "a student's key")
            if student is not None and student not in students:
                problems.append(f"{at}: student `{student}` is no student of the set")
            _need(problems, at, att, "booking_status", str, "a non-empty string")
            if not isinstance(att, dict):
                continue
            for k, ci in enumerate(att.get("checkins", []) or []):
                if not isinstance(ci, dict) or "mood" not in ci:
                    problems.append(f"{at}.checkins[{k}]: `mood` is required")
            if "feedback" in att and (
                not isinstance(att["feedback"], dict)
                or "rating" not in att["feedback"]
            ):
                problems.append(f"{at}.feedback: `rating` is required")
    problems.extend(one_on_one_problems(name, data))
    return problems


def one_on_one_problems(name: str, data: dict) -> list[str]:
    """BE-368: every «Личная» of a set (`practice_type` "one_on_one")
    names its addressee -- `addressee`, a key of `students` -- and he is on
    its master's «Мои ученики» in the SAME set: an attendee with
    booking_status "attended" of a "completed" practice of that master (the
    list's definition, owner's ruling 54). The service refuses any other
    addressee, so a set that breaks this would stop halfway through its
    seed. The one copy of the rule: seed.py's seed_profile reads it too."""
    practices = [p for p in data.get("practices") or [] if isinstance(p, dict)]
    students = {
        s.get("key") for s in data.get("students") or [] if isinstance(s, dict)
    }
    attended = {
        (p.get("master"), a.get("student"))
        for p in practices
        if p.get("state") == "completed"
        for a in p.get("attendees") or []
        if isinstance(a, dict) and a.get("booking_status") == "attended"
    }
    problems: list[str] = []
    for i, p in enumerate(data.get("practices") or []):
        if not isinstance(p, dict) or p.get("practice_type") != "one_on_one":
            continue
        where = f"{name}: practices[{i}] '{p.get('title')}'"
        addressee = p.get("addressee")
        if addressee not in students:
            problems.append(
                f"{where}: one_on_one needs `addressee`, a key of students "
                f"(got {addressee!r})"
            )
        elif (p.get("master"), addressee) not in attended:
            problems.append(
                f"{where}: one_on_one for `{addressee}`, who is not on the "
                f"master's «Мои ученики» in this set -- no attended booking "
                f"of a completed practice of `{p.get('master')}`"
            )
    return problems


def _manifest_problems(path: Path) -> list[str]:
    try:
        manifest = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError) as exc:
        return [f"{MANIFEST}: unreadable ({exc.__class__.__name__})"]
    if not isinstance(manifest, dict) or manifest.get("schema") != 1:
        return [f"{MANIFEST}: `schema: 1` is required"]
    contract = manifest.get("contract")
    point = (
        re.fullmatch(r"(\d+)\.(\d+)", contract)
        if isinstance(contract, str)
        else None
    )
    if point is None:
        return [
            f"{MANIFEST}: contract must be a quoted point \"X.Y\" (a range "
            f"belongs to the product's slot), got {contract!r}"
        ]
    if int(point.group(1)) != SEEDS_CONTRACT_MAJOR:
        return [
            f"{MANIFEST}: contract \"{contract}\": this product reads contract "
            f"{SEEDS_CONTRACT_MAJOR}.x"
        ]
    return []


def check_package(directory: Path) -> list[str]:
    """The problems of the package at `directory` -- [] is clean."""
    if not directory.is_dir():
        return [f"{directory}: not a directory"]
    problems: list[str] = []
    if not (directory / MANIFEST).is_file():
        problems.append(f"{MANIFEST}: missing")
    else:
        problems += _manifest_problems(directory / MANIFEST)
    prefixes: dict[str, str] = {}
    sets = 0
    for path in sorted(directory.iterdir()):
        name = path.name
        if path.is_symlink():
            problems.append(f"{name}: a symlink -- a package is plain files")
            continue
        if path.is_dir():
            problems.append(f"{name}: a directory -- a package is flat")
            continue
        if path.stat().st_mode & (stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH):
            problems.append(f"{name}: executable -- a package is data")
            continue
        if name == MANIFEST or name in READ_PAST:
            continue
        if not name.endswith(".json") or not SET_NAME.match(name[: -len(".json")]):
            problems.append(
                f"{name}: neither a set (<lower-case-name>.json) nor a file "
                f"a package may carry"
            )
            continue
        set_name = name[: -len(".json")]
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            problems.append(f"{name}: not JSON ({exc.__class__.__name__})")
            continue
        sets += 1
        problems += check_set(set_name, data)
        prefix = data.get("title_prefix") if isinstance(data, dict) else None
        if isinstance(prefix, str) and prefix:
            if prefix in prefixes:
                problems.append(
                    f"{set_name}: title_prefix `{prefix}` is also "
                    f"{prefixes[prefix]}'s -- a reset finds a set's practices "
                    f"by it"
                )
            prefixes[prefix] = set_name
    if sets == 0:
        problems.append("no set: a package carries at least one <name>.json")
    return problems


def main(argv: list[str]) -> int:
    """`--validate <dir>` (seed.py hands it here): 0 clean, 1 with the
    problems on stderr, 2 for a wrong command line."""
    if len(argv) != 2 or argv[0] != "--validate":
        print("usage: seed.py --validate <dir>  (it stands alone)", file=sys.stderr)
        return 2
    problems = check_package(Path(argv[1]))
    for problem in problems:
        print(f"seeds package: {problem}", file=sys.stderr)
    if problems:
        return 1
    print(f"seeds package: {argv[1]} -- clean")
    return 0
