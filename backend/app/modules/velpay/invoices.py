# =============================================================================
# VELO Backend -- the top-up invoice: issued, signed, shown (BE-312)
# =============================================================================
#
# velpay -- contract for products, sections 2 and 3. A person presses
# "Top up": velo issues an invoice (a row of topup_invoices), signs it into a
# token with VELPAY_INVOICE_KEY, and gives the frontend the address of
# velpay's payment page with the token after "#" (3.1). There is no request
# from velo to velpay: the invoice reaches velpay with the person (2.1).
# What became of it comes by the feed (facts.py, BE-311) -- never by
# anything from the browser (7.3).
#
# ONE INVOICE PER PRESS. The client names a press by its Idempotency-Key
# (1..200 characters, as comms takes one, core/comms.py): the same key of
# the same person is the same invoice for ever -- the same row, the same
# token, whatever the invoice's state now and whatever the profile is now;
# the same key with another amount is refused (idempotency_conflict). The
# row is written by INSERT ... ON CONFLICT DO NOTHING on (user_id,
# idempotency_key): two presses at once wait on that key, and the second
# reads the first's row.
#
# THE TOKEN is made from the STORED row, every time: the invoice's key
# (t + the hex of its id -- the contract's alphabet, stable), its amount,
# its currency in upper case (velpay's border; velo keeps lower case,
# core/currency.py), its language, iat and exp in whole seconds. The same
# row signs into the same token byte for byte.
#
# BEFORE AN INVOICE IS ISSUED the stored profile of velpay (velpay_profile,
# written by the feed) is asked: none, or in another currency than the
# instance's -- no payment service (503); no channel now (min or max null,
# contract 4.7) -- no payment method (503); the amount outside [min, max] --
# out of range (422). velo keeps no limit of its own.
# =============================================================================

import base64
import hashlib
import hmac
import json
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.comms import IDEMPOTENCY_HEADER, IDEMPOTENCY_KEY_MAX
from app.core.config import settings
from app.core.exceptions import VeloError
from app.modules.velpay.models import (
    PROFILE_ROW,
    InvoiceStatus,
    TopupInvoice,
    VelpayProfile,
)

# Contract 2.2: the form of the invoice, now `1`.
INVOICE_VERSION = 1
# How long an invoice is good for. A payment after it is still credited
# when the feed brings it (5.3, facts.py).
INVOICE_LIFETIME = timedelta(hours=24)
TOPUP_DIRECTION = "topup"

NO_PAYMENT_SERVICE = "no_payment_service"
NO_PAYMENT_METHOD = "no_payment_method"
AMOUNT_OUT_OF_RANGE = "amount_out_of_range"
IDEMPOTENCY_KEY_INVALID = "idempotency_key_invalid"
IDEMPOTENCY_CONFLICT = "idempotency_conflict"
TOPUP_INVOICE_NOT_FOUND = "topup_invoice_not_found"


def invoice_key(invoice_id: UUID) -> str:
    """The invoice's key in velpay (2.2): 1-64 of A-Z a-z 0-9 _ -, stable."""
    return f"t{invoice_id.hex}"


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _seconds(moment: datetime) -> int:
    return int(moment.timestamp())


def signed_fields(invoice: TopupInvoice) -> dict[str, Any]:
    """The invoice of contract 2.2, as it is signed."""
    return {
        "v": INVOICE_VERSION,
        "key": invoice.key,
        "amount": invoice.amount_cents,
        "currency": invoice.currency.upper(),
        "lang": invoice.lang,
        "iat": _seconds(invoice.issued_at),
        "exp": _seconds(invoice.expires_at),
    }


def sign(invoice: TopupInvoice) -> str:
    """`<payload>.<signature>` (2.3): base64url without "=" of the invoice's
    JSON in UTF-8, and of HMAC-SHA256 of that very payload string by
    VELPAY_INVOICE_KEY."""
    document = json.dumps(
        signed_fields(invoice),
        separators=(",", ":"),
        ensure_ascii=False,
    )
    payload = _b64url(document.encode("utf-8"))
    signature = hmac.new(
        settings.velpay_invoice_key.encode("utf-8"),
        payload.encode("ascii"),
        hashlib.sha256,
    ).digest()
    return f"{payload}.{_b64url(signature)}"


def page_url(invoice: TopupInvoice) -> str:
    """The payment page of the invoice (3.1): the token after "#", so it
    reaches neither a server's log nor a Referer."""
    return f"{settings.velpay_page_url}#{sign(invoice)}"


# -- The profile ---------------------------------------------------------------


@dataclass(frozen=True)
class Limits:
    """The profile's limits of an invoice's amount, both known."""

    min_cents: int
    max_cents: int


async def usable_profile(session: AsyncSession) -> dict[str, Any]:
    """The stored profile of velpay, in the instance's currency -- else no
    payment service: none stored yet (the feed has not read it), or in
    another currency (the profile is velpay's; the instance's money is in
    its own)."""
    row = await session.get(VelpayProfile, PROFILE_ROW)
    data = row.data if row is not None else None
    if not isinstance(data, dict) or data.get("currency") != settings.currency.upper():
        raise VeloError(
            "No payment service is available",
            code=NO_PAYMENT_SERVICE,
            status_code=503,
        )
    return data


def limits(profile: dict[str, Any]) -> Limits | None:
    """The amounts an invoice may have now (4.7), or None: no channel takes
    any -- min or max is null."""
    low, high = profile.get("min"), profile.get("max")
    if low is None or high is None:
        return None
    return Limits(min_cents=low, max_cents=high)


def topup_channels(profile: dict[str, Any]) -> list[dict[str, Any]]:
    """The profile's channels of top-up, in its order; a channel of another
    direction is not this velo's (4.7: the product ignores it)."""
    return [
        channel
        for channel in profile.get("channels", [])
        if channel.get("direction") == TOPUP_DIRECTION
    ]


# -- Issue ---------------------------------------------------------------------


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


async def _of_key(
    session: AsyncSession,
    user_id: UUID,
    idempotency_key: str,
) -> TopupInvoice | None:
    return (
        await session.execute(
            select(TopupInvoice).where(
                TopupInvoice.user_id == user_id,
                TopupInvoice.idempotency_key == idempotency_key,
            )
        )
    ).scalar_one_or_none()


async def _the_key(
    session: AsyncSession,
    user_id: UUID,
    idempotency_key: str,
) -> TopupInvoice:
    return (
        await session.execute(
            select(TopupInvoice).where(
                TopupInvoice.user_id == user_id,
                TopupInvoice.idempotency_key == idempotency_key,
            )
        )
    ).scalar_one()


def _same_press(invoice: TopupInvoice, amount_cents: int) -> TopupInvoice:
    if invoice.amount_cents != amount_cents:
        raise VeloError(
            f"This {IDEMPOTENCY_HEADER} was used for another amount",
            code=IDEMPOTENCY_CONFLICT,
            status_code=409,
        )
    return invoice


async def _insert(
    session: AsyncSession,
    *,
    user_id: UUID,
    language: str,
    amount_cents: int,
    idempotency_key: str,
) -> UUID | None:
    """A new invoice's row; None when the person's key is taken -- by a
    press that committed while this one was on its way."""
    invoice_id = uuid4()
    issued_at = datetime.now(UTC).replace(microsecond=0)
    written = await session.execute(
        pg_insert(TopupInvoice)
        .values(
            id=invoice_id,
            key=invoice_key(invoice_id),
            user_id=user_id,
            idempotency_key=idempotency_key,
            amount_cents=amount_cents,
            currency=settings.currency,
            lang=settings.language_of(language),
            issued_at=issued_at,
            expires_at=issued_at + INVOICE_LIFETIME,
            status=InvoiceStatus.ISSUED.value,
        )
        .on_conflict_do_nothing(
            index_elements=[TopupInvoice.user_id, TopupInvoice.idempotency_key],
        )
        .returning(TopupInvoice.id)
    )
    return written.scalar_one_or_none()


async def issue(
    session: AsyncSession,
    *,
    user_id: UUID,
    language: str,
    amount_cents: int,
    idempotency_key: str,
) -> TopupInvoice:
    """The invoice of this press: the one issued before for the same key,
    or a new one -- in the caller's transaction (P-01)."""
    found = await _of_key(session, user_id, idempotency_key)
    if found is not None:
        return _same_press(found, amount_cents)

    window = limits(await usable_profile(session))
    if window is None:
        raise VeloError(
            "No payment method takes a top-up now",
            code=NO_PAYMENT_METHOD,
            status_code=503,
        )
    if not window.min_cents <= amount_cents <= window.max_cents:
        raise VeloError(
            "The amount is outside the limits of a top-up",
            code=AMOUNT_OUT_OF_RANGE,
            status_code=422,
            extra={"min_cents": window.min_cents, "max_cents": window.max_cents},
        )

    invoice_id = await _insert(
        session,
        user_id=user_id,
        language=language,
        amount_cents=amount_cents,
        idempotency_key=idempotency_key,
    )
    if invoice_id is None:
        # Another press with the same key got there first: the insert
        # waited for its commit (a rollback would have let this one in), so
        # its row is there for the next statement to read.
        return _same_press(
            await _the_key(session, user_id, idempotency_key), amount_cents
        )
    return (
        await session.execute(select(TopupInvoice).where(TopupInvoice.id == invoice_id))
    ).scalar_one()


async def own_invoice(
    session: AsyncSession,
    *,
    user_id: UUID,
    invoice_id: UUID,
) -> TopupInvoice:
    """The person's own invoice; another's is not found, as a missing one."""
    invoice = await session.get(TopupInvoice, invoice_id)
    if invoice is None or invoice.user_id != user_id:
        raise VeloError(
            "Top-up invoice not found",
            code=TOPUP_INVOICE_NOT_FOUND,
            status_code=404,
        )
    return invoice
