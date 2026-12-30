#!/usr/bin/env python3
# =============================================================================
# VELO -- master-names-missing CLI (BE-450)
# =============================================================================
#
# The masters whose profile has no name of its own (data.profile.display_name,
# read strictly since BE-127), one line each, `<kind>|<user_id>|<status>`:
#
#   no-name           the name is not there: no `profile`, no key, or null.
#                     Every list such a master's practice is in answers 500;
#   empty-name        blanks alone: a master without a name on the screens;
#   placeholder-name  the word make_master wrote before BE-127 for a person
#                     without a name. It breaks nothing and is shown to
#                     everybody as his name: an admin writes the real one.
#
# Then `total|<kind>|<number>` of each kind and, when nobody is without a
# name, `zero: every master profile has a name`. A profile without a status
# has `-` for it. No name and nothing else of a person is printed. The verb of
# the deploy machine: primer.yaml, `pridem verb velo master-names-missing`.
#
#   python scripts/master_names_missing.py
#
# What a database had BEFORE migration be450a1b2c3d filled it is in the log of
# the rollout: the migration comes with this script and runs first.
#
# READ ONLY: the statement runs in a transaction set READ ONLY before it.
#
# Exit codes: 0 -- printed, whatever was found; 1 -- anything else.
#
# SESSION: the skeleton of db_census.py.
# =============================================================================
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.database import dispose_engine, get_session_factory

KINDS = ("no-name", "empty-name", "placeholder-name")
ZERO = "zero: every master profile has a name"

# What make_master wrote for a name until BE-127: a value of old rows.
PLACEHOLDER = "Отредактировать"

_PROFILES = """
SELECT user_id::text,
       data #>> '{profile,display_name}',
       coalesce(data #>> '{account,status}', '-')
FROM master_profiles
ORDER BY user_id
"""


def kind_of(name: str | None) -> str | None:
    """Which kind a profile's name is; None for a name of his own."""
    if name is None:
        return "no-name"
    if not name.strip():
        return "empty-name"
    return "placeholder-name" if name.strip() == PLACEHOLDER else None


async def report(session) -> list[str]:
    """The lines, kind by kind, by user_id within one."""
    connection = await session.connection()
    await connection.exec_driver_sql("SET TRANSACTION READ ONLY")
    found: dict[str, list[str]] = {kind: [] for kind in KINDS}
    for user_id, name, status in await connection.exec_driver_sql(_PROFILES):
        kind = kind_of(name)
        if kind is not None:
            found[kind].append(f"{kind}|{user_id}|{status}")
    lines = [line for kind in KINDS for line in found[kind]]
    lines += [f"total|{kind}|{len(found[kind])}" for kind in KINDS]
    if not found["no-name"] and not found["empty-name"]:
        lines.append(ZERO)
    return lines


async def main() -> int:
    try:
        async with get_session_factory()() as session:
            lines = await report(session)
            await session.rollback()
    finally:
        await dispose_engine()
    for line in lines:
        print(line)
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
