# =============================================================================
# VELO Backend -- Application Entry Point (updated Phase 9.1)
# =============================================================================
#
# ENDPOINTS:
#   GET /        -> API name + version
#   GET /health  -> protocol 9.1, always 200 (core/report.py)
#   GET /ready   -> protocol 9.2, 503 when a check fails
#
# B-03: allow_headers now lists headers explicitly instead of ["*"].
#   Fetch spec forbids allow_headers=["*"] with allow_credentials=True.
# =============================================================================

import asyncio
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager, suppress

import structlog
from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.requests import Request

from app.core.app_links import links_router as invite_links_router
from app.core.background import publish_background_tasks
from app.core.comms import IDEMPOTENCY_HEADER
from app.core.config import settings
from app.core.currency_guard import check_recorded_currency
from app.core.database import dispose_engine, get_session_factory
from app.core.exceptions import VeloError
from app.core.logging import setup_logging
from app.core.middleware import REQUEST_ID_HEADER, RequestContextMiddleware
from app.core.report import Report
from app.core.redis import close_redis, init_redis
from app.modules.admin.router import router as admin_router
from app.modules.auth.account_router import router as account_router
from app.modules.auth.email_router import router as auth_email_router
from app.modules.auth.pending_router import router as auth_pending_router
from app.modules.auth.router import router as auth_router
from app.modules.masters.router import router as masters_router
from app.modules.masters.documents_router import (  # BE-137
    router as masters_documents_router,
)
from app.modules.masters.finance_router import (                  # E2
    router as masters_finance_router,
)
from app.modules.masters.accruals_router import (                 # BE-306
    router as masters_accruals_router,
)
from app.modules.packages.router import (                         # BE-307
    admin_router as packages_admin_router,
    router as packages_router,
)
from app.modules.velpay.held_router import (                      # BE-330
    router as velpay_held_router,
)
from app.modules.masters.students_router import (                 # E5
    router as masters_students_router,
)
from app.modules.masters.groups_router import (                   # P1
    router as masters_groups_router,
)
from app.modules.schools.router import (                   # Curator P1
    member_router as schools_member_router,
    router as schools_router,
)
from app.modules.masters.reviews_router import (                  # #3
    router as masters_reviews_router,
)
from app.modules.masters.stats_router import (                    # E7
    router as masters_stats_router,
)
from app.modules.users.router import router as users_router
from app.modules.reports.router import router as reports_router
from app.modules.practices.router import public_router as practices_public_router
from app.modules.practices.router import guest_router as practices_guest_router
from app.modules.practices.router import router as practices_router
from app.modules.practices.one_on_one_router import router as one_on_one_router
from app.modules.practices.taxonomy_router import router as taxonomy_router  # R5 stage 3a
from app.modules.topics.router import router as topics_router  # BE-314
from app.modules.practices.service_kind_router import (  # BE-318
    router as service_kinds_router,
)
from app.modules.company_limits.router import (  # BE-317
    router as company_sessions_router,
)
from app.modules.bookings.router import (
    practices_attendance_router,  # Phase 5.4
    router as bookings_router,
)
from app.modules.waitlist.router import (  # Phase 5.3
    practices_waitlist_router,
    waitlist_router,
)
from app.modules.payments.router import router as payments_router  # Phase 6.3
from app.modules.payments.purchase_router import (                 # Phase 6.4
    router as purchase_router,
    purchases_user_router,                                         # Frontend Backlog
)
from app.modules.withdrawals.router import (                       # Phase 6.6
    router as withdrawals_router,
)
from app.modules.promos.router import router as promos_router      # Phase 6.7
from app.modules.diary.router import (                             # Phase 8.1-8.4
    practices_checkin_router,
    checkins_router,
    practices_feedback_router,
    feedbacks_router,
    diary_router,
    diary_feed_router,                                             # Diary redesign
    practices_insights_router,
)
from app.modules.ai.router import router as ai_router              # Phase 9.1
from app.modules.ai.transcription_router import (                  # GT-41
    router as transcription_router,
)
from app.modules.chats.router import router as chats_router  # Phase 6 / T2
from app.modules.comms_proxy.router import router as notifications_router  # Phase 6 / T1
from app.modules.support.router import router as support_router  # B34 / T-38
from app.modules.mcp.router import router as mcp_tokens_router  # BE-138
from app.modules.settings.router import router as app_settings_router  # BE-360
from app.modules.legal.router import router as legal_router  # BE-225
from app.modules.mcp.server import MCP_PATH, build_mcp_app, prm_routes  # BE-139

# Model imports for Alembic and relationship resolution.
from app.modules.promos.models import Promo  # noqa: F401  # Phase 6.7
from app.modules.diary.models import (  # noqa: F401  # Phase 8.1-8.4 + redesign
    Checkin,
    Feedback,
    DiaryEntry,
    DiaryEvent,
    Reflection,
)
from app.modules.zoom.models import (  # noqa: F401  # E21 + GT-21
    ZoomMeeting,
    ZoomRegistrant,
    ZoomAttendanceSegment,
    ZoomGuestName,
)
from app.modules.meet.models import (  # noqa: F401  # BE-308
    MeetEvent,
    MeetFeedCursor,
    MeetMeeting,
    MeetingTransfer,  # BE-372
)
# Library module has no active models yet (Phase 9.2 stub).

# Comms outbox relay (Phase 6 / T0; since T1 the ONLY notification
# pipeline -- the old modules/notifications processor is gone, ID-1/ID-8).
from app.core.comms_listener import run_listener  # BE-134
from app.core.events.relay import run_relay  # Phase 6 / T0
from app.core.events.resync import run_resyncs  # BE-325
from app.modules.velpay.reader import reader_wanted, run_reader  # BE-311
from app.modules.meet import attendance_service as meet_attendance  # BE-401
from app.modules.meet import feed_reader as meet_feed  # BE-401
from app.modules.meet import lifecycle_poller as meet_lifecycle  # BE-400
from app.core.events.models import OutboxEvent  # noqa: F401  # Phase 6 / T0

# Practice auto-finalizer (Batch 1).
from app.modules.bookings.autofinalize import run_autofinalizer  # Batch 1

# Zoom meeting-creation retry poller (E21 step D).
from app.modules.zoom.retry_poller import run_zoom_retry_poller  # E21

# Zoom report poller -- the attendance decision (E21 step F).
from app.modules.zoom.report_poller import run_zoom_report_poller  # E21

# Support spam bin -- deletes spam tickets past the retention (BE-162 (2)).
from app.modules.support.purge import run_support_spam_purge  # BE-162 (2)


logger = structlog.get_logger()


# ---------------------------------------------------------------------------
# Lifespan
# ---------------------------------------------------------------------------

# BE-139: the /mcp door. One instance per process; its session manager runs
# inside the lifespan below (Starlette would not run a mounted app's own).
mcp_app = build_mcp_app()


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    """Manage application lifecycle: startup and shutdown."""
    # Log lines of protocol 9.4 on every role (BE-190, core/logging.py).
    setup_logging(log_level=settings.log_level)

    relay_task: asyncio.Task | None = None
    listener_task: asyncio.Task | None = None
    autofinalizer_task: asyncio.Task | None = None
    zoom_retry_task: asyncio.Task | None = None
    zoom_report_task: asyncio.Task | None = None
    spam_purge_task: asyncio.Task | None = None
    velpay_reader_task: asyncio.Task | None = None
    meet_tasks: list[asyncio.Task] = []
    resync_task: asyncio.Task | None = None
    try:
        await init_redis()

        # BE-295: the passport's currency against the money already recorded
        # -- another currency under live money refuses the start, before any
        # worker runs (core/currency_guard.py).
        async with get_session_factory()() as session:
            await check_recorded_currency(session)

        # Start the comms outbox relay as background task (Phase 6 / T0;
        # since T1 the only notification pipeline -- templates, gating,
        # and delivery live in comms, ID-1). Gated by settings for the
        # same test-race reason as every worker here; additionally
        # requires a configured COMMS_REDIS_URL -- local dev has no
        # comms stack, so an empty url means "no relay".
        if settings.comms_relay_enabled and settings.comms_redis_url:
            relay_task = asyncio.create_task(
                run_relay(), name="comms_outbox_relay",
            )
        else:
            logger.info(
                "comms_outbox_relay_disabled",
                enabled=settings.comms_relay_enabled,
                redis_url_configured=bool(settings.comms_redis_url),
            )

        # BE-325: every person's snapshot to comms again when a migration
        # asked for it (core/events/resync.py) -- the rollout needs no
        # operator's step. Once per start, in the background: it ends when
        # nothing is pending. Every worker runs it; the request's row lock
        # lets one at a time.
        if settings.comms_resync_enabled:
            resync_task = asyncio.create_task(run_resyncs(), name="comms_resync")
        else:
            logger.info("comms_resync_disabled")

        # Start practice auto-finalizer as background task (Batch 1).
        # Gated by settings for the same reason as the processor above:
        # tests disable it so the background loop doesn't finalize a test
        # practice out from under an assertion via FOR UPDATE SKIP LOCKED.
        # BE-134: the comms push listener -- the other direction of the same
        # pipe, so the same gate plus the API it reads jobs back through.
        # One per worker, one active (core/comms_listener.py).
        if (
            settings.comms_relay_enabled
            and settings.comms_redis_url
            and settings.comms_api_url
        ):
            listener_task = asyncio.create_task(
                run_listener(), name="comms_push_listener",
            )
        else:
            logger.info("comms_push_listener_disabled")

        if settings.practice_autofinalize_enabled:
            autofinalizer_task = asyncio.create_task(
                run_autofinalizer(), name="practice_autofinalizer",
            )
        else:
            logger.info("practice_autofinalizer_disabled")

        # Start Zoom meeting-creation retry poller as background task (E21).
        # Gated by settings for the same reason as the two workers above:
        # tests disable it so the loop can't race manual test calls via
        # FOR UPDATE SKIP LOCKED.
        # BE-182: the Zoom pollers run only with the option `zoom` on.
        if settings.zoom_retry_enabled and settings.option_zoom:
            zoom_retry_task = asyncio.create_task(
                run_zoom_retry_poller(), name="zoom_retry_poller",
            )
        else:
            logger.info("zoom_retry_poller_disabled")

        # Start Zoom report poller -- the attendance decision (E21 step F).
        # Gated for the same reason as every worker above: tests disable it
        # so the loop can't race manual test calls via FOR UPDATE SKIP LOCKED.
        if settings.zoom_report_enabled and settings.option_zoom:
            zoom_report_task = asyncio.create_task(
                run_zoom_report_poller(), name="zoom_report_poller",
            )
        else:
            logger.info("zoom_report_poller_disabled")
        # BE-162 delivery 2: the support spam bin (support/purge.py). Gated
        # like every worker here: tests disable it so the loop cannot purge
        # a test's spam ticket out from under an assertion.
        if settings.support_spam_purge_enabled:
            spam_purge_task = asyncio.create_task(
                run_support_spam_purge(), name="support_spam_purge",
            )
        else:
            logger.info("support_spam_purge_disabled")
        # BE-311: the reader of velpay's feed -- the credit of a top-up. Only
        # with the option payments on (velpay is installed with it alone,
        # primer.yaml); gated like every worker here. One per worker, one
        # active (velpay/reader.py).
        if reader_wanted():
            velpay_reader_task = asyncio.create_task(
                run_reader(), name="velpay_feed_reader",
            )
        else:
            logger.info("velpay_feed_reader_disabled")
        # BE-400, BE-401: meet's three workers, gated like every worker here.
        # The worker of the meetings' life and the reader of the feed run
        # with the option `meet` on alone -- they call meet; the reader is
        # one per worker, one active (meet/feed_reader.py). The decider of
        # attendance runs without the option too: it calls nothing, and a
        # session of meet finalized while the option was on still waits for
        # its decision (meet/attendance_service.py).
        for wanted, run, name in (
            (
                meet_lifecycle.worker_wanted(),
                meet_lifecycle.run_meet_lifecycle_poller,
                "meet_lifecycle",
            ),
            (
                meet_feed.reader_wanted(),
                meet_feed.run_meet_feed_reader,
                "meet_feed_reader",
            ),
            (
                meet_attendance.worker_wanted(),
                meet_attendance.run_meet_attendance,
                "meet_attendance",
            ),
        ):
            if wanted:
                meet_tasks.append(asyncio.create_task(run(), name=name))
            else:
                logger.info(f"{name}_disabled")

        logger.info(
            "app_started",
            role=settings.server_role,
            log_level=settings.log_level,
        )
        # BE-139: the MCP SDK's session manager -- stateless, it keeps no MCP
        # session, but it owns the task group each /mcp request runs in. It
        # wraps only the yield: the relay and pollers above start and stop
        # exactly as before.
        async with mcp_app.session_manager.run():
            yield
    finally:
        # Stop comms outbox relay (Phase 6 / T0). suppress() instead of
        # the try/except-pass of the older blocks -- lint-clean (SIM105)
        # without touching the sibling shutdowns.
        if relay_task is not None and not relay_task.done():
            relay_task.cancel()
            with suppress(asyncio.CancelledError):
                await relay_task
        if listener_task is not None and not listener_task.done():
            listener_task.cancel()
            with suppress(asyncio.CancelledError):
                await listener_task
        if resync_task is not None and not resync_task.done():
            resync_task.cancel()
            with suppress(asyncio.CancelledError):
                await resync_task

        # Stop practice auto-finalizer (Batch 1).
        if autofinalizer_task is not None and not autofinalizer_task.done():
            autofinalizer_task.cancel()
            try:
                await autofinalizer_task
            except asyncio.CancelledError:
                pass

        # Stop Zoom retry poller (E21).
        if zoom_retry_task is not None and not zoom_retry_task.done():
            zoom_retry_task.cancel()
            try:
                await zoom_retry_task
            except asyncio.CancelledError:
                pass

        # Stop Zoom report poller (E21 step F).
        if zoom_report_task is not None and not zoom_report_task.done():
            zoom_report_task.cancel()
            try:
                await zoom_report_task
            except asyncio.CancelledError:
                pass

        # Stop the support spam bin (BE-162 delivery 2).
        if spam_purge_task is not None and not spam_purge_task.done():
            spam_purge_task.cancel()
            try:
                await spam_purge_task
            except asyncio.CancelledError:
                pass
        if velpay_reader_task is not None and not velpay_reader_task.done():
            velpay_reader_task.cancel()
            with suppress(asyncio.CancelledError):
                await velpay_reader_task
        for task in meet_tasks:
            if not task.done():
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task

        await close_redis()
        await dispose_engine()
        logger.info("app_stopped")


# ---------------------------------------------------------------------------
# FastAPI Application
# ---------------------------------------------------------------------------
# BE-114 item 2 (owner decision: no Swagger outside): the schema and its two
# viewers are NOT SERVED -- not /openapi.json, not /docs, not /redoc -- on any
# box, on any role. Unconditional on purpose: a switch keyed on the role, or
# a flag forgotten on one box, would leave that box open. The schema itself
# still exists: app.openapi() builds it in-process whether or not it is
# served, and that is what type generation reads (backend/scripts/
# dump_openapi.py, run in the app's image by the deploy machine as the
# `openapi` command of primer.yaml, stacks.velo.types) and what CI reads.
#
# No `version=` (BE-239): the product's version lives in the root
# package.json alone, and the release of a running app is PRIMER_RELEASE
# (GET /health, the log lines). The schema's info.version is FastAPI's own
# default, not a version of velo.
app = FastAPI(
    title="VELO API",
    description="Platform for wellness practice facilitators",
    lifespan=lifespan,
    openapi_url=None,
    docs_url=None,
    redoc_url=None,
    # BE-271: background tasks survive an error response -- app-wide on
    # purpose (core/background.py).
    dependencies=[Depends(publish_background_tasks)],
)

app.include_router(auth_router)
app.include_router(auth_email_router)         # BE-271
app.include_router(account_router)            # BE-270
app.include_router(auth_pending_router)       # BE-272
app.include_router(users_router)
app.include_router(masters_router)
app.include_router(masters_documents_router)      # BE-137
app.include_router(masters_finance_router)        # E2
app.include_router(masters_accruals_router)       # BE-306
app.include_router(packages_router)               # BE-307
app.include_router(packages_admin_router)         # BE-307
app.include_router(velpay_held_router)            # BE-330
app.include_router(masters_students_router)       # E5
app.include_router(masters_groups_router)         # P1
app.include_router(schools_router)         # Curator GROUPS P1
app.include_router(schools_member_router)  # Curator GROUPS GT-2
app.include_router(masters_reviews_router)        # #3
app.include_router(masters_stats_router)          # E7
app.include_router(admin_router)
app.include_router(reports_router)
app.include_router(practices_router)
# T-35: the /z/{code} link wrapper. Mounted at the ROOT, deliberately outside
# /api/v1 -- nginx proxies "/" on the public host straight here, so the route
# publishes itself, and the link a master pastes into a Telegram channel stays
# short. It and the /i/{startapp} invite page (BE-267, core/app_links.py,
# mounted the same way) are the ONLY routers here serving HTML to an
# anonymous browser rather than JSON to our client.
app.include_router(practices_public_router)       # T-35
app.include_router(practices_guest_router)        # BE-410: a guest of meet
app.include_router(one_on_one_router)             # BE-368 (the format «Личная»)
app.include_router(invite_links_router)           # BE-267: /i/{startapp}
app.include_router(taxonomy_router)               # R5 stage 3a
app.include_router(topics_router)                 # BE-314
app.include_router(service_kinds_router)          # BE-318
app.include_router(bookings_router)
app.include_router(practices_waitlist_router)    # Phase 5.3
app.include_router(waitlist_router)               # Phase 5.3
app.include_router(practices_attendance_router)   # Phase 5.4
app.include_router(payments_router)               # Phase 6.3
app.include_router(purchase_router)               # Phase 6.4
app.include_router(purchases_user_router)         # Frontend Backlog
app.include_router(company_sessions_router)       # BE-317
app.include_router(withdrawals_router)            # Phase 6.6
app.include_router(promos_router)                 # Phase 6.7
app.include_router(practices_checkin_router)      # Phase 8.1
app.include_router(checkins_router)               # Phase 8.1
app.include_router(practices_feedback_router)     # Phase 8.2
app.include_router(feedbacks_router)              # Phase 8.2
# Diary redesign: feed router MUST be included before diary_router so the
# static "/api/v1/diary/feed" path is matched ahead of diary_router's
# dynamic "/api/v1/diary/{entry_id}" (FastAPI matches in include order).
app.include_router(diary_feed_router)             # Diary redesign
app.include_router(diary_router)                  # Phase 8.3
app.include_router(practices_insights_router)     # Phase 8.4
app.include_router(ai_router)                     # Phase 9.1
app.include_router(transcription_router)          # GT-41
app.include_router(notifications_router)          # Phase 6 / T1 (comms proxy)
app.include_router(chats_router)                   # Phase 6 / T2 (chat proxy)
app.include_router(support_router)                 # B34 / T-38 (support proxy)
app.include_router(mcp_tokens_router)              # BE-138 (MCP tokens)
app.include_router(app_settings_router)            # BE-360 (the instance's settings)
app.include_router(legal_router)                   # BE-225 (consents)
# BE-139: exactly /mcp, every method, no trailing-slash redirect (an MCP
# client's POST may not follow one). An ASGI app as the endpoint, so the
# gate sees the raw scope; not in the OpenAPI schema.
app.router.add_route(MCP_PATH, mcp_app.asgi, include_in_schema=False)
# BE-325: the metadata of /mcp as a protected resource (RFC 9728) -- its
# authorization server is comms-auth. velo serves no other OAuth path: the
# sign-in, the consent and the tokens are comms'. Not in OpenAPI.
app.router.routes.extend(prm_routes())


# ---------------------------------------------------------------------------
# Exception Handlers (TD-007)
# ---------------------------------------------------------------------------
@app.exception_handler(VeloError)
async def velo_error_handler(request: Request, exc: VeloError) -> JSONResponse:
    """Convert VeloError exceptions into proper HTTP responses."""
    if exc.status_code >= 500:
        logger.error(
            "unhandled_velo_error",
            status_code=exc.status_code,
            code=exc.code,
            message=exc.message,
            path=request.url.path,
            exc_info=exc,
        )
    else:
        logger.warning(
            "velo_error",
            status_code=exc.status_code,
            code=exc.code,
            message=exc.message,
            path=request.url.path,
        )

    # BE-271: the tasks queued before the raise run with THIS response
    # (core/background.py); `extra` and `headers` are what a refusal adds
    # to the two keys every refusal has (VeloError).
    return JSONResponse(
        status_code=exc.status_code,
        content={**exc.extra, "error": exc.code, "message": exc.message},
        headers=exc.headers or None,
        background=getattr(request.state, "background_tasks", None),
    )


# L-06: global handler for unexpected (non-VeloError) exceptions.
@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """Catch-all for unexpected exceptions -- return generic 500 JSON."""
    logger.error(
        "unhandled_exception",
        exc_type=type(exc).__name__,
        exc_message=str(exc),
        path=request.url.path,
        method=request.method,
        exc_info=exc,
    )
    return JSONResponse(
        status_code=500,
        content={"error": "internal_error", "message": "Internal server error"},
    )


# ---------------------------------------------------------------------------
# CORS
# ---------------------------------------------------------------------------
# The one origin of the instance's frontend (BE-192: https://<domains.frontend>).
app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.frontend_origin],
    allow_credentials=True,
    allow_methods=["*"],
    # B-03: Fetch spec forbids allow_headers=["*"] with allow_credentials=True.
    # List headers explicitly. A header missing here fails the browser's
    # preflight with 400 and the request itself is never sent (BE-230).
    # Every header the frontend sets on its API requests must be listed:
    # tests/test_cors_frontend_headers.py finds them in frontend/src/api/
    # and holds that set against this list.
    #   Authorization, Content-Type -- set by frontend/src/api/client.ts.
    #   Idempotency-Key -- names one intent on the frontend's writes (support
    #     ticket, diary entry, chat message); read by the routers through
    #     the same constant.
    #   X-Request-ID -- a caller may name its request (protocol 9.6). The
    #     frontend does not send it: it only reads it (expose_headers below).
    allow_headers=[
        "Authorization", "Content-Type", IDEMPOTENCY_HEADER, REQUEST_ID_HEADER,
    ],
    # The frontend is on another origin (domains.frontend) and shows the
    # request id with an error (frontend/src/api/client.ts): a response
    # header it may read only when exposed.
    expose_headers=[REQUEST_ID_HEADER],
)

# ---------------------------------------------------------------------------
# Request context: request id, client address, User-Agent (BE-190)
# ---------------------------------------------------------------------------
# Added AFTER CORSMiddleware so Starlette applies it as the outermost
# layer (LIFO order).
app.add_middleware(RequestContextMiddleware)


# ---------------------------------------------------------------------------
# Root & Health Endpoints
# ---------------------------------------------------------------------------
@app.get("/")
async def root() -> dict:
    """Root endpoint -- the API's name. No version (BE-239): the release of
    a running app is the `release` of GET /health. No brand (BE-234, owner
    ruling 20.12): every instance answers here; until BE-234 "VELO API"."""
    return {"name": "API"}


# GET /health and GET /ready of protocol 9 (core/report.py).
report_instance = Report()
app.include_router(report_instance.router)
