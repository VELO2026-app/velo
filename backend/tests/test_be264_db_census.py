# =============================================================================
# VELO Backend -- Tests: the census of the database (BE-264)
# =============================================================================
#
# scripts/db_census.sql and its verb (scripts/db_census.py): numbers only,
# one text column `<name>|<number>`, read only. The two-schema run (be108
# and the head, the same lines on the same data across the 13 migrations) is
# BE-264's report: the suite cannot migrate its database down. Held here:
# the form of every line, the closed set of names, the one column, that the
# run cannot write, and that a table missing under both its names fails
# loudly instead of printing nothing.
# =============================================================================
import re

import pytest
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from scripts import db_census

COUNTED = [
    "users",
    "master_profiles",
    "master_student",
    "master_group",
    "master_group_membership",
    "group_invite",
    "practices",
    "practice_audience_group",
    "practice_directions",
    "practice_styles",
    "bookings",
    "waitlist",
    "purchases",
    "promos",
    "withdrawals",
    "user_ledger",
    "master_ledger",
    "company_ledger",
    "diary_entries",
    "diary_events",
    "checkins",
    "feedbacks",
    "reflections",
    "reports",
    "external_activities",
    "chat_threads",
    "support_threads",
    "practice_meetings",
    "meeting_participants",
    "meeting_presence",
    "meeting_guest_names",
    "audit_logs",
    "school",
    "school_member",
    "school_block",
    "school_invite",
    "school_transfer",
    "school_master_offer",
    "school_event",
]
SUMS = [
    "user_ledger.amount_cents",
    "master_ledger.amount_cents",
    "company_ledger.amount_cents",
    "withdrawals.amount_cents",
    "withdrawals.fee_cents",
]
NAMES = [f"rows.{t}" for t in COUNTED] + [f"sum.{s}" for s in SUMS]

# Tables the old prod (alembic be108a1b2c3d) does not have: never counted.
NEW_ONLY = {
    "mcp_tokens",
    "mcp_oauth_clients",
    "support_tickets",
    "support_translation_jobs",
    "comms_feed_cursors",
    "support_spam_tombstones",
    "support_thread_purges",
    "mini_app_signature_seen",
    "school_member_note",
}

# Tables the head does not have: never counted either. `payments` was
# dropped by be296a1b2c3d (BE-296); the old prod still has it.
OLD_ONLY = {"payments"}

LINE = re.compile(r"^(rows\.[a-z_]+|sum\.[a-z_]+\.[a-z_]+)\|-?[0-9]+$")


async def test_every_line_is_a_name_and_a_number(db_session: AsyncSession) -> None:
    lines = await db_census.census(db_session)
    await db_session.rollback()
    assert lines, "the census printed nothing"
    for line in lines:
        assert LINE.match(line), line
    # The closed set, in the file's order: nothing else is printed.
    assert [line.split("|")[0] for line in lines] == NAMES


async def test_the_statement_returns_one_column(db_session: AsyncSession) -> None:
    connection = await db_session.connection()
    result = await connection.exec_driver_sql(db_census.SQL.read_text(encoding="utf-8"))
    assert list(result.keys()) == ["line"]
    await db_session.rollback()


def test_no_table_only_one_schema_has_is_counted() -> None:
    counted = {name.split(".")[1] for name in NAMES}
    assert not counted & NEW_ONLY
    assert not counted & OLD_ONLY
    assert "outbox_events" not in counted and "alembic_version" not in counted


def test_the_file_is_one_select() -> None:
    text = db_census.SQL.read_text(encoding="utf-8")
    code = "\n".join(
        line for line in text.splitlines() if not line.lstrip().startswith("--")
    )
    assert code.strip().startswith("SELECT")
    assert code.count(";") == 1 and code.rstrip().endswith(";")
    for word in (
        "INSERT",
        "UPDATE",
        "DELETE",
        "ALTER",
        "CREATE",
        "DROP",
        "TRUNCATE",
        "GRANT",
    ):
        assert not re.search(rf"\b{word}\b", code, re.I), word


async def test_the_run_cannot_write(db_session: AsyncSession) -> None:
    await db_census.census(db_session)
    connection = await db_session.connection()
    with pytest.raises(DBAPIError, match="read-only transaction"):
        await connection.exec_driver_sql("CREATE TEMP TABLE census_write (x int)")
    await db_session.rollback()


async def test_a_table_missing_under_both_names_fails_by_name(
    db_session: AsyncSession,
) -> None:
    """The renamed tables are counted under whichever name the schema has;
    neither -> the query fails naming the table, never a quiet zero."""
    text = db_census.SQL.read_text(encoding="utf-8")
    broken = text.replace("'public.school_invite'", "'public.nope_new'").replace(
        "'public.curator_group_invite'", "'public.nope_old'"
    )
    assert broken != text
    connection = await db_session.connection()
    with pytest.raises(DBAPIError, match="census_missing_school_invite"):
        await connection.exec_driver_sql(broken)
    await db_session.rollback()
