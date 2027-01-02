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
#      locale, the variables read, the pins with and without a texts package;
#   4. the fields of a channel, which the contract holds (BE-470), and what
#      the frontend's image asks of a texts package against the contract.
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


def test_the_types_velo_sends_none_of() -> None:
    """prompt.leave_review waits for a decision; login.email_code is comms'
    own letter (comms v4.4, part A). account.email_changed was the third
    until BE-276 sent it (auth/email_login.verify_complete) and took its
    line out, as this test said it would.

    wallet.topup_confirmed joined in BE-296: its only sender was the Stripe
    path (Stripe and the stub left velo whole). The set with it was right
    while velo credited nothing; BE-311's credit by a velpay fact sends it
    again (velpay/facts.py), took its line out as this test said it would,
    and the type is held to be SENT: one credit writes exactly one job of
    it (tests/test_be311_velpay_feed.py)."""
    silent = {t for t, r in CONTRACT.items() if r.get("emitted") is False}
    assert silent == {
        "prompt.leave_review",
        "login.email_code",
    }
    assert "wallet.topup_confirmed" in CONTRACT


def test_comms_fills_the_link_open_in_every_letter() -> None:
    """open_link and button_text are comms' own variables of every letter
    composed from the profile (part H: app/engine/formatters.py sets
    variables["open_link"] and variables["button_text"]); the code letter
    has its own four besides (section 16a)."""
    for type_key, record in CONTRACT.items():
        from_comms = record.get("from_comms", {})
        if type_key == "login.email_code":
            assert from_comms == {
                "email": [
                    "code",
                    "expires_minutes",
                    "purpose",
                    "link_label",
                    "open_link",
                    "button_text",
                ]
            }
            assert record["words"] == "comms" and record["variables"] == []
        elif "email" in PEOPLE[type_key]:
            assert from_comms == {"email": ["open_link", "button_text"]}, type_key
        else:
            assert from_comms == {}, type_key


def test_every_person_type_but_the_account_letters_reaches_by_any_channel() -> None:
    """BE-268: the bell plus the first outside channel with an address; the
    money types put the letter first; the account letters and the code are
    e-mail alone."""
    for type_key, channels in PEOPLE.items():
        record = PROFILE[type_key]
        if type_key.startswith(("account.", "login.")):
            assert channels == ("email",), type_key
            assert "delivery" not in record, type_key
        elif type_key.startswith("wallet."):
            assert channels == ("in_app", "email", "telegram"), type_key
            assert record["delivery"] == "first_with_address", type_key
        else:
            assert channels == ("in_app", "telegram", "email"), type_key
            assert record["delivery"] == "first_with_address", type_key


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
            lambda c: c["account.exists"].update(
                from_comms={"telegram": ["open_link"]}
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


def test_the_profile_has_no_templates_of_its_own() -> None:
    """BE-268 (comms v4.4, part D): the templates are the brands' packages
    of texts (<package>/comms/, the texts slot's mount for comms), and comms
    refuses a profile with templates/ beside them. The check of the
    templates against this contract is the brands' (section 3 below; CI,
    .github/workflows/comms-texts.yml, with `comms validate --profile
    --texts`). It used to read the profile's own templates/ here."""
    profile = cct.find("comms-profile/types.yaml").parent
    assert (profile / "types.yaml").is_file()
    assert not (profile / "templates").exists()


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


def test_a_channel_one_language_has_and_another_has_not_is_named(
    tmp_path: Path,
) -> None:
    """comms validate checks the types of the set, not every channel in
    every language (its own warning): this check holds it."""
    uk = _full_locale()
    del uk["practice.cancelled"]["email"]
    _, problems = cct.package_problems(
        _package(tmp_path, {"ru": _full_locale(), "uk": uk}),
        CONTRACT,
        PROFILE,
    )
    assert problems == ["uk/practice.cancelled/email: no template"]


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
    sheets["account.exists"]["telegram"] = {"title": "T", "body": "B"}
    sheets["booking.confirmed"]["in_app"]["color"] = "red"
    _, problems = cct.package_problems(
        _package(tmp_path, {"ru": sheets}), CONTRACT, PROFILE
    )
    assert problems == [
        "ru/account.exists/telegram: not a channel of the type",
        "ru/booking.confirmed/in_app: unknown field 'color'",
        "ru/booking.confirmed/telegram/body: reads {open_link}, not sent for this type",
        "ru/booking.nope: not a type of the profile",
    ]


def test_the_oauth_pages_are_no_type_and_another_section_still_is_named(
    tmp_path: Path,
) -> None:
    """BE-325: a sheet's `oauth:` holds the texts of comms-auth's pages
    (comms 4.6) -- comms' validate checks them; here they are not "a type
    of the profile". The pair: any other key that is no type still is."""
    sheets = _full_locale()
    sheets["oauth"] = {"title": "VELO", "scopes": {"read": "Read"}}
    sheets["oauth_pages"] = {"title": "VELO"}
    _, problems = cct.package_problems(
        _package(tmp_path, {"ru": sheets}), CONTRACT, PROFILE
    )
    assert problems == ["ru/oauth_pages: not a type of the profile"]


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


# ---------------------------------------------------------------------------
# 4. the fields of a channel; what the image asks of a texts package (BE-470)
# ---------------------------------------------------------------------------


def test_the_contract_holds_the_fields_of_a_channel() -> None:
    """Data of the contract since BE-470, two constants of the checker until
    then: the very same fields, so the check of a brand asks no less."""
    assert cct.channel_fields() == {
        "in_app": {"required": ("title", "body"), "optional": ()},
        "telegram": {
            "required": ("title", "body"),
            "optional": ("button_text", "disable_preview", "silent"),
        },
        "email": {"required": ("subject", "body"), "optional": ("button_text", "html")},
    }
    assert set(cct.channel_fields()) == cct.PERSON_CHANNELS
    assert not hasattr(cct, "REQUIRED_FIELDS")
    assert not hasattr(cct, "OPTIONAL_FIELDS")


@pytest.mark.parametrize(
    "channels",
    [
        None,
        "  in_app: {required: [title], optional: []}",
        "  in_app: {required: [], optional: []}\n"
        "  telegram: {required: [title], optional: []}\n"
        "  email: {required: [body], optional: []}",
        "  in_app: {required: [title]}\n"
        "  telegram: {required: [title], optional: []}\n"
        "  email: {required: [body], optional: []}",
    ],
    ids=["none", "a channel short", "nothing required", "no optional"],
)
def test_a_contract_without_its_fields_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, channels: str | None
) -> None:
    path = tmp_path / "c.yaml"
    head = f"channels:\n{channels}\n" if channels else ""
    path.write_text(f"version: 1\n{head}types: {{}}\n", encoding="utf-8")
    monkeypatch.setattr(cct, "find", lambda _: path)
    with pytest.raises(ValueError, match="channels"):
        cct.channel_fields.__wrapped__()


def _needs() -> dict:
    """What frontend/scripts/export-comms-needs.mjs writes -- there is no node
    in this image: CI compares the real file (comms-texts.yml)."""
    asked = set(PEOPLE) - {"system.announcement", "prompt.leave_review"}
    return {
        "release": "r",
        "commit": "c",
        "types": {
            type_key: {
                "required": type_key in asked,
                "channels": {
                    channel: ["subject" if channel == "email" else "title", "body"]
                    for channel in channels
                },
            }
            for type_key, channels in PEOPLE.items()
        },
        "others": sorted(set(PROFILE) - set(PEOPLE)),
    }


def test_the_machine_asks_for_all_but_two_of_what_ci_asks() -> None:
    """CI holds a brand complete: a template of every type a person reads. The
    machine asks for the ones whose words are nowhere else. THE DIFFERENCE IS
    THESE TWO: an announcement comes with its words, and nobody sends the
    request for a review. A new type is asked for, or joins them here with its
    reason; there is no third way."""
    assert cct.needs_problems(_needs(), CONTRACT, PROFILE) == []
    asked = {t for t, r in CONTRACT.items() if cct.must_have_words(r)}
    assert set(PEOPLE) - asked == {"system.announcement", "prompt.leave_review"}
    # Sent by no code of velo, and asked for: comms sends it, and nobody has
    # words for it but the template.
    assert "login.email_code" in asked


@pytest.mark.parametrize(
    "mutate,expected",
    [
        (lambda n: n["types"].pop("account.exists"), "needs: account.exists: missing"),
        (lambda n: n["types"].update(x={}), "needs: x: unknown"),
        (
            lambda n: n["types"]["login.email_code"].update(required=False),
            "needs: login.email_code: {",
        ),
        (
            lambda n: n["types"]["system.announcement"].update(required=True),
            "needs: system.announcement: {",
        ),
        (
            lambda n: n["types"]["booking.confirmed"]["channels"].pop("email"),
            "needs: booking.confirmed: {",
        ),
        (
            lambda n: n["types"]["account.exists"]["channels"].update(email=["body"]),
            "needs: account.exists: {",
        ),
        (lambda n: n["others"].remove("voice.transcribe"), "others: voice.transcribe"),
        (lambda n: n.pop("others"), "needs: expected {"),
        (lambda n: n.update(types=None), "needs: expected {"),
    ],
)
def test_needs_apart_from_the_contract_are_named(mutate, expected: str) -> None:
    needs = _needs()
    mutate(needs)
    problems = cct.needs_problems(needs, CONTRACT, PROFILE)
    assert len(problems) == 1 and expected in problems[0], problems
