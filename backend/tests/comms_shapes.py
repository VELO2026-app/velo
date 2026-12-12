"""The answers of comms in their contract form, for the suite's fakes (BE-324).

A fake of comms answers what comms answers: every field the operation of
deploy/contract/openapi.json requires, in its form. The contract guard
(tests/comms_contract.py) holds every fake to it. These builders fill what a
test does not care about with neutral values; a test names the fields it
does care about. Values are neutral, not invented meaning: no assignee, no
title, no subject, revision 1.
"""

from __future__ import annotations

from typing import Any
from uuid import uuid4

CREATED_AT = "2026-09-28T10:00:00+00:00"


def thread(**fields: Any) -> dict[str, Any]:
    """ThreadOut -- the answer of status, assign, release, retag; the
    `thread` of a claim; the row of a list adds its opt-in keys."""
    return {
        "id": str(uuid4()),
        "client": str(uuid4()),
        "operator_kind": "user",
        "operator_value": str(uuid4()),
        "assignee": None,
        "kind": "dm",
        "status": "open",
        "subject_type": None,
        "subject_id": None,
        "title": None,
        "priority": None,
        "last_message_at": None,
        "created_at": CREATED_AT,
        "revision": 1,
        **fields,
    }


def thread_created(*, created: bool = True, **fields: Any) -> dict[str, Any]:
    """ThreadCreated -- POST /api/v1/threads: the thread and `created`."""
    return {**thread(**fields), "created": created}


def claimed(*, claimed: bool = True, **fields: Any) -> dict[str, Any]:
    """Claimed -- POST /api/v1/threads/{id}/claim."""
    return {"claimed": claimed, "thread": thread(**fields)}


def section(**fields: Any) -> dict[str, Any]:
    """SectionOut -- POST /api/v1/sections."""
    return {
        "id": str(uuid4()),
        "key": "support",
        "label": "Support",
        "created_at": CREATED_AT,
        **fields,
    }


def message(**fields: Any) -> dict[str, Any]:
    """MessageOut / FeedItem -- a message of a thread."""
    return {
        "id": str(uuid4()),
        "thread_id": str(uuid4()),
        "sender": str(uuid4()),
        "body": "hello",
        "created_at": CREATED_AT,
        **fields,
    }


def variant(**fields: Any) -> dict[str, Any]:
    """VariantOut -- POST .../messages/{id}/variants."""
    return {
        "message_id": str(uuid4()),
        "locale": "en",
        "source_locale": None,
        "body": None,
        "declined": False,
        "job_key": "job",
        "answered_provider": None,
        "answered_model": None,
        "created_at": CREATED_AT,
        **fields,
    }


def variant_request(**fields: Any) -> dict[str, Any]:
    """VariantRequestOut -- POST .../messages/{id}/variant-requests."""
    return {
        "message_id": str(uuid4()),
        "locale": "en",
        "job_key": "job",
        "created_at": CREATED_AT,
        **fields,
    }


def refusal(error_class: str, message: str = "refused", **extra: Any) -> dict:
    """Refusal -- the one form of every refusal: {"error": {class, message}}."""
    return {"error": {"class": error_class, "message": message, **extra}}


def answer(state: str, body: str | None = None, **fields: Any) -> dict[str, Any]:
    """Answer -- a model's answer of a job: `none`, `kept` (with its body)
    or `purged`."""
    return {
        "state": state,
        "letter_hash": "letter-hash",
        "audio_hash": None,
        "answered_by": None,
        "answered_at": None,
        "keep_until": None,
        "body": body,
        **fields,
    }


def job(status: str, *, answer: dict | None = None, **fields: Any) -> dict[str, Any]:
    """Job -- the job under a key, as the read by key gives it."""
    return {
        "id": str(uuid4()),
        "type": "llm",
        "category": None,
        # The contract's enum takes no null here, whatever its anyOf says.
        "target_type": "user",
        "target_value": str(uuid4()),
        "correlation": None,
        "status": status,
        "created_at": CREATED_AT,
        "scheduled_at": None,
        "expiry_at": None,
        "pipeline": {"attempts": 0, "step": None, "error": None, "retry_at": None},
        "deliveries": [],
        "answer": answer,
        **fields,
    }


def intake(outcome: str, reason: str | None = None, **fields: Any) -> dict[str, Any]:
    """IntakeItem -- a request under the key refused or in conflict."""
    return {
        "outcome": outcome,
        "reason": reason,
        "received_at": CREATED_AT,
        "notification_id": None,
        **fields,
    }


def summary(
    key: str, *, job: dict | None = None, intake: list | tuple = ()
) -> dict[str, Any]:
    """Summary -- GET /api/v1/notifications/by-key."""
    return {"idempotency_key": key, "intake": list(intake), "job": job}


def feed_variant(**fields: Any) -> dict[str, Any]:
    """FeedVariant -- the `variant` of a message read with `locale`."""
    return {
        "locale": "en",
        "source_locale": None,
        "body": None,
        "job_key": "job",
        "answered_provider": None,
        "answered_model": None,
        "created_at": CREATED_AT,
        **fields,
    }


def connection(**fields: Any) -> dict[str, Any]:
    """Connection -- one live connection of a person (GET
    /api/v1/oauth/connections)."""
    return {
        "client_id": "https://claude.ai/oauth/mcp-oauth-client-metadata",
        "client_name": "Claude",
        "logo_uri": None,
        "scopes": ["read", "diary:write", "bookings:write"],
        "created_at": CREATED_AT,
        "refreshed_at": CREATED_AT,
        **fields,
    }
