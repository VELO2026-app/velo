# =============================================================================
# VELO -- Tests: the names given to guests (GT-21, stream/guest_names.py)
# =============================================================================
#
# What is pinned here:
#   1. the generator, pure: 768 names of two parts, the quality agrees with the
#      god, a name in use is never given, the search always ends;
#   2. the table: a name is unique in ONE practice (another may have the same),
#      never blank, and goes with its practice;
#   3. the claim: it never repeats the master, a lost race is tried again, and
#      out of tries it is None -- not an error.
#
# THE RACE IS BUILT, NOT FAKED: another transaction holds the same name,
# uncommitted, while the claim reads the names in use and inserts; the unique
# index blocks the insert until the other commits. Only the randomness is
# fixed, by claim_guest_name's own parameter.
#
# Who comes in under which name -- tests/test_be422_entry.py.
# =============================================================================

import asyncio
import random
from collections.abc import AsyncGenerator
from uuid import UUID

import pytest
from sqlalchemy import delete, select, text, update
from sqlalchemy.exc import IntegrityError

from app.core.database import get_session_factory
from app.modules.masters.models import MasterProfile
from app.modules.practices.models import Practice
from app.modules.stream import guests
from app.modules.stream.guest_names import _BASES, GODS, QUALITIES, generate
from app.modules.stream.models import MeetingGuestName, PracticeMeeting
from tests.stream_world import World

# -- 1. The generator ------------------------------------------------------------


def test_the_dictionaries_give_768_names_of_two_parts() -> None:
    """48 gods and 16 qualities (the owner's ruling). Every word is one token:
    a stored name is split back into its two parts at the first space."""
    assert (len(GODS), len(QUALITIES)) == (48, 16)
    words = [god for god, _ in GODS] + [word for pair in QUALITIES for word in pair]
    assert all(word and len(word.split()) == 1 for word in words)
    everything = {base.display.casefold() for base in _BASES}
    assert len(everything) == 768
    assert generate([], random.Random(0)).display.casefold() in everything


def test_the_quality_agrees_with_the_god() -> None:
    feminine = {god for god, gender in GODS if gender.value == "f"}
    assert feminine
    for base in _BASES:
        ending = "ая" if base.last in feminine else ("ий", "ый", "ой")
        assert base.first.endswith(ending), base.display


def test_a_name_in_use_is_not_given_whatever_its_case() -> None:
    keep = _BASES[100]
    taken = [base.display.upper() for base in _BASES if base != keep]
    for seed in range(20):
        assert generate(taken, random.Random(seed)) == keep


def test_numbers_begin_at_two_and_step_past_the_taken() -> None:
    bases = [base.display for base in _BASES]
    assert generate(bases, random.Random(1)).last.endswith(" 2")
    second = [f"{base} 2" for base in bases]
    assert generate(bases + second, random.Random(1)).last.endswith(" 3")


def test_the_search_ends_at_eighteen_thousand_taken() -> None:
    """Dense -- every name holds every number up to 24; and with holes, where
    a lower free number must be found."""
    bases = [base.display for base in _BASES]
    dense = bases + [f"{base} {n}" for base in bases for n in range(2, 25)]
    rng = random.Random(7)
    for taken, ending in ((dense, " 25"), (rng.sample(dense, 18000), "")):
        folded = {name.casefold() for name in taken}
        for _ in range(50):
            name = generate(taken, rng).display
            assert name.casefold() not in folded
            assert name.endswith(ending)


# -- 2. The table ----------------------------------------------------------------


@pytest.fixture
async def world() -> AsyncGenerator[World, None]:
    made = World()
    await made.begin()
    yield made
    await made.end()


async def _give(practice: UUID, *names: str) -> None:
    async with get_session_factory()() as session:
        session.add_all(
            MeetingGuestName(practice_id=practice, display_name=name) for name in names
        )
        await session.commit()


async def _given(practice: UUID) -> list[str]:
    async with get_session_factory()() as session:
        return sorted(
            await session.scalars(
                select(MeetingGuestName.display_name).where(
                    MeetingGuestName.practice_id == practice
                )
            )
        )


async def test_a_name_is_unique_in_its_practice_alone(world: World) -> None:
    one, other = await world.practice(), await world.practice()
    await _give(one, "Тихий Нерей")
    with pytest.raises(IntegrityError, match="uq_meeting_guest_names_practice_name"):
        await _give(one, "Тихий Нерей")
    await _give(other, "Тихий Нерей")
    assert await _given(one) == await _given(other) == ["Тихий Нерей"]


@pytest.mark.parametrize("blank", ["", "   ", "\t\n "])
async def test_a_blank_name_is_refused_by_the_table(world: World, blank: str) -> None:
    """Pair: a name with spaces around it is a name."""
    practice = await world.practice()
    with pytest.raises(IntegrityError, match="ck_meeting_guest_names_not_blank"):
        await _give(practice, blank)
    await _give(practice, " Дерзкий Тюр ")
    assert await _given(practice) == [" Дерзкий Тюр "]


async def test_the_names_go_with_their_practice(world: World) -> None:
    practice, other = await world.practice(), await world.practice()
    await _give(practice, "Пылающий Шива", "Громкий Один")
    await _give(other, "Громкий Один")
    assert len(await _given(practice)) == 2
    async with get_session_factory()() as session:
        await session.execute(delete(Practice).where(Practice.id == practice))
        await session.commit()
    assert await _given(practice) == []
    assert await _given(other) == ["Громкий Один"]


# -- 3. The claim ----------------------------------------------------------------


async def test_a_guest_is_not_named_as_the_master(world: World) -> None:
    """Every name but one is given out, and that one is the master's own, in
    another case: the guest gets a number."""
    meeting = await world.meeting(status="active", connection="main", external_id="m")
    practice = (await world.row(meeting)).practice_id
    his = _BASES[0]
    async with get_session_factory()() as session:
        await session.execute(
            update(MasterProfile)
            .where(MasterProfile.user_id == world.master)
            .values(
                data={
                    "profile": {"display_name": f"{his.first.lower()} {his.last}"}
                }
            )
        )
        await session.commit()
    await _give(practice, *(base.display for base in _BASES[1:]))
    async with get_session_factory()() as session:
        row = await guests.claim_guest_name(
            await session.get(Practice, practice),
            await session.get(PracticeMeeting, meeting),
            session,
            rng=random.Random(3),
        )
        assert row is not None
        assert row.display_name.endswith(" 2")


async def _wait_for_a_waiter() -> None:
    async with get_session_factory()() as probe:
        for _ in range(250):
            if await probe.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type ="
                    " 'Lock' AND datname = current_database()"
                )
            ):
                return
            await asyncio.sleep(0.02)
    raise AssertionError("the claim never met the other's name")


@pytest.mark.parametrize(("tries", "named"), [(2, True), (1, False)])
async def test_a_lost_race_is_tried_again_and_never_raised(
    world: World, tries: int, named: bool
) -> None:
    meeting = await world.meeting(status="active", connection="main", external_id="m")
    practice = (await world.row(meeting)).practice_id
    make = get_session_factory()
    async with make() as rival, make() as claimant:
        mine = await claimant.get(Practice, practice)
        row = await claimant.get(PracticeMeeting, meeting)
        taken = generate(
            await guests._names_in_use(mine, row, claimant), random.Random(11)
        ).display
        rival.add(MeetingGuestName(practice_id=practice, display_name=taken))
        await rival.flush()
        claim = asyncio.create_task(
            guests.claim_guest_name(
                mine, row, claimant, rng=random.Random(11), max_attempts=tries
            )
        )
        await _wait_for_a_waiter()
        await rival.commit()
        got = await claim
        await claimant.commit()
        assert (got is not None) is named
        names = {taken, got.display_name} if got else {taken}
    assert await _given(practice) == sorted(names)
    assert len(names) == 1 + named
