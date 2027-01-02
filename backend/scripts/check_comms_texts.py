#!/usr/bin/env python3
# =============================================================================
# VELO -- the texts contract of comms, checked (BE-269)
# =============================================================================
#
# contracts/comms-texts.yaml says, per type a person reads, which variables
# velo sends (its header has the rules). This module holds that file
# against:
#   - the profile (comms-profile/types.yaml): the contract has exactly the
#     profile's types routed to a channel a person reads (contract_problems);
#   - a set of templates, <locale> -> {type: {channel: {field: text}}}
#     (template_problems): every variable a template reads is one the
#     contract allows for that type and channel; with `cover=True` also
#     every type of the profile has a template in every channel the profile
#     routes it to, with the fields comms needs there -- the form of a
#     brand's comms/ (comms v4.4, form D). The profile has no templates of
#     its own since BE-268; `cover=False` remains for a set held to its
#     reads alone;
#   - the brand packages pinned in .github/brand-skins.json (main): a brand
#     whose pin names no `texts` directory, or whose package has no comms/,
#     is reported "not checked" and passes; a comms/ that is there is
#     checked whole, and any problem is a failure;
#   - what the frontend's image asks of an instance's texts package
#     (needs_problems, BE-470): the file its build makes out of the same two
#     (frontend/scripts/export-comms-needs.mjs), read here by another parser
#     and another hand -- `--needs <file>`.
#
# THE LANGUAGES of a package: its manifest (primer-package.yaml) declares
# none today (texts contract 1.0: schema and contract only), so the set is
# the <locale>.yaml files the package brings, each held complete on its
# own. comms requires every language of the instance's LANGUAGES; that the
# package brings them is comms' start; `comms validate --profile --texts`
# runs beside this in CI (BE-268).
#
# The suite imports this module (tests/notification_guard.py, tests/
# test_comms_texts_contract.py); CI runs it (.github/workflows/
# comms-texts.yml):
#   python backend/scripts/check_comms_texts.py --brands <dir> [--needs <file>]
# where <dir> holds the brand checkouts of fetch-brand-skins.mjs
# (<dir>/<brand>). Exit 0 -- nothing wrong (some brands may be "not
# checked"), 1 -- a problem, 2 -- the arguments or the repository's own
# files cannot be read.
# =============================================================================
from __future__ import annotations

import argparse
import json
import string
import sys
from collections.abc import Iterable, Mapping
from functools import cache
from pathlib import Path
from typing import Any

import yaml

# Channels a person reads (the contract's `channels`, held equal by the suite);
# `llm` is read by a model.
PERSON_CHANNELS = frozenset({"in_app", "telegram", "email"})

# The frame of a letter (comms v4.5, part A; BE-290): the strings under the
# key `email_frame:` of a sheet. A string is one for every letter, so it may
# name a variable of ANY type of the contract -- one a letter does not carry
# makes the whole string "" there, by comms' rule, no error -- and comms'
# own: the job's words and what comms fills in a letter. A name nobody
# sends is a typo, and only velo knows the names: comms cannot check this.
# The frame file itself, its placeholders, the HTML rules, every string in
# every language and `html` only with the frame are comms' own `validate
# --languages` (CI), not repeated here.
FRAME_KEY = "email_frame"
FRAME_COMMS_VARIABLES = frozenset(
    {"title", "body", "subject", "app_url", "open_link", "button_text"}
)

# The pages of the AI clients' door (comms 4.6, BE-325): the strings under
# the key `oauth:` of a sheet -- the sign-in and consent pages of comms-auth
# and a line for each right of the profile's section `oauth`. No type, no
# variable of velo's: what they must hold, in every language, is comms' own
# `validate --texts` (CI, beside this), not repeated here.
OAUTH_KEY = "oauth"

# The one filter of the template format (form 11): `{name:mask_email}`.
FILTERS = frozenset({"", "mask_email"})

# The job's own words: a template may read them only for `words: request`.
REQUEST_WORDS = frozenset({"title", "body"})

_RECORD_KEYS = frozenset({"words", "variables", "from_comms", "emitted"})
_WORDS = frozenset({"core", "request", "comms"})

_HERE = Path(__file__).resolve()
# The repository root from backend/scripts/, and the test image's root.
_ROOTS = (_HERE.parents[2], Path("/"))


class _UniqueKeyLoader(yaml.SafeLoader):
    """safe_load that refuses a key given twice in one mapping -- yaml keeps
    the last one silently, which would hide a type written twice."""


def _construct_mapping(
    loader: yaml.SafeLoader, node: yaml.MappingNode, deep: bool = False
):
    seen: set[Any] = set()
    for key_node, _ in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if key in seen:
            raise yaml.constructor.ConstructorError(
                None,
                None,
                f"key {key!r} is given twice",
                key_node.start_mark,
            )
        seen.add(key)
    return loader.construct_mapping(node, deep=deep)


_UniqueKeyLoader.add_constructor(
    yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG,
    _construct_mapping,
)


def load_yaml(path: Path) -> Any:
    return yaml.load(path.read_text(encoding="utf-8"), Loader=_UniqueKeyLoader)


def find(relative: str) -> Path:
    """A file of the repository, from a checkout or from the test image."""
    for root in _ROOTS:
        candidate = root / relative
        if candidate.is_file():
            return candidate
    raise FileNotFoundError(f"{relative} in none of {[str(r) for r in _ROOTS]}")


def load_contract(path: Path | None = None) -> dict[str, dict[str, Any]]:
    """The contract's types -> records."""
    doc = load_yaml(path or find("contracts/comms-texts.yaml"))
    if (
        not isinstance(doc, dict)
        or doc.get("version") != 1
        or not isinstance(doc.get("types"), dict)
    ):
        raise ValueError(
            "contracts/comms-texts.yaml: expected {version: 1, types: {...}}"
        )
    return doc["types"]


@cache
def channel_fields() -> dict[str, dict[str, tuple[str, ...]]]:
    """The contract's `channels`: channel -> {required, optional} fields."""
    raw = load_yaml(find("contracts/comms-texts.yaml")).get("channels")
    if not isinstance(raw, dict) or set(raw) != PERSON_CHANNELS:
        raise ValueError(
            f"contracts/comms-texts.yaml: channels must be {sorted(PERSON_CHANNELS)}"
        )
    out: dict[str, dict[str, tuple[str, ...]]] = {}
    for channel, kinds in raw.items():
        if (
            not isinstance(kinds, dict)
            or set(kinds) != {"required", "optional"}
            or not all(isinstance(names, list) for names in kinds.values())
            or not kinds["required"]
        ):
            raise ValueError(
                f"contracts/comms-texts.yaml: channels/{channel}: "
                "expected {required: [...], optional: [...]}"
            )
        out[channel] = {kind: tuple(names) for kind, names in kinds.items()}
    return out


def load_profile(path: Path | None = None) -> dict[str, dict[str, Any]]:
    """The profile's types -> records."""
    return load_yaml(path or find("comms-profile/types.yaml"))["types"]


def person_types(
    profile: Mapping[str, Mapping[str, Any]],
) -> dict[str, tuple[str, ...]]:
    """The profile's types a person reads -> their channels."""
    out: dict[str, tuple[str, ...]] = {}
    for type_key, record in profile.items():
        channels = tuple(record.get("channels") or ())
        if channels and set(channels) <= PERSON_CHANNELS:
            out[type_key] = channels
    return out


def contract_problems(
    contract: Mapping[str, Any],
    profile: Mapping[str, Mapping[str, Any]],
) -> list[str]:
    """The contract against the profile: the same types a person reads, and
    every record well formed."""
    problems: list[str] = []
    people = person_types(profile)
    for type_key in sorted(set(people) - set(contract)):
        problems.append(f"{type_key}: in the profile, not in the contract")
    for type_key in sorted(set(contract) - set(people)):
        problems.append(
            f"{type_key}: in the contract, not a type of the profile a person reads"
        )
    for type_key in sorted(set(contract) & set(people)):
        record = contract[type_key]
        if not isinstance(record, dict):
            problems.append(f"{type_key}: not a mapping")
            continue
        for key in sorted(set(record) - _RECORD_KEYS):
            problems.append(f"{type_key}: unknown key {key!r}")
        if record.get("words") not in _WORDS:
            problems.append(f"{type_key}: words must be one of {sorted(_WORDS)}")
        variables = record.get("variables")
        if not isinstance(variables, list) or not all(
            isinstance(v, str) and v.isidentifier() for v in variables
        ):
            problems.append(f"{type_key}: variables must be a list of names")
        elif len(set(variables)) != len(variables):
            problems.append(f"{type_key}: a variable is listed twice")
        elif set(variables) & {"action", "params", *REQUEST_WORDS}:
            problems.append(
                f"{type_key}: action, params, title and body are not variables"
            )
        from_comms = record.get("from_comms", {})
        if not isinstance(from_comms, dict):
            problems.append(f"{type_key}: from_comms must map a channel to names")
        else:
            for channel in sorted(set(from_comms) - set(people[type_key])):
                problems.append(
                    f"{type_key}: from_comms names {channel!r}, "
                    "not a channel of the type"
                )
        if "emitted" in record and record["emitted"] is not False:
            problems.append(f"{type_key}: emitted is only ever written as false")
    return problems


def allowed_reads(record: Mapping[str, Any], channel: str) -> frozenset[str]:
    """What a template of the type may read in the channel."""
    allowed = set(record.get("variables") or ())
    allowed |= set((record.get("from_comms") or {}).get(channel) or ())
    if record.get("words") == "request":
        allowed |= REQUEST_WORDS
    return frozenset(allowed)


def reads_of(text: str) -> list[tuple[str, str, str | None]]:
    """(root name, filter, conversion) of every field a template text reads;
    ValueError for a text the format cannot parse."""
    reads = []
    for _, field_name, spec, conversion in string.Formatter().parse(text):
        if field_name is None:
            continue
        reads.append(
            (field_name.partition("[")[0].partition(".")[0], spec or "", conversion)
        )
    return reads


def template_problems(
    templates: Mapping[str, Mapping[str, Any]],
    contract: Mapping[str, Mapping[str, Any]],
    profile: Mapping[str, Mapping[str, Any]],
    *,
    cover: bool,
) -> list[str]:
    """Problems of templates, locale -> {type: {channel: {field: text}}}.
    `cover`: every person type must have every channel the profile routes
    it to, with the fields comms needs there."""
    problems: list[str] = []
    people = person_types(profile)
    for locale in sorted(templates):
        sheets = templates[locale]
        if not isinstance(sheets, dict):
            problems.append(f"{locale}: not a mapping of types")
            continue
        for type_key in sorted(set(sheets) - set(profile) - {FRAME_KEY, OAUTH_KEY}):
            problems.append(f"{locale}/{type_key}: not a type of the profile")
        problems += frame_problems(locale, sheets.get(FRAME_KEY), contract)
        if cover:
            for type_key in sorted(set(people) - set(sheets)):
                problems.append(f"{locale}/{type_key}: no template")
        for type_key in sorted(set(sheets) & set(people)):
            record = contract.get(type_key)
            channels = sheets[type_key] or {}
            if record is None or not isinstance(channels, dict):
                continue  # contract_problems / the form says why
            for channel in sorted(set(channels) - set(people[type_key])):
                problems.append(
                    f"{locale}/{type_key}/{channel}: not a channel of the type"
                )
            if cover:
                for channel in sorted(set(people[type_key]) - set(channels)):
                    problems.append(f"{locale}/{type_key}/{channel}: no template")
            for channel in sorted(set(channels) & set(people[type_key])):
                fields = channels[channel] or {}
                known = channel_fields()[channel]
                where = f"{locale}/{type_key}/{channel}"
                if cover:
                    for name in known["required"]:
                        if (
                            not isinstance(fields.get(name), str)
                            or not fields[name].strip()
                        ):
                            problems.append(f"{where}: no {name}")
                    for name in sorted(
                        set(fields) - {*known["required"], *known["optional"]}
                    ):
                        problems.append(f"{where}: unknown field {name!r}")
                allowed = allowed_reads(record, channel)
                for name, text in fields.items():
                    if not isinstance(text, str):
                        continue
                    try:
                        reads = reads_of(text)
                    except ValueError as exc:
                        problems.append(f"{where}/{name}: {exc}")
                        continue
                    for root, spec, conversion in reads:
                        if root not in allowed:
                            problems.append(
                                f"{where}/{name}: reads {{{root}}}, "
                                "not sent for this type"
                            )
                        if spec not in FILTERS or conversion is not None:
                            problems.append(
                                f"{where}/{name}: {{{root}}} has a filter "
                                "or conversion comms does not know"
                            )
    return sorted(set(problems))


def must_have_words(record: Mapping[str, Any]) -> bool:
    """A type whose template the words hang on: velo sends none for `core`,
    and for `comms` nobody does -- the letter with the code of the sign-in.
    The others: `request` brings its own words, and a `core` type of no
    sender reaches nobody."""
    if record.get("words") == "comms":
        return True
    return record.get("words") == "core" and record.get("emitted") is not False


def needs_problems(
    needs: Any,
    contract: Mapping[str, Mapping[str, Any]],
    profile: Mapping[str, Mapping[str, Any]],
) -> list[str]:
    """What the frontend's image asks of a texts package against the contract
    and the profile: the same types, channels and fields, `required` where
    must_have_words() says so, and every other type of the profile known."""
    if (
        not isinstance(needs, dict)
        or not isinstance(needs.get("types"), dict)
        or not isinstance(needs.get("others"), list)
    ):
        return ["needs: expected {release, commit, types: {...}, others: [...]}"]
    expected = {
        type_key: {
            "required": must_have_words(contract[type_key]),
            "channels": {
                channel: list(channel_fields()[channel]["required"])
                for channel in channels
            },
        }
        for type_key, channels in person_types(profile).items()
        if type_key in contract
    }
    got = needs["types"]
    problems = [
        f"needs: {type_key}: {'missing' if type_key in expected else 'unknown'}"
        for type_key in sorted(set(expected) ^ set(got))
    ]
    problems += [
        f"needs: {type_key}: {got[type_key]}, expected {expected[type_key]}"
        for type_key in sorted(set(expected) & set(got))
        if got[type_key] != expected[type_key]
    ]
    problems += [
        f"needs: others: {type_key}"
        for type_key in sorted(
            set(needs["others"]) ^ (set(profile) - set(person_types(profile)))
        )
    ]
    return problems


def frame_problems(
    locale: str, strings: Any, contract: Mapping[str, Mapping[str, Any]],
) -> list[str]:
    """The variables of a sheet's `email_frame:` strings (FRAME_KEY)."""
    if strings is None:
        return []
    where = f"{locale}/{FRAME_KEY}"
    if not isinstance(strings, dict):
        return [f"{where}: not a mapping of strings"]
    allowed = set(FRAME_COMMS_VARIABLES)
    for record in contract.values():
        allowed |= set(record.get("variables") or ())
    problems: list[str] = []
    for name, text in strings.items():
        if not isinstance(text, str):
            problems.append(f"{where}/{name}: not a string")
            continue
        try:
            reads = reads_of(text)
        except ValueError as exc:
            problems.append(f"{where}/{name}: {exc}")
            continue
        for root, spec, conversion in reads:
            if root not in allowed:
                problems.append(
                    f"{where}/{name}: reads {{{root}}}, which no letter carries"
                )
            if spec not in FILTERS or conversion is not None:
                problems.append(
                    f"{where}/{name}: {{{root}}} has a filter "
                    "or conversion comms does not know"
                )
    return problems


def package_problems(
    package: Path,
    contract: Mapping[str, Any],
    profile: Mapping[str, Any],
) -> tuple[bool, list[str]]:
    """(checked, problems) of a texts package: no comms/ -> not checked."""
    comms = package / "comms"
    if not comms.is_dir():
        return False, []
    templates: dict[str, Any] = {}
    problems: list[str] = []
    for path in sorted(comms.glob("*.yaml")):
        try:
            templates[path.stem] = load_yaml(path)
        except yaml.YAMLError as exc:
            problems.append(f"comms/{path.name}: {exc}")
    if not templates and not problems:
        problems.append("comms/: no <locale>.yaml")
    problems += template_problems(templates, contract, profile, cover=True)
    return True, problems


def check_brands(
    pins: Mapping[str, Any],
    brands_dir: Path,
    contract: Mapping[str, Any],
    profile: Mapping[str, Any],
) -> tuple[list[str], list[str]]:
    """(report lines, problems) over the pinned brands."""
    lines: list[str] = []
    problems: list[str] = []
    for brand, pin in sorted((pins.get("brands") or {}).items()):
        texts = pin.get("texts")
        if not texts:
            lines.append(f"{brand}: not checked -- the pin names no texts package")
            continue
        package = brands_dir / brand / texts
        if not package.is_dir():
            problems.append(
                f"{brand}: the pinned texts package {texts}/ is not in the checkout"
            )
            continue
        checked, found = package_problems(package, contract, profile)
        if not checked:
            lines.append(f"{brand}: not checked -- {texts}/ has no comms/")
            continue
        problems += [f"{brand}: {p}" for p in found]
        lines.append(f"{brand}: checked -- {len(found)} problem(s)")
    return lines, problems


def main(argv: Iterable[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="The brand comms/ templates against the texts contract."
    )
    parser.add_argument(
        "--brands", required=True, type=Path, help="checkouts of fetch-brand-skins.mjs"
    )
    parser.add_argument(
        "--pins", type=Path, default=None, help="default: .github/brand-skins.json"
    )
    parser.add_argument(
        "--needs", type=Path, default=None, help="of export-comms-needs.mjs"
    )
    args = parser.parse_args(list(argv) if argv is not None else None)
    try:
        contract = load_contract()
        profile = load_profile()
        channel_fields()
        needs = (
            json.loads(args.needs.read_text(encoding="utf-8")) if args.needs else None
        )
        pins = json.loads(
            (args.pins or find(".github/brand-skins.json")).read_text(encoding="utf-8")
        )
    except (OSError, ValueError, yaml.YAMLError) as exc:
        print(f"cannot read: {exc}", file=sys.stderr)
        return 2
    problems = contract_problems(contract, profile)
    if args.needs:
        problems += needs_problems(needs, contract, profile)
    lines, found = check_brands(pins, args.brands, contract, profile)
    problems += found
    for line in lines:
        print(line)
    for problem in problems:
        print(f"PROBLEM {problem}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
