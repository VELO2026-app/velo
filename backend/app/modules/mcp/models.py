# =============================================================================
# VELO Backend -- MCP personal access tokens (BE-138, MCP phase 0)
# =============================================================================
#
# A student's AI client (Claude Desktop, Claude Code, Cursor, ...) reaches the
# student's own data through /mcp (phase 1) with a personal token the student
# minted in the app. This table is that token. It is NOT a session: sessions
# are short-lived, carry full rights and live in a disposable Redis; a token
# lives in Postgres until the student revokes it (owner ruling: no expiry) and
# carries a chosen subset of scopes.
#
# WHAT IS STORED. Only the sha256 of the full token string, never the token.
# The token -- velo_pat_<prefix>_<secret> -- exists in plain text in exactly
# one place: the response body of the create call. `prefix` is a random,
# non-secret lookup key (unique), shown in the list so the student can tell
# tokens apart; knowing it gives nothing without the 256-bit secret.
#
# SCOPES are a Postgres text array, checked by the schema: never empty, never
# outside the three known scopes. A token's scopes never change after it is
# minted, so there is no in-place mutation to track.
#
# LIFECYCLE. revoked_at set -> the token is dead for good (verification
# refuses it on the very next call; nothing un-revokes). last_used_at is
# refreshed by verification at most once per interval
# (settings.mcp_token_last_used_interval_seconds), so a forgotten token is
# visible in the list. No updated_at: the two lifecycle columns are the only
# writes after the insert, and each has its own name.
#
# AN AI CLIENT'S CONNECTION (BE-325) is not here: it is comms' (comms-auth,
# comms 4.6) -- the person grants it on comms' page, comms keeps it and
# signs its access tokens, /mcp checks them (comms_access.py). The "AI
# connections" list shows both, the personal tokens from this table and
# the connections from comms (connections.py). Up to BE-325 velo was its own
# authorization server and a connection was a row of this table
# (be141a1b2c3d); be325a1b2c3d deleted those rows and their columns.
#
# LIVE NAMES ARE UNIQUE per student, ignoring case (owner ruling BE-139
# item 10). create_mcp_token checks it under the users-row lock and answers
# 409; uq_mcp_tokens_live_name is the database's own guard.
#
# The writers, the limit on live tokens and the row order they follow are in
# app/modules/mcp/service.py.
# =============================================================================

import enum
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    String,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.mixins import UUIDMixin


class McpScope(enum.StrEnum):
    """What a token may do through /mcp.

    What each one allows, phrased for people, is SCOPE_ACTIONS below -- the
    one description (BE-148); the tools are the truth it is checked against.

    A StrEnum rather than a Literal so the OpenAPI schema carries a named
    type for the frontend. The table's ck_mcp_tokens_scopes_known spells the
    same three values; a fourth scope changes both.
    """

    READ = "read"
    DIARY_WRITE = "diary:write"
    BOOKINGS_WRITE = "bookings:write"


@dataclass(frozen=True)
class ScopeAction:
    """One thing a scope lets the AI client do, as a person reads it, and the
    MCP tools that do it."""

    phrase: str
    tools: tuple[str, ...]


# THE description of every scope (BE-148), the one place it is written: the
# consent page, the "AI connections" screen (its checkboxes and each row's
# summary, through the list endpoint's scope_labels) all read it. A scope
# names exactly what its tools do -- nothing a tool does not (the consent
# page once promised a check-in that no tool performs). test_mcp_scopes.py
# holds it to that: the tools here are exactly the registered ones, each
# refused without its scope.
SCOPE_ACTIONS: dict[McpScope, tuple[ScopeAction, ...]] = {
    McpScope.READ: (
        ScopeAction("видеть ваш календарь", ("get_my_calendar",)),
        ScopeAction("практики", ("search_practices", "get_practice")),
        ScopeAction("Дневник", ("read_my_diary",)),
    ),
    McpScope.DIARY_WRITE: (
        ScopeAction("сохранять записи в ваш Дневник", ("save_to_diary",)),
    ),
    McpScope.BOOKINGS_WRITE: (
        ScopeAction("записывать вас на практики", ("book_practice",)),
        ScopeAction("отменять ваши записи", ("cancel_my_booking",)),
    ),
}


def scope_label(scope: McpScope) -> str:
    """The scope's description: its action phrases, "a", "a и b" or
    "a, b и c", the first letter capitalised."""
    phrases = [a.phrase for a in SCOPE_ACTIONS[scope]]
    text = (
        phrases[0]
        if len(phrases) == 1
        else ", ".join(phrases[:-1]) + " и " + phrases[-1]
    )
    return text[:1].upper() + text[1:]


# Literal SQL list for the CHECK, derived from the enum so the two cannot
# drift inside the model. The migration spells it out on purpose (a migration
# is a frozen snapshot and must not import moving code).
_SCOPES_SQL = ", ".join(f"'{s.value}'" for s in McpScope)


class McpTokenKind(enum.StrEnum):
    """What a row of the "AI connections" list is: a personal token the
    student minted in the app (this table), or an AI client's connection
    (BE-325: comms', connections.py). A StrEnum so the OpenAPI schema
    carries a named type for the frontend."""

    PERSONAL = "personal"
    OAUTH = "oauth"


class McpToken(UUIDMixin, Base):
    """A student's personal access token for /mcp. See the module header."""

    __tablename__ = "mcp_tokens"

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
    )
    name: Mapped[str] = mapped_column(String(100))
    prefix: Mapped[str] = mapped_column(String(16), unique=True)
    token_hash: Mapped[str] = mapped_column(String(64))
    scopes: Mapped[list[str]] = mapped_column(ARRAY(String(20)))

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )
    last_used_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
    )
    revoked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
    )

    __table_args__ = (
        CheckConstraint(
            "btrim(name) <> ''",
            name="ck_mcp_tokens_name_not_blank",
        ),
        CheckConstraint(
            "cardinality(scopes) >= 1",
            name="ck_mcp_tokens_scopes_not_empty",
        ),
        CheckConstraint(
            f"scopes <@ ARRAY[{_SCOPES_SQL}]::varchar[]",
            name="ck_mcp_tokens_scopes_known",
        ),
        Index(
            "uq_mcp_tokens_live_name",
            "user_id",
            text("lower(name)"),
            unique=True,
            postgresql_where=text("revoked_at IS NULL"),
        ),
    )

    def __repr__(self) -> str:
        # The hash is deliberately absent: a repr ends up in logs and
        # tracebacks, and nothing derived from the token belongs there.
        return (
            f"<McpToken id={self.id} user={self.user_id} "
            f"revoked={self.revoked_at is not None}>"
        )
