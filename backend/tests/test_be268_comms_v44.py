# =============================================================================
# VELO Backend -- Tests: comms v4.4 in velo (BE-268)
# =============================================================================
#
# What the other files do not hold already: the start refuses the sign-in by
# e-mail without the mail channel (comms refuses its own start the same way,
# comms' primer.yaml, LOGIN_EMAIL_ENABLED), and the two new options reach
# the backend as flags.
# The profile, the contract and the texts slot are held by
# test_comms_protocol_3.py, test_comms_texts_contract.py and
# test_primer_env.py.
# =============================================================================
import pytest
from pydantic import ValidationError

from app.core.config import OPTIONS
from tests.settings_instance import build_settings


def test_login_email_without_email_refuses_the_start(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with pytest.raises(ValidationError, match="login_email needs email"):
        build_settings(monkeypatch, option_login_email="true", option_email="false")


@pytest.mark.parametrize(
    "login_email,email",
    [("true", "true"), ("false", "false"), ("false", "true")],
)
def test_every_other_pair_starts(
    monkeypatch: pytest.MonkeyPatch, login_email: str, email: str,
) -> None:
    s = build_settings(
        monkeypatch, option_login_email=login_email, option_email=email,
    )
    assert s.option_login_email is (login_email == "true")
    assert s.option_email is (email == "true")


def test_the_two_options_of_comms_are_velo_options(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The machine refuses an option the product does not declare; each of
    velo's reaches the backend as its flag (the census of primer.yaml's
    options is test_primer_env's)."""
    assert {"email", "email_open"} <= set(OPTIONS)
    s = build_settings(monkeypatch, option_email="false", option_email_open="true",
                       option_login_email="false")
    assert s.option_email is False and s.option_email_open is True
    assert "email_open" in s.enabled_options and "email" not in s.enabled_options
