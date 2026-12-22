# =============================================================================
# VELO -- Tests: auto-translation of a master's «О себе» (BE-394)
# =============================================================================
#
# telegram_id band: 82320-82359 (plan rule 6).
#
# The client reads «О себе» in the language of their interface: a stored
# translation made in advance (masters/bio_translation.py), the original
# while there is none. The listener's sweep queues the jobs; the outcome by
# key fills the rows; the page shows a row only when it was made for the
# text the profile holds now.
#
# comms is a FAKE here (FakeLlm): the read by key (core/llm.py read_llm_job)
# is the one seam this module reaches comms through. A job exists for it
# only once the test SHIPS it from the outbox -- comms takes jobs
# asynchronously; an unshipped key reads 404, in progress.
#
# The sweep runs over EVERY verified master of the database, not only this
# band's: the helpers count rows and jobs of this band's masters only, and
# the cleanup removes every row and job of this module (no other code
# writes them).
# =============================================================================
import json
from collections.abc import AsyncGenerator
from typing import Any
from uuid import UUID

import pytest
from fastapi import HTTPException
from httpx import AsyncClient
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import comms_listener
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.core.llm import BY_KEY_PATH
from app.modules.masters import bio_translation
from app.modules.masters.bio_translation_models import (
    OUTCOME_DECLINED,
    OUTCOME_EXHAUSTED,
    OUTCOME_NOT_NEEDED,
    OUTCOME_TEXT,
    MasterBioTranslation,
)
from app.modules.masters.models import MasterProfile
from app.modules.users.models import User
from tests import comms_shapes as shapes
from tests.be314_world import master, person, public_url
from tests.helpers import full_cleanup_range
from tests.school_race_harness import assert_no_deadlock, race

_TID_MIN = 82320
_TID_MAX = 82359

BIO_ME_URL = "/api/v1/masters/me/bio"
PREFIX = bio_translation.JOB_PREFIX
LANGS = ("en", "ru", "uk")

BIO_RU = "Практикую медитацию десять лет. Помогаю справиться с тревогой 🌿"
BIO_RU_2 = "Работаю с выгоранием и бессонницей."
EN = "I have practised meditation for ten years. I help with anxiety 🌿"
EN_2 = "I work with burnout and insomnia."
UK = "Практикую медитацію десять років. Допомагаю впоратися з тривогою 🌿"
UK_2 = "Працюю з вигоранням і безсонням."

# Every language of BIO_RU / BIO_RU_2 answered: a master's rows all done --
# since BE-409 the sweep moves him to a new text only then.
ALL_RU = {"en": ("ru", EN), "ru": ("ru", None), "uk": ("ru", UK)}
ALL_RU_2 = {"en": ("ru", EN_2), "ru": ("ru", None), "uk": ("ru", UK_2)}

pytestmark = pytest.mark.asyncio


# ---------------------------------------------------------------------------
# The fake comms: the read by key
# ---------------------------------------------------------------------------


class FakeLlm:
    def __init__(self) -> None:
        self.jobs: dict[str, dict[str, Any]] = {}
        self.reads: list[str] = []

    def model(
        self,
        key: str,
        source: str,
        translation: str | None = None,
        *,
        declined: bool = False,
    ) -> None:
        """The model answered for `key`, in the support translation's form."""
        content = json.dumps(
            {
                "source_language": source,
                "translation": translation,
                "declined": declined,
            }
        )
        body = {"choices": [{"finish_reason": "stop", "message": {"content": content}}]}
        self.jobs[key] |= {"status": "sent", "answer": json.dumps(body)}

    def unreadable(self, key: str) -> None:
        body = {"choices": [{"finish_reason": "stop", "message": {"content": "?"}}]}
        self.jobs[key] |= {"status": "sent", "answer": json.dumps(body)}

    def fail(self, key: str) -> None:
        self.jobs[key] |= {"status": "failed", "answer": None}

    async def __call__(
        self,
        method: str,
        path: str,
        *,
        params: dict | None = None,
        json: dict | None = None,
        forward_403: bool = False,
        idempotency_key: str | None = None,
    ) -> Any:
        assert (method, path) == ("GET", BY_KEY_PATH), (method, path)
        key = (params or {})["key"]
        self.reads.append(key)
        job = self.jobs.get(key)
        if job is None:
            raise HTTPException(404)
        answer = (
            shapes.answer("kept", job["answer"])
            if job.get("answer") is not None
            else shapes.answer("none")
        )
        return shapes.summary(key, job=shapes.job(job["status"], answer=answer))


async def _outbox(master_id: str | UUID | None = None) -> list[dict]:
    """The llm jobs of this module in the outbox -- of one master, or all."""
    like = f"{PREFIX}{master_id}:%" if master_id is not None else f"{PREFIX}%"
    async with get_session_factory()() as session:
        rows = (
            (
                await session.execute(
                    select(OutboxEvent)
                    .where(OutboxEvent.payload["idempotency_key"].astext.like(like))
                    .order_by(OutboxEvent.created_at)
                )
            )
            .scalars()
            .all()
        )
    return [dict(r.payload) for r in rows]


async def _keys(master_id: str | UUID) -> list[str]:
    return [p["idempotency_key"] for p in await _outbox(master_id)]


async def ship(fake: FakeLlm) -> None:
    """What the relay and comms' intake would do: every job in the outbox
    becomes a job comms knows, pending."""
    for payload in await _outbox():
        fake.jobs.setdefault(
            payload["idempotency_key"], {"status": "pending", "answer": None}
        )


async def _rows(master_id: str | UUID) -> dict[str, MasterBioTranslation]:
    async with get_session_factory()() as session:
        rows = (
            (
                await session.execute(
                    select(MasterBioTranslation).where(
                        MasterBioTranslation.master_id == UUID(str(master_id)),
                    )
                )
            )
            .scalars()
            .all()
        )
    return {r.locale: r for r in rows}


def _key(row: MasterBioTranslation) -> str:
    return bio_translation.job_key(
        row.master_id, row.locale, row.generation, row.attempt
    )


async def sweep_all() -> None:
    """The listener's sweep, pass after pass, until a pass queues nothing
    (other bands' masters may share the batch)."""
    for _ in range(50):
        before = len(await _outbox())
        await bio_translation.sweep()
        if len(await _outbox()) == before:
            return


async def _key_of(master_id: str | UUID, locale: str) -> str:
    return _key((await _rows(master_id))[locale])


async def _settle(
    fake: FakeLlm, master_id: str | UUID, answers: dict[str, tuple]
) -> None:
    """Sweep, ship, answer each language as given, read the outcomes."""
    await sweep_all()
    await ship(fake)
    for locale, answer in answers.items():
        key = await _key_of(master_id, locale)
        fake.model(key, *answer)
        await bio_translation.on_key(key)


async def _viewer(
    client: AsyncClient, db_session: AsyncSession, tid: int, language: str
) -> dict:
    who = await person(client, tid, "Viewer")
    user = await db_session.get(User, UUID(who["id"]))
    user.language = language
    await db_session.commit()
    return who


async def _page(client: AsyncClient, viewer: dict, master_id: str) -> dict:
    resp = await client.get(public_url(master_id), headers=viewer["h"])
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _set_bio(db_session: AsyncSession, master_id: str, bio: Any) -> None:
    """A writer outside the master's route (the admin's edit, the seed):
    the stored data, rewritten."""
    db_session.expire_all()
    profile = await db_session.get(MasterProfile, UUID(master_id))
    data = json.loads(json.dumps(profile.data))
    data["profile"]["bio"] = bio
    profile.data = data
    await db_session.commit()


async def _clean(session: AsyncSession) -> None:
    await full_cleanup_range(session, _TID_MIN, _TID_MAX, delete_users=True)
    await session.execute(delete(MasterBioTranslation))
    await session.execute(
        delete(OutboxEvent).where(
            OutboxEvent.payload["idempotency_key"].astext.like(f"{PREFIX}%")
        )
    )
    await session.commit()


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await _clean(db_session)
    yield
    await _clean(db_session)


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> FakeLlm:
    llm = FakeLlm()
    monkeypatch.setattr("app.core.llm.comms_request", llm)
    monkeypatch.setattr(settings, "option_llm", True)
    monkeypatch.setattr(settings, "languages", LANGS)
    monkeypatch.setattr(settings, "default_language", "en")
    return llm


# ---------------------------------------------------------------------------
# 1. The digest
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bio",
    [
        "Практикую медитацию",
        "Помогаю 🌿🧘‍♀️ с тревогой",
        "Line one\nрядок два 👩🏽‍⚕️ — «цитата»",
    ],
    ids=["cyrillic", "emoji", "mixed"],
)
async def test_t14_the_python_digest_is_the_sql_digest(
    db_session: AsyncSession, bio: str
) -> None:
    """T14: one formula on both sides -- the sweep compares in SQL, the page
    and the retry in Python. Cyrillic, emoji (with joiners and modifiers),
    a line break: every one equal, and 64 hex characters."""
    sql = (
        await db_session.execute(
            text(
                "SELECT "
                + bio_translation._DIGEST_SQL.format(value="CAST(:bio AS text)")
            ),
            {"bio": bio},
        )
    ).scalar_one()
    assert sql == bio_translation.bio_digest(bio)
    assert len(sql) == 64


async def test_t14_the_sweep_stores_the_digest_the_page_computes(
    client: AsyncClient, db_session: AsyncSession, fake: FakeLlm
) -> None:
    """T14, through the json path: the text read out of data.profile.bio in
    SQL digests as the text the page reads in Python."""
    m = await master(client, db_session, 82321, bio=BIO_RU)
    await sweep_all()
    rows = await _rows(m["id"])
    assert sorted(rows) == list(LANGS)
    assert {r.source_digest for r in rows.values()} == {
        bio_translation.bio_digest(BIO_RU)
    }


# ---------------------------------------------------------------------------
# 2. The sweep
# ---------------------------------------------------------------------------


async def test_t6_one_job_per_master_and_language(
    client: AsyncClient, db_session: AsyncSession, fake: FakeLlm
) -> None:
    """T6: a job per (master, language), its letter and type; a second sweep
    queues none; the upsert for the same text writes nothing (M8 -- the
    guard against two sweeps at once, the race harness below runs it)."""
    m = await master(client, db_session, 82322, bio=BIO_RU)
    await sweep_all()
    jobs = await _outbox(m["id"])
    assert len(jobs) == 3
    rows = await _rows(m["id"])
    assert sorted(p["idempotency_key"] for p in jobs) == sorted(
        _key(r) for r in rows.values()
    )
    for payload in jobs:
        assert payload["type"] == "masters.translate_bio"
        messages = payload["llm"]["messages"]
        assert [m_["role"] for m_ in messages] == ["system", "user"]
        assert messages[1]["content"] == BIO_RU
        assert payload["llm"]["params"] == {"temperature": 0}
    assert all(
        (r.attempt, r.outcome, r.translation) == (1, None, None) for r in rows.values()
    )

    await bio_translation.sweep()
    assert len(await _outbox(m["id"])) == 3

    async with get_session_factory()() as session, session.begin():
        again = await bio_translation._write_row(
            session,
            master_id=UUID(m["id"]),
            locale="en",
            digest=bio_translation.bio_digest(BIO_RU),
        )
    assert again is None
    assert (await _rows(m["id"]))["en"].generation == rows["en"].generation


async def test_the_sweep_moves_on_past_its_batch(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeLlm,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """M3: a pass takes at most _BATCH candidates, and the next pass takes
    the next ones -- only because a row already made for the text is not a
    candidate. Without that check the first batch is chosen again every
    pass, and whatever lies past it is never queued."""
    monkeypatch.setattr(bio_translation, "_BATCH", 1)
    m = await master(client, db_session, 82323, bio=BIO_RU)
    for _ in range(300):
        if len(await _rows(m["id"])) == 3:
            break
        await bio_translation.sweep()
    assert sorted(await _rows(m["id"])) == list(LANGS)
    assert len(await _outbox(m["id"])) == 3


@pytest.mark.parametrize("status", ["pending", "rejected", "suspended"])
async def test_t7_only_a_verified_master_is_translated(
    client: AsyncClient, db_session: AsyncSession, fake: FakeLlm, status: str
) -> None:
    """T7 (M4): an application, a rejected one, a suspended master -- no
    row, no job."""
    m = await master(client, db_session, 82324, bio=BIO_RU)
    profile = await db_session.get(MasterProfile, UUID(m["id"]))
    profile.data = {**profile.data, "account": {"status": status}}
    await db_session.commit()
    await sweep_all()
    assert await _rows(m["id"]) == {}
    assert await _outbox(m["id"]) == []


@pytest.mark.parametrize("bio", [None, ""])
async def test_t13_no_text_nothing_queued_nothing_shown(
    client: AsyncClient, db_session: AsyncSession, fake: FakeLlm, bio: str | None
) -> None:
    """T13: «О себе» null (or an empty string, which no writer stores, and
    no key at all below) -- nothing queued, the page says null."""
    m = await master(client, db_session, 82325, bio=bio)
    bare = await master(client, db_session, 82326)
    await sweep_all()
    assert await _rows(m["id"]) == {} and await _rows(bare["id"]) == {}
    viewer = await _viewer(client, db_session, 82340, "en")
    page = await _page(client, viewer, m["id"])
    assert page["bio"] == bio and page["bio_translated"] is None
    assert (await _page(client, viewer, bare["id"]))["bio_translated"] is None


async def test_t8_llm_off_queues_nothing_and_still_shows(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeLlm,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """T8 (M5): with the option `llm` off the sweep queues nothing; a
    translation stored before is still shown."""
    done = await master(client, db_session, 82327, bio=BIO_RU)
    await _settle(fake, done["id"], {"en": ("ru", EN)})
    monkeypatch.setattr(settings, "option_llm", False)

    fresh = await master(client, db_session, 82328, bio=BIO_RU_2)
    await bio_translation.sweep()
    assert await _rows(fresh["id"]) == {}
    assert await _outbox(fresh["id"]) == []

    viewer = await _viewer(client, db_session, 82341, "en")
    assert (await _page(client, viewer, done["id"]))["bio_translated"] == EN


async def test_t16_a_language_added_and_llm_turned_on_later(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeLlm,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """T16: a text written while `llm` was off is queued once it is on; a
    language added to the instance later is queued alone -- the rows of the
    others stay as they are."""
    monkeypatch.setattr(settings, "option_llm", False)
    monkeypatch.setattr(settings, "languages", ("en", "ru"))
    m = await master(client, db_session, 82329, bio=BIO_RU)
    await bio_translation.sweep()
    assert await _rows(m["id"]) == {}

    monkeypatch.setattr(settings, "option_llm", True)
    await sweep_all()
    before = await _rows(m["id"])
    assert sorted(before) == ["en", "ru"]

    monkeypatch.setattr(settings, "languages", LANGS)
    await sweep_all()
    after = await _rows(m["id"])
    assert sorted(after) == list(LANGS)
    assert {k: after[k].generation for k in before} == {
        k: r.generation for k, r in before.items()
    }
    assert len(await _outbox(m["id"])) == 3


async def test_a_text_that_comes_back_gets_a_new_key(
    client: AsyncClient, db_session: AsyncSession, fake: FakeLlm
) -> None:
    """A -> B -> A: the row is rewritten each time, and the A of the end
    gets a key of its own -- not the first A's, whose answer comms may
    have purged by then (BE-394 gate, the key's form).

    Each text's jobs are answered before the next text: BE-409 rewrites no
    row in work, and moves a master to a new text only when no row of his
    waits for an old one. Before BE-409 the rows were rewritten in work,
    and this test changed the text under unanswered jobs; the property --
    three texts, three keys of their own -- is the same."""
    m = await master(client, db_session, 82330, bio=BIO_RU)
    await _settle(fake, m["id"], ALL_RU)
    first = await _key_of(m["id"], "en")
    await _set_bio(db_session, m["id"], BIO_RU_2)
    await _settle(fake, m["id"], ALL_RU_2)
    second = await _key_of(m["id"], "en")
    await _set_bio(db_session, m["id"], BIO_RU)
    await _settle(fake, m["id"], ALL_RU)
    third = await _key_of(m["id"], "en")
    assert len({first, second, third}) == 3
    keys = await _keys(m["id"])
    assert len(keys) == len(set(keys)) == 9


# ---------------------------------------------------------------------------
# 3. The outcome and the page
# ---------------------------------------------------------------------------


async def test_t1_the_translation_comes_with_the_original(
    client: AsyncClient, db_session: AsyncSession, fake: FakeLlm
) -> None:
    """T1: a translation into the viewer's language -> bio_translated is
    it, bio the master's own text. Each language reads its own row."""
    m = await master(client, db_session, 82331, bio=BIO_RU)
    await _settle(fake, m["id"], {"en": ("ru", EN), "uk": ("ru", UK)})
    rows = await _rows(m["id"])
    assert (rows["en"].outcome, rows["en"].translation) == (OUTCOME_TEXT, EN)

    for tid, language, shown in ((82342, "en", EN), (82343, "uk", UK)):
        viewer = await _viewer(client, db_session, tid, language)
        page = await _page(client, viewer, m["id"])
        assert page["bio"] == BIO_RU
        assert page["bio_translated"] == shown


async def test_t2_a_text_already_in_the_language_is_not_translated(
    client: AsyncClient, db_session: AsyncSession, fake: FakeLlm
) -> None:
    """T2: the model found the text in the viewer's language -> not_needed,
    null; the original is the text to read."""
    m = await master(client, db_session, 82332, bio=BIO_RU)
    await _settle(fake, m["id"], {"ru": ("ru", None)})
    assert (await _rows(m["id"]))["ru"].outcome == OUTCOME_NOT_NEEDED
    viewer = await _viewer(client, db_session, 82344, "ru")
    page = await _page(client, viewer, m["id"])
    assert (page["bio"], page["bio_translated"]) == (BIO_RU, None)


async def test_t3_a_job_in_progress_shows_the_original(
    client: AsyncClient, db_session: AsyncSession, fake: FakeLlm
) -> None:
    """T3: queued and not shipped (comms reads 404), shipped and pending --
    the row waits, the page says null."""
    m = await master(client, db_session, 82333, bio=BIO_RU)
    await sweep_all()
    key = await _key_of(m["id"], "en")
    await bio_translation.on_key(key)  # not shipped yet: 404
    await ship(fake)
    await bio_translation.on_key(key)  # pending
    row = (await _rows(m["id"]))["en"]
    assert (row.attempt, row.outcome) == (1, None)
    viewer = await _viewer(client, db_session, 82345, "en")
    assert (await _page(client, viewer, m["id"]))["bio_translated"] is None


async def test_t4_a_changed_text_hides_the_old_translation(
    client: AsyncClient, db_session: AsyncSession, fake: FakeLlm
) -> None:
    """T4 (M1): the master changes his text while the translation of the
    old one lies in the row -> null at once; after the sweep and the new
    outcome -> the translation of the new text.

    Every language is answered, not only `en`: since BE-409 a master with
    a row in work for an old text is not moved to a new one until it ends
    (masters/bio_translation.py header) -- the unanswered `ru` and `uk`
    would hold the new text back."""
    m = await master(client, db_session, 82334, bio=BIO_RU)
    await _settle(fake, m["id"], ALL_RU)
    viewer = await _viewer(client, db_session, 82346, "en")
    assert (await _page(client, viewer, m["id"]))["bio_translated"] == EN

    resp = await client.patch(BIO_ME_URL, headers=m["h"], json={"bio": BIO_RU_2})
    assert resp.status_code == 200, resp.text
    page = await _page(client, viewer, m["id"])
    assert (page["bio"], page["bio_translated"]) == (BIO_RU_2, None)

    await _settle(fake, m["id"], ALL_RU_2)
    page = await _page(client, viewer, m["id"])
    assert (page["bio"], page["bio_translated"]) == (BIO_RU_2, EN_2)


async def test_t5_a_late_outcome_of_the_old_text_changes_nothing(
    client: AsyncClient, db_session: AsyncSession, fake: FakeLlm
) -> None:
    """T5 (M2): the old text's job ended and was written, the text changed
    and the sweep rewrote the row; the old key is then read once more (a
    late push, the changes feed) -- its outcome is not the row's, it is
    not written.

    Before BE-409 the sweep rewrote a row still in work, and the old job
    ended for the first time after the rewrite. A row in work is no longer
    rewritten (В6), so that order is out of reach; a second read of an
    ended key is the late outcome that still can come."""
    m = await master(client, db_session, 82335, bio=BIO_RU)
    await _settle(fake, m["id"], ALL_RU)
    old = await _key_of(m["id"], "en")
    await _set_bio(db_session, m["id"], BIO_RU_2)
    await sweep_all()
    new_row = (await _rows(m["id"]))["en"]
    assert _key(new_row) != old

    outcome = bio_translation.parse_translation(
        await bio_translation.read_llm_job(old), "en"
    )
    async with get_session_factory()() as session, session.begin():
        assert await bio_translation.apply_outcome(session, old, outcome) is None
    row = (await _rows(m["id"]))["en"]
    assert (row.generation, row.attempt, row.outcome, row.translation) == (
        new_row.generation,
        1,
        None,
        None,
    )
    assert row.source_digest == bio_translation.bio_digest(BIO_RU_2)


@pytest.mark.parametrize(
    ("language", "row"), [("de", "en"), ("uk-UA", "uk"), ("RU", "ru")]
)
async def test_t9_the_viewer_language_goes_through_language_of(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeLlm,
    language: str,
    row: str,
) -> None:
    """T9 (M7): a language the instance does not have -> its default
    language; a tag or an upper-case code -> its language."""
    m = await master(client, db_session, 82336, bio=BIO_RU)
    await _settle(
        fake, m["id"], {"en": ("ru", EN), "uk": ("ru", UK), "ru": ("ru", None)}
    )
    viewer = await _viewer(client, db_session, 82347, language)
    expected = {"en": EN, "uk": UK, "ru": None}[row]
    assert (await _page(client, viewer, m["id"]))["bio_translated"] == expected


@pytest.mark.parametrize("end", ["unreadable", "fail"])
async def test_t10_t11_two_ends_without_an_answer_close_the_row(
    client: AsyncClient, db_session: AsyncSession, fake: FakeLlm, end: str
) -> None:
    """T10 / T11 (M6): an unreadable answer, or a job that failed -> attempt
    2 under a key of its own, the same text; the second such end -> the
    row is closed (exhausted), the sweep leaves it, the page says null."""
    m = await master(client, db_session, 82337, bio=BIO_RU)
    await sweep_all()
    await ship(fake)
    first = await _key_of(m["id"], "en")
    getattr(fake, end)(first)
    await bio_translation.on_key(first)

    row = (await _rows(m["id"]))["en"]
    assert (row.attempt, row.outcome) == (2, None)
    second = _key(row)
    assert second != first and second in await _keys(m["id"])
    retry = next(p for p in await _outbox(m["id"]) if p["idempotency_key"] == second)
    assert retry["llm"]["messages"][1]["content"] == BIO_RU

    await ship(fake)
    getattr(fake, end)(second)
    await bio_translation.on_key(second)
    row = (await _rows(m["id"]))["en"]
    assert (row.attempt, row.outcome, row.translation) == (2, OUTCOME_EXHAUSTED, None)

    count = len(await _outbox(m["id"]))
    await sweep_all()
    assert len(await _outbox(m["id"])) == count
    viewer = await _viewer(client, db_session, 82348, "en")
    assert (await _page(client, viewer, m["id"]))["bio_translated"] is None


async def test_t12_declined_closes_the_row_at_once(
    client: AsyncClient, db_session: AsyncSession, fake: FakeLlm
) -> None:
    """T12: the model said it cannot -> closed at the first attempt, no
    retry, the sweep leaves it, null."""
    m = await master(client, db_session, 82338, bio=BIO_RU)
    await sweep_all()
    await ship(fake)
    key = await _key_of(m["id"], "en")
    fake.model(key, "ru", None, declined=True)
    await bio_translation.on_key(key)
    row = (await _rows(m["id"]))["en"]
    assert (row.attempt, row.outcome) == (1, OUTCOME_DECLINED)
    count = len(await _outbox(m["id"]))
    await sweep_all()
    assert len(await _outbox(m["id"])) == count
    viewer = await _viewer(client, db_session, 82349, "en")
    assert (await _page(client, viewer, m["id"]))["bio_translated"] is None


async def test_t15_the_same_outcome_twice_is_written_once(
    client: AsyncClient, db_session: AsyncSession, fake: FakeLlm
) -> None:
    """T15: a push and the feed (or resume) bring the same key twice: the
    second finds the row closed and does not even read the job."""
    m = await master(client, db_session, 82339, bio=BIO_RU)
    await _settle(fake, m["id"], {"en": ("ru", EN)})
    key = await _key_of(m["id"], "en")
    before = (await _rows(m["id"]))["en"]
    reads = len(fake.reads)

    await bio_translation.on_key(key)
    assert len(fake.reads) == reads
    after = (await _rows(m["id"]))["en"]
    assert (after.outcome, after.translation, after.updated_at) == (
        before.outcome,
        before.translation,
        before.updated_at,
    )
    # And past the peek, under the lock: nothing either.
    outcome = bio_translation.parse_translation(
        await bio_translation.read_llm_job(key), "en"
    )
    async with get_session_factory()() as session, session.begin():
        assert await bio_translation.apply_outcome(session, key, outcome) is None


@pytest.mark.parametrize("now", [BIO_RU_2, None], ids=["changed", "emptied"])
async def test_the_text_changed_between_attempts_is_not_retried(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeLlm,
    now: str | None,
) -> None:
    """M9: attempt 1 ends without an answer after the master changed (or
    emptied) the text. Attempt 2 would send the NEW text under the OLD
    text's digest -- a translation the page would show for a text it is
    not of. The row is void instead: dropped, so resume reads its dead key
    no more, and the sweep makes the row again for whatever text is there
    (none for an emptied one).

    `ru` and `uk` are answered first: since BE-409 a row of theirs still
    waiting for the old text would hold the master back from the new one
    (masters/bio_translation.py header), and `en` would not be made again
    until they end."""
    m = await master(client, db_session, 82350, bio=BIO_RU)
    await _settle(fake, m["id"], {"ru": ALL_RU["ru"], "uk": ALL_RU["uk"]})
    first = await _key_of(m["id"], "en")
    await _set_bio(db_session, m["id"], now)
    fake.unreadable(first)
    await bio_translation.on_key(first)

    assert "en" not in await _rows(m["id"])
    assert not any(k.endswith(":2") for k in await _keys(m["id"]))

    await sweep_all()
    rows = await _rows(m["id"])
    if now is None:
        assert rows.get("en") is None
    else:
        assert rows["en"].source_digest == bio_translation.bio_digest(now)
        assert _key(rows["en"]) != first
    reads = len(fake.reads)
    await bio_translation.resume()
    assert first not in fake.reads[reads:]


async def test_resume_reads_what_waits_even_with_llm_off(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeLlm,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A push lost, the option turned off after the job was queued: resume
    reads the waiting row by its key and writes the outcome."""
    m = await master(client, db_session, 82351, bio=BIO_RU)
    await sweep_all()
    await ship(fake)
    key = await _key_of(m["id"], "en")
    fake.model(key, "ru", EN)
    monkeypatch.setattr(settings, "option_llm", False)
    await bio_translation.resume()
    assert key in fake.reads
    row = (await _rows(m["id"]))["en"]
    assert (row.outcome, row.translation) == (OUTCOME_TEXT, EN)


async def test_t18_the_prefix_is_claimed_and_overlaps_none() -> None:
    """T18: the listener hands our keys to this module, once; no other
    prefix is a prefix of ours or ours of it (register refuses that at
    import -- this says the import happened)."""
    handler = comms_listener.handler_for(f"{PREFIX}x")
    assert handler is not None and handler.on_key is bio_translation.on_key
    mine = [h for h in comms_listener._HANDLERS if h.prefix == PREFIX]
    assert len(mine) == 1
    for other in comms_listener._HANDLERS:
        if other.prefix != PREFIX:
            assert not other.prefix.startswith(PREFIX)
            assert not PREFIX.startswith(other.prefix)
    assert bio_translation.parse_job_key(f"{PREFIX}x") is None
    assert bio_translation.parse_job_key("llm-support-tr:a:b:c") is None


# ---------------------------------------------------------------------------
# 4. The race harness: the outcome by key against the sweep (С3)
# ---------------------------------------------------------------------------


class _Hook:
    """A pause point the sweep reaches only for THIS band's master: the
    sweep runs over every verified master of the database, and the race
    must stop it at our row, not at someone else's."""

    write_mine: Any = None


def _route_writes_of(monkeypatch: pytest.MonkeyPatch, master_id: str) -> _Hook:
    real = bio_translation._write_row
    hook = _Hook()

    async def write_mine(session: AsyncSession, **kwargs: Any) -> UUID | None:
        return await real(session, **kwargs)

    async def routed(session: AsyncSession, **kwargs: Any) -> UUID | None:
        if kwargs["master_id"] == UUID(master_id):
            return await hook.write_mine(session, **kwargs)
        return await real(session, **kwargs)

    hook.write_mine = write_mine
    monkeypatch.setattr(bio_translation, "_write_row", routed)
    return hook


async def _changed_after_ship(
    client: AsyncClient, db_session: AsyncSession, fake: FakeLlm, tid: int
) -> tuple[dict, str, Any]:
    """A master whose `en` job of text A answered, and whose text is B by
    now: the outcome as on_key would have read it before its lock. `ru`
    and `uk` have ended already, so `en` is the one row in work."""
    m = await master(client, db_session, tid, bio=BIO_RU)
    await _settle(fake, m["id"], {"ru": ALL_RU["ru"], "uk": ALL_RU["uk"]})
    key = await _key_of(m["id"], "en")
    fake.model(key, "ru", EN)
    await _set_bio(db_session, m["id"], BIO_RU_2)
    outcome = bio_translation.parse_translation(
        await bio_translation.read_llm_job(key), "en"
    )
    return m, key, outcome


async def test_race_the_outcome_holds_the_row_and_the_sweep_passes_it_by(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeLlm,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The outcome of text A holds the row's lock; the sweep, seeing text
    B, finds the row still in work for A and passes the master by -- it
    neither waits on the row nor writes it (BE-409, В6). Released: A's
    outcome is written once; the next sweep rewrites the row for B -- in
    work, a new key, one job.

    Before BE-409 the sweep took the row in work as a candidate, ran into
    the outcome's lock and waited, and rewrote the row once released --
    the race this test built then. A row in work is no candidate now, so
    the two do not meet: the sweep must NOT wait here (M4 of the BE-409
    gate: a sweep that rewrites a row in work waits, and is red)."""
    m, key, outcome = await _changed_after_ship(client, db_session, fake, 82352)

    result = await race(
        monkeypatch,
        holder=lambda s: bio_translation.apply_outcome(s, key, outcome),
        pause_in=(bio_translation, "_locked_row"),
        pause="after",
        rival=bio_translation.queue_missing,
    )

    assert not result.rival_waited
    assert_no_deadlock(result)
    assert result.holder.committed and result.rival.committed
    assert result.holder.result == OUTCOME_TEXT
    done = (await _rows(m["id"]))["en"]
    assert (done.outcome, done.translation) == (OUTCOME_TEXT, EN)
    assert done.source_digest == bio_translation.bio_digest(BIO_RU)
    assert [k for k in await _keys(m["id"]) if ":en:" in k] == [key]

    await sweep_all()
    row = (await _rows(m["id"]))["en"]
    assert row.source_digest == bio_translation.bio_digest(BIO_RU_2)
    assert (row.attempt, row.outcome, row.translation) == (1, None, None)
    assert _key(row) != key
    en_keys = [k for k in await _keys(m["id"]) if ":en:" in k]
    assert en_keys == [key, _key(row)]


async def test_race_the_sweep_holds_the_row_and_the_old_outcome_is_dropped(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeLlm,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A's outcome was written by one reader of its key; the sweep has
    rewritten the row for B and holds it; a second reader of A's key (a
    push and the changes feed, read at once) runs into it and waits.
    Released: the row is no longer A's -- the outcome writes nothing. No
    deadlock.

    Before BE-409 the sweep rewrote the row while A's job was still in
    work, so A's FIRST outcome met it. A row in work is no longer
    rewritten (В6): the row is A's until A's outcome is written, and only a
    second read of the same key can come after the rewrite."""
    m, key, outcome = await _changed_after_ship(client, db_session, fake, 82353)
    async with get_session_factory()() as session, session.begin():
        written = await bio_translation.apply_outcome(session, key, outcome)
    assert written == OUTCOME_TEXT
    hook = _route_writes_of(monkeypatch, m["id"])

    result = await race(
        monkeypatch,
        holder=bio_translation.queue_missing,
        pause_in=(hook, "write_mine"),
        pause="after",
        rival=lambda s: bio_translation.apply_outcome(s, key, outcome),
    )

    assert result.rival_waited
    assert_no_deadlock(result)
    assert result.holder.committed and result.rival.committed
    assert result.rival.result is None
    row = (await _rows(m["id"]))["en"]
    assert row.source_digest == bio_translation.bio_digest(BIO_RU_2)
    assert (row.attempt, row.outcome, row.translation) == (1, None, None)


async def test_race_two_sweeps_queue_one_job(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeLlm,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Two listeners in their short common window: both sweeps see the row
    missing; the second waits on the first's insert, then finds the row
    made for the same text -- nothing to write, nothing to queue (M8)."""
    m = await master(client, db_session, 82354, bio=BIO_RU)
    hook = _route_writes_of(monkeypatch, m["id"])

    result = await race(
        monkeypatch,
        holder=bio_translation.queue_missing,
        pause_in=(hook, "write_mine"),
        pause="after",
        rival=bio_translation.queue_missing,
    )

    assert result.rival_waited
    assert_no_deadlock(result)
    assert result.holder.committed and result.rival.committed
    assert sorted(await _rows(m["id"])) == list(LANGS)
    assert len(await _keys(m["id"])) == 3


async def test_race_the_void_outcome_holds_the_row_and_the_sweep_waits_for_it(
    client: AsyncClient,
    db_session: AsyncSession,
    fake: FakeLlm,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Attempt 1 of text A ends without an answer after the text became B:
    the outcome holds the row's lock and drops the row (void); the sweep,
    seeing B, finds the row still in work for A and passes the master by
    -- no wait, no write. Released: the delete commits; the next sweep
    makes the row anew for B -- a new generation, attempt 1, one job; no
    attempt 2 of A. No deadlock.

    Before BE-409 the sweep took the row in work as a candidate, waited on
    the void's lock and inserted once the delete committed, in the same
    pass. A row in work is no candidate now (В6): the two do not meet, and
    the row is made again one pass later."""
    m = await master(client, db_session, 82355, bio=BIO_RU)
    await _settle(fake, m["id"], {"ru": ALL_RU["ru"], "uk": ALL_RU["uk"]})
    key = await _key_of(m["id"], "en")
    fake.unreadable(key)
    await _set_bio(db_session, m["id"], BIO_RU_2)
    outcome = bio_translation.parse_translation(
        await bio_translation.read_llm_job(key), "en"
    )

    result = await race(
        monkeypatch,
        holder=lambda s: bio_translation.apply_outcome(s, key, outcome),
        pause_in=(bio_translation, "_locked_row"),
        pause="after",
        rival=bio_translation.queue_missing,
    )

    assert not result.rival_waited
    assert_no_deadlock(result)
    assert result.holder.committed and result.rival.committed
    assert result.holder.result == "void"
    assert "en" not in await _rows(m["id"])

    await sweep_all()
    row = (await _rows(m["id"]))["en"]
    assert row.source_digest == bio_translation.bio_digest(BIO_RU_2)
    assert (row.attempt, row.outcome, row.translation) == (1, None, None)
    en_keys = [k for k in await _keys(m["id"]) if ":en:" in k]
    assert en_keys == [key, _key(row)]
