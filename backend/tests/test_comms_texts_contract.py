# =============================================================================
# VELO -- the texts contract of comms holds together (BE-269)
# =============================================================================
#
#   1. contracts/comms-texts.yaml has exactly the profile's types a person
#      reads, every record well formed;
#   2. the profile's own templates in this repository read only what the
#      contract allows (their form is comms v4.0: telegram and email sheets,
#      no in_app -- so reads only, no coverage);
#   3. the checker of a brand's comms/ (backend/scripts/
#      check_comms_texts.py): coverage of types, channels and fields per
#      locale, the variables read, the pins with and without a texts package.
# The jobs themselves are held to the contract by tests/notification_guard.py.
# No database: pure files.
# =============================================================================
import json
from pathlib import Path

import pytest
import yaml

from scripts import check_comms_texts as cct

CONTRACT = cct.load_contract()
PROFILE = cct.load_profile()
PEOPLE = cct.person_types(PROFILE)


# ---------------------------------------------------------------------------
# 1. the contract against the profile
# ---------------------------------------------------------------------------


def test_the_contract_is_the_profiles_types_a_person_reads() -> None:
    assert cct.contract_problems(CONTRACT, PROFILE) == []
    # Y is there and not empty; the llm types and comms' msg.* are outside.
    assert len(CONTRACT) == len(PEOPLE) > 0
    assert not set(CONTRACT) & {"voice.transcribe", "msg.support_message"}


def test_only_the_announcement_brings_its_own_words() -> None:
    request = {t for t, r in CONTRACT.items() if r["words"] == "request"}
    assert request == {"system.announcement"}


def test_only_leave_review_is_sent_by_no_code() -> None:
    silent = {t for t, r in CONTRACT.items() if r.get("emitted") is False}
    assert silent == {"prompt.leave_review"}


def test_open_link_is_comms_own_in_the_email_channel_only() -> None:
    for type_key, record in CONTRACT.items():
        from_comms = record.get("from_comms", {})
        if "email" in PEOPLE[type_key]:
            assert from_comms == {"email": ["open_link"]}, type_key
        else:
            assert from_comms == {}, type_key


@pytest.mark.parametrize(
    "mutate,expected",
    [
        (lambda c: c.pop("booking.confirmed"), "booking.confirmed: in the profile"),
        (
            lambda c: c.update(
                {"voice.transcribe": {"words": "core", "variables": []}}
            ),
            "voice.transcribe: in the contract, not a type",
        ),
        (lambda c: c["booking.confirmed"].update(words="mine"), "words must be"),
        (lambda c: c["booking.confirmed"].update(variables=["a", "a"]), "listed twice"),
        (
            lambda c: c["booking.confirmed"].update(variables=["action"]),
            "not variables",
        ),
        (
            lambda c: c["booking.confirmed"].update(
                from_comms={"email": ["open_link"]}
            ),
            "not a channel of the type",
        ),
        (lambda c: c["booking.confirmed"].update(emitted=True), "only ever written"),
        (lambda c: c["booking.confirmed"].update(color="red"), "unknown key"),
    ],
)
def test_a_broken_contract_is_named(mutate, expected: str) -> None:
    broken = json.loads(json.dumps(CONTRACT))
    mutate(broken)
    assert any(expected in p for p in cct.contract_problems(broken, PROFILE))


def test_a_type_written_twice_is_refused(tmp_path: Path) -> None:
    path = tmp_path / "c.yaml"
    path.write_text("version: 1\ntypes:\n  a: {}\n  a: {}\n", encoding="utf-8")
    with pytest.raises(yaml.YAMLError):
        cct.load_contract(path)


# ---------------------------------------------------------------------------
# 2. the profile's own templates
# ---------------------------------------------------------------------------


def _repo_templates() -> dict:
    root = cct.find("comms-profile/types.yaml").parent / "templates"
    return {p.stem: cct.load_yaml(p) for p in sorted(root.glob("*.yaml"))}


def test_the_profiles_templates_read_only_what_is_sent() -> None:
    templates = _repo_templates()
    assert set(templates) >= {"ru", "en"}
    assert cct.template_problems(templates, CONTRACT, PROFILE, cover=False) == []


# ---------------------------------------------------------------------------
# 3. the checker of a brand's comms/
# ---------------------------------------------------------------------------


def _full_locale(*, title: str = "T", body: str | None = None) -> dict:
    """A comms/<locale>.yaml that covers every type, reading every variable
    the contract allows -- the complete form of v4.4."""
    sheets: dict = {}
    for type_key, channels in PEOPLE.items():
        record = CONTRACT[type_key]
        sheets[type_key] = {}
        for channel in channels:
            reads = " ".join(
                f"{{{v}}}" for v in sorted(cct.allowed_reads(record, channel))
            )
            text = body if body is not None else f"B {reads}"
            first = "subject" if channel == "email" else "title"
            sheets[type_key][channel] = {first: title, "body": text}
    return sheets


def _package(tmp_path: Path, locales: dict | None) -> Path:
    package = tmp_path / "texts"
    package.mkdir()
    if locales is not None:
        (package / "comms").mkdir()
        for name, sheets in locales.items():
            (package / "comms" / f"{name}.yaml").write_text(
                yaml.safe_dump(sheets, allow_unicode=True),
                encoding="utf-8",
            )
    return package


def test_a_package_without_comms_is_not_checked(tmp_path: Path) -> None:
    assert cct.package_problems(_package(tmp_path, None), CONTRACT, PROFILE) == (
        False,
        [],
    )


def test_a_complete_comms_is_clean(tmp_path: Path) -> None:
    package = _package(tmp_path, {"ru": _full_locale(), "en": _full_locale()})
    assert cct.package_problems(package, CONTRACT, PROFILE) == (True, [])


def test_an_empty_comms_is_a_problem(tmp_path: Path) -> None:
    checked, problems = cct.package_problems(_package(tmp_path, {}), CONTRACT, PROFILE)
    assert checked and problems == ["comms/: no <locale>.yaml"]


def test_each_locale_of_the_package_is_complete_on_its_own(tmp_path: Path) -> None:
    short = _full_locale()
    del short["booking.confirmed"]
    del short["account.exists"]["email"]
    del short["wallet.topup_confirmed"]["telegram"]["title"]
    _, problems = cct.package_problems(
        _package(tmp_path, {"ru": _full_locale(), "en": short}),
        CONTRACT,
        PROFILE,
    )
    assert problems == [
        "en/account.exists/email: no template",
        "en/booking.confirmed: no template",
        "en/wallet.topup_confirmed/telegram: no title",
    ]


@pytest.mark.parametrize(
    "body,expected",
    [
        ("{nope}", "reads {nope}, not sent for this type"),
        ("{title}", "reads {title}, not sent for this type"),
        ("{practice_title!r}", "has a filter or conversion"),
        ("{practice_title:upper}", "has a filter or conversion"),
        ("{practice_title", "booking.confirmed/telegram/body: "),
    ],
)
def test_a_template_reading_what_is_not_sent_is_named(
    tmp_path: Path,
    body: str,
    expected: str,
) -> None:
    sheets = _full_locale()
    sheets["booking.confirmed"]["telegram"]["body"] = body
    _, problems = cct.package_problems(
        _package(tmp_path, {"ru": sheets}), CONTRACT, PROFILE
    )
    assert any(expected in p and "booking.confirmed" in p for p in problems), problems


def test_what_the_contract_allows_reads_clean(tmp_path: Path) -> None:
    sheets = _full_locale()
    sheets["system.announcement"]["telegram"]["body"] = "{title}: {body}"
    sheets["account.exists"]["email"]["body"] = "{open_link}"
    sheets["booking.confirmed"]["telegram"]["body"] = "{practice_title:mask_email}"
    sheets["booking.confirmed"]["telegram"]["button_text"] = "Open"
    assert cct.package_problems(
        _package(tmp_path, {"ru": sheets}), CONTRACT, PROFILE
    ) == (
        True,
        [],
    )


def test_open_link_outside_email_and_unknown_types_and_fields_are_named(
    tmp_path: Path,
) -> None:
    sheets = _full_locale()
    sheets["booking.confirmed"]["telegram"]["body"] = "{open_link}"
    sheets["booking.nope"] = {"telegram": {"title": "T", "body": "B"}}
    sheets["booking.confirmed"]["email"] = {"subject": "S", "body": "B"}
    sheets["booking.confirmed"]["in_app"]["color"] = "red"
    _, problems = cct.package_problems(
        _package(tmp_path, {"ru": sheets}), CONTRACT, PROFILE
    )
    assert problems == [
        "ru/booking.confirmed/email: not a channel of the type",
        "ru/booking.confirmed/in_app: unknown field 'color'",
        "ru/booking.confirmed/telegram/body: reads {open_link}, not sent for this type",
        "ru/booking.nope: not a type of the profile",
    ]


def test_the_pins_with_and_without_a_texts_package(tmp_path: Path) -> None:
    brands = tmp_path / "brands"
    (brands / "a").mkdir(parents=True)
    _package(brands / "a", {"ru": _full_locale()})
    (brands / "b" / "texts").mkdir(parents=True)
    pins = {
        "brands": {
            "a": {"dir": "skin", "texts": "texts"},
            "b": {"dir": "skin", "texts": "texts"},
            "c": {"dir": "skin"},
            "d": {"dir": "skin", "texts": "missing"},
        }
    }
    lines, problems = cct.check_brands(pins, brands, CONTRACT, PROFILE)
    assert lines == [
        "a: checked -- 0 problem(s)",
        "b: not checked -- texts/ has no comms/",
        "c: not checked -- the pin names no texts package",
    ]
    assert problems == ["d: the pinned texts package missing/ is not in the checkout"]
