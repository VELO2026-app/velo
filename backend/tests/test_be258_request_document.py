# =============================================================================
# VELO -- BE-258: the document of a method change-request
# =============================================================================
# Band 83015-83039 (the BE-375 handoff).
#
# A verified master uploads a draft the way a candidate does and sends it with
# his request; the request holds its id, the file and its review are BE-137's.
# =============================================================================
from collections.abc import AsyncGenerator
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.masters.documents_service as documents_service
import app.modules.masters.service as masters_service
from app.core.database import get_session_factory
from app.core.exceptions import NotFoundError
from app.modules.masters.models import MasterProfile
from app.modules.masters.service import submit_method_change_request
from app.modules.users.models import UserRole
from tests.be254_world import admin, person
from tests.be375_world import audits
from tests.helpers import full_cleanup_range
from tests.school_race_harness import assert_no_deadlock, race
from tests.test_be137_master_documents import (
    CAPTION,
    PDF,
    FakeStorage,
    _draft,
    _rows,
    _upload,
    bucket,  # noqa: F401 -- the storage of every test here
)

BAND_MIN, BAND_MAX = 83015, 83039

MINE = "/api/v1/masters/me/documents"
REQUEST = "/api/v1/masters/me/method-change-request"
QUEUE = "/api/v1/admin/masters/method-change-requests"


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


@pytest.fixture
async def boss(client: AsyncClient) -> dict:
    return await admin(client, BAND_MIN)


async def _master(client: AsyncClient, n: int) -> dict:
    return await person(
        client, BAND_MIN + n, f"M{n}", role=UserRole.MASTER,
        profile={"methods": ["Йога"]},
    )


@pytest.fixture
async def ira(client: AsyncClient) -> dict:
    return await _master(client, 1)


async def _submit(client: AsyncClient, who: dict, document_id=None, **more):
    body = {"proposed_methods": ["Йога", "Звук"], **more}
    if document_id is not None:
        body["document_id"] = str(document_id)
    return await client.post(REQUEST, headers=who["h"], json=body)


async def _queued(client: AsyncClient, boss: dict, who: dict) -> dict | None:
    resp = await client.get(QUEUE, headers=boss["h"], params={"limit": 100})
    assert resp.status_code == 200, resp.text
    found = [i for i in resp.json()["items"] if i["user_id"] == str(who["id"])]
    return found[0] if found else None


async def _decide(client: AsyncClient, boss: dict, who: dict, verdict: str):
    resp = await client.post(
        f"/api/v1/admin/masters/{who['id']}/method-change-request/{verdict}",
        headers=boss["h"],
        json={"reason": "blurred"} if verdict == "reject" else {},
    )
    assert resp.status_code == 200, resp.text


def _file(who: dict, doc: str) -> str:
    return f"/api/v1/admin/masters/{who['id']}/documents/{doc}/file"


# -- the way through ----------------------------------------------------------


async def test_a_master_sends_a_document_and_the_admin_opens_it(
    client: AsyncClient, boss: dict, ira: dict,
) -> None:
    doc = await _draft(client, ira)
    assert (await client.get(_file(ira, doc), headers=boss["h"])).status_code == 404

    sent = await _submit(client, ira, doc, comment="A new school")
    assert sent.status_code == 201, sent.text
    assert sent.json()["method_change_request"]["document_id"] == doc

    item = await _queued(client, boss, ira)
    assert item["comment"] == "A new school"
    document = item["document"]
    assert (document["id"], document["status"]) == (doc, "on_review")
    assert document["title"] == CAPTION["title"]
    assert document["institution"] == CAPTION["institution"]
    assert document["year"] == int(CAPTION["year"])
    assert document["content_type"] == "application/pdf"
    assert document["size_bytes"] == len(PDF)
    opened = await client.get(_file(ira, doc), headers=boss["h"])
    assert (opened.status_code, opened.content) == (200, PDF)

    [line] = await audits(ira)
    assert line.event == "master_method_change_requested"
    assert line.data["document_id"] == doc


async def test_a_request_without_a_document(
    client: AsyncClient, boss: dict, ira: dict,
) -> None:
    """None sent, and null sent; the draft that lies beside goes nowhere."""
    doc = await _draft(client, ira)
    sent = await client.post(
        REQUEST,
        headers=ira["h"],
        json={"proposed_methods": ["Звук"], "document_id": None},
    )
    assert sent.status_code == 201
    assert sent.json()["method_change_request"]["document_id"] is None
    assert (await _queued(client, boss, ira))["document"] is None
    [row] = await _rows(ira["id"])
    assert (str(row.id), row.submitted_at) == (doc, None)
    [line] = await audits(ira)
    assert "document_id" not in line.data


async def test_a_request_from_before_the_field(
    client: AsyncClient, boss: dict, ira: dict,
) -> None:
    async with get_session_factory()() as s:
        profile = await s.get(MasterProfile, ira["id"])
        data = {**profile.data}
        data["profile"] = {
            **data["profile"],
            "method_change_request": {
                "status": "pending",
                "proposed_methods": ["Звук"],
                "submitted_at": "2026-12-20T10:00:00+00:00",
            },
        }
        profile.set_jsonb("data", data)
        await s.commit()
    assert (await _queued(client, boss, ira))["document"] is None
    me = await client.get("/api/v1/masters/me", headers=ira["h"])
    assert me.json()["method_change_request"]["document_id"] is None


# -- what becomes of it -------------------------------------------------------


async def test_approved_the_document_stays_the_masters(
    client: AsyncClient, boss: dict, ira: dict,
) -> None:
    doc = await _draft(client, ira)
    await _submit(client, ira, doc)
    marked = await client.put(
        f"/api/v1/admin/masters/{ira['id']}/documents/{doc}/verified",
        headers=boss["h"],
        json={"verified": True},
    )
    assert marked.status_code == 200
    assert (await _queued(client, boss, ira))["document"]["status"] == "verified"
    await _decide(client, boss, ira, "approve")
    assert await _queued(client, boss, ira) is None
    listed = await client.get(MINE, headers=ira["h"])
    assert [(d["id"], d["status"]) for d in listed.json()["documents"]] == [
        (doc, "verified"),
    ]


async def test_refused_the_same_document_goes_again(
    client: AsyncClient, boss: dict, ira: dict,
) -> None:
    doc = await _draft(client, ira)
    await _submit(client, ira, doc)
    await _decide(client, boss, ira, "reject")
    me = await client.get("/api/v1/masters/me", headers=ira["h"])
    request = me.json()["method_change_request"]
    assert (request["status"], request["document_id"]) == ("rejected", doc)
    [before] = await _rows(ira["id"])
    assert (await _submit(client, ira, doc)).status_code == 201
    assert (await _queued(client, boss, ira))["document"]["id"] == doc
    [after] = await _rows(ira["id"])
    # Sent once: the day it was sent is the first one.
    assert after.submitted_at == before.submitted_at


async def test_what_is_sent_is_not_his_to_delete(
    client: AsyncClient, ira: dict, bucket: FakeStorage,  # noqa: F811
) -> None:
    """Pair: the draft beside it is."""
    sent, draft = await _draft(client, ira), await _draft(client, ira)
    await _submit(client, ira, sent)
    refused = await client.delete(f"{MINE}/{sent}", headers=ira["h"])
    assert (refused.status_code, refused.json()["error"]) == (409, "documents_locked")
    assert (await client.delete(f"{MINE}/{draft}", headers=ira["h"])).status_code == 204
    assert [str(r.id) for r in await _rows(ira["id"])] == [sent]
    assert len(bucket.objects) == 1


@pytest.mark.parametrize("replaced", [False, True])
async def test_a_document_the_admin_took_away(
    client: AsyncClient, boss: dict, ira: dict, replaced: bool,
) -> None:
    doc = await _draft(client, ira)
    await _submit(client, ira, doc)
    base = f"/api/v1/admin/masters/{ira['id']}/documents"
    if replaced:
        assert (
            await _upload(client, boss, url=base, replaces=doc)
        ).status_code == 201
    else:
        gone = await client.delete(f"{base}/{doc}", headers=boss["h"])
        assert gone.status_code == 204
    item = await _queued(client, boss, ira)
    assert item["document"] is None
    await _decide(client, boss, ira, "approve")


async def test_a_file_the_storage_lost(
    client: AsyncClient, boss: dict, ira: dict, bucket: FakeStorage,  # noqa: F811
) -> None:
    doc = await _draft(client, ira)
    await _submit(client, ira, doc)
    bucket.objects.clear()
    assert (await _queued(client, boss, ira))["document"]["id"] == doc
    opened = await client.get(_file(ira, doc), headers=boss["h"])
    assert (opened.status_code, opened.json()["error"]) == (
        404, "document_file_missing",
    )


# -- the refusals -------------------------------------------------------------


async def test_no_such_document_of_his_makes_no_request(
    client: AsyncClient, boss: dict, ira: dict,
) -> None:
    other = await _master(client, 2)
    theirs = await _draft(client, other)
    for doc in (theirs, uuid4()):
        resp = await _submit(client, ira, doc)
        assert (resp.status_code, resp.json()["error"]) == (404, "document_not_found")
    assert (await _submit(client, ira, "no-id")).status_code == 422
    assert await _queued(client, boss, ira) is None
    [row] = await _rows(other["id"])
    assert row.submitted_at is None
    assert (await _submit(client, ira)).status_code == 201


async def test_a_second_request_leaves_its_draft_a_draft(
    client: AsyncClient, boss: dict, ira: dict,
) -> None:
    first = await _draft(client, ira)
    await _submit(client, ira, first)
    second = await _draft(client, ira)
    resp = await _submit(client, ira, second)
    assert (resp.status_code, resp.json()["error"]) == (409, "method_change_pending")
    assert (await _queued(client, boss, ira))["document"]["id"] == first
    rows = {str(r.id): r.submitted_at for r in await _rows(ira["id"])}
    assert rows[first] is not None and rows[second] is None


@pytest.mark.parametrize(
    ("body", "code"),
    [
        (b"", "document_empty"),
        (b"GIF89a", "document_type_unsupported"),
        (PDF + b"0" * documents_service.MAX_FILE_BYTES, "document_too_large"),
    ],
    ids=["empty", "gif", "too-large"],
)
async def test_a_masters_wrong_file(
    client: AsyncClient, ira: dict, bucket: FakeStorage,  # noqa: F811
    body: bytes, code: str,
) -> None:
    resp = await _upload(client, ira, body)
    assert (resp.status_code, resp.json()["error"]) == (400, code)
    assert bucket.objects == {} and await _rows(ira["id"]) == []


async def test_a_masters_twenty_first_document(
    client: AsyncClient, ira: dict,
) -> None:
    for _ in range(documents_service.MAX_DOCUMENTS):
        await _draft(client, ira)
    resp = await _upload(client, ira)
    assert (resp.status_code, resp.json()["error"]) == (409, "documents_limit")


async def test_no_storage_no_draft(
    client: AsyncClient, ira: dict, bucket: FakeStorage,  # noqa: F811
) -> None:
    bucket.down = {"put"}
    resp = await _upload(client, ira)
    assert (resp.status_code, resp.json()["error"]) == (503, "storage_unavailable")
    assert await _rows(ira["id"]) == []


async def test_a_revoked_master_sends_nothing_and_his_request_waits(
    client: AsyncClient, boss: dict, ira: dict,
) -> None:
    doc = await _draft(client, ira)
    await _submit(client, ira, doc)
    revoked = await client.post(
        f"/api/v1/admin/masters/{ira['id']}/revoke", headers=boss["h"],
    )
    assert revoked.status_code == 200, revoked.text
    assert (await _submit(client, ira)).status_code == 403
    assert (await _queued(client, boss, ira))["document"]["id"] == doc


# -- the queue ----------------------------------------------------------------


async def test_each_request_has_its_own_document(
    client: AsyncClient, boss: dict,
) -> None:
    masters = [await _master(client, n) for n in (3, 4, 5)]
    docs = {}
    for who in masters[:2]:
        docs[str(who["id"])] = await _draft(client, who)
        await _submit(client, who, docs[str(who["id"])])
    await _submit(client, masters[2])
    for who in masters:
        document = (await _queued(client, boss, who))["document"]
        got = None if document is None else document["id"]
        assert got == docs.get(str(who["id"]))


# -- two at once --------------------------------------------------------------


def _sends(who: dict, doc: str):
    async def call(session: AsyncSession) -> None:
        await submit_method_change_request(
            who["id"], ["Звук"], session, document_id=UUID(doc),
        )

    return call


def _deletes_draft(who: dict, doc: str):
    """delete_draft without its own session and without the object."""

    async def call(session: AsyncSession) -> None:
        await documents_service._lock_person(session, who["id"])
        row = await documents_service._lock_document(session, who["id"], UUID(doc))
        if row.submitted_at is not None:
            raise AssertionError("sent")
        await session.delete(row)

    return call


async def test_the_request_against_the_deletion_of_its_draft(
    client: AsyncClient, boss: dict, ira: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The request is first: the deletion waits and finds the document sent."""
    doc = await _draft(client, ira)
    result = await race(
        monkeypatch,
        holder=_sends(ira, doc),
        pause_in=(masters_service, "record_audit"),
        rival=_deletes_draft(ira, doc),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed, result.holder.error
    assert isinstance(result.rival.error, AssertionError)
    assert (await _queued(client, boss, ira))["document"]["id"] == doc


async def test_the_deletion_of_a_draft_against_its_request(
    client: AsyncClient, boss: dict, ira: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    doc = await _draft(client, ira)
    result = await race(
        monkeypatch,
        holder=_deletes_draft(ira, doc),
        pause_in=(documents_service, "_lock_document"),
        rival=_sends(ira, doc),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed, result.holder.error
    assert isinstance(result.rival.error, NotFoundError)
    assert await _queued(client, boss, ira) is None


@pytest.mark.parametrize("request_first", [True, False])
async def test_a_resent_document_against_its_deletion_by_the_admin(
    client: AsyncClient, boss: dict, ira: dict,
    monkeypatch: pytest.MonkeyPatch, request_first: bool,
) -> None:
    """A document sent before: the admin's deletion takes its row alone."""
    doc = await _draft(client, ira)
    await _submit(client, ira, doc)
    await _decide(client, boss, ira, "reject")

    async def admin_deletes(session: AsyncSession) -> None:
        row = await documents_service._lock_sent_document(
            session, ira["id"], UUID(doc),
        )
        await session.delete(row)
        await session.flush()
        await documents_service.count_documents(session, ira["id"])

    result = await race(
        monkeypatch,
        holder=_sends(ira, doc) if request_first else admin_deletes,
        pause_in=(
            (masters_service, "record_audit")
            if request_first
            else (documents_service, "count_documents")
        ),
        rival=admin_deletes if request_first else _sends(ira, doc),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed, result.holder.error
    item = await _queued(client, boss, ira)
    if request_first:
        assert result.rival.committed, result.rival.error
        assert item["document"] is None
    else:
        assert isinstance(result.rival.error, NotFoundError)
        assert item is None
