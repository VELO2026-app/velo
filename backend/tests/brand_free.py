"""BE-234 -- what "no brand" means in a text the backend gives a person or
an AI client: the one check, read by every test that holds it.

Owner ruling 20.12 (variant 1): the public page, the names in a meeting, the
words of the MCP door and GET / carry neither a brand's name nor its sign.
The forms below are every way the backend ever wrote one: the name in any
case (VELO, Velo, velo), the wordmark's title "VELΘ" with its theta (as the
character and as the escape the source used), the wordmark's SVG and the
<h1> that held the title. Service identifiers (velo_pat_, *.velo.invalid,
realm="velo-mcp") are not text a person reads and are outside this check
(BE-234 gate answer, 3.1).

THE INSTANCE'S OWN ADDRESSES are configuration, not the backend's words:
the bot's link on a page is whatever the instance's passport says (in the
tests, settings name a "velo" test bot and *.velo-ci.invalid hosts). They
are cut out of the text before it is checked -- every other occurrence
counts.
"""

import re

from app.core.config import settings

_NAME = re.compile(r"velo", re.IGNORECASE)
_SIGNS = ("Θ", "\\u0398", "<svg", "<h1", "velo-word")


def _instance_addresses() -> list[str]:
    return [
        value
        for value in (
            settings.telegram_bot_url,
            settings.api_origin,
            settings.frontend_origin,
        )
        if value
    ]


def brand_forms_in(text: str) -> list[str]:
    """Every brand form found in `text` once the instance's own addresses
    are cut out, in a stable order; [] for none."""
    for address in _instance_addresses():
        text = text.replace(address, "")
    found = sorted({m.group(0) for m in _NAME.finditer(text)})
    found.extend(sign for sign in _SIGNS if sign in text)
    return found


def assert_brand_free(text: str) -> None:
    """Fail naming the forms when `text` carries any brand form."""
    found = brand_forms_in(text)
    assert not found, f"brand forms in the text: {found}"
