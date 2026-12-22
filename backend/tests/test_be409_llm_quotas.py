# =============================================================================
# VELO -- Tests: the daily quotas of a user's support translations and of a
# master's «О себе» versions (BE-409)
# =============================================================================
#
# telegram_id band: 82600-82639 (plan rule 6): an admin 82601, users
# 82603-82609, masters 82620-82629, a viewer 82630.
#
# core/llm_quota.py counts in Postgres, one row per person and kind; the
# callers store "over the quota" as a state (support: the job row's outcome
# `quota`; «О себе»: the master is not a candidate) and ask no model.
#
# comms is a FAKE, the support translation's (tests/test_support_translation
# .py FakeComms) for support and the «О себе» tests' (tests/test_be394_bio_
# translation.py FakeLlm) for the bio: a job exists for comms only once the
# test ships it from the outbox.
#
# The races run on the harness of BE-95 (tests/school_race_harness.py): the
# holder paused inside its transaction, the rival seen WAITING on a lock in
# pg_stat_activity, then released.
# =============================================================================

from collections.abc import AsyncGenerator
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
import structlog.testing
from alembic.migration import MigrationContext
from alembic.operations import Operations
from httpx import AsyncClient
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import llm_quota
from app.core.config import settings
from app.core.database import get_engine, get_session_factory
from app.core.events.models import CommsFeedCursor, OutboxEvent
from app.core.llm_quota import KIND_BIO, KIND_SUPPORT, LlmDailyQuota
from app.modules.masters import bio_translation
from app.modules.masters.bio_translation_models import MasterBioTranslation
from app.modules.support import service, translation
from app.modules.support.models import (
    OUTCOME_QUOTA,
    TO_SUPPORT,
    TO_USER,
    SupportThread,
    SupportTicket,
    SupportTranslationJob,
)
from app.modules.support.service import MESSAGE_RECEIVED_TYPE
from app.modules.users.models import User, UserRole
from tests.be314_world import master, person, public_url
from tests.helpers import InstanceValues, auth_headers, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race
from tests.test_be394_bio_translation import (
    ALL_RU,
    ALL_RU_2,
    BIO_RU,
    BIO_RU_2,
    LANGS,
    FakeLlm,
    _keys,
    _rows,
    _set_bio,
    _settle,
    sweep_all,
)
from tests.test_be394_bio_translation import ship as ship_bio
from tests.test_support_translation import FakeComms, _answer, ship

_TID_MIN = 82600
_TID_MAX = 82639
_TID_ADMIN = 82601
_TID_USER = 82603
_TID_USER_2 = 82604

_SEAMS = (
    "app.modules.support.service.comms_request",
    "app.modules.support.translation.comms_request",
    "app.core.llm.comms_request",
    "app.core.comms_listener.comms_request",
)

_REVISION = (
    Path(__file__).resolve().parents[1]
    / "migrations"
    / "versions"
    / "2026_12_22_be409a1b2c3d_llm_daily_quotas.py"
)

pytestmark = pytest.mark.asyncio


# ---------------------------------------------------------------------------
# Cleanup
# ---------------------------------------------------------------------------


async def _clean(session: AsyncSession) -> None:
    # The counters go with their users (ON DELETE CASCADE).
    await full_cleanup_range(session, _TID_MIN, _TID_MAX, delete_users=True)
    await session.execute(delete(MasterBioTranslation))
    await session.execute(
        delete(OutboxEvent).where(
            OutboxEvent.payload["idempotency_key"].astext.like("llm-support-tr:%")
            | OutboxEvent.payload["idempotency_key"].astext.like("support-tr-%")
            | OutboxEvent.payload["idempotency_key"].astext.like(
                f"{bio_translation.JOB_PREFIX}%"
            )
            | (OutboxEvent.payload["type"].astext == MESSAGE_RECEIVED_TYPE)
        )
    )
    await session.execute(delete(CommsFeedCursor))
    await session.commit()


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await _clean(db_session)
    yield
    await _clean(db_session)


# ---------------------------------------------------------------------------
# Support: the world
# ---------------------------------------------------------------------------


@pytest.fixture
async def comms(
    monkeypatch: pytest.MonkeyPatch, instance_values: InstanceValues,
) -> FakeComms:
    fake = FakeComms()
    for seam in _SEAMS:
        monkeypatch.setattr(seam, fake)
    monkeypatch.setattr(settings, "option_llm", True)
    await instance_values(support_language="en")
    return fake


@dataclass(frozen=True)
class World:
    admin: dict
    user: dict
    user_id: UUID
    thread: UUID  # the comms thread
    pointer_id: UUID


async def _world(
    client: AsyncClient,
    db_session: AsyncSession,
    *,
    user_language: str = "ru",
    tid: int = _TID_USER,
    spam: bool = False,
) -> World:
    """An admin, a user reading `user_language`, and the user's open ticket
    (spam with `spam`)."""
    admin = await login_user(client, telegram_id=_TID_ADMIN, first_name="Admin")
    admin_row = await db_session.get(User, UUID(admin["user"]["id"]))
    admin_row.role = UserRole.ADMIN.value
    user = await login_user(client, telegram_id=tid, first_name="User")
    user_row = await db_session.get(User, UUID(user["user"]["id"]))
    user_row.language = user_language
    pointer = SupportThread(comms_thread_id=uuid4(), client_user_id=user_row.id)
    db_session.add(pointer)
    await db_session.flush()
    db_session.add(
        SupportTicket(
            support_thread_id=pointer.id,
            topic="technical",
            category="tech",
            status="spam" if spam else "open",
            status_changed_at=datetime.now(UTC),
            version=1,
        )
    )
    await db_session.commit()
    world = World(
        admin=await login_user(client, telegram_id=_TID_ADMIN, first_name="Admin"),
        user=user,
        user_id=user_row.id,
        thread=pointer.comms_thread_id,
        pointer_id=pointer.id,
    )
    return world


async def _writes(
    client: AsyncClient, w: World, body: str, *, key: str | None = None,
) -> str:
    """The user writes in their support conversation; the message's id."""
    headers = auth_headers(w.user["session_token"])
    if key is not None:
        headers["Idempotency-Key"] = key
    resp = await client.post(
        f"/api/v1/chats/{w.thread}/messages", json={"body": body}, headers=headers,
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["id"]


def _lost(comms: FakeComms, w: World, body: str, *, sender: UUID | None = None) -> str:
    """A message in the comms thread with no row of ours behind it -- its
    job was lost with a rolled-back request, or it predates BE-166."""
    message = {
        "id": str(uuid4()),
        "thread_id": str(w.thread),
        "sender": str(sender or w.user_id),
        "body": body,
        "created_at": datetime.now(UTC).isoformat(),
    }
    comms.messages.append(message)
    return message["id"]


async def _feed(client: AsyncClient, w: World) -> dict[str, dict]:
    resp = await client.get(
        f"/api/v1/support/threads/{w.thread}/messages",
        headers=auth_headers(w.admin["session_token"]),
    )
    assert resp.status_code == 200, resp.text
    return {m["id"]: m for m in resp.json()["messages"]}


async def _retry(client: AsyncClient, w: World, mid: str) -> Any:
    return await client.post(
        f"/api/v1/support/threads/{w.thread}/messages/{mid}/translation/retry",
        headers=auth_headers(w.admin["session_token"]),
    )


async def _jobs(mid: str) -> list[SupportTranslationJob]:
    async with get_session_factory()() as session:
        return list(
            (
                await session.execute(
                    select(SupportTranslationJob)
                    .where(SupportTranslationJob.comms_message_id == UUID(mid))
                    .order_by(SupportTranslationJob.attempt)
                )
            )
            .scalars()
            .all()
        )


async def _queued(mid: str) -> list[str]:
    """The llm jobs in the outbox for one message, by key."""
    async with get_session_factory()() as session:
        return list(
            (
                await session.execute(
                    select(OutboxEvent.payload["idempotency_key"].astext).where(
                        OutboxEvent.payload["idempotency_key"].astext.like(
                            f"{translation.JOB_PREFIX}{mid}:%"
                        )
                    )
                )
            )
            .scalars()
            .all()
        )


async def _counter(subject: UUID | str, kind: str) -> tuple[date, int] | None:
    async with get_session_factory()() as session:
        row = await session.get(LlmDailyQuota, (UUID(str(subject)), kind))
        return None if row is None else (row.day, row.used)


async def _set_counter(subject: UUID | str, kind: str, day: date, used: int) -> None:
    async with get_session_factory()() as session:
        await session.merge(
            LlmDailyQuota(subject_id=UUID(str(subject)), kind=kind, day=day, used=used)
        )
        await session.commit()


def _shapes(jobs: list[SupportTranslationJob]) -> list[tuple[int, str | None]]:
    return [(j.attempt, j.outcome) for j in jobs]


TODAY = llm_quota.today


# ---------------------------------------------------------------------------
# 1. Support: the send
# ---------------------------------------------------------------------------


async def test_the_third_message_over_a_quota_of_two_is_not_translated(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
) -> None:
    """The owner's live check (handoffer section 8): the quota 2, three
    messages. Two are queued and counted; the third goes into the thread as
    written, its row stored `quota` with no job, the count stays 2. The
    admin reads «Не переведено: квота» -- `quota`, retryable, the original
    as the body."""
    await instance_values(support_translation_daily_limit=2)
    w = await _world(client, db_session)
    first = await _writes(client, w, "Привет")
    second = await _writes(client, w, "Как дела")
    third = await _writes(client, w, "Третье")

    assert _shapes(await _jobs(first)) == [(1, None)]
    assert _shapes(await _jobs(second)) == [(1, None)]
    assert _shapes(await _jobs(third)) == [(1, OUTCOME_QUOTA)]
    assert len(await _queued(first)) == len(await _queued(second)) == 1
    assert await _queued(third) == []
    assert await _counter(w.user_id, KIND_SUPPORT) == (TODAY(), 2)
    assert [m["body"] for m in comms.messages] == ["Привет", "Как дела", "Третье"]

    feed = await _feed(client, w)
    assert feed[third]["translation"]["state"] == "quota"
    assert feed[third]["translation"]["retryable"] is True
    assert feed[third]["body"] == "Третье"
    assert feed[first]["translation"]["state"] == "preparing"
    assert feed[first]["translation"]["retryable"] is False


async def test_a_repeated_send_is_one_row_and_one_unit(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
) -> None:
    """ПОВТОР: the same message sent twice (one Idempotency-Key) is one
    message in comms, one row, one unit -- the unit is spent by the insert
    that happened, not by the call (M8: counted before the insert, the
    repeat counts twice)."""
    await instance_values(support_translation_daily_limit=5)
    w = await _world(client, db_session)
    mid = await _writes(client, w, "Привет", key="k-1")
    again = await _writes(client, w, "Привет", key="k-1")

    assert again == mid
    assert _shapes(await _jobs(mid)) == [(1, None)]
    assert await _counter(w.user_id, KIND_SUPPORT) == (TODAY(), 1)


async def test_limit_zero_stores_quota_and_counts_nothing(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
) -> None:
    """ПУСТОТА: 0 turns the translation off -- the row is `quota`, no job,
    and no counter is written or locked (M10: 0 counted and translated)."""
    await instance_values(support_translation_daily_limit=0)
    w = await _world(client, db_session)
    mid = await _writes(client, w, "Привет")

    assert _shapes(await _jobs(mid)) == [(1, OUTCOME_QUOTA)]
    assert await _queued(mid) == []
    assert await _counter(w.user_id, KIND_SUPPORT) is None
    assert (await _feed(client, w))[mid]["translation"]["state"] == "quota"


async def test_llm_off_writes_no_row_and_no_counter(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """With the option `llm` off nothing is queued, and nothing is counted
    or locked either: the hold is not taken."""
    w = await _world(client, db_session)
    monkeypatch.setattr(settings, "option_llm", False)
    mid = await _writes(client, w, "Привет")

    assert await _jobs(mid) == []
    assert await _counter(w.user_id, KIND_SUPPORT) is None


async def test_a_spam_ticket_counts_nothing_until_an_admin_reads_it(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
) -> None:
    """A message into a spam ticket queues nothing and counts nothing; the
    admin who opens the ticket catches it up, and then it is counted --
    the catch-up spends as a send does."""
    await instance_values(support_translation_daily_limit=5)
    w = await _world(client, db_session, spam=True)
    mid = await _writes(client, w, "Привет")
    assert await _jobs(mid) == []
    assert await _counter(w.user_id, KIND_SUPPORT) is None

    await _feed(client, w)
    assert _shapes(await _jobs(mid)) == [(1, None)]
    assert await _counter(w.user_id, KIND_SUPPORT) == (TODAY(), 1)


async def test_a_new_utc_day_starts_from_zero(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
) -> None:
    """НЕХВАТКА: yesterday's counter, spent to the limit, is set back to 0
    by today's first hold -- the message is translated, today counts 1
    (M9: the day not reset, the message is `quota`)."""
    await instance_values(support_translation_daily_limit=1)
    w = await _world(client, db_session)
    await _set_counter(w.user_id, KIND_SUPPORT, TODAY() - timedelta(days=1), 1)
    mid = await _writes(client, w, "Привет")

    assert _shapes(await _jobs(mid)) == [(1, None)]
    assert await _counter(w.user_id, KIND_SUPPORT) == (TODAY(), 1)


async def test_the_limit_is_read_at_each_send(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
) -> None:
    """В7: the limit raised mid-day lets the next message through; lowered
    below what is spent, it stops the next (M7: the limit read once)."""
    await instance_values(support_translation_daily_limit=1)
    w = await _world(client, db_session)
    one = await _writes(client, w, "один")
    await instance_values(support_translation_daily_limit=2)
    two = await _writes(client, w, "два")
    await instance_values(support_translation_daily_limit=1)
    three = await _writes(client, w, "три")

    assert _shapes(await _jobs(one)) == [(1, None)]
    assert _shapes(await _jobs(two)) == [(1, None)]
    assert _shapes(await _jobs(three)) == [(1, OUTCOME_QUOTA)]
    assert await _counter(w.user_id, KIND_SUPPORT) == (TODAY(), 2)


async def test_two_people_count_apart(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
) -> None:
    """The quota is a person's: one user at the limit does not stop another."""
    await instance_values(support_translation_daily_limit=1)
    first = await _world(client, db_session)
    second = await _world(client, db_session, tid=_TID_USER_2)
    await _writes(client, first, "один")
    late = await _writes(client, first, "два")
    theirs = await _writes(client, second, "раз")

    assert _shapes(await _jobs(late)) == [(1, OUTCOME_QUOTA)]
    assert _shapes(await _jobs(theirs)) == [(1, None)]
    assert await _counter(second.user_id, KIND_SUPPORT) == (TODAY(), 1)


# ---------------------------------------------------------------------------
# 2. Support: the catch-up, the admin's retry, what is not counted
# ---------------------------------------------------------------------------


async def test_the_admin_feed_catch_up_counts_the_users_message(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
) -> None:
    """A user's message with no row is caught up by the admin's feed and
    counted against the user (M1: the quota in the send alone -- the
    catch-up would be a free path)."""
    await instance_values(support_translation_daily_limit=5)
    w = await _world(client, db_session)
    mid = _lost(comms, w, "Привет")
    await _feed(client, w)

    assert _shapes(await _jobs(mid)) == [(1, None)]
    assert await _counter(w.user_id, KIND_SUPPORT) == (TODAY(), 1)


async def test_the_catch_up_over_the_quota_stores_it_and_queues_it_never(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
) -> None:
    """Over the quota the catch-up stores `quota` -- a state, not a skip:
    the next reads of the feed queue nothing for it, also on a new day
    with room (M6: a catch-up that queues over a `quota` row)."""
    await instance_values(support_translation_daily_limit=1)
    w = await _world(client, db_session)
    await _writes(client, w, "один")
    mid = _lost(comms, w, "Привет")
    await _feed(client, w)
    assert _shapes(await _jobs(mid)) == [(1, OUTCOME_QUOTA)]

    await _set_counter(w.user_id, KIND_SUPPORT, TODAY() - timedelta(days=1), 1)
    feed = await _feed(client, w)
    await _feed(client, w)
    assert _shapes(await _jobs(mid)) == [(1, OUTCOME_QUOTA)]
    assert await _queued(mid) == []
    assert feed[mid]["translation"]["state"] == "quota"


async def test_the_admins_retry_of_a_quota_message_is_not_counted(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
) -> None:
    """«Перевести»: the existing retry, open for `quota` -- attempt 2 with
    its job, the user's count unchanged, the feed `preparing`; a second
    press while it runs is 409 (M11: retry refused for `quota`; M2: the
    retry counted)."""
    await instance_values(support_translation_daily_limit=1)
    w = await _world(client, db_session)
    await _writes(client, w, "один")
    mid = await _writes(client, w, "два")

    resp = await _retry(client, w, mid)
    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "message_id": mid,
        "locale": "en",
        "attempt": 2,
        "state": "preparing",
    }
    assert _shapes(await _jobs(mid)) == [(1, OUTCOME_QUOTA), (2, None)]
    assert len(await _queued(mid)) == 1
    assert await _counter(w.user_id, KIND_SUPPORT) == (TODAY(), 1)
    block = (await _feed(client, w))[mid]["translation"]
    assert (block["state"], block["retryable"]) == ("preparing", False)
    assert (await _retry(client, w, mid)).status_code == 409


async def test_the_admins_retry_of_a_message_with_no_row_is_not_counted(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
) -> None:
    """The retry of a message with no row (the catch-up by hand) queues
    attempt 1 and counts nothing -- also with the user at the limit: the
    admin asks, the admin spends (M2)."""
    await instance_values(support_translation_daily_limit=1)
    w = await _world(client, db_session)
    await _writes(client, w, "один")
    mid = _lost(comms, w, "Привет")

    resp = await _retry(client, w, mid)
    assert resp.status_code == 200, resp.text
    assert _shapes(await _jobs(mid)) == [(1, None)]
    assert await _counter(w.user_id, KIND_SUPPORT) == (TODAY(), 1)


async def test_an_admins_reply_is_not_counted(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
) -> None:
    """A reply into the user's language is queued and counted against no
    one -- neither on the send nor on a catch-up (M3)."""
    await instance_values(support_translation_daily_limit=1)
    w = await _world(client, db_session, user_language="uk")
    resp = await client.post(
        f"/api/v1/support/threads/{w.thread}/messages",
        json={"body": "Здравствуйте"},
        headers=auth_headers(w.admin["session_token"]),
    )
    assert resp.status_code == 200, resp.text
    reply = resp.json()["id"]
    lost = _lost(comms, w, "Ещё", sender=UUID(w.admin["user"]["id"]))
    await _feed(client, w)

    assert [(j.direction, j.locale) for j in await _jobs(reply)] == [(TO_USER, "uk")]
    assert [(j.direction, j.locale) for j in await _jobs(lost)] == [(TO_USER, "uk")]
    assert await _counter(w.user_id, KIND_SUPPORT) is None


async def test_the_listeners_second_attempt_is_not_counted(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
) -> None:
    """An answer that cannot be read is asked again once, automatically --
    the second attempt of a unit already spent."""
    await instance_values(support_translation_daily_limit=1)
    w = await _world(client, db_session)
    mid = await _writes(client, w, "Привет")
    async with get_session_factory()() as session:
        await ship(session, comms)
    key = translation.job_key(UUID(mid), "en", 1)
    comms.answer(key, "not json")
    await translation.on_key(key)

    assert _shapes(await _jobs(mid)) == [(1, "retried"), (2, None)]
    assert await _counter(w.user_id, KIND_SUPPORT) == (TODAY(), 1)


async def test_the_users_feed_counts_nothing_and_shows_the_original(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
) -> None:
    """The user's feed catches up admins' replies only: their own lost
    message gets no row and no count, and they read every message of their
    own as written -- also one over the quota: nothing tells them of it."""
    await instance_values(support_translation_daily_limit=1)
    w = await _world(client, db_session)
    await _writes(client, w, "один")
    over = await _writes(client, w, "два")
    lost = _lost(comms, w, "три")

    async with get_session_factory()() as session:
        pointer = await session.get(SupportThread, w.pointer_id)
        page = [dict(m) for m in reversed(comms.messages)]
        shown = await translation.client_feed(
            session, pointer=pointer, user_locale="ru", messages=page,
        )
        await session.commit()

    assert await _jobs(lost) == []
    assert await _counter(w.user_id, KIND_SUPPORT) == (TODAY(), 1)
    mine = {m["id"]: m for m in shown}
    assert (mine[over]["body"], mine[over]["translation"]) == ("два", None)
    assert (mine[lost]["body"], mine[lost]["translation"]) == ("три", None)


async def test_a_quota_message_retried_ends_as_any_translation(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
) -> None:
    """After «Перевести» the message is an ordinary translation: the job's
    answer becomes the variant, the feed shows it `ready`."""
    await instance_values(support_translation_daily_limit=0)
    w = await _world(client, db_session)
    mid = await _writes(client, w, "Привет")
    assert (await _retry(client, w, mid)).status_code == 200
    async with get_session_factory()() as session:
        await ship(session, comms)
    key = translation.job_key(UUID(mid), "en", 2)
    comms.answer(key, _answer("ru", "Hello"))
    await translation.on_key(key)

    item = (await _feed(client, w))[mid]
    assert (item["translation"]["state"], item["body"]) == ("ready", "Hello")


# ---------------------------------------------------------------------------
# 3. Support: the races
# ---------------------------------------------------------------------------


def _send_as(user_id: UUID, body: str):
    async def call(session: AsyncSession) -> object:
        user = await session.get(User, user_id)
        return await service.send_dialog_message(session, user=user, body=body)

    return call


def _admin_reads(thread: UUID):
    async def call(session: AsyncSession) -> object:
        return await service.get_admin_support_messages(
            session, thread_id=thread, limit=20, cursor=None,
        )

    return call


async def test_race_a_send_and_the_catch_up_of_the_same_message(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The send has inserted and counted its message and holds the counter;
    the admin's feed, which already sees the message in comms, catches it
    up and runs into the counter. Released: its insert finds the row --
    nothing inserted, nothing counted. One row, one unit, the limit 1 not
    passed by a second count of the same message."""
    await instance_values(support_translation_daily_limit=1)
    w = await _world(client, db_session)

    result = await race(
        monkeypatch,
        holder=_send_as(w.user_id, "Привет"),
        pause_in=(translation, "enqueue"),
        pause="after",
        rival=_admin_reads(w.thread),
    )

    assert result.rival_waited
    assert_no_deadlock(result)
    assert result.holder.committed and result.rival.committed
    mid = comms.messages[-1]["id"]
    assert _shapes(await _jobs(mid)) == [(1, None)]
    assert len(await _queued(mid)) == 1
    assert await _counter(w.user_id, KIND_SUPPORT) == (TODAY(), 1)


async def test_race_the_admins_retry_and_the_catch_up_of_the_same_message(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A message with no row: the admin's retry has inserted attempt 1 and
    holds it; the feed's catch-up, which read no row, takes the counter
    and runs into the insert. Released: nothing inserted, nothing counted
    -- the admin's attempt stands alone, free to the user."""
    await instance_values(support_translation_daily_limit=5)
    w = await _world(client, db_session)
    mid = _lost(comms, w, "Привет")

    async def retry(session: AsyncSession) -> object:
        return await service.retry_support_translation(
            session, thread_id=w.thread, message_id=UUID(mid),
        )

    result = await race(
        monkeypatch,
        holder=retry,
        pause_in=(translation, "enqueue"),
        pause="after",
        rival=_admin_reads(w.thread),
    )

    assert result.rival_waited
    assert_no_deadlock(result)
    assert result.holder.committed and result.rival.committed
    assert _shapes(await _jobs(mid)) == [(1, None)]
    assert len(await _queued(mid)) == 1
    assert await _counter(w.user_id, KIND_SUPPORT) == (TODAY(), 0)


async def test_race_two_sends_one_unit_left(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """One unit left, two messages at once: the first counts it and holds
    the ticket and the counter; the second waits (on the ticket, taken
    before the counter). Released: the second finds no room -- `quota`.
    Exactly the limit spent."""
    await instance_values(support_translation_daily_limit=2)
    w = await _world(client, db_session)
    await _writes(client, w, "раньше")

    result = await race(
        monkeypatch,
        holder=_send_as(w.user_id, "первое"),
        pause_in=(translation, "enqueue"),
        pause="after",
        rival=_send_as(w.user_id, "второе"),
    )

    assert result.rival_waited
    assert_no_deadlock(result)
    assert result.holder.committed and result.rival.committed
    by_body = {m["body"]: m["id"] for m in comms.messages}
    assert _shapes(await _jobs(by_body["первое"])) == [(1, None)]
    assert _shapes(await _jobs(by_body["второе"])) == [(1, OUTCOME_QUOTA)]
    assert await _counter(w.user_id, KIND_SUPPORT) == (TODAY(), 2)


async def test_race_the_catch_up_holds_the_counter_and_a_send_comes(
    client: AsyncClient,
    db_session: AsyncSession,
    comms: FakeComms,
    instance_values: InstanceValues,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The feed's catch-up holds the user's counter (taken BEFORE its first
    insert) with two lost messages to queue; the user sends a new message
    -- the ticket, then the counter -- and waits on it. Released: no
    deadlock (40P01 is the failure of a catch-up that inserts first and
    asks for the counter second, translation.py header), both lost
    messages counted, the new one with the unit left."""
    await instance_values(support_translation_daily_limit=3)
    w = await _world(client, db_session)
    older = _lost(comms, w, "давно")
    newer = _lost(comms, w, "недавно")

    result = await race(
        monkeypatch,
        holder=_admin_reads(w.thread),
        pause_in=(translation, "support_hold"),
        pause="after",
        rival=_send_as(w.user_id, "сейчас"),
    )

    assert result.rival_waited
    assert_no_deadlock(result)
    assert result.holder.committed and result.rival.committed
    sent = next(m["id"] for m in comms.messages if m["body"] == "сейчас")
    for mid in (older, newer, sent):
        assert _shapes(await _jobs(mid)) == [(1, None)], mid
    assert await _counter(w.user_id, KIND_SUPPORT) == (TODAY(), 3)


# ---------------------------------------------------------------------------
# 4. «О себе»: the versions
# ---------------------------------------------------------------------------


@pytest.fixture
def llm(monkeypatch: pytest.MonkeyPatch) -> FakeLlm:
    fake = FakeLlm()
    monkeypatch.setattr("app.core.llm.comms_request", fake)
    monkeypatch.setattr(settings, "option_llm", True)
    monkeypatch.setattr(settings, "languages", LANGS)
    monkeypatch.setattr(settings, "default_language", "en")
    return fake


async def _master_id(client: AsyncClient, db_session: AsyncSession, tid: int) -> str:
    return (await master(client, db_session, tid, bio=BIO_RU))["id"]


async def test_a_version_is_one_unit_whatever_the_languages(
    client: AsyncClient,
    db_session: AsyncSession,
    llm: FakeLlm,
    instance_values: InstanceValues,
) -> None:
    """В5: three languages of one text -- three jobs, one unit (M5: counted
    per language, three)."""
    await instance_values(bio_translation_daily_versions=5)
    m = await _master_id(client, db_session, 82620)
    await sweep_all()

    assert len(await _keys(m)) == 3
    assert await _counter(m, KIND_BIO) == (TODAY(), 1)


async def test_over_the_quota_the_page_shows_the_original(
    client: AsyncClient,
    db_session: AsyncSession,
    llm: FakeLlm,
    instance_values: InstanceValues,
) -> None:
    """The quota 1: the first text is translated; the second is not queued
    at all -- the rows stay the first text's, the page shows the original
    of the second, untranslated, and no error. Raised to 2 mid-day, the
    next pass queues it (В7, M7)."""
    await instance_values(bio_translation_daily_versions=1)
    m = await _master_id(client, db_session, 82621)
    await _settle(llm, m, ALL_RU)
    await _set_bio(db_session, m, BIO_RU_2)
    await sweep_all()

    rows = await _rows(m)
    assert {r.source_digest for r in rows.values()} == {
        bio_translation.bio_digest(BIO_RU)
    }
    assert len(await _keys(m)) == 3
    assert await _counter(m, KIND_BIO) == (TODAY(), 1)
    viewer = await person(client, 82630, "Viewer")
    page = (await client.get(public_url(m), headers=viewer["h"])).json()
    assert (page["bio"], page["bio_translated"]) == (BIO_RU_2, None)

    await instance_values(bio_translation_daily_versions=2)
    await sweep_all()
    assert {r.source_digest for r in (await _rows(m)).values()} == {
        bio_translation.bio_digest(BIO_RU_2)
    }
    assert await _counter(m, KIND_BIO) == (TODAY(), 2)


async def test_limit_zero_queues_nothing(
    client: AsyncClient,
    db_session: AsyncSession,
    llm: FakeLlm,
    instance_values: InstanceValues,
) -> None:
    """ПУСТОТА: 0 turns the translation off -- no row, no job, no counter."""
    await instance_values(bio_translation_daily_versions=0)
    m = await _master_id(client, db_session, 82622)
    await sweep_all()

    assert await _rows(m) == {}
    assert await _keys(m) == []
    assert await _counter(m, KIND_BIO) is None


async def test_a_row_in_work_is_not_rewritten(
    client: AsyncClient,
    db_session: AsyncSession,
    llm: FakeLlm,
    instance_values: InstanceValues,
) -> None:
    """В6: the text changes while its jobs run -- the sweep writes nothing
    and counts nothing until they end; then it moves every language to
    the new text, one more unit (M4: a row in work rewritten)."""
    await instance_values(bio_translation_daily_versions=5)
    m = await _master_id(client, db_session, 82623)
    await sweep_all()
    first = await _rows(m)
    await _set_bio(db_session, m, BIO_RU_2)
    await sweep_all()

    assert {k: r.generation for k, r in (await _rows(m)).items()} == {
        k: r.generation for k, r in first.items()
    }
    assert len(await _keys(m)) == 3
    assert await _counter(m, KIND_BIO) == (TODAY(), 1)

    await _settle(llm, m, ALL_RU)  # the old text's jobs end
    await sweep_all()
    assert {r.source_digest for r in (await _rows(m)).values()} == {
        bio_translation.bio_digest(BIO_RU_2)
    }
    assert len(await _keys(m)) == 6
    assert await _counter(m, KIND_BIO) == (TODAY(), 2)


async def test_one_row_in_work_for_an_old_text_holds_the_master_back(
    client: AsyncClient,
    db_session: AsyncSession,
    llm: FakeLlm,
    instance_values: InstanceValues,
) -> None:
    """Two languages done, one still in work for the old text: the master
    is not moved to the new text at all, the done languages included --
    his languages move together, a version is one unit. A row in work for
    the CURRENT text holds nothing back (the next tests)."""
    await instance_values(bio_translation_daily_versions=5)
    m = await _master_id(client, db_session, 82624)
    await _settle(llm, m, {"en": ALL_RU["en"], "ru": ALL_RU["ru"]})
    await _set_bio(db_session, m, BIO_RU_2)
    await sweep_all()

    assert {r.source_digest for r in (await _rows(m)).values()} == {
        bio_translation.bio_digest(BIO_RU)
    }
    assert await _counter(m, KIND_BIO) == (TODAY(), 1)


async def test_a_language_added_later_is_not_a_new_version(
    client: AsyncClient,
    db_session: AsyncSession,
    llm: FakeLlm,
    instance_values: InstanceValues,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A language added to the instance while the text's jobs still run:
    its row is made at once (a row in work for the current text holds
    nothing back) and counted nothing -- the version was counted when its
    first row was written."""
    await instance_values(bio_translation_daily_versions=1)
    monkeypatch.setattr(settings, "languages", ("en", "ru"))
    m = await _master_id(client, db_session, 82625)
    await sweep_all()
    monkeypatch.setattr(settings, "languages", LANGS)
    await sweep_all()

    assert sorted(await _rows(m)) == list(LANGS)
    assert await _counter(m, KIND_BIO) == (TODAY(), 1)


async def test_the_rest_of_a_version_past_the_batch_is_not_counted(
    client: AsyncClient,
    db_session: AsyncSession,
    llm: FakeLlm,
    instance_values: InstanceValues,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """ПОВТОР: a batch of one cuts a version into three passes -- one unit,
    with the quota at 1 (each later pass finds the text on a row of his)."""
    await instance_values(bio_translation_daily_versions=1)
    monkeypatch.setattr(bio_translation, "_BATCH", 1)
    m = await _master_id(client, db_session, 82626)
    for _ in range(300):
        if len(await _rows(m)) == 3:
            break
        await bio_translation.sweep()

    assert sorted(await _rows(m)) == list(LANGS)
    assert await _counter(m, KIND_BIO) == (TODAY(), 1)


async def test_a_master_over_the_quota_takes_no_place_in_the_batch(
    client: AsyncClient,
    db_session: AsyncSession,
    llm: FakeLlm,
    instance_values: InstanceValues,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A batch of one, and the master FIRST in the sweep's order over his
    quota: the other master is still queued -- the quota is in the
    candidates' SQL, not a skip after the batch is chosen (M12: the first
    master would take the batch every pass, the second never queued)."""
    await instance_values(bio_translation_daily_versions=1)
    monkeypatch.setattr(bio_translation, "_BATCH", 1)
    a = await _master_id(client, db_session, 82627)
    b = await _master_id(client, db_session, 82628)
    first, second = sorted([a, b], key=UUID)
    await _set_counter(first, KIND_BIO, TODAY(), 1)
    for _ in range(10):
        await bio_translation.sweep()

    assert await _rows(first) == {}
    assert sorted(await _rows(second)) == list(LANGS)


async def test_each_text_seen_is_a_version_and_a_new_day_counts_anew(
    client: AsyncClient,
    db_session: AsyncSession,
    llm: FakeLlm,
    instance_values: InstanceValues,
) -> None:
    """A -> B -> A: three versions, three units, three keys per language;
    with the quota spent, a new UTC day lets the next text through and
    counts it 1 (M9)."""
    await instance_values(bio_translation_daily_versions=3)
    m = await _master_id(client, db_session, 82629)
    await _settle(llm, m, ALL_RU)
    await _set_bio(db_session, m, BIO_RU_2)
    await _settle(llm, m, ALL_RU_2)
    await _set_bio(db_session, m, BIO_RU)
    await _settle(llm, m, ALL_RU)
    assert await _counter(m, KIND_BIO) == (TODAY(), 3)
    assert len(set(await _keys(m))) == 9

    await _set_bio(db_session, m, BIO_RU_2)
    await sweep_all()
    assert len(await _keys(m)) == 9
    await _set_counter(m, KIND_BIO, TODAY() - timedelta(days=1), 3)
    await sweep_all()
    assert len(await _keys(m)) == 12
    assert await _counter(m, KIND_BIO) == (TODAY(), 1)


async def test_race_two_sweeps_count_one_version(
    client: AsyncClient,
    db_session: AsyncSession,
    llm: FakeLlm,
    instance_values: InstanceValues,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Two listeners in their short common window, both seeing the master
    as a candidate: the first holds his counter, his rows not yet written;
    the second waits on the counter. Released: the first writes the rows
    and counts the version; the second finds the text on his rows --
    nothing written, nothing counted. One unit, three jobs."""
    await instance_values(bio_translation_daily_versions=5)
    m = await _master_id(client, db_session, 82620)

    result = await race(
        monkeypatch,
        holder=bio_translation.queue_missing,
        pause_in=(bio_translation, "_carried"),
        pause="after",
        rival=bio_translation.queue_missing,
    )

    assert result.rival_waited
    assert_no_deadlock(result)
    assert result.holder.committed and result.rival.committed
    assert len(await _keys(m)) == 3
    assert await _counter(m, KIND_BIO) == (TODAY(), 1)


# ---------------------------------------------------------------------------
# 5. «О себе»: the stale row, the full batch (dispatcher's answer 22.12)
# ---------------------------------------------------------------------------


async def _age(master_id: str, by: timedelta) -> None:
    """Every row of the master last changed `by` ago, by the DB's clock."""
    async with get_session_factory()() as session:
        await session.execute(
            update(MasterBioTranslation)
            .where(MasterBioTranslation.master_id == UUID(master_id))
            .values(updated_at=func.now() - by)
        )
        await session.commit()


def _generations(rows: dict) -> dict[str, UUID]:
    return {locale: row.generation for locale, row in rows.items()}


async def test_a_row_in_work_past_48_hours_is_rewritten_free(
    client: AsyncClient,
    db_session: AsyncSession,
    llm: FakeLlm,
    instance_values: InstanceValues,
) -> None:
    """Rows in work for the current text, last changed 48 h + 1 s ago: their
    jobs never reached comms. The sweep rewrites them -- a new generation,
    attempt 1, a job each in the outbox -- counts nothing (the text is on
    his rows: counted when they were first written) and logs each rewrite:
    the lost key, the new key, the language, no text. Lost once more, they
    are rewritten again 48 h later: one job per language each 48 h."""
    await instance_values(bio_translation_daily_versions=1)
    m = await _master_id(client, db_session, 82620)
    await sweep_all()
    before = await _rows(m)
    lost = sorted(await _keys(m))
    await _age(m, timedelta(hours=48, seconds=1))

    with structlog.testing.capture_logs() as logs:
        await sweep_all()

    after = await _rows(m)
    assert all(after[k].generation != before[k].generation for k in LANGS)
    assert {(r.attempt, r.outcome) for r in after.values()} == {(1, None)}
    assert len(await _keys(m)) == 6
    assert await _counter(m, KIND_BIO) == (TODAY(), 1)
    stale = [e for e in logs if e["event"] == "bio_translation_stale_rewritten"]
    assert sorted(e["lost_key"] for e in stale) == lost
    assert sorted(e["locale"] for e in stale) == sorted(LANGS)
    for e in stale:
        assert e["key"] == bio_translation.job_key(
            UUID(m), e["locale"], after[e["locale"]].generation, 1
        )
        assert set(e) == {"event", "log_level", "lost_key", "key", "locale"}

    await _age(m, timedelta(hours=48, seconds=1))
    await sweep_all()
    assert len(await _keys(m)) == 9
    assert await _counter(m, KIND_BIO) == (TODAY(), 1)


async def test_a_row_in_work_short_of_48_hours_is_left_alone(
    client: AsyncClient,
    db_session: AsyncSession,
    llm: FakeLlm,
    instance_values: InstanceValues,
) -> None:
    """48 h - 1 s: the job may still run in comms -- the rows wait, nothing
    queued, nothing logged (the pair of the test above: the age is what
    rewrites)."""
    await instance_values(bio_translation_daily_versions=5)
    m = await _master_id(client, db_session, 82621)
    await sweep_all()
    before = await _rows(m)
    await _age(m, timedelta(hours=48) - timedelta(seconds=1))

    with structlog.testing.capture_logs() as logs:
        await sweep_all()

    assert _generations(await _rows(m)) == _generations(before)
    assert len(await _keys(m)) == 3
    assert not [e for e in logs if e["event"] == "bio_translation_stale_rewritten"]


async def test_a_late_outcome_of_a_stale_key_changes_nothing(
    client: AsyncClient,
    db_session: AsyncSession,
    llm: FakeLlm,
    instance_values: InstanceValues,
) -> None:
    """The lost job answers after all, once its row was rewritten: its key
    is not the row's -- nothing written."""
    await instance_values(bio_translation_daily_versions=5)
    m = await _master_id(client, db_session, 82622)
    await sweep_all()
    old = (await _keys(m))[0]
    await _age(m, timedelta(hours=48, seconds=1))
    await sweep_all()
    rewritten = await _rows(m)

    await ship_bio(llm)  # the lost job reaches comms after all
    llm.model(old, "ru", "late")
    outcome = bio_translation.parse_translation(
        await bio_translation.read_llm_job(old), "en"
    )
    async with get_session_factory()() as session, session.begin():
        assert await bio_translation.apply_outcome(session, old, outcome) is None
    await bio_translation.on_key(old)

    now = await _rows(m)
    assert _generations(now) == _generations(rewritten)
    assert {(r.attempt, r.outcome, r.translation) for r in now.values()} == {
        (1, None, None)
    }


async def test_a_stale_row_of_another_text_frees_the_master(
    client: AsyncClient,
    db_session: AsyncSession,
    llm: FakeLlm,
    instance_values: InstanceValues,
) -> None:
    """The text changed while a job was lost: the row in work held the
    master back; past 48 h he moves to the new text, every language --
    a new version, counted as any."""
    await instance_values(bio_translation_daily_versions=5)
    m = await _master_id(client, db_session, 82623)
    await _settle(llm, m, {"en": ALL_RU["en"], "ru": ALL_RU["ru"]})
    await _set_bio(db_session, m, BIO_RU_2)
    await sweep_all()
    assert await _counter(m, KIND_BIO) == (TODAY(), 1)

    await _age(m, timedelta(hours=48, seconds=1))
    await sweep_all()
    assert {r.source_digest for r in (await _rows(m)).values()} == {
        bio_translation.bio_digest(BIO_RU_2)
    }
    assert await _counter(m, KIND_BIO) == (TODAY(), 2)


async def test_a_full_batch_is_logged_and_a_short_one_is_not(
    client: AsyncClient,
    db_session: AsyncSession,
    llm: FakeLlm,
    instance_values: InstanceValues,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The trigger of the batch's KNOWN CEILING: a pass that meets exactly
    _BATCH candidates logs `bio_translation_batch_full` with the count
    alone; the pass after, with fewer, logs nothing."""
    await instance_values(bio_translation_daily_versions=5)
    monkeypatch.setattr(bio_translation, "_BATCH", 2)
    await _master_id(client, db_session, 82624)

    with structlog.testing.capture_logs() as full:
        await bio_translation.sweep()
    with structlog.testing.capture_logs() as short:
        await bio_translation.sweep()

    records = [e for e in full if e["event"] == "bio_translation_batch_full"]
    assert records == [
        {"event": "bio_translation_batch_full", "log_level": "info", "candidates": 2}
    ]
    assert not [e for e in short if e["event"] == "bio_translation_batch_full"]


# ---------------------------------------------------------------------------
# 6. The migration: up, down, up
# ---------------------------------------------------------------------------


async def test_the_migration_up_down_up(
    client: AsyncClient, db_session: AsyncSession, comms: FakeComms,
) -> None:
    """Up adds the two settings at their starts with their CHECKs, the
    counters' table and `quota` in the outcome's CHECK; down turns every
    `quota` row into `failed` -- a row stays, so no catch-up queues it, and
    an admin may retry -- leaves `failed` and a row in work as they were,
    and drops the rest; up again is the same. In one transaction rolled
    back: the suite's base is not touched."""
    spec = spec_from_file_location("be409", _REVISION)
    rev = module_from_spec(spec)
    spec.loader.exec_module(rev)
    assert rev.revision == "be409a1b2c3d"

    w = await _world(client, db_session)
    outcomes = {"quota": OUTCOME_QUOTA, "failed": "failed", "in_work": None}
    ids: dict[str, UUID] = {}
    async with get_session_factory()() as session:
        for name, outcome in outcomes.items():
            mid = uuid4()
            session.add(
                SupportTranslationJob(
                    support_thread_id=w.pointer_id,
                    comms_message_id=mid,
                    direction=TO_SUPPORT,
                    locale="en",
                    attempt=1,
                    job_key=translation.job_key(mid, "en", 1),
                    outcome=outcome,
                )
            )
            ids[name] = mid
        await session.commit()
    await _set_counter(w.user_id, KIND_SUPPORT, TODAY(), 1)

    read = (
        "SELECT comms_message_id, outcome FROM support_translation_jobs "
        "WHERE comms_message_id = ANY(:ids)"
    )
    columns = (
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_name = 'instance_settings' AND column_name IN "
        "('support_translation_daily_limit', 'bio_translation_daily_versions')"
    )
    table = "SELECT to_regclass('llm_daily_quotas') IS NOT NULL"
    starts = (
        "SELECT support_translation_daily_limit, bio_translation_daily_versions "
        "FROM instance_settings"
    )

    def outcomes_now(conn) -> dict[UUID, str | None]:
        return dict(conn.execute(text(read), {"ids": list(ids.values())}).all())

    def steps(conn) -> list:
        with Operations.context(MigrationContext.configure(conn)):
            rev.downgrade()
            down = (
                outcomes_now(conn),
                sorted(r[0] for r in conn.execute(text(columns))),
                conn.execute(text(table)).scalar_one(),
            )
            refused = conn.execute(
                text(
                    "SELECT count(*) FROM pg_constraint WHERE conname = "
                    "'ck_support_translation_jobs_outcome' AND "
                    "pg_get_constraintdef(oid) LIKE '%quota%'"
                )
            ).scalar_one()
            rev.upgrade()
            up = (
                outcomes_now(conn),
                sorted(r[0] for r in conn.execute(text(columns))),
                conn.execute(text(table)).scalar_one(),
                conn.execute(text(starts)).one(),
            )
            conn.execute(
                update(SupportTranslationJob)
                .where(SupportTranslationJob.comms_message_id == ids["failed"])
                .values(outcome=OUTCOME_QUOTA)
            )
            return [down, refused, up]

    async with get_engine().connect() as conn:
        tx = await conn.begin()
        try:
            down, refused, up = await conn.run_sync(steps)
        finally:
            await tx.rollback()

    assert down == (
        {ids["quota"]: "failed", ids["failed"]: "failed", ids["in_work"]: None},
        [],
        False,
    )
    assert refused == 0
    assert up == (
        {ids["quota"]: "failed", ids["failed"]: "failed", ids["in_work"]: None},
        ["bio_translation_daily_versions", "support_translation_daily_limit"],
        True,
        (50, 5),
    )
