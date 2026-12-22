# =============================================================================
# VELO Backend -- the client's Idempotency-Key of a write velo keeps itself
# =============================================================================
#
# ONE RULE for every write whose row carries the client's key: a top-up
# (velpay/invoices.py), a package (packages/), and since BE-243 a withdrawal
# (withdrawals/), an external activity and a diary entry (diary/):
#   - the key is 1..200 characters, not blank -- else 422
#     idempotency_key_invalid;
#   - the same person, the same key, the same body -- the row of the first
#     request, nothing written again (200, not 201);
#   - the same key with another body -- 409 idempotency_conflict: a key
#     guards against a repeat, it does not lose a new intent silently;
#   - a refused request writes no row, so it keeps no key;
#   - UNIQUE (user_id, key) in the row's table: another person's key is
#     another key.
# Where the key is OPTIONAL (BE-243), no header is no key: each request is
# its own write, as before.
#
# The calls to comms have a rule of their own (core/comms.py message_key):
# there comms keeps the key, not velo.
# =============================================================================

from app.core.comms import IDEMPOTENCY_HEADER, IDEMPOTENCY_KEY_MAX
from app.core.exceptions import VeloError

IDEMPOTENCY_KEY_INVALID = "idempotency_key_invalid"
IDEMPOTENCY_CONFLICT = "idempotency_conflict"


def check_idempotency_key(raw: str | None) -> str:
    """The client's key of one press, 1..200 characters, not blank."""
    if raw is None or not raw.strip() or len(raw) > IDEMPOTENCY_KEY_MAX:
        raise VeloError(
            f"{IDEMPOTENCY_HEADER} must be 1..{IDEMPOTENCY_KEY_MAX} "
            "non-blank characters",
            code=IDEMPOTENCY_KEY_INVALID,
            status_code=422,
        )
    return raw


def optional_idempotency_key(raw: str | None) -> str | None:
    """The key where the header is optional: absent is None; a header that
    is there obeys check_idempotency_key."""
    return None if raw is None else check_idempotency_key(raw)


def key_of_another_body(what: str) -> VeloError:
    """409 idempotency_conflict: the key named another `what` before."""
    return VeloError(
        f"This {IDEMPOTENCY_HEADER} was used for another {what}",
        code=IDEMPOTENCY_CONFLICT,
        status_code=409,
    )
