# =============================================================================
# VELO Backend -- the client of velpay's feed and profile (BE-311)
# =============================================================================
#
# velpay -- contract for products, section 4: velo reads its own copy of
# velpay inside the server's network, at VELPAY_URL, with
# `Authorization: Bearer <VELPAY_API_KEY>` on every request.
#
#   GET  /v1/facts?limit=&wait=  -> {"facts": [...], "more": bool}   (4.2)
#   POST /v1/facts/ack {"up_to"} -> {"acked_up_to": int}            (4.3)
#   GET  /v1/profile             -> the profile                      (4.7)
#
# What comes back is sorted into three outcomes for the reader (reader.py):
# a body to act on; FeedUnavailableError -- velpay not ready (503) or the network
# (a broken connection, a timeout): try again soon; FeedRefusedError -- a refusal
# that a retry soon will not mend (401: not our key; 422: a request not of
# the form, velo's defect; a body not of the contract's form): try again
# late, with an error in the log. The facts themselves are checked one by
# one where they are applied (facts.py) -- a fact not of its form is held,
# the feed goes on.
#
# The key is never logged.
# =============================================================================

from dataclasses import dataclass
from typing import Any

import httpx
import structlog

from app.core.config import settings

logger = structlog.get_logger()

FACTS_PATH = "/v1/facts"
ACK_PATH = "/v1/facts/ack"
PROFILE_PATH = "/v1/profile"

# Contract 4.2: 1..100 facts a read, held up to 30 s when there are none.
LIMIT = 100
WAIT_SECONDS = 30
# A read waits up to WAIT_SECONDS for velpay to answer; the timeout is above.
_READ_TIMEOUT_SECONDS = WAIT_SECONDS + 10
_CONNECT_TIMEOUT_SECONDS = 10


class FeedUnavailableError(Exception):
    """velpay is not ready or not reachable: try again soon."""


class FeedRefusedError(Exception):
    """A refusal or an answer not of the contract's form: try again late."""


@dataclass(frozen=True)
class Batch:
    """One read of the feed: the facts as they came, and whether more wait."""

    facts: list[Any]
    more: bool


def make_client(transport: httpx.AsyncBaseTransport | None = None) -> httpx.AsyncClient:
    """The client of one active reader. `transport` -- a test's fake feed."""
    return httpx.AsyncClient(
        base_url=settings.velpay_url,
        headers={"Authorization": f"Bearer {settings.velpay_api_key}"},
        timeout=httpx.Timeout(
            _CONNECT_TIMEOUT_SECONDS,
            read=_READ_TIMEOUT_SECONDS,
        ),
        transport=transport,
    )


async def _send(
    client: httpx.AsyncClient,
    method: str,
    path: str,
    **kwargs: Any,
) -> httpx.Response:
    try:
        return await client.request(method, path, **kwargs)
    except httpx.HTTPError as exc:
        # The class only: an exception's text may carry the request.
        logger.warning("velpay_unreachable", path=path, error=type(exc).__name__)
        raise FeedUnavailableError(path) from None


def _refused_or_unavailable(response: httpx.Response, path: str) -> None:
    """Raise for every answer but 200 (4.6). 409 is the caller's."""
    status = response.status_code
    if status == 503:
        logger.warning("velpay_not_ready", path=path)
        raise FeedUnavailableError(path)
    if status == 401:
        logger.error("velpay_key_refused", path=path)
        raise FeedRefusedError(path)
    if status == 422:
        logger.error("velpay_request_refused", path=path)
        raise FeedRefusedError(path)
    if status != 200:
        logger.error("velpay_status_unexpected", path=path, status=status)
        raise FeedRefusedError(path)


def _json(response: httpx.Response, path: str) -> Any:
    try:
        return response.json()
    except ValueError:
        logger.error("velpay_body_not_json", path=path)
        raise FeedRefusedError(path) from None


async def read_facts(client: httpx.AsyncClient) -> Batch:
    """The unacknowledged facts, in order (4.2)."""
    response = await _send(
        client,
        "GET",
        FACTS_PATH,
        params={"limit": LIMIT, "wait": WAIT_SECONDS},
    )
    _refused_or_unavailable(response, FACTS_PATH)
    body = _json(response, FACTS_PATH)
    facts = body.get("facts") if isinstance(body, dict) else None
    more = body.get("more") if isinstance(body, dict) else None
    if not isinstance(facts, list) or not isinstance(more, bool):
        logger.error("velpay_body_not_of_form", path=FACTS_PATH)
        raise FeedRefusedError(FACTS_PATH)
    return Batch(facts=facts, more=more)


async def acknowledge(client: httpx.AsyncClient, up_to: int) -> None:
    """Every fact up to `up_to` is recorded here (4.3). A 409 -- an ack ahead
    of what velpay gave -- is velo's defect: logged, not repeated; the facts
    come again and are known by their id."""
    response = await _send(client, "POST", ACK_PATH, json={"up_to": up_to})
    if response.status_code == 409:
        logger.error("velpay_ack_ahead", up_to=up_to)
        return
    _refused_or_unavailable(response, ACK_PATH)
    body = _json(response, ACK_PATH)
    acked = body.get("acked_up_to") if isinstance(body, dict) else None
    if type(acked) is not int:
        logger.error("velpay_body_not_of_form", path=ACK_PATH)
        return
    if acked < up_to:
        logger.error("velpay_ack_behind", up_to=up_to, acked_up_to=acked)


async def read_profile(client: httpx.AsyncClient) -> Any:
    """The profile's current state (4.7), as it came: facts.py checks it."""
    response = await _send(client, "GET", PROFILE_PATH)
    _refused_or_unavailable(response, PROFILE_PATH)
    return _json(response, PROFILE_PATH)
