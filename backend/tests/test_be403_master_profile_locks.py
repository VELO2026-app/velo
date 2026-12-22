# =============================================================================
# VELO -- BE-403: the master's own writers of his profile take its row under
# the lock, check his status on it, and write over no admin's edit; his
# withdrawal decides on the locked row too
# =============================================================================
# telegram_id band: 82400-82479 (the plan's band for BE-403).
#
# The writers of the master's own (masters/service.py): languages, payout
# details (set, clear), the method change-request, topics, gender, «О себе».
# Each takes its master_profiles row FOR UPDATE (_lock_own_profile) and
# writes the copy of `data` read under it; each checks the status on that
# row (refuse_unverified_profile), as the withdrawal does
# (withdrawals/service.py create_withdrawal). The gate's grid:
#   - T1, T2: the routes answer as before (languages; payout set / clear);
#   - T3: a double press of the method change-request -- the second waits
#     and finds the first pending (409);
#   - T4: a master revoked between the dependency and the lock writes
#     nothing, on each of the seven writers;
#   - T6-T9: the master's edit against the admin's revocation and profile
#     edit, in both orders -- both edits stay, the revocation is not undone;
#   - T10-T12: the withdrawal against a revocation, a clear and a change of
#     the payout details -- it decides on the row as it stands under the
#     lock.
# The races run on tests/school_race_harness.py: both transactions in
# flight at once, the rival seen waiting -- on the profile row, read from
# pg_locks -- no 40P01.
# =============================================================================

import copy
from collections.abc import AsyncGenerator
from dataclasses import dataclass
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.admin.masters.service as admin_masters_service
import app.modules.masters.service as masters_service
import tests.school_race_harness as harness
from app.core.audit import AuditLog
from app.core.database import get_session_factory
from app.core.exceptions import ConflictError, ForbiddenError
from app.core.instance_settings import read_instance_settings
from app.modules.admin.masters.schemas import AdminMasterProfileUpdate
from app.modules.admin.masters.service import edit_master_profile, revoke_master
from app.modules.masters.models import MasterProfile
from app.modules.masters.service import (
    clear_master_payout,
    set_master_payout,
    submit_method_change_request,
    update_master_bio,
    update_master_gender,
    update_master_languages,
    update_master_topics,
)
from app.modules.payments.models import MasterLedger
from app.modules.payments.service import record_master_ledger
from app.modules.users.models import User, UserRole
from app.modules.withdrawals.models import Withdrawal
from app.modules.withdrawals.service import create_withdrawal
from tests.helpers import auth_headers, fresh_execute, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race

_TID_MIN = 82400
_TID_MAX = 82479

MASTERS_URL = "/api/v1/masters"

_PAYOUT = {"method": "paypal", "details": {"email": "old@example.com"}}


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


async def _person(
    client: AsyncClient,
    n: int,
    name: str,
    *,
    role: UserRole,
    profile: dict | None = None,
) -> dict:
    auth = await login_user(client, telegram_id=_TID_MIN + n, first_name=name)
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        (await s.get(User, uid)).role = role.value
        if profile is not None:
            s.add(MasterProfile(user_id=uid, data=profile))
        await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


def _master_data() -> dict:
    return {
        "account": {"status": "verified"},
        "profile": {
            "display_name": "Tymur",
            "bio": "m",
            "languages": ["uk"],
            "methods": ["yoga"],
        },
        "payout": copy.deepcopy(_PAYOUT),
    }


@dataclass
class _W:
    admin: dict
    master: dict


@pytest.fixture
async def w(client: AsyncClient) -> _W:
    return _W(
        admin=await _person(client, 0, "Olena", role=UserRole.ADMIN),
        master=await _person(
            client, 1, "Tymur", role=UserRole.MASTER, profile=_master_data(),
        ),
    )


async def _profile(who: dict) -> MasterProfile:
    return (
        await fresh_execute(
            select(MasterProfile).where(MasterProfile.user_id == who["id"])
        )
    ).scalar_one()


async def _role(who: dict) -> str:
    return (
        await fresh_execute(select(User.role).where(User.id == who["id"]))
    ).scalar_one()


async def _set_status(who: dict, status: str) -> None:
    async with get_session_factory()() as s:
        profile = await s.get(MasterProfile, who["id"])
        data = copy.deepcopy(profile.data)
        data["account"]["status"] = status
        profile.set_jsonb("data", data)
        await s.commit()


async def _credit(who: dict, cents: int) -> None:
    async with get_session_factory()() as s:
        await record_master_ledger(
            user_id=who["id"],
            amount_cents=cents,
            reason="test:credit",
            is_frozen=False,
            session=s,
        )
        await s.commit()


async def _min_withdrawal() -> int:
    async with get_session_factory()() as s:
        return (await read_instance_settings(s)).min_withdrawal_cents


async def _withdrawals(who: dict) -> list[Withdrawal]:
    return list(
        (
            await fresh_execute(
                select(Withdrawal).where(Withdrawal.user_id == who["id"])
            )
        ).scalars()
    )


async def _count(model, *where) -> int:
    return (
        await fresh_execute(select(func.count()).select_from(model).where(*where))
    ).scalar_one()


@pytest.fixture
def waited_on(monkeypatch: pytest.MonkeyPatch) -> list[set[tuple[str, str]]]:
    """What the rival held while the harness saw it wait: (locktype,
    relation) of its granted locks. A row lock wait holds the row's tuple
    lock on its table and waits for the holder's transaction -- so the
    profile row is the one waited on when a tuple lock on master_profiles
    is among them."""
    seen: list[set[tuple[str, str]]] = []
    real = harness._waiting_on_lock

    async def _spy(pid: int) -> bool:
        waiting = await real(pid)
        if waiting:
            async with get_session_factory()() as probe:
                rows = (
                    await probe.execute(
                        text(
                            "SELECT locktype, coalesce(relation::regclass::text, '')"
                            " FROM pg_locks WHERE pid = :pid AND granted"
                        ),
                        {"pid": pid},
                    )
                ).all()
                await probe.rollback()
            seen.append({(r[0], r[1]) for r in rows})
        return waiting

    monkeypatch.setattr(harness, "_waiting_on_lock", _spy)
    return seen


def _waited_on_profile_row(result, seen: list) -> None:
    assert_no_deadlock(result)
    assert result.rival_waited, "the rival never waited on a lock"
    assert seen and ("tuple", "master_profiles") in seen[-1], seen


def _revoke(w: _W):
    async def call(session: AsyncSession):
        admin = await session.get(User, w.admin["id"])
        return await revoke_master(w.master["id"], admin, session)
    return call


def _edit_profile(w: _W, display_name: str):
    async def call(session: AsyncSession):
        admin = await session.get(User, w.admin["id"])
        return await edit_master_profile(
            w.master["id"],
            AdminMasterProfileUpdate(display_name=display_name),
            admin,
            session,
        )
    return call


def _languages(w: _W, languages: list[str]):
    async def call(session: AsyncSession):
        return await update_master_languages(w.master["id"], languages, session)
    return call


def _withdraw(w: _W, cents: int):
    async def call(session: AsyncSession):
        user = await session.get(User, w.master["id"])
        return await create_withdrawal(user, cents, session)
    return call


# ---------------------------------------------------------------------------
# T1, T2: the routes answer as before
# ---------------------------------------------------------------------------


async def test_t1_languages_replace_the_set(client: AsyncClient, w: _W) -> None:
    """ПОВТОР: the same set twice -- one state. ПУСТОТА: [] -- no language,
    the rest of the profile untouched."""
    url = f"{MASTERS_URL}/me/languages"
    for _ in range(2):
        resp = await client.patch(
            url, json={"languages": ["en", "uk"]}, headers=w.master["h"],
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["languages"] == ["en", "uk"]
    empty = await client.patch(url, json={"languages": []}, headers=w.master["h"])
    assert empty.status_code == 200, empty.text
    assert empty.json()["languages"] == []

    data = (await _profile(w.master)).data
    assert data["profile"]["languages"] == []
    assert data["profile"]["methods"] == ["yoga"]
    assert data["payout"] == _PAYOUT


async def test_t2_payout_set_and_cleared(client: AsyncClient, w: _W) -> None:
    """Set -> the stored pair answered; clear twice -> 204 and 204, no
    payout after (ПУСТОТА: clearing what is not there answers the same)."""
    url = f"{MASTERS_URL}/me/payout"
    new = {"method": "revolut", "details": {"tag": "@tymur"}}
    resp = await client.patch(url, json=new, headers=w.master["h"])
    assert resp.status_code == 200, resp.text
    assert resp.json() == new
    assert (await _profile(w.master)).data["payout"] == new

    for _ in range(2):
        gone = await client.delete(url, headers=w.master["h"])
        assert gone.status_code == 204, gone.text
    assert "payout" not in (await _profile(w.master)).data
    me = await client.get(f"{MASTERS_URL}/me", headers=w.master["h"])
    assert me.status_code == 200, me.text
    assert me.json()["payout"] is None


# ---------------------------------------------------------------------------
# T3: a double press of the method change-request
# ---------------------------------------------------------------------------


async def test_t3_the_second_press_finds_the_first_pending(
    monkeypatch: pytest.MonkeyPatch, w: _W, waited_on: list,
) -> None:
    """The first holds the row (paused before its audit row); the second
    waits on it, then decides on the row as it stands: 409
    method_change_pending. One request, one audit row."""
    async def submit(session: AsyncSession):
        return await submit_method_change_request(
            w.master["id"], ["breathwork"], session,
        )

    result = await race(
        monkeypatch,
        holder=submit,
        pause_in=(masters_service, "record_audit"),
        rival=submit,
    )

    _waited_on_profile_row(result, waited_on)
    assert result.holder.committed
    assert isinstance(result.rival.error, ConflictError)
    assert result.rival.error.code == "method_change_pending"
    request = (await _profile(w.master)).data["profile"]["method_change_request"]
    assert (request["status"], request["proposed_methods"]) == (
        "pending", ["breathwork"],
    )
    assert await _count(
        AuditLog,
        AuditLog.event == "master_method_change_requested",
        AuditLog.target_id == w.master["id"],
    ) == 1


# ---------------------------------------------------------------------------
# T4: revoked between the dependency and the lock -- each of the seven
# ---------------------------------------------------------------------------


_WRITERS = {
    "languages": lambda uid, s: update_master_languages(uid, ["en"], s),
    "payout_set": lambda uid, s: set_master_payout(
        uid, "revolut", {"tag": "@x"}, s,
    ),
    "payout_clear": lambda uid, s: clear_master_payout(uid, s),
    "method_change": lambda uid, s: submit_method_change_request(
        uid, ["breathwork"], s,
    ),
    "topics": lambda uid, s: update_master_topics(uid, [], s),
    "gender": lambda uid, s: update_master_gender(uid, "male", s),
    "bio": lambda uid, s: update_master_bio(uid, "new", s),
}


@pytest.mark.parametrize("status", ["suspended", "pending", "rejected"])
@pytest.mark.parametrize("writer", sorted(_WRITERS))
async def test_t4_a_profile_no_longer_verified_writes_nothing(
    w: _W, writer: str, status: str,
) -> None:
    """The request passed get_current_master; under the lock the profile is
    suspended (revoked), or further on (reapplied: pending; rejected). The
    status get_current_master answers -- 403 master_profile_not_verified
    -- and the row stays as it was, byte for byte."""
    await _set_status(w.master, status)
    before = await _profile(w.master)

    async with get_session_factory()() as s:
        with pytest.raises(ForbiddenError) as refused:
            await _WRITERS[writer](w.master["id"], s)
        await s.rollback()

    assert refused.value.code == "master_profile_not_verified"
    assert refused.value.message == "Master profile not verified"
    after = await _profile(w.master)
    assert (after.data, after.updated_at) == (before.data, before.updated_at)


# ---------------------------------------------------------------------------
# T6-T9: the master's edit against the admin's, both orders
# ---------------------------------------------------------------------------


async def test_t6_the_master_holds_the_admin_revokes(
    monkeypatch: pytest.MonkeyPatch, w: _W, waited_on: list,
) -> None:
    """The master's languages hold the row; the revocation waits, then
    reads the new languages and writes over nothing: suspended, role user,
    the languages his."""
    result = await race(
        monkeypatch,
        holder=_languages(w, ["en", "pl"]),
        pause_in=(masters_service, "_lock_own_profile"),
        pause="after",
        rival=_revoke(w),
    )

    _waited_on_profile_row(result, waited_on)
    assert result.holder.committed and result.rival.committed, result
    data = (await _profile(w.master)).data
    assert data["account"]["status"] == "suspended"
    assert data["profile"]["languages"] == ["en", "pl"]
    assert await _role(w.master) == UserRole.USER.value


async def test_t7_the_admin_revokes_the_master_sets_his_payout(
    monkeypatch: pytest.MonkeyPatch, w: _W, waited_on: list,
) -> None:
    """The revocation holds the row; the master's payout waits, then finds
    him suspended: 403, the payout as it was, the revocation kept."""
    async def payout(session: AsyncSession):
        return await set_master_payout(
            w.master["id"], "revolut", {"tag": "@tymur"}, session,
        )

    result = await race(
        monkeypatch,
        holder=_revoke(w),
        pause_in=(admin_masters_service, "_build_revoke_advisory"),
        rival=payout,
    )

    _waited_on_profile_row(result, waited_on)
    assert result.holder.committed
    assert isinstance(result.rival.error, ForbiddenError)
    assert result.rival.error.code == "master_profile_not_verified"
    data = (await _profile(w.master)).data
    assert data["account"]["status"] == "suspended"
    assert data["payout"] == _PAYOUT


async def test_t8_the_master_holds_the_admin_edits_the_profile(
    monkeypatch: pytest.MonkeyPatch, w: _W, waited_on: list,
) -> None:
    result = await race(
        monkeypatch,
        holder=_languages(w, ["en", "pl"]),
        pause_in=(masters_service, "_lock_own_profile"),
        pause="after",
        rival=_edit_profile(w, "Tymur K."),
    )

    _waited_on_profile_row(result, waited_on)
    assert result.holder.committed and result.rival.committed, result
    prof = (await _profile(w.master)).data["profile"]
    assert (prof["languages"], prof["display_name"]) == (["en", "pl"], "Tymur K.")


async def test_t9_the_admin_edits_the_profile_the_master_his_languages(
    monkeypatch: pytest.MonkeyPatch, w: _W, waited_on: list,
) -> None:
    result = await race(
        monkeypatch,
        holder=_edit_profile(w, "Tymur K."),
        pause_in=(admin_masters_service, "record_audit"),
        rival=_languages(w, ["en", "pl"]),
    )

    _waited_on_profile_row(result, waited_on)
    assert result.holder.committed and result.rival.committed, result
    prof = (await _profile(w.master)).data["profile"]
    assert (prof["languages"], prof["display_name"]) == (["en", "pl"], "Tymur K.")


# ---------------------------------------------------------------------------
# T10-T12: the withdrawal decides on the row under its lock
# ---------------------------------------------------------------------------


async def test_t10_the_admin_revokes_the_master_withdraws(
    monkeypatch: pytest.MonkeyPatch, w: _W, waited_on: list,
) -> None:
    """The withdrawal waits on the profile row (its users KEY SHARE goes by
    the revocation's NO KEY UPDATE), then finds him suspended: 403, no
    withdrawal, no ledger row, no audit, the balance as it was."""
    amount = await _min_withdrawal()
    await _credit(w.master, amount * 3)
    before = (await _profile(w.master)).available_cents

    result = await race(
        monkeypatch,
        holder=_revoke(w),
        pause_in=(admin_masters_service, "_build_revoke_advisory"),
        rival=_withdraw(w, amount),
    )

    _waited_on_profile_row(result, waited_on)
    assert result.holder.committed
    assert isinstance(result.rival.error, ForbiddenError)
    assert result.rival.error.code == "master_profile_not_verified"
    assert await _withdrawals(w.master) == []
    assert (await _profile(w.master)).available_cents == before
    assert await _count(
        MasterLedger,
        MasterLedger.user_id == w.master["id"],
        MasterLedger.reason.like("withdrawal_hold:%"),
    ) == 0
    assert await _count(
        AuditLog,
        AuditLog.event == "withdrawal_created",
        AuditLog.actor_id == w.master["id"],
    ) == 0


async def test_t11_payout_cleared_meanwhile(
    monkeypatch: pytest.MonkeyPatch, w: _W, waited_on: list,
) -> None:
    """The master clears his payout (the row held) while he withdraws: the
    withdrawal waits and finds none -- 400, no withdrawal."""
    amount = await _min_withdrawal()
    await _credit(w.master, amount * 3)

    async def clear(session: AsyncSession):
        return await clear_master_payout(w.master["id"], session)

    result = await race(
        monkeypatch,
        holder=clear,
        pause_in=(masters_service, "_lock_own_profile"),
        pause="after",
        rival=_withdraw(w, amount),
    )

    _waited_on_profile_row(result, waited_on)
    assert result.holder.committed
    assert "Payout details not configured" in str(result.rival.error)
    assert await _withdrawals(w.master) == []


async def test_t12_payout_changed_meanwhile(
    monkeypatch: pytest.MonkeyPatch, w: _W, waited_on: list,
) -> None:
    """The master changes his payout method (the row held) while he
    withdraws: the withdrawal waits, and its snapshot is the new one."""
    amount = await _min_withdrawal()
    await _credit(w.master, amount * 3)
    new = {"method": "revolut", "details": {"tag": "@tymur"}}

    async def change(session: AsyncSession):
        return await set_master_payout(
            w.master["id"], new["method"], new["details"], session,
        )

    result = await race(
        monkeypatch,
        holder=change,
        pause_in=(masters_service, "_lock_own_profile"),
        pause="after",
        rival=_withdraw(w, amount),
    )

    _waited_on_profile_row(result, waited_on)
    assert result.holder.committed and result.rival.committed, result
    [withdrawal] = await _withdrawals(w.master)
    assert withdrawal.payout_details == new


async def test_the_withdrawal_route_answers_as_before(
    client: AsyncClient, w: _W,
) -> None:
    """The route hands nothing in: the withdrawal is created from the
    locked row, its snapshot the stored payout."""
    amount = await _min_withdrawal()
    await _credit(w.master, amount * 3)

    resp = await client.post(
        f"{MASTERS_URL}/me/withdraw",
        json={"amount_cents": amount},
        headers=w.master["h"],
    )

    assert resp.status_code == 201, resp.text
    [withdrawal] = await _withdrawals(w.master)
    assert withdrawal.payout_details == _PAYOUT
    assert withdrawal.amount_cents == amount
