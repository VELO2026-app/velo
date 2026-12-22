# =============================================================================
# VELO -- BE-298: the master invites -- the list, the revocation, the repeat of
# a claim, the races on one row
# =============================================================================
# telegram_id band: 82910-82929.
#
# Issue and claim as such: test_master_invite.py. The races run on
# tests/school_race_harness.py: both transactions in flight, the second seen
# waiting on a lock -- the invite's row.
# =============================================================================
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.app_links import MASTER_INVITE
from app.core.audit import AuditLog
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.exceptions import ConflictError, NotFoundError
from app.core.redis import get_redis
from app.modules.admin.masters import invites_service
from app.modules.admin.masters.invites_service import revoke_master_invite
from app.modules.masters import service as masters_service
from app.modules.masters.invite_models import MasterInvite
from app.modules.masters.service import claim_master_invite, invite_token_hash
from app.modules.users.models import User
from tests.be254_world import admin, person
from tests.helpers import fresh_execute, full_cleanup_range
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 82910, 82929

ISSUE = "/api/v1/admin/masters/invite"
INVITES = "/api/v1/admin/masters/invites"
CLAIM = "/api/v1/masters/invite/claim"


@pytest.fixture(autouse=True)
async def _cleanup(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()

    monkeypatch.setattr(settings, "telegram_bot_url", "https://t.me/velo_testbot")
    await _wipe()
    yield
    await _wipe()


@pytest.fixture
async def boss(client: AsyncClient) -> dict:
    return await admin(client, BAND_MIN)


async def _issue(client: AsyncClient, boss: dict) -> tuple[str, UUID]:
    resp = await client.post(ISSUE, headers=boss["h"])
    assert resp.status_code == 200, resp.text
    token = resp.json()["invite_link"].split(MASTER_INVITE, 1)[1]
    return token, (await _row(token)).id


async def _row(token: str) -> MasterInvite:
    return (
        await fresh_execute(
            select(MasterInvite).where(
                MasterInvite.token_hash == invite_token_hash(token)
            )
        )
    ).scalar_one()


async def _claim(client: AsyncClient, who: dict, token: str):
    return await client.post(CLAIM, headers=who["h"], json={"token": token})


async def _revoke(client: AsyncClient, boss: dict, invite_id):
    return await client.post(f"{INVITES}/{invite_id}/revoke", headers=boss["h"])


async def _expire(invite_id: UUID, seconds: float = 1) -> None:
    async with get_session_factory()() as s:
        await s.execute(
            update(MasterInvite)
            .where(MasterInvite.id == invite_id)
            .values(expires_at=datetime.now(UTC) - timedelta(seconds=seconds))
        )
        await s.commit()


async def _list(client: AsyncClient, boss: dict, **params) -> dict:
    resp = await client.get(INVITES, headers=boss["h"], params=params)
    assert resp.status_code == 200, resp.text
    return resp.json()


def _invalid(resp) -> bool:
    return resp.status_code == 404 and resp.json()["error"] == "invite_invalid"


# -- what is kept ------------------------------------------------------------


async def test_the_token_is_kept_nowhere(client: AsyncClient, boss: dict) -> None:
    """The row has the hash and six characters; Redis has nothing; the audit
    has the row's id."""
    token, invite_id = await _issue(client, boss)
    row = await _row(token)
    stored = [str(getattr(row, c.key)) for c in MasterInvite.__table__.columns]
    assert not [value for value in stored if token in value]
    assert row.link_tail == token[-6:]
    assert [k async for k in get_redis().scan_iter(match="master_invite:*")] == []
    audit = (
        await fresh_execute(
            select(AuditLog).where(
                AuditLog.event == "master_invite_issued",
                AuditLog.target_id == invite_id,
            )
        )
    ).scalar_one()
    assert audit.actor_id == boss["id"] and token not in str(audit.data)


async def test_no_bot_no_row(
    client: AsyncClient, boss: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    before = (await _list(client, boss))["total"]
    monkeypatch.setattr(settings, "telegram_bot_url", "")
    assert (await client.post(ISSUE, headers=boss["h"])).status_code == 503
    assert (await _list(client, boss))["total"] == before


# -- the list ----------------------------------------------------------------


async def test_the_list_has_every_state(client: AsyncClient, boss: dict) -> None:
    lev = await person(client, BAND_MIN + 1, "Lev", "Hor")
    made = {name: await _issue(client, boss) for name in
            ("expired", "revoked", "used", "used_old", "active")}
    for name in ("used", "used_old"):
        assert (await _claim(client, lev, made[name][0])).status_code == 200
    assert (await _revoke(client, boss, made["revoked"][1])).status_code == 200
    for name in ("expired", "used_old"):
        await _expire(made[name][1])

    body = await _list(client, boss, limit=100)
    ours = {str(invite_id): name for name, (_t, invite_id) in made.items()}
    rows = {ours[i["id"]]: i for i in body["items"] if i["id"] in ours}
    assert {name: row["status"] for name, row in rows.items()} == {
        "active": "active", "expired": "expired", "revoked": "revoked",
        "used": "used", "used_old": "used",
    }
    # Newest first.
    assert list(rows) == ["active", "used_old", "used", "revoked", "expired"]
    used, active = rows["used"], rows["active"]
    assert (used["used_by_name"], used["issued_by_name"]) == ("Lev Hor", "Console")
    assert used["used_at"] and used["revoked_at"] is None
    assert (active["used_by_name"], active["used_at"], active["revoked_at"]) == (
        None, None, None,
    )
    assert active["link_tail"] == made["active"][0][-6:]
    issued, expires = (
        datetime.fromisoformat(active[k]) for k in ("issued_at", "expires_at")
    )
    assert expires - issued == timedelta(days=7)
    # No token and no hash in the answer.
    assert made["active"][0] not in str(body)
    assert invite_token_hash(made["active"][0]) not in str(body)


async def test_the_list_pages(client: AsyncClient, boss: dict) -> None:
    made = [str((await _issue(client, boss))[1]) for _ in range(3)]
    total = (await _list(client, boss))["total"]
    pages = [await _list(client, boss, limit=1, offset=n) for n in range(3)]
    assert [p["items"][0]["id"] for p in pages] == made[::-1]
    assert {p["total"] for p in pages} == {total}
    assert (await _list(client, boss, offset=total))["items"] == []


async def test_a_link_outlives_the_accounts(
    client: AsyncClient, boss: dict, db_session: AsyncSession,
) -> None:
    """The opener's account is gone: the link is used still, by nobody
    named."""
    lev = await person(client, BAND_MIN + 1, "Lev")
    token, invite_id = await _issue(client, boss)
    await _claim(client, lev, token)
    await db_session.delete(await db_session.get(User, lev["id"]))
    await db_session.commit()
    row = next(
        i for i in (await _list(client, boss, limit=100))["items"]
        if i["id"] == str(invite_id)
    )
    assert (row["status"], row["used_by_name"]) == ("used", None)
    other = await person(client, BAND_MIN + 2, "Mia")
    assert _invalid(await _claim(client, other, token))


@pytest.mark.parametrize("method", ["get", "post"])
async def test_the_invites_are_the_admins(client: AsyncClient, method: str) -> None:
    lev = await person(client, BAND_MIN + 1, "Lev")
    url = INVITES if method == "get" else f"{INVITES}/{uuid4()}/revoke"
    assert (await client.request(method, url, headers=lev["h"])).status_code == 403


# -- the revocation ----------------------------------------------------------


async def test_a_revoked_link_opens_for_nobody(
    client: AsyncClient, boss: dict,
) -> None:
    lev = await person(client, BAND_MIN + 1, "Lev")
    token, invite_id = await _issue(client, boss)
    resp = await _revoke(client, boss, invite_id)
    assert resp.status_code == 200, resp.text
    assert (resp.json()["status"], resp.json()["id"]) == ("revoked", str(invite_id))
    assert resp.json()["revoked_at"] is not None
    assert _invalid(await _claim(client, lev, token))
    row = await _row(token)
    assert (row.revoked_by_user_id, row.used_at) == (boss["id"], None)
    events = (
        await fresh_execute(
            select(AuditLog.event).where(AuditLog.target_id == invite_id)
        )
    ).scalars().all()
    assert sorted(events) == ["master_invite_issued", "master_invite_revoked"]


async def test_what_cannot_be_revoked(client: AsyncClient, boss: dict) -> None:
    lev = await person(client, BAND_MIN + 1, "Lev")
    used, revoked, expired = [await _issue(client, boss) for _ in range(3)]
    await _claim(client, lev, used[0])
    await _revoke(client, boss, revoked[1])
    await _expire(expired[1])
    for _token, invite_id in (used, revoked, expired):
        resp = await _revoke(client, boss, invite_id)
        assert (resp.status_code, resp.json()["error"]) == (409, "invite_closed")
    assert (await _row(used[0])).revoked_at is None
    resp = await _revoke(client, boss, uuid4())
    assert (resp.status_code, resp.json()["error"]) == (404, "invite_not_found")
    assert (await _revoke(client, boss, "nonsense")).status_code == 422


# -- the claim and its repeat ------------------------------------------------


async def test_the_opener_may_repeat_and_nobody_else(
    client: AsyncClient, boss: dict,
) -> None:
    """The answer of the first claim may be lost: the same person gets the
    same answer, and the row says when the link was first opened."""
    lev = await person(client, BAND_MIN + 1, "Lev")
    mia = await person(client, BAND_MIN + 2, "Mia")
    token, _ = await _issue(client, boss)
    first = await _claim(client, lev, token)
    again = await _claim(client, lev, token)
    assert first.status_code == again.status_code == 200
    assert first.json() == again.json()
    assert _invalid(await _claim(client, mia, token))
    assert (await _row(token)).used_by_user_id == lev["id"]


async def test_an_expired_link_is_dead_for_the_opener_too(
    client: AsyncClient, boss: dict,
) -> None:
    lev = await person(client, BAND_MIN + 1, "Lev")
    opened, unopened = await _issue(client, boss), await _issue(client, boss)
    await _claim(client, lev, opened[0])
    for token, invite_id in (opened, unopened):
        await _expire(invite_id, seconds=0)
        assert _invalid(await _claim(client, lev, token))


async def test_a_link_of_redis_is_invalid(client: AsyncClient) -> None:
    """Owner, 22.12: a link issued before the rollout is not carried over --
    its key may be in Redis still, and nothing reads it."""
    lev = await person(client, BAND_MIN + 1, "Lev")
    token = "r" * 43
    key = f"master_invite:{invite_token_hash(token)}"
    await get_redis().set(key, "{}", ex=60)
    try:
        assert _invalid(await _claim(client, lev, token))
    finally:
        await get_redis().delete(key)


async def test_the_database_holds_used_or_revoked(
    client: AsyncClient, boss: dict,
) -> None:
    _token, invite_id = await _issue(client, boss)
    now = datetime.now(UTC)
    async with get_session_factory()() as s:
        with pytest.raises(IntegrityError, match="ck_master_invites_used_or_revoked"):
            await s.execute(
                update(MasterInvite)
                .where(MasterInvite.id == invite_id)
                .values(used_at=now, revoked_at=now)
            )


# -- the races ---------------------------------------------------------------
# The holder is paused with its row written and not committed: a claim on its
# way out of the service, a revocation at its audit row.


def _claiming(token: str, who: dict):
    async def call(session: AsyncSession):
        return await _claimed(token, who["id"], session)
    return call


async def _claimed(token: str, user_id: UUID, session: AsyncSession):
    return await masters_service.claim_master_invite(token, user_id, session)


def _revoking(invite_id: UUID, boss: dict):
    async def call(session: AsyncSession):
        return await revoke_master_invite(
            invite_id, await session.get(User, boss["id"]), session,
        )
    return call


# The claim writes in its one statement: the holder stops after the service.
CLAIM_WINDOW = {"pause_in": (masters_service, "claim_master_invite"), "pause": "after"}
REVOKE_WINDOW = {"pause_in": (invites_service, "_audit"), "pause": "before"}


async def test_a_claim_against_a_revocation(
    client: AsyncClient, boss: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    lev = await person(client, BAND_MIN + 1, "Lev")
    token, invite_id = await _issue(client, boss)
    result = await race(
        monkeypatch, holder=_claiming(token, lev), rival=_revoking(invite_id, boss),
        **CLAIM_WINDOW,
    )
    assert_no_deadlock(result)
    assert result.rival_waited and result.holder.committed
    assert isinstance(result.rival.error, ConflictError)
    row = await _row(token)
    assert row.used_by_user_id == lev["id"] and row.revoked_at is None


async def test_a_revocation_against_a_claim(
    client: AsyncClient, boss: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    lev = await person(client, BAND_MIN + 1, "Lev")
    token, invite_id = await _issue(client, boss)
    result = await race(
        monkeypatch, holder=_revoking(invite_id, boss), rival=_claiming(token, lev),
        **REVOKE_WINDOW,
    )
    assert_no_deadlock(result)
    assert result.rival_waited and result.holder.committed
    assert isinstance(result.rival.error, NotFoundError)
    row = await _row(token)
    assert row.revoked_at is not None and row.used_at is None


async def test_two_revocations(
    client: AsyncClient, boss: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    token, invite_id = await _issue(client, boss)
    result = await race(
        monkeypatch, holder=_revoking(invite_id, boss),
        rival=_revoking(invite_id, boss), **REVOKE_WINDOW,
    )
    assert_no_deadlock(result)
    assert result.rival_waited and result.holder.committed
    assert isinstance(result.rival.error, ConflictError)
    assert (await _row(token)).revoked_at is not None


@pytest.mark.parametrize("same", [False, True])
async def test_two_claims(
    client: AsyncClient, boss: dict, monkeypatch: pytest.MonkeyPatch, same: bool,
) -> None:
    """Two people: one is refused. One person twice at once: both answers are
    the first's."""
    lev = await person(client, BAND_MIN + 1, "Lev")
    mia = await person(client, BAND_MIN + 2, "Mia")
    token, _ = await _issue(client, boss)
    result = await race(
        monkeypatch, holder=_claiming(token, lev),
        rival=_claiming(token, lev if same else mia), **CLAIM_WINDOW,
    )
    assert_no_deadlock(result)
    assert result.rival_waited and result.holder.committed
    if same:
        assert result.rival.result == result.holder.result
    else:
        assert isinstance(result.rival.error, NotFoundError)
    assert (await _row(token)).used_by_user_id == lev["id"]


async def test_the_openers_repeat_against_a_revocation(
    client: AsyncClient, boss: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The link is his already: whichever comes first, the revocation is
    refused and the repeat is answered -- neither waits, neither writes."""
    lev = await person(client, BAND_MIN + 1, "Lev")
    token, invite_id = await _issue(client, boss)
    async with get_session_factory()() as s:
        first = await claim_master_invite(token, lev["id"], s)
        await s.commit()
    result = await race(
        monkeypatch, holder=_claiming(token, lev), rival=_revoking(invite_id, boss),
        **CLAIM_WINDOW,
    )
    assert_no_deadlock(result)
    assert result.holder.result == first
    assert isinstance(result.rival.error, ConflictError)
    assert (await _claim(client, lev, token)).status_code == 200
    row = await _row(token)
    assert (row.used_at, row.revoked_at) == (first, None)
