#!/usr/bin/env python3
# =============================================================================
# VELO -- db-census CLI (BE-264)
# =============================================================================
#
# Runs scripts/db_census.sql -- the census of the database, numbers only --
# and prints its lines, `<name>|<number>`, one per line. The verb of the
# deploy machine (primer.yaml: `pridem verb velo db-census`); the old prod
# runs the very same file through psql (the command: BE-264's report). Both
# print the one text column the SELECT returns, so the lines agree by
# construction.
#
#   python scripts/db_census.py
#
# READ ONLY: the statement runs in a transaction set READ ONLY before it;
# a write would be refused by Postgres itself, whatever the file says.
#
# Exit codes: 0 -- printed; 1 -- anything else (the traceback is the
# message: a missing table names itself, see the file's header).
#
# SESSION: own session factory, dispose_engine() in a finally -- the
# skeleton of signature_stats.py.
# =============================================================================
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.database import dispose_engine, get_session_factory

SQL = Path(__file__).with_name("db_census.sql")


async def census(session) -> list[str]:
    """The census' lines, in the file's order."""
    connection = await session.connection()
    await connection.exec_driver_sql("SET TRANSACTION READ ONLY")
    result = await connection.exec_driver_sql(SQL.read_text(encoding="utf-8"))
    return [row[0] for row in result.all()]


async def main() -> int:
    try:
        async with get_session_factory()() as session:
            lines = await census(session)
            await session.rollback()
    finally:
        await dispose_engine()
    for line in lines:
        print(line)
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
