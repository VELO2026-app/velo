# =============================================================================
# VELO Backend -- the finance lock of one company (BE-248)
# =============================================================================
#
# Two writers decide on the same thing -- what a company's issued days cost:
# the mark of an invoice (finance/invoices.py set_invoice_issued) reads the
# invoice and stores its sum, and a company's price (finance/prices.py
# set_price, company_price) reads the marks and refuses a change of an
# issued day. Each reads what the other writes, so unserialised they both
# pass: the mark stores a sum, the price changes under it.
#
# Both take lock_company_finance FIRST, before any read: a transaction-level
# advisory lock on the pair (FINANCE_COMPANY_LOCK_CLASS, hashtext(company)).
# Not the school's row: a deleted school has none, and its last invoice is
# still marked (owner ruling I-11); and the school row is the LAST position
# of the schools' lock order (schools/service.py, LOCK ORDER) -- taking it
# first would set a new order beside it. The advisory lock shares no row
# with anybody and is released at commit. Two companies whose ids hash the
# same only wait for each other -- an extra wait, never a wrong answer.
#
# THE KEY SPACE. This is the two-int4 form, (class, object); the other
# advisory locks of this database take the one-bigint form, and Postgres
# keeps the two spaces apart. It is named beside them all the same, where
# they are listed: core/events/relay.py _RELAY_ADVISORY_LOCK_KEY,
# core/comms_listener.py _LISTENER_ADVISORY_LOCK_KEY, users/service.py
# ADMIN_ROSTER_LOCK_KEY, velpay/reader.py _READER_ADVISORY_LOCK_KEY
# (BE-311), stream/places.py _PLACES_LOCK_KEY (BE-422). In this space: the
# readers of a connector's feed, stream/connectors/meet/feed.py
# _FEED_LOCK_CLASS (4_701_401). A new lock picks another class and says so in
# all seven places.
# =============================================================================

from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

# The class of the finance lock of a company (BE-248), an int4.
FINANCE_COMPANY_LOCK_CLASS = 4_701_248


async def lock_company_finance(session: AsyncSession, company_id: UUID) -> None:
    """Take the finance lock of `company_id` until the transaction ends."""
    await session.execute(
        select(
            func.pg_advisory_xact_lock(
                FINANCE_COMPANY_LOCK_CLASS, func.hashtext(str(company_id)),
            )
        )
    )
