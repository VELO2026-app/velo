# =============================================================================
# VELO -- BE-137 + BE-338: a master's education documents -- the upload, the
# application, the admin's review, what a client sees
# =============================================================================
# telegram_id band: 82640-82719 (the plan's band for the delivery).
#
# The gate's grid, a test for each cell:
#   1. the file: what it is by its content, empty, over the limit, twice, the
#      storage refusing a write and a read, the object gone;
#   2. who: no profile, each status of it, the admin, a client, a stranger;
#   3. the document's life: sent with the application, kept over a rejection,
#      a withdrawal and a revocation, verified, replaced, deleted;
#   4. the two settings;
#   5. the races: a replacement against a mark, an upload and a deletion of a
#      draft against the application (tests/school_race_harness.py);
#   6. no identity document anywhere, no caption and no file name in the log
#      or the audit;
#   7. the migration: the two old keys go, their neighbours stay, no way back;
#   8. the whole way through the live storage, in the test twin of the bucket
#      (marked `storage`).
# Everywhere but 8 the storage is a dict: the suite writes to no live bucket.
# =============================================================================
import json
import logging
from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from httpx import AsyncClient, Response
from sqlalchemy import select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.masters.documents_service as documents_service
import app.modules.masters.service as masters_service
from app.core import storage
from app.core.audit import AuditLog
from app.core.database import get_engine, get_session_factory
from app.core.exceptions import ConflictError, NotFoundError, VeloError
from app.core.instance_time import instance_today
from app.main import app
from app.modules.masters.documents_models import MasterDocument
from app.modules.masters.documents_schemas import DocumentCaption
from app.modules.masters.documents_service import (
    MAX_DOCUMENTS,
    MAX_FILE_BYTES,
    add_draft,
    content_type_of,
    put_in_document,
    set_verified,
)
from app.modules.masters.models import MasterProfile
from app.modules.masters.schemas import MasterApplyRequest
from app.modules.masters.service import apply_for_master
from app.modules.users.models import User, UserRole
from tests.be314_world import (
    APPLY_URL,
    ME_URL,
    admin_detail_url,
    apply_body,
    public_url,
)
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race

_TID_MIN = 82640
_TID_MAX = 82719

MY_DOCUMENTS = f"{ME_URL}/documents"

_REVISION = (
    Path(__file__).resolve().parents[1]
    / "migrations/versions/2026_12_22_be137a1b2c3d_master_documents.py"
)

PDF = b"%PDF-1.7\nBE-137 a diploma\n%%EOF"
JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF BE-137"
PNG = b"\x89PNG\r\n\x1a\nBE-137"

# Words no log line and no audit row may hold.
TITLE = "Диплом психолога"
INSTITUTION = "Университет Шевченко"
FILE_NAME = "ivan-petrenko-passport.pdf"
CAPTION = {"title": TITLE, "institution": INSTITUTION, "year": "2015"}


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


class FakeStorage:
    """The bucket as a dict: key -> (bytes, type). `down` names the calls
    that find no storage."""

    def __init__(self) -> None:
        self.objects: dict[tuple[UUID, UUID], tuple[bytes, str]] = {}
        self.buckets: set[str] = set()
        self.down: set[str] = set()

    def _call(self, name: str, where: storage.Bucket) -> None:
        self.buckets.add(where.name)
        if name in self.down:
            raise storage.StorageUnavailableError(where.name)

    async def put_object(self, where, owner_id, object_id, body, content_type):
        self._call("put", where)
        self.objects[(owner_id, object_id)] = (body, content_type)
        return storage.object_key(owner_id, object_id)

    async def get_object(self, where, owner_id, object_id):
        self._call("get", where)
        if (owner_id, object_id) not in self.objects:
            raise storage.ObjectMissingError(where.name)
        return self.objects[(owner_id, object_id)][0]

    async def delete_object(self, where, owner_id, object_id):
        self._call("delete", where)
        self.objects.pop((owner_id, object_id), None)


@pytest.fixture(autouse=True)
def bucket(
    request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch,
) -> FakeStorage:
    fake = FakeStorage()
    if request.node.get_closest_marker("storage") is None:
        for name in ("put_object", "get_object", "delete_object"):
            monkeypatch.setattr(storage, name, getattr(fake, name))
    return fake


async def _person(
    client: AsyncClient,
    n: int,
    *,
    role: UserRole = UserRole.USER,
    status: str | None = None,
) -> dict:
    """A signed-in person, with a profile in `status` when it is given."""
    auth = await login_user(client, telegram_id=_TID_MIN + n, first_name=f"P{n}")
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        (await s.get(User, uid)).role = role.value
        if status is not None:
            s.add(
                MasterProfile(
                    user_id=uid,
                    data={
                        "account": {"status": status, "applied_at": "x"},
                        "profile": {"display_name": f"M{n}"},
                    },
                )
            )
        await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


@pytest.fixture
async def admin(client: AsyncClient) -> dict:
    return await _person(client, 0, role=UserRole.ADMIN)


@pytest.fixture
async def candidate(client: AsyncClient) -> dict:
    return await _person(client, 1)


@pytest.fixture
async def viewer(client: AsyncClient) -> dict:
    return await _person(client, 2)


@pytest.fixture
async def master(client: AsyncClient) -> dict:
    return await _person(client, 3, role=UserRole.MASTER, status="verified")


async def _upload(
    client: AsyncClient,
    who: dict,
    body: bytes = PDF,
    *,
    url: str = MY_DOCUMENTS,
    name: str = FILE_NAME,
    declared: str = "application/octet-stream",
    **fields: str,
) -> Response:
    return await client.post(
        url,
        headers=who["h"],
        files={"file": (name, body, declared)},
        data={**CAPTION, **fields},
    )


async def _draft(client: AsyncClient, who: dict, **kw: str) -> str:
    resp = await _upload(client, who, **kw)
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


def _admin_documents(user_id: UUID) -> str:
    return f"{admin_detail_url(user_id)}/documents"


async def _put_in(client: AsyncClient, admin: dict, user_id: UUID, **kw: str) -> str:
    resp = await _upload(client, admin, url=_admin_documents(user_id), **kw)
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


async def _mark(
    client: AsyncClient, admin: dict, user_id: UUID, doc: str, verified: bool = True,
) -> Response:
    return await client.put(
        f"{_admin_documents(user_id)}/{doc}/verified",
        headers=admin["h"],
        json={"verified": verified},
    )


async def _rows(user_id: UUID) -> list[MasterDocument]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(MasterDocument)
                    .where(MasterDocument.user_id == user_id)
                    .order_by(MasterDocument.created_at)
                )
            ).scalars()
        )


async def _set_status(user_id: UUID, status: str) -> None:
    async with get_session_factory()() as s:
        profile = await s.get(MasterProfile, user_id)
        profile.set_jsonb(
            "data",
            {**profile.data, "account": {**profile.data["account"], "status": status}},
        )
        await s.commit()


async def _audit_of(admin_id: UUID) -> list[AuditLog]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(AuditLog)
                    .where(
                        AuditLog.actor_id == admin_id,
                        AuditLog.event.like("master_document%"),
                    )
                    .order_by(AuditLog.created_at)
                )
            ).scalars()
        )


# ===========================================================================
# 1. The file
# ===========================================================================


@pytest.mark.parametrize(
    ("body", "content_type"),
    [(PDF, "application/pdf"), (JPEG, "image/jpeg"), (PNG, "image/png")],
)
async def test_an_acceptable_file_becomes_a_draft_and_opens(
    client: AsyncClient,
    candidate: dict,
    bucket: FakeStorage,
    body: bytes,
    content_type: str,
) -> None:
    """The type is the content's: every upload here declares
    application/octet-stream. The file comes back byte for byte, for a
    screen, kept by no cache."""
    resp = await _upload(client, candidate, body)
    assert resp.status_code == 201, resp.text
    got = resp.json()
    assert (got["title"], got["institution"], got["year"]) == (TITLE, INSTITUTION, 2015)
    assert got["content_type"] == content_type
    assert got["size_bytes"] == len(body)
    assert got["status"] == "draft"

    [row] = await _rows(candidate["id"])
    assert bucket.objects == {(candidate["id"], row.object_id): (body, content_type)}
    assert bucket.buckets == {"master-documents"}

    opened = await client.get(
        f"{MY_DOCUMENTS}/{got['id']}/file", headers=candidate["h"],
    )
    assert opened.status_code == 200
    assert opened.content == body
    assert opened.headers["content-type"] == content_type
    assert opened.headers["x-content-type-options"] == "nosniff"
    assert opened.headers["cache-control"] == "private, no-store"
    assert opened.headers["content-disposition"] == "inline"


@pytest.mark.parametrize(
    ("body", "code"),
    [
        (b"", "document_empty"),
        (b"MZ\x90\x00 a program", "document_type_unsupported"),
        (b"<html><script>1</script></html>", "document_type_unsupported"),
        (b" %PDF-1.7 not at the start", "document_type_unsupported"),
        (b"%PDF", "document_type_unsupported"),
        (PDF + b"0" * (MAX_FILE_BYTES + 1 - len(PDF)), "document_too_large"),
    ],
    ids=["empty", "program", "html", "shifted", "cut", "too-large"],
)
async def test_a_wrong_file_is_refused_whatever_it_is_called(
    client: AsyncClient,
    candidate: dict,
    bucket: FakeStorage,
    body: bytes,
    code: str,
) -> None:
    """The name says .pdf and the client declares application/pdf: neither is
    believed. Nothing is stored."""
    resp = await _upload(
        client, candidate, body, name="diploma.pdf", declared="application/pdf",
    )
    assert resp.status_code == 400, resp.text
    assert resp.json()["error"] == code
    assert bucket.objects == {}
    assert await _rows(candidate["id"]) == []


def test_the_limit_itself_is_acceptable() -> None:
    whole = PDF + b"0" * (MAX_FILE_BYTES - len(PDF))
    assert content_type_of(whole) == "application/pdf"


async def test_the_same_file_twice_is_two_documents(
    client: AsyncClient, candidate: dict, bucket: FakeStorage,
) -> None:
    first = await _draft(client, candidate)
    second = await _draft(client, candidate)
    assert first != second
    assert len(bucket.objects) == 2


async def test_the_twenty_first_document_is_refused(
    client: AsyncClient, candidate: dict, admin: dict, bucket: FakeStorage,
) -> None:
    async with get_session_factory()() as s:
        s.add_all(
            MasterDocument(
                user_id=candidate["id"], title="t", institution="i", year=2000,
                object_id=uuid4(), content_type="application/pdf", size_bytes=1,
                uploaded_by=candidate["id"],
            )
            for _ in range(MAX_DOCUMENTS - 1)
        )
        await s.commit()
    await _draft(client, candidate)
    resp = await _upload(client, candidate)
    assert (resp.status_code, resp.json()["error"]) == (409, "documents_limit")
    assert len(await _rows(candidate["id"])) == MAX_DOCUMENTS
    assert len(bucket.objects) == 1

    # The admin: one more is refused, a replacement is not.
    sent = await client.post(APPLY_URL, headers=candidate["h"], json=apply_body())
    assert sent.status_code == 201, sent.text
    url = _admin_documents(candidate["id"])
    refused = await _upload(client, admin, url=url)
    assert (refused.status_code, refused.json()["error"]) == (409, "documents_limit")
    old = str((await _rows(candidate["id"]))[0].id)
    assert (await _upload(client, admin, url=url, replaces=old)).status_code == 201


@pytest.mark.parametrize(
    "fields",
    [
        {"title": "   "},
        {"institution": ""},
        {"title": "x" * 201},
        {"title": "a\x00b"},
        {"year": "1899"},
        {"year": "next"},
        {"year": "FUTURE"},
    ],
    ids=["blank", "empty", "long", "nul", "too-old", "no-number", "future"],
)
async def test_a_wrong_caption_is_422(
    client: AsyncClient, candidate: dict, bucket: FakeStorage, fields: dict[str, str],
) -> None:
    if fields.get("year") == "FUTURE":
        fields = {"year": str(instance_today().year + 1)}
    assert (await _upload(client, candidate, **fields)).status_code == 422
    assert bucket.objects == {}


@pytest.mark.parametrize("missing", ["title", "institution", "year", "file"])
async def test_every_part_of_the_form_is_required(
    client: AsyncClient, candidate: dict, missing: str,
) -> None:
    data = {k: v for k, v in CAPTION.items() if k != missing}
    files = {"other": ("x", b"x")} if missing == "file" else {"file": ("x.pdf", PDF)}
    resp = await client.post(
        MY_DOCUMENTS, headers=candidate["h"], data=data, files=files,
    )
    assert resp.status_code == 422, resp.text


async def test_the_caption_is_cut_at_its_edges_and_this_year_is_taken(
    client: AsyncClient, candidate: dict,
) -> None:
    year = instance_today().year
    resp = await _upload(client, candidate, title="  КПТ  ", year=str(year))
    assert resp.status_code == 201, resp.text
    assert (resp.json()["title"], resp.json()["year"]) == ("КПТ", year)


async def test_no_storage_at_the_upload_writes_no_row(
    client: AsyncClient, candidate: dict, bucket: FakeStorage,
) -> None:
    bucket.down = {"put", "delete"}
    resp = await _upload(client, candidate)
    assert (resp.status_code, resp.json()["error"]) == (503, "storage_unavailable")
    assert await _rows(candidate["id"]) == []


async def test_a_row_that_failed_takes_its_object_along(
    client: AsyncClient,
    candidate: dict,
    bucket: FakeStorage,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[int] = []

    async def _refuse(session: AsyncSession, row: MasterDocument) -> MasterDocument:
        seen.append(len(bucket.objects))
        raise ConflictError("no", code="documents_locked")

    monkeypatch.setattr(documents_service, "add_draft", _refuse)
    assert (await _upload(client, candidate)).status_code == 409
    assert seen == [1]  # the object was there
    assert bucket.objects == {}


async def test_a_file_lost_or_out_of_reach(
    client: AsyncClient,
    admin: dict,
    master: dict,
    viewer: dict,
    bucket: FakeStorage,
    instance_values,
) -> None:
    """The owner and the admin are told the file is missing; a client is told
    what he is told of no document at all. The storage down is a 503."""
    await instance_values(education_documents_public=True)
    doc = await _put_in(client, admin, master["id"])
    await _mark(client, admin, master["id"], doc)
    own = (f"{MY_DOCUMENTS}/{doc}/file", master["h"])
    by_admin = (f"{_admin_documents(master['id'])}/{doc}/file", admin["h"])
    by_client = (f"{public_url(master['id'])}/documents/{doc}/file", viewer["h"])

    bucket.down = {"get"}
    for url, headers in (own, by_admin, by_client):
        resp = await client.get(url, headers=headers)
        assert (resp.status_code, resp.json()["error"]) == (503, "storage_unavailable")

    bucket.down = set()
    bucket.objects.clear()
    for url, headers in (own, by_admin):
        resp = await client.get(url, headers=headers)
        assert (resp.status_code, resp.json()["error"]) == (
            404, "document_file_missing",
        )
    resp = await client.get(by_client[0], headers=by_client[1])
    assert (resp.status_code, resp.json()["error"]) == (404, "document_not_found")


# ===========================================================================
# 2. Who
# ===========================================================================


@pytest.mark.parametrize(
    ("status", "allowed"),
    [
        (None, True),
        ("rejected", True),
        ("cancelled_by_user", True),
        ("suspended", True),
        ("pending", False),
        ("verified", True),
    ],
)
async def test_who_uploads_by_the_status_of_his_application(
    client: AsyncClient, bucket: FakeStorage, status: str | None, allowed: bool,
) -> None:
    """A verified master was refused here: BE-137 left his documents to an
    admin, whole, and nothing he uploaded could go anywhere. The owner's
    decision of 22.12.2026 opened him the draft: it goes with a method
    change-request (BE-258). What is sent stays closed to him --
    test_a_master_sees_his_documents_and_changes_none."""
    who = await _person(client, 5, status=status)
    resp = await _upload(client, who)
    if allowed:
        assert resp.status_code == 201, resp.text
        return
    assert (resp.status_code, resp.json()["error"]) == (409, "documents_locked")
    assert bucket.objects == {}


async def test_a_stranger_and_another_person_reach_nothing(
    client: AsyncClient, candidate: dict, viewer: dict,
) -> None:
    doc = await _draft(client, candidate)
    file_url = f"{MY_DOCUMENTS}/{doc}/file"
    assert (await client.get(MY_DOCUMENTS)).status_code == 401
    assert (await client.get(file_url)).status_code == 401
    anonymous = await client.post(
        MY_DOCUMENTS, files={"file": ("x.pdf", PDF)}, data=CAPTION,
    )
    assert anonymous.status_code == 401

    mine = await client.get(MY_DOCUMENTS, headers=viewer["h"])
    assert mine.json() == {"documents": []}
    assert (await client.get(file_url, headers=viewer["h"])).status_code == 404
    gone = await client.delete(f"{MY_DOCUMENTS}/{doc}", headers=viewer["h"])
    assert gone.status_code == 404
    assert len(await _rows(candidate["id"])) == 1


async def test_the_admins_routes_are_the_admins(
    client: AsyncClient, admin: dict, master: dict,
) -> None:
    doc = await _put_in(client, admin, master["id"])
    base = _admin_documents(master["id"])
    for who in (master["h"], None):
        want = 403 if who else 401
        assert (await client.get(f"{base}/{doc}/file", headers=who)).status_code == want
        assert (await client.delete(f"{base}/{doc}", headers=who)).status_code == want
        marked = await client.put(
            f"{base}/{doc}/verified", headers=who, json={"verified": True},
        )
        assert marked.status_code == want
        put_in = await client.post(
            base, headers=who, files={"file": ("x.pdf", PDF)}, data=CAPTION,
        )
        assert put_in.status_code == want


async def test_a_master_sees_his_documents_and_changes_none(
    client: AsyncClient, admin: dict, master: dict,
) -> None:
    doc = await _put_in(client, admin, master["id"])
    await _mark(client, admin, master["id"], doc)
    listed = await client.get(MY_DOCUMENTS, headers=master["h"])
    assert [(d["id"], d["status"]) for d in listed.json()["documents"]] == [
        (doc, "verified"),
    ]
    # Who verified it is not his to know.
    assert "verified_by" not in listed.json()["documents"][0]
    opened = await client.get(f"{MY_DOCUMENTS}/{doc}/file", headers=master["h"])
    assert opened.content == PDF
    refused = await client.delete(f"{MY_DOCUMENTS}/{doc}", headers=master["h"])
    assert (refused.status_code, refused.json()["error"]) == (409, "documents_locked")
    assert len(await _rows(master["id"])) == 1


async def test_the_admin_sees_no_draft(
    client: AsyncClient, admin: dict,
) -> None:
    who = await _person(client, 6, status="rejected")
    doc = await _draft(client, who)
    base = _admin_documents(who["id"])
    detail = await client.get(admin_detail_url(who["id"]), headers=admin["h"])
    assert detail.json()["documents"] == []
    opened = await client.get(f"{base}/{doc}/file", headers=admin["h"])
    assert opened.status_code == 404
    assert (await _mark(client, admin, who["id"], doc)).status_code == 404
    assert (await client.delete(f"{base}/{doc}", headers=admin["h"])).status_code == 404
    replaced = await _upload(client, admin, url=base, replaces=doc)
    assert replaced.status_code == 404
    [row] = await _rows(who["id"])
    assert row.submitted_at is None


async def test_the_admin_acts_on_the_named_person_only(
    client: AsyncClient,
    admin: dict,
    master: dict,
    candidate: dict,
    bucket: FakeStorage,
) -> None:
    """Another person's document id under this person's path is a 404; a
    person who never applied has no card to put a file in."""
    doc = await _put_in(client, admin, master["id"])
    other = await _person(client, 7, status="verified")
    base = _admin_documents(other["id"])
    opened = await client.get(f"{base}/{doc}/file", headers=admin["h"])
    assert opened.status_code == 404
    assert (await _mark(client, admin, other["id"], doc)).status_code == 404
    assert (await client.delete(f"{base}/{doc}", headers=admin["h"])).status_code == 404
    assert (await _upload(client, admin, url=base, replaces=doc)).status_code == 404
    never = await _upload(client, admin, url=_admin_documents(candidate["id"]))
    assert never.status_code == 404
    assert len(bucket.objects) == 1


@pytest.mark.parametrize(
    "status", ["pending", "verified", "rejected", "cancelled_by_user", "suspended"],
)
async def test_the_admin_puts_a_file_in_at_any_status(
    client: AsyncClient, admin: dict, status: str,
) -> None:
    who = await _person(client, 8, status=status)
    doc = await _put_in(client, admin, who["id"])
    detail = await client.get(admin_detail_url(who["id"]), headers=admin["h"])
    [got] = detail.json()["documents"]
    assert (got["id"], got["status"]) == (doc, "on_review")
    assert got["uploaded_by"] == str(admin["id"])
    assert (got["verified_at"], got["verified_by"]) == (None, None)


# ===========================================================================
# 3. The document's life
# ===========================================================================


async def test_the_application_sends_the_drafts_and_the_admin_reviews_them(
    client: AsyncClient, admin: dict, candidate: dict,
) -> None:
    kept = await _draft(client, candidate)
    dropped = await _draft(client, candidate, title="ошибка")
    gone = await client.delete(f"{MY_DOCUMENTS}/{dropped}", headers=candidate["h"])
    assert gone.status_code == 204

    sent = await client.post(APPLY_URL, headers=candidate["h"], json=apply_body())
    assert sent.status_code == 201, sent.text
    listed = await client.get(MY_DOCUMENTS, headers=candidate["h"])
    assert [(d["id"], d["status"]) for d in listed.json()["documents"]] == [
        (kept, "on_review"),
    ]
    detail = await client.get(admin_detail_url(candidate["id"]), headers=admin["h"])
    [got] = detail.json()["documents"]
    assert (got["title"], got["institution"], got["year"]) == (TITLE, INSTITUTION, 2015)
    assert got["uploaded_by"] == str(candidate["id"])
    assert got["submitted_at"] is not None
    opened = await client.get(
        f"{_admin_documents(candidate['id'])}/{kept}/file", headers=admin["h"],
    )
    assert opened.content == PDF

    # Sent: no more his to delete.
    refused = await client.delete(f"{MY_DOCUMENTS}/{kept}", headers=candidate["h"])
    assert (refused.status_code, refused.json()["error"]) == (409, "documents_locked")

    # Approving the application verifies no document.
    approved = await client.post(
        f"{admin_detail_url(candidate['id'])}/verify", headers=admin["h"], json={},
    )
    assert approved.status_code == 200, approved.text
    [row] = await _rows(candidate["id"])
    assert row.verified_at is None


async def test_a_deleted_draft_takes_its_file_along(
    client: AsyncClient, candidate: dict, bucket: FakeStorage,
) -> None:
    doc = await _draft(client, candidate)
    url = f"{MY_DOCUMENTS}/{doc}"
    assert (await client.delete(url, headers=candidate["h"])).status_code == 204
    assert bucket.objects == {}
    assert (await client.delete(url, headers=candidate["h"])).status_code == 404


@pytest.mark.parametrize("ending", ["rejected", "cancelled_by_user", "suspended"])
async def test_a_reapplication_keeps_what_was_sent_and_its_mark(
    client: AsyncClient, admin: dict, candidate: dict, instance_values, ending: str,
) -> None:
    """Sent before counts now: a second application needs no new file even
    where a document is required."""
    await instance_values(education_document_required=True)
    first = await _draft(client, candidate)
    sent = await client.post(APPLY_URL, headers=candidate["h"], json=apply_body())
    assert sent.status_code == 201, sent.text
    await _mark(client, admin, candidate["id"], first)
    await _set_status(candidate["id"], ending)

    second = await _draft(client, candidate)
    again = await client.post(APPLY_URL, headers=candidate["h"], json=apply_body())
    assert again.status_code == 201, again.text
    listed = await client.get(MY_DOCUMENTS, headers=candidate["h"])
    assert [(d["id"], d["status"]) for d in listed.json()["documents"]] == [
        (first, "verified"),
        (second, "on_review"),
    ]


async def test_a_reapplication_with_nothing_new_is_taken(
    client: AsyncClient, candidate: dict, instance_values,
) -> None:
    await instance_values(education_document_required=True)
    await _draft(client, candidate)
    body = apply_body()
    assert (
        await client.post(APPLY_URL, headers=candidate["h"], json=body)
    ).status_code == 201
    await _set_status(candidate["id"], "rejected")
    again = await client.post(APPLY_URL, headers=candidate["h"], json=body)
    assert again.status_code == 201, again.text


async def test_the_mark_goes_on_and_off_and_repeats_change_nothing(
    client: AsyncClient, admin: dict, master: dict,
) -> None:
    doc = await _put_in(client, admin, master["id"])
    on = await _mark(client, admin, master["id"], doc)
    assert on.status_code == 200, on.text
    assert on.json()["status"] == "verified"
    assert on.json()["verified_by"] == str(admin["id"])

    second_admin = await _person(client, 9, role=UserRole.ADMIN)
    again = await _mark(client, second_admin, master["id"], doc)
    assert again.json() == on.json()
    assert await _audit_of(second_admin["id"]) == []

    off = await _mark(client, admin, master["id"], doc, verified=False)
    assert off.json()["status"] == "on_review"
    assert (off.json()["verified_at"], off.json()["verified_by"]) == (None, None)
    twice = await _mark(client, admin, master["id"], doc, verified=False)
    assert twice.json() == off.json()
    assert [a.event for a in await _audit_of(admin["id"])] == [
        "master_document_put_in",
        "master_document_verified",
        "master_document_unverified",
    ]


async def test_a_replacement_is_a_new_document_on_review(
    client: AsyncClient, admin: dict, master: dict, bucket: FakeStorage,
) -> None:
    old = await _put_in(client, admin, master["id"])
    await _mark(client, admin, master["id"], old)
    [before] = await _rows(master["id"])

    url = _admin_documents(master["id"])
    resp = await _upload(client, admin, PNG, url=url, replaces=old, title="Новый")
    assert resp.status_code == 201, resp.text
    assert (resp.json()["title"], resp.json()["status"]) == ("Новый", "on_review")
    [row] = await _rows(master["id"])
    assert str(row.id) == resp.json()["id"] != old
    assert row.object_id != before.object_id
    assert bucket.objects == {(master["id"], row.object_id): (PNG, "image/png")}
    assert (await _mark(client, admin, master["id"], old)).status_code == 404
    last = (await _audit_of(admin["id"]))[-1]
    assert last.event == "master_document_replaced"
    assert last.data == {"document_id": str(row.id), "replaced_document_id": old}


async def test_the_admin_deletes_a_document_with_its_file(
    client: AsyncClient, admin: dict, candidate: dict, bucket: FakeStorage,
) -> None:
    """Ruling 93: what must not be kept goes, and nothing has to come in its
    place."""
    doc = await _draft(client, candidate)
    await client.post(APPLY_URL, headers=candidate["h"], json=apply_body())
    url = f"{_admin_documents(candidate['id'])}/{doc}"
    assert (await client.delete(url, headers=admin["h"])).status_code == 204
    assert bucket.objects == {}
    assert await _rows(candidate["id"]) == []
    assert [(a.event, a.data) for a in await _audit_of(admin["id"])] == [
        ("master_document_deleted", {"document_id": doc}),
    ]
    assert (await client.delete(url, headers=admin["h"])).status_code == 404


async def test_a_storage_down_at_a_deletion_still_ends_the_document(
    client: AsyncClient, admin: dict, master: dict, bucket: FakeStorage,
) -> None:
    """The first KNOWN CEILING: the row is gone, the object is left."""
    doc = await _put_in(client, admin, master["id"])
    bucket.down = {"delete"}
    url = f"{_admin_documents(master['id'])}/{doc}"
    assert (await client.delete(url, headers=admin["h"])).status_code == 204
    assert await _rows(master["id"]) == []
    assert len(bucket.objects) == 1


# ===========================================================================
# 4. The settings
# ===========================================================================


@pytest.mark.parametrize("role", [UserRole.USER, UserRole.MASTER])
@pytest.mark.parametrize("required", [False, True])
@pytest.mark.parametrize("uploaded", [False, True])
async def test_the_application_and_the_required_document(
    client: AsyncClient,
    instance_values,
    role: UserRole,
    required: bool,
    uploaded: bool,
) -> None:
    """Both ways into a profile: the application of a person, and the
    self-provision of a role=master account without one (verified at once)."""
    await instance_values(education_document_required=required)
    who = await _person(client, 10, role=role)
    if uploaded:
        await _draft(client, who)
    resp = await client.post(APPLY_URL, headers=who["h"], json=apply_body())
    if required and not uploaded:
        assert resp.status_code == 422
        assert resp.json()["error"] == "education_document_required"
        async with get_session_factory()() as s:
            assert await s.get(MasterProfile, who["id"]) is None
        return
    assert resp.status_code == 201, resp.text
    assert resp.json()["status"] == (
        "verified" if role is UserRole.MASTER else "pending"
    )
    assert [r.submitted_at is not None for r in await _rows(who["id"])] == (
        [True] if uploaded else []
    )


async def test_make_master_asks_for_no_document(
    client: AsyncClient, admin: dict, candidate: dict, instance_values,
) -> None:
    await instance_values(education_document_required=True)
    resp = await client.post(
        f"/api/v1/admin/users/{candidate['id']}/make-master", headers=admin["h"],
    )
    assert resp.status_code == 200, resp.text


@pytest.mark.parametrize("shown", [False, True])
@pytest.mark.parametrize("verified", [False, True])
@pytest.mark.parametrize("status", ["verified", "suspended"])
async def test_what_a_client_sees(
    client: AsyncClient,
    admin: dict,
    viewer: dict,
    instance_values,
    shown: bool,
    verified: bool,
    status: str,
) -> None:
    """The caption and the file, for a verified document of a verified master
    with the setting on -- and nothing in the seven other cells."""
    who = await _person(client, 11, role=UserRole.MASTER, status="verified")
    doc = await _put_in(client, admin, who["id"])
    if verified:
        await _mark(client, admin, who["id"], doc)
    await _set_status(who["id"], status)
    await instance_values(education_documents_public=shown)

    profile = await client.get(public_url(who["id"]), headers=viewer["h"])
    opened = await client.get(
        f"{public_url(who['id'])}/documents/{doc}/file", headers=viewer["h"],
    )
    if status == "suspended":
        assert profile.status_code == 404
    elif shown and verified:
        assert profile.json()["education_documents"] == [
            {
                "id": doc,
                "title": TITLE,
                "institution": INSTITUTION,
                "year": 2015,
                "content_type": "application/pdf",
            }
        ]
    else:
        assert profile.json()["education_documents"] == []

    if shown and verified and status == "verified":
        assert opened.status_code == 200
        assert opened.content == PDF
        anonymous = await client.get(f"{public_url(who['id'])}/documents/{doc}/file")
        assert anonymous.status_code == 401
    else:
        nothing = await client.get(
            f"{public_url(who['id'])}/documents/{uuid4()}/file", headers=viewer["h"],
        )
        assert opened.status_code == nothing.status_code == 404
        assert opened.json() == nothing.json()


async def test_one_masters_file_is_not_opened_under_another(
    client: AsyncClient, admin: dict, master: dict, viewer: dict, instance_values,
) -> None:
    await instance_values(education_documents_public=True)
    doc = await _put_in(client, admin, master["id"])
    await _mark(client, admin, master["id"], doc)
    other = await _person(client, 12, role=UserRole.MASTER, status="verified")
    resp = await client.get(
        f"{public_url(other['id'])}/documents/{doc}/file", headers=viewer["h"],
    )
    assert resp.status_code == 404


# ===========================================================================
# 5. The races
# ===========================================================================


def _new_row(owner: UUID, by: UUID, *, sent: bool) -> MasterDocument:
    return documents_service._row(
        owner,
        by,
        DocumentCaption(title="Новый", institution="i", year=2020),
        object_id=uuid4(),
        content_type="application/pdf",
        size_bytes=1,
        submitted_at=datetime.now(UTC) if sent else None,
    )


async def _apply(session: AsyncSession, user_id: UUID) -> None:
    user = await session.get(User, user_id)
    await apply_for_master(
        user, MasterApplyRequest.model_validate(apply_body()), session,
    )


async def test_a_replacement_against_a_mark(
    client: AsyncClient, admin: dict, master: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The mark waits for the replacement and finds no document: the new
    file is never verified by a mark given to the old one."""
    old = UUID(await _put_in(client, admin, master["id"]))

    async def _replace(session: AsyncSession) -> None:
        by = await session.get(User, admin["id"])
        await put_in_document(
            session, by, _new_row(master["id"], admin["id"], sent=True), old,
        )

    async def _verify(session: AsyncSession) -> None:
        by = await session.get(User, admin["id"])
        await set_verified(session, by, master["id"], old, True)

    result = await race(
        monkeypatch,
        holder=_replace,
        pause_in=(documents_service, "_audit"),
        rival=_verify,
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed, result.holder.error
    assert isinstance(result.rival.error, NotFoundError)
    [row] = await _rows(master["id"])
    assert (row.title, row.verified_at) == ("Новый", None)


async def test_a_mark_against_a_replacement(
    client: AsyncClient, admin: dict, master: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The other order: both are done, and the replacement still stands on
    review."""
    old = UUID(await _put_in(client, admin, master["id"]))

    async def _replace(session: AsyncSession) -> None:
        by = await session.get(User, admin["id"])
        await put_in_document(
            session, by, _new_row(master["id"], admin["id"], sent=True), old,
        )

    async def _verify(session: AsyncSession) -> None:
        by = await session.get(User, admin["id"])
        await set_verified(session, by, master["id"], old, True)

    result = await race(
        monkeypatch,
        holder=_verify,
        pause_in=(documents_service, "_audit"),
        rival=_replace,
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed, result
    [row] = await _rows(master["id"])
    assert (row.title, row.verified_at) == ("Новый", None)


async def test_an_upload_against_the_application(
    client: AsyncClient, candidate: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The file travelled while the application was sent: its row is refused,
    so no draft is left beside an open application."""
    result = await race(
        monkeypatch,
        holder=lambda s: _apply(s, candidate["id"]),
        pause_in=(masters_service, "submit_drafts"),
        rival=lambda s: add_draft(
            s, _new_row(candidate["id"], candidate["id"], sent=False),
        ),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed, result.holder.error
    assert isinstance(result.rival.error, ConflictError)
    assert result.rival.error.code == "documents_locked"
    assert await _rows(candidate["id"]) == []


async def test_the_application_against_an_upload(
    client: AsyncClient,
    candidate: dict,
    instance_values,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The other order: the application waits for the upload, counts it and
    sends it."""
    await instance_values(education_document_required=True)
    result = await race(
        monkeypatch,
        holder=lambda s: add_draft(
            s, _new_row(candidate["id"], candidate["id"], sent=False),
        ),
        pause_in=(documents_service, "_refuse_over_limit"),
        rival=lambda s: _apply(s, candidate["id"]),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed, result
    [row] = await _rows(candidate["id"])
    assert row.submitted_at is not None


async def test_the_last_draft_deleted_against_the_application(
    client: AsyncClient,
    candidate: dict,
    instance_values,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The application counts under the person's row: it waits for the
    deletion of the one draft and is refused, instead of going without a
    document where one is required."""
    await instance_values(education_document_required=True)
    doc = UUID(await _draft(client, candidate))

    async def _delete(session: AsyncSession) -> None:
        await documents_service._lock_person(session, candidate["id"])
        row = await documents_service._lock_document(session, candidate["id"], doc)
        await session.delete(row)

    result = await race(
        monkeypatch,
        holder=_delete,
        pause_in=(documents_service, "_lock_document"),
        rival=lambda s: _apply(s, candidate["id"]),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed, result.holder.error
    assert isinstance(result.rival.error, VeloError)
    assert result.rival.error.code == "education_document_required"


async def test_two_applications_at_once_are_one(
    client: AsyncClient, candidate: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The second waits on the person's row and finds the first pending --
    it was the primary key that refused it before BE-137."""
    result = await race(
        monkeypatch,
        holder=lambda s: _apply(s, candidate["id"]),
        pause_in=(masters_service, "submit_drafts"),
        rival=lambda s: _apply(s, candidate["id"]),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed, result.holder.error
    assert isinstance(result.rival.error, ConflictError)


# ===========================================================================
# 6. No identity document, no personal data in the log
# ===========================================================================


def test_no_identity_document_in_the_api_or_the_application() -> None:
    """Ruling 93. Pair: the schema read is the real one and holds the
    education document's caption."""
    schema = app.openapi()
    words = json.dumps(
        {
            name: sorted(part.get("properties", {}))
            for name, part in schema["components"]["schemas"].items()
        }
    ).lower()
    for word in ("passport", "identity", "id_card", "id_document"):
        assert word not in words, word
    properties = schema["components"]["schemas"]["MasterDocumentResponse"]["properties"]
    assert {"title", "institution", "year", "status"} <= set(properties)
    assert not {"kind", "type", "document_type"} & set(properties)
    assert set(MasterApplyRequest.model_fields) == {"profile", "experience"}
    assert not {"kind", "type", "document_type"} & set(
        MasterDocument.__table__.columns.keys()
    )


async def test_the_log_and_the_audit_name_ids_only(
    client: AsyncClient,
    admin: dict,
    candidate: dict,
    bucket: FakeStorage,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
) -> None:
    caplog.set_level(logging.DEBUG)
    doc = await _draft(client, candidate)
    await _upload(client, candidate, b"nothing")
    await client.post(APPLY_URL, headers=candidate["h"], json=apply_body())
    url = _admin_documents(candidate["id"])
    new = (await _upload(client, admin, url=url, replaces=doc)).json()["id"]
    await _mark(client, admin, candidate["id"], new)
    bucket.down = {"delete", "get"}
    await client.get(f"{url}/{new}/file", headers=admin["h"])
    await client.delete(f"{url}/{new}", headers=admin["h"])

    printed = capsys.readouterr()
    log = caplog.text + printed.out + printed.err
    audit = json.dumps([a.data for a in await _audit_of(admin["id"])])
    assert new in log and new in audit  # the pair: the lines are there
    for word in (TITLE, INSTITUTION, FILE_NAME, "ivan-petrenko"):
        assert word not in log
        assert word not in audit


@pytest.mark.parametrize(
    "values",
    [
        {"verified_at": "now"},
        {"verified_by": "me"},
        {"verified_at": "now", "verified_by": "me"},
        {"year": 1899},
        {"size_bytes": 0},
        {"content_type": "text/html"},
    ],
    ids=["no-author", "no-time", "draft-verified", "year", "size", "type"],
)
async def test_the_database_refuses_an_impossible_row(
    client: AsyncClient, candidate: dict, values: dict,
) -> None:
    doc = UUID(await _draft(client, candidate))
    real = {"now": datetime.now(UTC), "me": candidate["id"]}
    async with get_session_factory()() as s:
        with pytest.raises(IntegrityError, match="ck_master_documents"):
            await s.execute(
                update(MasterDocument)
                .where(MasterDocument.id == doc)
                .values({k: real.get(v, v) for k, v in values.items()})
            )


# ===========================================================================
# 7. The migration
# ===========================================================================


async def test_the_migration_drops_the_old_keys_and_nothing_else(
    client: AsyncClient,
) -> None:
    """`documents` and `profile.certifications` leave every profile, their
    neighbours stay; down drops the table and the columns and brings no text
    back; up again is the same. In one transaction rolled back: the suite's
    base is not touched."""
    spec = spec_from_file_location("be137", _REVISION)
    rev = module_from_spec(spec)
    spec.loader.exec_module(rev)
    assert rev.revision == "be137a1b2c3d"

    account = {"status": "verified"}
    old = {
        "both": {
            "account": account,
            "documents": [{"type": "x"}],
            "profile": {"bio": "о себе", "certifications": ["Диплом"]},
        },
        "empty_ones": {"documents": [], "profile": {"certifications": []}},
        "no_profile_key": {"account": account, "documents": []},
        "none": {"account": account, "profile": {"bio": "b"}},
        "blank": {},
    }
    new = {
        "both": {"account": account, "profile": {"bio": "о себе"}},
        "empty_ones": {"profile": {}},
        "no_profile_key": {"account": account},
        "none": old["none"],
        "blank": {},
    }
    ids: dict[str, UUID] = {}
    for n, (name, data) in enumerate(old.items(), start=20):
        who = await _person(client, n)
        ids[name] = who["id"]
        async with get_session_factory()() as s:
            s.add(MasterProfile(user_id=who["id"], data=data))
            await s.commit()

    def now(conn) -> dict[str, dict]:
        rows = dict(
            conn.execute(
                text(
                    "SELECT user_id, data FROM master_profiles"
                    " WHERE user_id = ANY(:i)"
                ),
                {"i": list(ids.values())},
            ).all()
        )
        return {name: rows[uid] for name, uid in ids.items()}

    def columns(conn) -> dict[str, str | None]:
        return dict(
            conn.execute(
                text(
                    "SELECT column_name, column_default"
                    " FROM information_schema.columns"
                    " WHERE table_name = 'instance_settings'"
                    " AND column_name LIKE 'education%'"
                )
            ).all()
        )

    def table(conn) -> object:
        return conn.execute(text("SELECT to_regclass('master_documents')")).scalar()

    def steps(conn) -> None:
        with Operations.context(MigrationContext.configure(conn)):
            rev.downgrade()
            assert (table(conn), columns(conn)) == (None, {})
            assert now(conn) == old
            rev.upgrade()
            assert now(conn) == new
            assert table(conn) is not None
            # The defaults filled the row and are gone.
            assert columns(conn) == dict.fromkeys(rev.FLAGS)
            flags = conn.execute(
                text(f"SELECT {', '.join(rev.FLAGS)} FROM instance_settings")
            ).one()
            assert tuple(flags) == (False, False)
            rev.downgrade()
            assert now(conn) == new
            rev.upgrade()
            assert now(conn) == new

    async with get_engine().connect() as conn:
        tx = await conn.begin()
        try:
            await conn.run_sync(steps)
        finally:
            await tx.rollback()


# ===========================================================================
# 8. The live storage
# ===========================================================================


@pytest.mark.storage
async def test_the_whole_way_through_the_storage(
    client: AsyncClient,
    admin: dict,
    candidate: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    where = storage.bucket("master-documents", test=True)
    assert where.name == "master-documents-test"
    monkeypatch.setattr(documents_service, "_where", lambda: where)
    whole = PDF + bytes(range(256)) * 12_000  # 3 MB, binary
    doc = (await _upload(client, candidate, whole)).json()["id"]
    [row] = await _rows(candidate["id"])
    opened = await client.get(f"{MY_DOCUMENTS}/{doc}/file", headers=candidate["h"])
    assert opened.content == whole

    await client.post(APPLY_URL, headers=candidate["h"], json=apply_body())
    url = f"{_admin_documents(candidate['id'])}/{doc}"
    await storage.delete_object(where, candidate["id"], row.object_id)
    missing = await client.get(f"{url}/file", headers=admin["h"])
    assert (missing.status_code, missing.json()["error"]) == (
        404, "document_file_missing",
    )
    assert (await client.delete(url, headers=admin["h"])).status_code == 204
