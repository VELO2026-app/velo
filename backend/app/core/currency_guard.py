# =============================================================================
# VELO Backend -- the start refuses a currency other than the recorded money's
# =============================================================================
#
# BE-295 (owner, 06.12.2026): the instance's currency is a param of the
# passport (settings.currency). Money already recorded in another currency
# means the passport changed under live money -- the start is refused, and
# nothing is converted. An empty database passes: the first record is written
# in the passport's currency.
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

from sqlalchemy import Table, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import Base


class RecordedCurrencyMismatchError(RuntimeError):
    """The passport's currency is not the currency of the recorded money."""


def money_tables() -> list[Table]:
    """Every mapped table with a column `currency`, by name."""
    return sorted(
        (t for t in Base.metadata.tables.values() if "currency" in t.c),
        key=lambda t: t.name,
    )


async def check_recorded_currency(session: AsyncSession) -> None:
    """Refuse when any money record is in a currency other than the
    passport's. Reads only; an empty database passes."""
    foreign: dict[str, list[str]] = {}
    for table in money_tables():
        found = (
            await session.execute(select(table.c.currency).distinct())
        ).scalars()
        other = sorted(code for code in found if code != settings.currency)
        if other:
            foreign[table.name] = other
    if foreign:
        held = "; ".join(
            f"{name}: {', '.join(codes)}" for name, codes in foreign.items()
        )
        raise RecordedCurrencyMismatchError(
            f"CURRENCY={settings.currency!r}, but the recorded money is in "
            f"another currency ({held}); refusing to start (BE-295)"
        )
