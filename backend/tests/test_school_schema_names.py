# =============================================================================
# VELO -- Tests: the database names the school "school" (BE-90 step 2)
# =============================================================================
# Owner ruling 2026-11-01: the entity is "school" everywhere. BE-90
# renamed every database object that carried the old name
# curator_group -- tables, columns, indexes, keys, constraints (Postgres'
# automatic names included), the journal's sequence, the trigger function's
# body and the CHECK's expression.
#
# READ FROM THE CATALOG, NOT FROM THE MODELS. The models were renamed in the
# same delivery; asking them would check the delivery against itself. The
# suite's database is migrated to head once per session (conftest), so
# pg_catalog here is what `alembic upgrade head` produced.
#
# Every "nothing carries the old name" below is paired with "the new names
# are there": an empty catalog -- a wrong schema, a database that was never
# migrated -- would otherwise pass every absence check.
#
# The last test drives the trigger itself, in a transaction rolled back.
#
# No telegram ids: the users it writes carry none, and they are rolled back.
# =============================================================================

from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

_OLD = "%curator_group%"

_TABLES = {
    "school",
    "school_member",
    "school_member_note",
    "school_block",
    "school_invite",
    "school_transfer",
    "school_master_offer",
    "school_event",
}


async def _strings(session: AsyncSession, sql: str) -> set[str]:
    return set((await session.execute(text(sql), {"old": _OLD})).scalars())


@pytest.mark.asyncio
async def test_the_school_tables_exist_and_none_has_the_old_name(
    db_session: AsyncSession,
):
    """Seven tables of the rename (BE-90) and school_member_note, which was
    born after it (BE-392)."""
    tables = await _strings(
        db_session,
        "SELECT c.relname FROM pg_class c"
        " JOIN pg_namespace n ON n.oid = c.relnamespace"
        " WHERE n.nspname = 'public' AND c.relkind = 'r'"
        " AND c.relname LIKE 'school%'",
    )
    assert tables == _TABLES
    old = await _strings(
        db_session,
        "SELECT c.relname FROM pg_class c"
        " JOIN pg_namespace n ON n.oid = c.relnamespace"
        " WHERE n.nspname = 'public' AND c.relname LIKE :old",
    )
    # Tables, indexes, sequences and views alike: relkind is not filtered.
    assert old == set()


@pytest.mark.asyncio
async def test_no_column_constraint_or_index_carries_the_old_name(
    db_session: AsyncSession,
):
    school_columns = await _strings(
        db_session,
        "SELECT table_name || '.' || column_name"
        " FROM information_schema.columns"
        " WHERE table_schema = 'public' AND column_name = 'school_id'",
    )
    assert school_columns == {f"{t}.school_id" for t in _TABLES - {"school"}} | {
        "practices.school_id",
        # BE-245: the company (a closed school) of a B2B session's outcome.
        "session_outcomes.school_id",
    }
    assert await _strings(
        db_session,
        "SELECT table_name || '.' || column_name"
        " FROM information_schema.columns"
        " WHERE table_schema = 'public' AND column_name LIKE :old",
    ) == set()
    # A school table keeps no group_id: the column moved with the table.
    assert await _strings(
        db_session,
        "SELECT table_name FROM information_schema.columns"
        " WHERE table_schema = 'public' AND column_name = 'group_id'"
        " AND table_name LIKE 'school%'",
    ) == set()

    constraints = await _strings(
        db_session,
        "SELECT conname FROM pg_constraint WHERE conname LIKE 'school%'"
        " OR conname LIKE 'fk_practices_school%'",
    )
    assert "school_pkey" in constraints
    assert "fk_practices_school_id_school" in constraints
    assert await _strings(
        db_session,
        "SELECT conname FROM pg_constraint WHERE conname LIKE :old",
    ) == set()
    # Definitions too: a CHECK or a key whose NAME was renamed could still
    # spell the old column or value in its body.
    assert await _strings(
        db_session,
        "SELECT conname FROM pg_constraint"
        " WHERE pg_get_constraintdef(oid) LIKE :old",
    ) == set()
    assert await _strings(
        db_session,
        "SELECT indexname FROM pg_indexes"
        " WHERE schemaname = 'public' AND indexdef LIKE :old",
    ) == set()


@pytest.mark.asyncio
async def test_the_school_audience_rule_speaks_the_new_names(
    db_session: AsyncSession,
):
    check = (
        await db_session.execute(
            text(
                "SELECT pg_get_constraintdef(oid) FROM pg_constraint"
                " WHERE conname = 'ck_practices_school_audience_has_school'"
            )
        )
    ).scalar_one()
    assert "'schools'" in check and "school_id" in check
    assert "curator_groups" not in check

    body = (
        await db_session.execute(
            text(
                "SELECT prosrc FROM pg_proc"
                " WHERE proname = 'practices_school_lost_goes_public'"
            )
        )
    ).scalar_one()
    assert "NEW.school_id IS NULL" in body and "'schools'" in body
    assert "curator_group" not in body

    trigger = (
        await db_session.execute(
            text(
                "SELECT pg_get_triggerdef(oid) FROM pg_trigger"
                " WHERE tgname = 'trg_practices_school_lost_goes_public'"
            )
        )
    ).scalar_one()
    assert "UPDATE OF school_id ON" in trigger


@pytest.mark.asyncio
async def test_a_school_practice_that_loses_its_school_becomes_public(
    db_session: AsyncSession,
):
    """The rule the trigger keeps, on the names of now: the column school_id
    and the value 'schools' written into the function's body. Until BE-422
    this ran the renaming revision itself over rows of the old shape; that
    revision is part of the base now. Pair: a practice whose school stays
    keeps its audience."""
    curator, school = uuid4(), uuid4()
    lost, kept = uuid4(), uuid4()
    await db_session.execute(
        text("INSERT INTO users (id) VALUES (:c)"), {"c": curator}
    )
    await db_session.execute(
        text("INSERT INTO master_profiles (user_id, data) VALUES (:c, '{}')"),
        {"c": curator},
    )
    await db_session.execute(
        text(
            "INSERT INTO school (id, name, curator_user_id)"
            " VALUES (:g, 'be90 school', :c)"
        ),
        {"g": school, "c": curator},
    )
    for practice in (lost, kept):
        await db_session.execute(
            text(
                "INSERT INTO practices (id, timezone, master_id, practice_type,"
                " title, scheduled_at, duration_minutes, audience_kind,"
                " school_id) VALUES (:p, 'UTC', :c, 'live', :t, now(), 60,"
                " 'schools', :g)"
            ),
            {"p": practice, "c": curator, "t": f"be90-{practice}", "g": school},
        )
    await db_session.execute(
        text("UPDATE practices SET school_id = NULL WHERE id = :p"), {"p": lost}
    )
    audience = dict(
        (
            await db_session.execute(
                text("SELECT id, audience_kind FROM practices WHERE master_id = :c"),
                {"c": curator},
            )
        ).all()
    )
    await db_session.rollback()
    assert audience == {lost: "public", kept: "schools"}
