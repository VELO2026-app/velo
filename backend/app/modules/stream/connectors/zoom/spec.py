"""What a connection of Zoom needs, and where it calls (BE-422).

Read by the check of the secret, in a container with no settings and no
network: nothing of the application is imported here.
"""

from collections.abc import Mapping

SETTINGS = (
    "account_id",
    "client_id",
    "client_secret",
    "sdk_client_id",
    "sdk_client_secret",
)


def hosts(settings: Mapping[str, str]) -> tuple[str, ...]:
    """The hosts velo's backend calls: Zoom's own, whatever the settings."""
    return ("zoom.us", "api.zoom.us")
