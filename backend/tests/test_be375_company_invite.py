# =============================================================================
# VELO -- BE-375: a company's invite link in the admin -- got and changed
# =============================================================================
# Band 82990-83014 (the BE-375 handoff).
#
# One link per company, the curator's and the admin's alike. The change writes
# the new token into the link's own row, so there are never two; every INSERT of
# a link stands behind a look under the school's lock, so a creation and a
# change never wait for each other in a circle.
# =============================================================================
from collections.abc import AsyncGenerator
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.admin.schools.service as admin_schools
import app.modules.schools.service as schools
from app.core.app_links import SCHOOL_INVITE
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.exceptions import ConflictError, NotFoundError
from app.modules.admin.schools.service import (
    change_company_invite,
    get_company_invite,
    set_school_closed,
)
from app.modules.masters.models import MasterProfile
from app.modules.schools.models import School, SchoolInvite, SchoolMember
from app.modules.schools.service import (
    get_or_create_school_invite,
    join_school_by_token,
    revoke_school_invite,
)
from tests.be254_world import person
from tests.be375_world import (
    ADMIN_SCHOOLS,
    World,
    as_user,
    audits,
    build,
    give_email,
    journal,
    new_school,
)
from tests.helpers import full_cleanup_range
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 82990, 83014


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


@pytest.fixture
async def w(client: AsyncClient) -> World:
    return await build(client, BAND_MIN)


@pytest.fixture
async def newcomer(client: AsyncClient) -> dict:
    who = await person(client, BAND_MIN + 10, "Nova")
    await give_email(who, "nova@be375.test")
    return who


def _admin_url(school_id: UUID, rotate: bool = False) -> str:
    return f"{ADMIN_SCHOOLS}/{school_id}/invite" + ("/rotate" if rotate else "")


def _curator_url(school_id: UUID) -> str:
    return f"/api/v1/masters/me/schools/{school_id}/invites"


async def _url(client: AsyncClient, who: dict, url: str) -> str:
    resp = await client.post(url, headers=who["h"])
    assert resp.status_code == 200, resp.text
    assert set(resp.json()) == {"invite_url"}
    return resp.json()["invite_url"]


def _token(url: str) -> str:
    return url.split(SCHOOL_INVITE, 1)[1]


async def _tokens(school_id: UUID) -> list[str]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(SchoolInvite.token).where(
                        SchoolInvite.school_id == school_id
                    )
                )
            ).scalars()
        )


async def _join(client: AsyncClient, who: dict, url: str):
    return await client.post(
        "/api/v1/schools/join", headers=who["h"], json={"token": _token(url)},
    )


async def _members(school_id: UUID) -> set[UUID]:
    async with get_session_factory()() as s:
        return set(
            (
                await s.execute(
                    select(SchoolMember.user_id).where(
                        SchoolMember.school_id == school_id
                    )
                )
            ).scalars()
        )


async def _events(school_id: UUID) -> list[str]:
    return [e.event for e in await journal(school_id)]


# -- getting it ---------------------------------------------------------------


async def test_the_admin_and_the_curator_have_one_link(
    client: AsyncClient, w: World,
) -> None:
    """Made by the admin when there is none; got again it writes nothing."""
    made = await _url(client, w.boss, _admin_url(w.company))
    assert await _url(client, w.curator, _curator_url(w.company)) == made
    assert await _url(client, w.boss, _admin_url(w.company)) == made
    assert await _tokens(w.company) == [_token(made)]
    assert [a.event for a in await audits(w.boss)] == ["company_invite_created"]
    [line] = await journal(w.company)
    assert (line.event, line.actor_id) == ("invite_created", w.boss["id"])


async def test_the_curators_link_is_what_the_admin_gets(
    client: AsyncClient, w: World,
) -> None:
    made = await _url(client, w.curator, _curator_url(w.company))
    assert await _url(client, w.boss, _admin_url(w.company)) == made
    assert await audits(w.boss) == []
    assert await _events(w.company) == ["invite_created"]


async def test_a_link_revoked_by_the_curator_is_made_anew(
    client: AsyncClient, w: World,
) -> None:
    old = await _url(client, w.curator, _curator_url(w.company))
    gone = await client.delete(_curator_url(w.company), headers=w.curator["h"])
    assert gone.status_code == 204
    new = await _url(client, w.boss, _admin_url(w.company))
    assert new != old
    assert await _tokens(w.company) == [_token(new)]


# -- changing it --------------------------------------------------------------


async def test_a_change_kills_the_old_link_and_keeps_the_people(
    client: AsyncClient, w: World, newcomer: dict,
) -> None:
    old = await _url(client, w.boss, _admin_url(w.company))
    assert (await _join(client, newcomer, old)).status_code == 200
    people = await _members(w.company)
    assert newcomer["id"] in people

    new = await _url(client, w.boss, _admin_url(w.company, rotate=True))
    assert new != old
    assert await _tokens(w.company) == [_token(new)]
    assert await _members(w.company) == people
    assert await _url(client, w.curator, _curator_url(w.company)) == new

    late = await person(client, BAND_MIN + 11, "Late")
    await give_email(late, "late@be375.test")
    refused = await _join(client, late, old)
    assert (refused.status_code, refused.json()["error"]) == (404, "invite_not_found")
    seen = await client.get(
        f"/api/v1/schools/invites/{_token(old)}", headers=late["h"],
    )
    assert seen.status_code == 404
    assert (await _join(client, late, new)).status_code == 200


async def test_every_change_is_a_change_and_is_written_down(
    client: AsyncClient, w: World,
) -> None:
    urls = [await _url(client, w.boss, _admin_url(w.company))]
    for _ in range(2):
        urls.append(await _url(client, w.boss, _admin_url(w.company, rotate=True)))
    assert len(set(urls)) == 3
    assert await _tokens(w.company) == [_token(urls[-1])]
    assert await _events(w.company) == [
        "invite_created",
        *["invite_revoked", "invite_created"] * 2,
    ]
    lines = await audits(w.boss)
    assert [a.event for a in lines] == [
        "company_invite_created", "company_invite_rotated", "company_invite_rotated",
    ]
    # The token is written nowhere.
    written = str([(a.data, a.target_id) for a in lines]) + str(
        [e.data for e in await journal(w.company)]
    )
    assert str(w.company) in written
    for url in urls:
        assert _token(url) not in written


async def test_a_change_without_a_link_makes_one(
    client: AsyncClient, w: World,
) -> None:
    made = await _url(client, w.boss, _admin_url(w.company, rotate=True))
    assert await _tokens(w.company) == [_token(made)]
    assert [a.event for a in await audits(w.boss)] == ["company_invite_created"]
    assert await _events(w.company) == ["invite_created"]


# -- the refusals -------------------------------------------------------------


@pytest.mark.parametrize("rotate", [False, True])
async def test_the_refusals(
    client: AsyncClient, w: World, monkeypatch: pytest.MonkeyPatch, rotate: bool,
) -> None:
    open_school = await new_school(w.curator, closed=False)
    theirs = await _url(client, w.curator, _curator_url(open_school))
    for school_id, want in (
        (open_school, (409, "school_not_closed")),
        (uuid4(), (404, "school_not_found")),
    ):
        resp = await client.post(_admin_url(school_id, rotate), headers=w.boss["h"])
        assert (resp.status_code, resp.json()["error"]) == want
    assert await _tokens(open_school) == [_token(theirs)]

    ours = await _url(client, w.boss, _admin_url(w.company))
    for who in (w.curator, w.master, w.ihor):
        resp = await client.post(_admin_url(w.company, rotate), headers=who["h"])
        assert resp.status_code == 403
    monkeypatch.setattr(settings, "telegram_bot_url", "")
    resp = await client.post(_admin_url(w.company, rotate), headers=w.boss["h"])
    assert (resp.status_code, resp.json()["error"]) == (503, "bot_url_not_configured")
    # Every refusal left the old link as it was.
    assert await _tokens(w.company) == [_token(ours)]


async def test_a_frozen_company_has_a_link_that_waits(
    client: AsyncClient, w: World, newcomer: dict,
) -> None:
    async def curator_is(status: str) -> None:
        async with get_session_factory()() as s:
            profile = await s.get(MasterProfile, w.curator["id"])
            profile.set_jsonb("data", {**profile.data, "account": {"status": status}})
            await s.commit()

    await curator_is("suspended")
    got = await _url(client, w.boss, _admin_url(w.company))
    new = await _url(client, w.boss, _admin_url(w.company, rotate=True))
    assert new != got
    assert (await _join(client, newcomer, new)).status_code == 404
    await curator_is("verified")
    assert (await _join(client, newcomer, new)).status_code == 200


# -- two at once --------------------------------------------------------------


def _admin_gets(w: World):
    async def call(session: AsyncSession) -> str:
        return await get_company_invite(
            w.company, await as_user(session, w.boss), session,
        )

    return call


def _admin_changes(w: World):
    async def call(session: AsyncSession) -> str:
        return await change_company_invite(
            w.company, await as_user(session, w.boss), session,
        )

    return call


def _curator_gets(w: World):
    async def call(session: AsyncSession) -> str:
        got = await get_or_create_school_invite(
            w.curator["id"], w.company, session,
            actor=await as_user(session, w.curator),
        )
        return got["invite_url"]

    return call


def _curator_revokes(w: World):
    async def call(session: AsyncSession) -> None:
        await revoke_school_invite(
            w.curator["id"], w.company, session,
            actor=await as_user(session, w.curator),
        )

    return call


def _joins(who: dict, url: str):
    async def call(session: AsyncSession) -> dict:
        return await join_school_by_token(
            _token(url), who["id"], session, actor=await as_user(session, who),
        )

    return call


def _opens(w: World):
    async def call(session: AsyncSession) -> None:
        await set_school_closed(
            w.company, False, await as_user(session, w.boss), session,
        )

    return call


async def test_two_changes_at_once_leave_the_last(
    client: AsyncClient, w: World, monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _url(client, w.boss, _admin_url(w.company))
    result = await race(
        monkeypatch,
        holder=_admin_changes(w),
        pause_in=(schools, "_lock_company"),
        rival=_admin_changes(w),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed, result
    assert result.holder.result != result.rival.result
    assert await _tokens(w.company) == [_token(result.rival.result)]


@pytest.mark.parametrize("creator", [_curator_gets, _admin_gets])
async def test_a_creation_against_a_change(
    client: AsyncClient, w: World, monkeypatch: pytest.MonkeyPatch, creator,
) -> None:
    """There is no link. The creator has seen that and holds no lock yet; the
    change makes one and commits. Under the lock the creator finds it."""
    result = await race(
        monkeypatch,
        holder=creator(w),
        pause_in=(schools, "_invite_token"),
        pause="after",
        rival=_admin_changes(w),
    )
    assert_no_deadlock(result)
    assert result.holder.committed and result.rival.committed, result
    assert result.holder.result == result.rival.result
    assert await _tokens(w.company) == [_token(result.rival.result)]
    assert await _events(w.company) == ["invite_created"]


@pytest.mark.parametrize("creator", [_curator_gets, _admin_gets])
async def test_a_change_against_a_creation_that_holds_the_school(
    client: AsyncClient, w: World, monkeypatch: pytest.MonkeyPatch, creator,
) -> None:
    """The creator holds the school and is about to write; the change finds no
    row, waits for the school and gives the link it finds there."""
    lock = "_lock_school_as_owner" if creator is _curator_gets else "_lock_company"
    result = await race(
        monkeypatch,
        holder=creator(w),
        pause_in=(schools, lock),
        pause="after",
        rival=_admin_changes(w),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed, result
    assert result.holder.result == result.rival.result
    assert await _tokens(w.company) == [_token(result.rival.result)]
    assert await _events(w.company) == ["invite_created"]


async def test_a_creator_who_saw_no_link_against_a_change_of_a_newer_one(
    client: AsyncClient, w: World, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """THE CIRCLE. The creator saw no link; meanwhile one was made, and a
    change holds its row and is about to ask for the school. A creator that
    inserts blindly takes the school and waits for that row -- and the change
    waits for the school. He looks again under the lock instead, and waits
    for nobody."""
    real = schools._invite_token
    first = {"look": True}

    async def blind_once(school_id, session):
        if first["look"]:
            first["look"] = False
            return None
        return await real(school_id, session)

    old = await _url(client, w.boss, _admin_url(w.company))
    monkeypatch.setattr(schools, "_invite_token", blind_once)
    result = await race(
        monkeypatch,
        holder=_admin_changes(w),
        pause_in=(schools, "_lock_company"),
        rival=_curator_gets(w),
    )
    assert_no_deadlock(result)
    assert not first["look"], "the creator never took his blind look"
    assert result.holder.committed and result.rival.committed, result
    # As if he had asked a moment earlier.
    assert result.rival.result == old
    assert await _tokens(w.company) == [_token(result.holder.result)]


async def test_two_creations_at_once_are_one_link(
    client: AsyncClient, w: World, monkeypatch: pytest.MonkeyPatch,
) -> None:
    result = await race(
        monkeypatch,
        holder=_admin_gets(w),
        pause_in=(schools, "_lock_company"),
        pause="after",
        rival=_curator_gets(w),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed, result
    assert result.holder.result == result.rival.result
    assert await _events(w.company) == ["invite_created"]


async def test_a_curator_asking_during_a_change_gets_a_link_that_was(
    client: AsyncClient, w: World, monkeypatch: pytest.MonkeyPatch,
) -> None:
    old = await _url(client, w.boss, _admin_url(w.company))
    result = await race(
        monkeypatch,
        holder=_admin_changes(w),
        pause_in=(schools, "_lock_company"),
        rival=_curator_gets(w),
    )
    assert_no_deadlock(result)
    assert result.rival.result == old
    assert await _url(client, w.curator, _curator_url(w.company)) == (
        result.holder.result
    )


@pytest.mark.parametrize("change_first", [True, False])
async def test_a_change_against_a_revocation(
    client: AsyncClient, w: World, monkeypatch: pytest.MonkeyPatch, change_first: bool,
) -> None:
    await _url(client, w.boss, _admin_url(w.company))
    change, revoke = _admin_changes(w), _curator_revokes(w)
    result = await race(
        monkeypatch,
        holder=change if change_first else revoke,
        pause_in=(
            schools, "_lock_company" if change_first else "_lock_school_as_owner",
        ),
        rival=revoke if change_first else change,
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed, result
    left = await _tokens(w.company)
    assert left == ([] if change_first else [_token(result.rival.result)])


async def test_a_change_against_an_opening(
    client: AsyncClient, w: World, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The school opened while the change waited for it: the change is
    refused and its token is rolled back."""
    old = await _url(client, w.boss, _admin_url(w.company))
    result = await race(
        monkeypatch,
        holder=_opens(w),
        pause_in=(admin_schools, "record_audit"),
        rival=_admin_changes(w),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed, result.holder.error
    assert isinstance(result.rival.error, ConflictError)
    assert result.rival.error.code == "school_not_closed"
    assert await _tokens(w.company) == [_token(old)]


async def test_a_change_against_a_join_that_began_before(
    client: AsyncClient, w: World, newcomer: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The join had read the live link: the person is in and stays."""
    old = await _url(client, w.boss, _admin_url(w.company))
    result = await race(
        monkeypatch,
        holder=_joins(newcomer, old),
        pause_in=(schools, "_membership_row"),
        rival=_admin_changes(w),
    )
    assert_no_deadlock(result)
    assert result.holder.committed and result.rival.committed, result
    assert newcomer["id"] in await _members(w.company)
    assert await _tokens(w.company) == [_token(result.rival.result)]


async def test_a_join_after_the_change_finds_nothing(
    client: AsyncClient, w: World, newcomer: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The join comes while the change is not committed: the old link is
    still the link. After the commit it is a 404."""
    old = await _url(client, w.boss, _admin_url(w.company))
    result = await race(
        monkeypatch,
        holder=_admin_changes(w),
        pause_in=(schools, "_lock_company"),
        rival=_joins(newcomer, old),
    )
    assert_no_deadlock(result)
    assert result.holder.committed and result.rival.committed, result
    async with get_session_factory()() as s:
        with pytest.raises(NotFoundError):
            await _joins(w.ihor, old)(s)


async def test_the_school_and_its_link_go_together(
    client: AsyncClient, w: World,
) -> None:
    await _url(client, w.boss, _admin_url(w.company))
    async with get_session_factory()() as s:
        await s.delete(await s.get(School, w.company))
        await s.commit()
    for rotate in (False, True):
        resp = await client.post(_admin_url(w.company, rotate), headers=w.boss["h"])
        assert resp.status_code == 404
