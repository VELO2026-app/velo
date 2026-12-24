"""The signature a person enters Zoom's Meeting SDK with (Standalone F4).

A JWT, HS256 over the General App's Client Secret, by the standard library.
Zoom requires exp at least 1800 s past iat and takes up to 48 h: this is the
least, so a leaked signature is worth half an hour. iat is set a little back,
for a client whose clock runs behind ours.
"""

import base64
import enum
import hashlib
import hmac
import json

LIFETIME_SECONDS = 1800
IAT_SKEW_SECONDS = 30

_HEADER = {"alg": "HS256", "typ": "JWT"}


class SdkRole(enum.IntEnum):
    """The SDK's `role` claim: 0 joins, 1 starts as host."""

    ATTENDEE = 0
    HOST = 1


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def hs256_sign(signing_input: bytes, key: bytes) -> str:
    """The JWS HS256 signature, base64url. Apart, to be held against RFC 7515
    Appendix A.1 byte for byte."""
    return _b64url(hmac.new(key, signing_input, hashlib.sha256).digest())


def signature(
    *, client_id: str, client_secret: str, meeting_number: str, role: SdkRole, now: int
) -> str:
    """The JWT for one entry into one meeting. sdkKey is appKey's older name,
    taken beside it."""
    exp = now + LIFETIME_SECONDS
    payload = {
        "appKey": client_id,
        "sdkKey": client_id,
        "mn": meeting_number,
        "role": int(role),
        "iat": now - IAT_SKEW_SECONDS,
        "exp": exp,
        "tokenExp": exp,
    }
    signed = ".".join(
        _b64url(json.dumps(part, separators=(",", ":")).encode())
        for part in (_HEADER, payload)
    )
    return f"{signed}.{hs256_sign(signed.encode('ascii'), client_secret.encode())}"
