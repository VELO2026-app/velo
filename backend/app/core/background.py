# =============================================================================
# VELO Backend -- background tasks that survive an error response (BE-271)
# =============================================================================
# Carried over from aivis (aivis-one/aivis, backend/app/core/background.py at
# b6cad395), where it was found the hard way.
#
# THE DEFECT THIS EXISTS FOR (aivis STAGE-III finding 20, 2026-08-17):
#   FastAPI attaches the BackgroundTasks collected by the dependency system
#   to the response built from the endpoint's RETURN VALUE. When the endpoint
#   RAISES instead, the response is built by an exception handler, and every
#   task queued before the raise is discarded -- silently. aivis queued its
#   failed-sign-in audit and raised 401 on the next line at every call site,
#   and its live database held zero such audit rows over the whole life of
#   the deployment: nothing failed, nothing 500'd, there was no symptom.
#
# WHY NOT AWAIT THE WRITE INSTEAD: the sign-in by password answers an
#   unknown address and a wrong password alike, in content and in time
#   (auth/email_login.py). An audit INSERT+COMMIT inside the request runs
#   only on the known-address branches and would be the timing oracle the
#   argon2 equalizer exists to close. So the write stays off the request
#   path, and the mechanism is repaired rather than routed around.
#
# THE REPAIR: an app-wide dependency publishes the request's BackgroundTasks
#   on request.state, and velo_error_handler (main.py) hands them to the
#   error response it builds. App-wide, not per route: a per-route opt-in
#   leaves the trap armed for whoever adds the next background task before a
#   raise. Exactly one response is produced per request, so nothing runs
#   twice.
#
# WHY THIS SHAPE: `background_tasks: BackgroundTasks = Depends(...)` is
#   refused by FastAPI at import time ("Cannot specify `Depends` for type
#   BackgroundTasks"); it builds that object itself. So this dependency
#   takes the instance FastAPI built and publishes it; endpoints keep their
#   plain `background_tasks: BackgroundTasks` parameter.
# =============================================================================

from fastapi import BackgroundTasks, Request


async def publish_background_tasks(
    request: Request,
    background_tasks: BackgroundTasks,
) -> None:
    """Publish this request's BackgroundTasks where an error handler can
    reach them. FastAPI injects the SAME instance everywhere it is asked
    for, so what an endpoint queues is what velo_error_handler finds."""
    request.state.background_tasks = background_tasks
