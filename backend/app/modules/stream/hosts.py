"""A host as the passport writes it, for the connectors' specs (BE-422)."""

import re
from urllib.parse import urlsplit

_HOST = re.compile(
    r"(?=.{1,253}\Z)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    r"(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\Z"
)


class HostError(ValueError):
    """A setting that should name a host does not. The words name the
    setting, never its value."""


def is_host(value: str) -> bool:
    """A lowercase DNS name and nothing else."""
    return bool(_HOST.match(value))


def https_host(value: str, name: str) -> str:
    """The host of `https://<host>`; anything more is refused."""
    try:
        parts = urlsplit(value)
    except ValueError:
        parts = None
    if (
        parts is None
        or parts.scheme != "https"
        or value != f"https://{parts.netloc}"
        or not is_host(parts.netloc)
    ):
        # `from None`: urlsplit's own words may quote the value.
        raise HostError(f"{name} is not https://<host>") from None
    return parts.netloc
