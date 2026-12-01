# =============================================================================
# VELO -- Tests: the band's cleanup finds accounts without telegram_id (BE-266)
# =============================================================================
#
# telegram_id band: 72020-72039.
#
# BAND PROVENANCE. On 2026-11-29 72020-72039 opened the free window
# 72020-72769 of free_windows() over ALLOWED_SPACE.
#
# What is pinned (tests/helpers.py, THE BAND OWNS ITS USERS):
#   - an account without telegram_id whose address is a band address
#     (band_email) is deleted by its file's cleanup -- both helpers, with
#     delete_users or without -- together with the rows that point at it;
#   - an account with telegram_id keeps the old behaviour (reset, or
#     delete with delete_users) and loses its address;
#   - nothing the band does not own is touched: a number outside the band,
#     another domain, a local part that is not a number, one too long for
#     a bigint;
#   - a second cleanup finds nothing and fails on nothing.
#
# The accounts are inserted directly: no endpoint creates an account
# without telegram_id yet (the sign-up by email comes with BE-271). The
# state itself is reachable -- users.telegram_id is nullable.
# =============================================================================

from datetime import UTC, datetime
from uuid import UUID

import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session_factory
from app.modules.payments.models import UserLedger
from app.modules.users.models import User
from tests.helpers import (
    TEST_EMAIL_DOMAIN,
    band_email,
    cleanup_range,
    full_cleanup_range,
)

_TID_MIN = 72020
_TID_MAX = 72039


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession):
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()


async def _insert(telegram_id: int | None, email: str | None) -> UUID:
    async with get_session_factory()() as s:
        user = User(
            telegram_id=telegram_id,
            first_name="Band",
            email=email,
            email_verified_at=datetime.now(UTC) if email else None,
        )
        s.add(user)
        await s.commit()
        return user.id


async def _row(uid: UUID):
    async with get_session_factory()() as s:
        return (
            await s.execute(
                select(User.email, User.email_verified_at, User.role).where(
                    User.id == uid
                )
            )
        ).one_or_none()


async def _ledger_rows(uid: UUID) -> int:
    async with get_session_factory()() as s:
        return (
            await s.execute(
                select(func.count())
                .select_from(UserLedger)
                .where(UserLedger.user_id == uid)
            )
        ).scalar_one()


async def _full(db_session: AsyncSession, delete_users: bool) -> None:
    await full_cleanup_range(
        db_session, _TID_MIN, _TID_MAX, delete_users=delete_users
    )
    await db_session.commit()


async def _light(db_session: AsyncSession, delete_users: bool) -> None:
    await db_session.rollback()
    await cleanup_range(db_session, _TID_MIN, _TID_MAX)
    await db_session.commit()


def test_band_email_is_a_number_of_the_band_at_the_test_domain() -> None:
    assert band_email(_TID_MIN) == f"{_TID_MIN}@{TEST_EMAIL_DOMAIN}"
    assert TEST_EMAIL_DOMAIN == "tests.example.com"


@pytest.mark.asyncio
@pytest.mark.parametrize("delete_users", [False, True], ids=["reset", "delete"])
async def test_full_cleanup_deletes_the_account_without_telegram_and_its_rows(
    db_session: AsyncSession, delete_users: bool
) -> None:
    """The done-when of BE-266: an account without telegram_id leaves no
    row after its file's cleanup -- nor does a ledger row pointing at it,
    which RESTRICTs the delete and so proves the order. Pair: the band's
    Telegram account is reset or deleted as before, and loses its
    address."""
    no_tid = await _insert(None, band_email(_TID_MIN + 1))
    with_tid = await _insert(_TID_MIN + 2, band_email(_TID_MIN + 2))
    async with get_session_factory()() as s:
        s.add(
            UserLedger(
                user_id=no_tid, amount_cents=0, status="done", reason="be266-probe"
            )
        )
        await s.commit()
    assert await _ledger_rows(no_tid) == 1

    await _full(db_session, delete_users)

    assert await _row(no_tid) is None
    assert await _ledger_rows(no_tid) == 0
    kept = await _row(with_tid)
    if delete_users:
        assert kept is None
    else:
        assert kept is not None
        assert (kept.email, kept.email_verified_at) == (None, None)
        assert kept.role == "user"


@pytest.mark.asyncio
async def test_light_cleanup_deletes_the_account_without_telegram(
    db_session: AsyncSession,
) -> None:
    """cleanup_range too: the account without telegram_id goes, the
    Telegram one stays and loses its address."""
    no_tid = await _insert(None, band_email(_TID_MIN + 3))
    with_tid = await _insert(_TID_MIN + 4, band_email(_TID_MIN + 4))

    await _light(db_session, False)

    assert await _row(no_tid) is None
    kept = await _row(with_tid)
    assert kept is not None
    assert (kept.email, kept.email_verified_at) == (None, None)


# NEHVATKA: addresses the band does not own. A number outside every band
# (1), the band's own number at another domain, a local part that is not
# a number, and one past a bigint -- the last two would break a cast that
# a CASE does not guard.
_FOREIGN = [
    pytest.param(f"1@{TEST_EMAIL_DOMAIN}", id="number-outside-the-band"),
    pytest.param(f"{_TID_MIN + 5}@neighbour.example.com", id="another-domain"),
    pytest.param(f"abc@{TEST_EMAIL_DOMAIN}", id="not-a-number"),
    pytest.param(f"{'9' * 25}@{TEST_EMAIL_DOMAIN}", id="past-a-bigint"),
]


@pytest.mark.asyncio
@pytest.mark.parametrize("clean", [_full, _light], ids=["full", "light"])
@pytest.mark.parametrize("foreign_email", _FOREIGN)
async def test_what_the_band_does_not_own_is_untouched(
    db_session: AsyncSession, clean, foreign_email: str
) -> None:
    """Pair: the band's own account without telegram_id beside it goes."""
    own = await _insert(None, band_email(_TID_MIN + 6))
    foreign = await _insert(None, foreign_email)
    try:
        await clean(db_session, False)

        assert await _row(own) is None
        row = await _row(foreign)
        assert row is not None and row.email == foreign_email
    finally:
        async with get_session_factory()() as s:
            await s.execute(delete(User).where(User.id == foreign))
            await s.commit()


@pytest.mark.asyncio
@pytest.mark.parametrize("clean", [_full, _light], ids=["full", "light"])
async def test_a_second_cleanup_finds_nothing(
    db_session: AsyncSession, clean
) -> None:
    """POVTOR: two accounts without telegram_id in the band, then two
    cleanups -- both gone after the first, the second fails on nothing.
    PUSTOTA rides along: the second runs on a band with no rows."""
    ids = [
        await _insert(None, band_email(_TID_MIN + 7)),
        await _insert(None, band_email(_TID_MIN + 8)),
    ]
    await clean(db_session, False)
    await clean(db_session, False)
    for uid in ids:
        assert await _row(uid) is None
