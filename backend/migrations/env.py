# =============================================================================
# VELO Backend — Alembic Environment Configuration
# =============================================================================
#
# This file tells Alembic HOW to run migrations.
#
# KEY POINTS:
#   1. We use ASYNC migrations (run_async_migrations) because our engine
#      is async. Standard Alembic expects sync — we bridge the gap here.
#   2. Database URL comes from app.core.config (reads .env), NOT from
#      alembic.ini — single source of truth for connection settings.
#   3. target_metadata = Base.metadata tells Alembic what the schema
#      SHOULD look like. It compares this against the actual DB to
#      generate --autogenerate migrations.
#
# IMPORTANT:
#   Every new models.py file must be imported here (or transitively
#   through app.core.database) so Alembic can see the tables.
# =============================================================================

import asyncio

from alembic import context
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import settings
from app.core.logging import configure_stdlib_logging
from app.core.database import Base

# Import all models so Alembic can detect them via Base.metadata.
# Add new model imports here as modules are created.
#
# Classes are listed by name rather than imported bare, and that is a choice
# with a reason: the names change nothing for Alembic -- importing the module
# executes it and every table registers regardless -- but people read this
# block as the registry of what tables exist. A named list supports that
# reading; a bare import silently does not. Which means a list that is kept
# has to be kept COMPLETE, or it misleads worse than no list at all.
from app.modules.reports.models import Report  # noqa: F401
from app.modules.users.models import User  # noqa: F401
from app.modules.masters.models import MasterProfile  # noqa: F401
from app.modules.masters.invite_models import MasterInvite  # noqa: F401  # BE-298
from app.modules.masters.bio_translation_models import MasterBioTranslation  # noqa: F401  # BE-394
from app.modules.masters.documents_models import MasterDocument  # noqa: F401  # BE-137
from app.modules.practices.models import Practice  # noqa: F401
from app.modules.bookings.models import Booking  # noqa: F401
from app.modules.waitlist.models import Waitlist  # noqa: F401  # Phase 5.3
from app.modules.payments.models import (  # noqa: F401  # Phase 6.1-6.4
    CompanyLedger,
    MasterLedger,
    Purchase,
    UserLedger,
)
from app.modules.withdrawals.models import Withdrawal  # noqa: F401  # Phase 6.6
from app.modules.promos.models import Promo  # noqa: F401  # Phase 6.7
from app.modules.practices.taxonomy_models import TaxonomyDirection, TaxonomyStyle  # noqa: F401  # R5
from app.modules.topics.models import Topic  # noqa: F401  # BE-314
from app.core.events.models import (  # noqa: F401  # Phase 6 / T0, BE-134, BE-325
    CommsFeedCursor,
    CommsResync,
    OutboxEvent,
)
from app.modules.chats.models import ChatThread  # noqa: F401  # Phase 6 / T2
from app.modules.schools.models import (  # noqa: F401  # Curator GROUPS P1
    School,
    SchoolBlock,
    SchoolEvent,
    SchoolInvite,
    SchoolMember,
    SchoolMemberNote,
    SchoolTransfer,
)
from app.modules.zoom.models import (  # noqa: F401  # E21 + GT-21
    ZoomAttendanceSegment,
    ZoomGuestName,
    ZoomMeeting,
    ZoomRegistrant,
)
from app.modules.meet.models import (  # noqa: F401  # BE-308
    MeetEvent,
    MeetFeedCursor,
    MeetMeeting,
    MeetingTransfer,  # BE-372
)
from app.modules.diary.models import (  # noqa: F401  # Phase 8.1-8.4 + redesign
    Checkin,
    DiaryEntry,
    DiaryEvent,
    Feedback,
    Reflection,
)
from app.modules.support.models import (  # noqa: F401  # B34 / T-38, BE-166
    SupportThread,
    SupportTranslationJob,
)
from app.modules.masters.groups_models import (  # noqa: F401  # P1
    GroupInvite,
    MasterGroup,
    MasterGroupMembership,
    MasterStudent,
)
from app.modules.mcp.models import McpToken  # noqa: F401  # BE-138
from app.modules.auth.models import MiniAppSignatureSeen  # noqa: F401  # BE-201
from app.modules.bookings.outcome_models import SessionOutcomeRow  # noqa: F401  # BE-245
from app.modules.finance.models import (  # noqa: F401  # BE-246, BE-248, BE-323
    EventTerms,
    FinancePrice,
    InvoiceMark,
)
from app.modules.velpay.models import (  # noqa: F401  # BE-311
    TopupInvoice,
    VelpayFact,
    VelpayHeldFact,
    VelpayProfile,
)
from app.modules.practices.service_kind_models import PracticeServiceKind  # noqa: F401  # BE-318
from app.core.instance_settings import InstanceSettings  # noqa: F401  # BE-360
from app.core.llm_quota import LlmDailyQuota  # noqa: F401  # BE-409
from app.modules.legal.models import LegalConsent  # noqa: F401  # BE-225
from app.modules.practices.late_changes import LatePracticeChange  # noqa: F401  # BE-319
from app.modules.packages.models import SessionPackage  # noqa: F401  # BE-307
from app.modules.practices.one_on_one_models import (  # noqa: F401  # BE-368
    OneOnOneLink,
    OneOnOneRequest,
)

# ---------------------------------------------------------------------------
# Alembic Config object — provides access to alembic.ini values.
# ---------------------------------------------------------------------------
config = context.config

# Log lines of protocol 9.4 (BE-190): `migrate` is a step of the stack, and
# its output is read by the machine like every other line of it.
configure_stdlib_logging()

# ---------------------------------------------------------------------------
# Target metadata — Alembic compares this against DB to find changes.
# ---------------------------------------------------------------------------
target_metadata = Base.metadata


def run_migrations_offline() -> None:
    """Run migrations in 'offline' mode.

    Generates SQL scripts without connecting to the database.
    Useful for: reviewing SQL before applying, CI/CD pipelines,
    environments where DB access isn't available.

    Usage: alembic upgrade head --sql
    """
    context.configure(
        url=settings.database_url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection) -> None:  # type: ignore[no-untyped-def]
    """Execute migrations using the provided connection."""
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
    )
    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    """Run migrations in 'online' mode with async engine.

    Standard Alembic is synchronous. Since we use asyncpg (async driver),
    we create an async engine, get a sync connection from it via
    run_sync(), and pass that to Alembic's migration runner.

    TD-013: dispose() is called in finally to ensure the engine is always
    cleaned up, even if connect() raises (e.g. DB unreachable at startup).
    """
    connectable = create_async_engine(
        settings.database_url,
        pool_pre_ping=True,
    )

    try:
        async with connectable.connect() as connection:
            await connection.run_sync(do_run_migrations)
    finally:
        await connectable.dispose()


def run_migrations_online() -> None:
    """Entry point for online migrations — bridges async to sync."""
    asyncio.run(run_async_migrations())


# ---------------------------------------------------------------------------
# Decide which mode to run in.
# ---------------------------------------------------------------------------
if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
