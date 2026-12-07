# =============================================================================
# VELO -- the frame of a letter and the html of a sheet, against the texts
# contract (BE-290, comms v4.5)
# =============================================================================
#
# What comms cannot know is velo's: the variables a sheet's `html` and the
# frame's strings (`email_frame:`) read. The frame file, its placeholders,
# the HTML rules, every string in every language and `html` only with the
# frame are comms' own `validate --languages` (CI, .github/workflows/
# comms-texts.yml) -- the two mutations of the handoff that are comms' (a
# string missing in one language, html without the frame) are checked there
# and in BE-290's report, not here. No database: pure files.
# =============================================================================
import tempfile
from pathlib import Path

import yaml

from scripts import check_comms_texts as cct
from tests.test_comms_texts_contract import CONTRACT, PROFILE, _full_locale

FRAME = (
    "<!doctype html><html><head><title>{subject}</title></head>"
    "<body>{content}<p>{frame_footer}</p></body></html>"
)


def _package(tmp_path: Path, locales: dict) -> Path:
    package = Path(tempfile.mkdtemp(dir=tmp_path)) / "texts"
    (package / "comms").mkdir(parents=True)
    (package / "comms" / "email_frame.html").write_text(FRAME, encoding="utf-8")
    for name, sheets in locales.items():
        (package / "comms" / f"{name}.yaml").write_text(
            yaml.safe_dump(sheets, allow_unicode=True),
            encoding="utf-8",
        )
    return package


def _framed(footer: str = "Open: {app_url}", html: str | None = None) -> dict:
    sheets = _full_locale()
    sheets["email_frame"] = {"footer": footer}
    sheets["booking.confirmed"]["email"]["html"] = (
        html if html is not None else "<p>{practice_title}, {scheduled_at}</p>"
    )
    return sheets


def _problems(tmp_path: Path, **framed: str) -> list[str]:
    package = _package(tmp_path, {"ru": _framed(**framed), "uk": _framed(**framed)})
    checked, problems = cct.package_problems(package, CONTRACT, PROFILE)
    assert checked
    return problems


def test_a_framed_set_reading_what_is_sent_is_clean(tmp_path: Path) -> None:
    """`email_frame` is the frame's strings, not a type; `html` is a field of
    the email sheet, read as the body is."""
    assert _problems(tmp_path) == []


def test_a_frame_string_may_name_a_variable_of_any_letter(tmp_path: Path) -> None:
    """One string for every letter: a variable one letter carries is fine
    (comms drops the string where it is missing), and so are comms' own."""
    footer = "{practice_title} {unsubscribe_url} {subject} {open_link} {button_text}"
    assert _problems(tmp_path, footer=footer) == []


def test_a_frame_string_naming_what_no_letter_carries_is_named(
    tmp_path: Path,
) -> None:
    assert _problems(tmp_path, footer="Open: {unsubscribe_ur}") == [
        "ru/email_frame/footer: reads {unsubscribe_ur}, which no letter carries",
        "uk/email_frame/footer: reads {unsubscribe_ur}, which no letter carries",
    ]


def test_a_frame_string_with_a_filter_comms_does_not_know_is_named(
    tmp_path: Path,
) -> None:
    problems = _problems(tmp_path, footer="{app_url!r}")
    assert any("has a filter or conversion" in p for p in problems), problems


def test_html_reads_what_the_body_may_read(tmp_path: Path) -> None:
    assert _problems(tmp_path, html="<p>{amount}</p>") == [
        "ru/booking.confirmed/email/html: reads {amount}, not sent for this type",
        "uk/booking.confirmed/email/html: reads {amount}, not sent for this type",
    ]
    # A core type's words are its templates': no {title} in its html either.
    assert all("reads {title}" in p for p in _problems(tmp_path, html="<p>{title}</p>"))


def test_the_frame_strings_are_not_a_mapping_is_named(tmp_path: Path) -> None:
    sheets = _full_locale()
    sheets["email_frame"] = "Open"
    _, problems = cct.package_problems(
        _package(tmp_path, {"ru": sheets}),
        CONTRACT,
        PROFILE,
    )
    assert problems == ["ru/email_frame: not a mapping of strings"]
