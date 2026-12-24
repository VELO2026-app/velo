"""What a connection of meet needs, and where it calls (BE-422).

Read by the check of the secret, in a container with no settings and no
network: nothing of the application is imported here.
"""

from collections.abc import Mapping

from app.modules.stream.hosts import HostError, https_host, is_host

# api_url -- the base of meet's API, https://<host>, no path: the version is
# velo's. calls_domain -- the host its calls live on. api_key -- the key.
SETTINGS = ("api_url", "calls_domain", "api_key")


def hosts(settings: Mapping[str, str]) -> tuple[str, ...]:
    """The hosts velo's backend calls with these settings."""
    host = https_host(settings["api_url"], "api_url")
    if not is_host(settings["calls_domain"]):
        raise HostError("calls_domain is not a bare lowercase host")
    return (host,)
