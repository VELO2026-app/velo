# =============================================================================
# VELO Backend -- the start's check of the currency against the recorded money
# =============================================================================
#
# BE-295 (owner, 06.12.2026): the instance's currency is a param of the
# passport (settings.currency). Money already recorded in another currency
# means the passport changed under live money, and nothing is converted. An
# empty database passes: the first record is written in the passport's
# currency.
#
# BY THE SERVER'S ROLE (BE-456; owner, 30.12.2026):
#   preview, prod -- the start is refused.
#   test -- the start goes on, with one warning in the log,
#     recorded_currency_other: the tables and the codes. A test server moves
#     to another currency without its database being emptied; the old sums
#     are read in the new currency, and an invoice of the old one is still
#     credited (velpay/facts.py). Every process of the server starts by
#     itself, so the log of a rollout has the line once per uvicorn worker.
#
# WHICH TABLES: every table of the models' metadata with a column `currency`
# -- derived, not listed, so a new money table is in the check the moment it
# is mapped (tests/test_be295_instance_currency.py pins today's set). The app
# has every model imported by the time its lifespan runs (main.py imports
# every router, and through them every model).
#
# The code is compared as stored: lowercase ISO 4217, the one form inside
# velo (core/currency.py); a row in another form is another currency here.
# =============================================================================

import structlog
from sqlalchemy import Table, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import Base

logger = structlog.get_logger()


class RecordedCurrencyMismatchError(RuntimeError):
    """The passport's currency is not the currency of the recorded money."""


def money_tables() -> list[Table]:
    """Every mapped table with a column `currency`, by name."""
    return sorted(
        (t for t in Base.metadata.tables.values() if "currency" in t.c),
        key=lambda t: t.name,
    )


async def _recorded_in_another(session: AsyncSession) -> dict[str, list[str]]:
    """The money tables with records in a currency other than the
    passport's -> the codes of those records."""
    foreign: dict[str, list[str]] = {}
    for table in money_tables():
        found = (
            await session.execute(select(table.c.currency).distinct())
        ).scalars()
        other = sorted(code for code in found if code != settings.currency)
        if other:
            foreign[table.name] = other
    return foreign


async def check_recorded_currency(session: AsyncSession) -> None:
    """Refuse the start when any money record is in a currency other than the
    passport's; on a test server, a warning instead. Reads only."""
    foreign = await _recorded_in_another(session)
    if not foreign:
        return
    recorded = "; ".join(
        f"{name}: {', '.join(codes)}" for name, codes in foreign.items()
    )
    if settings.server_role == "test":
        logger.warning(
            "recorded_currency_other",
            currency=settings.currency,
            recorded=recorded,
        )
        return
    raise RecordedCurrencyMismatchError(
        f"CURRENCY={settings.currency!r}, but the recorded money is in "
        f"another currency ({recorded}); refusing to start (BE-295)"
    )
