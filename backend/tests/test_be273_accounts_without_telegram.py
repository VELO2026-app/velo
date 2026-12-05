# =============================================================================
# VELO Backend -- Tests: an account without Telegram is named, told and found
# (BE-273)
# =============================================================================
#
#   1. setrole: the account is a Telegram ID (digits) or a confirmed address
#      (normalize_address of auth/password.py, the sign-in's own function),
#      one argument; the positional call of
#      frontend/e2e/stack/up.sh (`set_role.py <id> A --yes`) still works.
#   2. the support signal's sender: name -> @username -> address -> a dash.
#   3. the console: the confirmed address next to telegram_id
#      (account_email of a master, email of a participant).
# =============================================================================
import sys
from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

import pytest
import yaml
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session_factory
from app.modules.admin.participants.service import list_participants
from app.modules.admin.users.service import get_master_by_id, list_masters
from app.modules.auth import password
from app.modules.masters.models import MasterProfile
from app.modules.support.service import _sender_name
from app.modules.users.models import User, UserRole
from scripts import set_role
from tests.helpers import band_email, full_cleanup_range

BAND_MIN, BAND_MAX = 88900, 88919


@pytest.fixture(autouse=True)
async def _clean(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()


@pytest.fixture
def setrole(monkeypatch: pytest.MonkeyPatch):
    """Run `set_role.py <args>` through main; the engine stays up."""

    async def _keep_engine() -> None:
        return None

    monkeypatch.setattr(set_role, "dispose_engine", _keep_engine)

    async def _run(*args: str) -> int:
        monkeypatch.setattr(sys, "argv", ["set_role.py", *args])
        return await set_role.main()

    return _run


async def _make_user(
    *, telegram_id: int | None = None, email: str | None = None,
    role: str = UserRole.USER.value, first_name: str | None = "Band",
) -> UUID:
    async with get_session_factory()() as s:
        user = User(
            telegram_id=telegram_id,
            email=email,
            email_verified_at=datetime.now(UTC) if email else None,
            first_name=first_name,
            role=role,
        )
        s.add(user)
        await s.commit()
        return user.id


async def _role(uid: UUID) -> str:
    async with get_session_factory()() as s:
        return (await s.execute(select(User.role).where(User.id == uid))).scalar_one()


# ---------------------------------------------------------------------------
# 1. setrole
# ---------------------------------------------------------------------------


def test_setrole_reads_an_address_by_the_sign_ins_own_function() -> None:
    """One normalisation of a typed address in velo: setrole calls the very
    function the email sign-in looks an address up by -- not a copy that
    could drift from it."""
    assert set_role.normalize_address is password.normalize_address
    assert set_role.normalize_address("  Ann.Lee@Example.COM \n") == (
        "ann.lee@example.com"
    )


def test_an_account_is_digits_or_an_address() -> None:
    assert set_role.parse_account("607031") == ("telegram_id", 607031)
    assert set_role.parse_account(" Ann@Example.com ") == ("email", "ann@example.com")


@pytest.mark.parametrize(
    "raw",
    ["", "+5", "-5", " 5", "5 ", "12a", "\u0661\u0662", "x", "@x.com", "a@",
     "a@b@c", "a b@c.d", "ann@exa mple.com"],
)
def test_anything_else_is_not_an_account(raw: str) -> None:
    with pytest.raises(ValueError):
        set_role.parse_account(raw)


@pytest.mark.parametrize("raw", ["12a", "a@b@c", " 5"])
async def test_a_wrong_account_is_2(setrole, raw: str) -> None:
    with pytest.raises(SystemExit) as exc:
        await setrole(raw, "A", "--yes")
    assert exc.value.code == 2


async def test_the_positional_call_of_the_e2e_stack_still_works(setrole) -> None:
    """frontend/e2e/stack/up.sh runs `set_role.py 607031 A --yes`: a Telegram
    ID first, the role second -- the same shape, on a band ID."""
    uid = await _make_user(telegram_id=BAND_MIN)
    assert await setrole(str(BAND_MIN), "A", "--yes") == 0
    assert await _role(uid) == UserRole.ADMIN.value


async def test_an_account_without_telegram_is_found_by_address(setrole) -> None:
    address = band_email(BAND_MIN + 1)
    uid = await _make_user(email=address)
    assert await setrole(f"  {address.upper()} ", "A", "--yes") == 0
    assert await _role(uid) == UserRole.ADMIN.value


async def test_an_account_with_both_is_one_row_by_either(setrole) -> None:
    address = band_email(BAND_MIN + 2)
    uid = await _make_user(telegram_id=BAND_MIN + 2, email=address)
    other = await _make_user(telegram_id=BAND_MIN + 3)
    assert await setrole(address, "A", "--yes") == 0
    assert await setrole(str(BAND_MIN + 2), "A", "--yes") == 0  # already admin
    assert await _role(uid) == UserRole.ADMIN.value
    assert await _role(other) == UserRole.USER.value


async def test_an_address_no_one_has_confirmed_is_1(setrole) -> None:
    assert await setrole(band_email(BAND_MIN + 4), "A", "--yes") == 1


async def test_the_list_shows_the_address_and_puts_no_telegram_last(
    setrole, capsys,
) -> None:
    await _make_user(email=band_email(BAND_MIN + 5), role=UserRole.ADMIN.value)
    await _make_user(telegram_id=BAND_MIN + 6, role=UserRole.ADMIN.value)
    await setrole()
    out = capsys.readouterr().out
    with_telegram = out.index(f"{BAND_MIN + 6} · —")
    without = out.index(f"None · {band_email(BAND_MIN + 5)}")
    assert with_telegram < without


def test_the_verb_takes_the_account() -> None:
    root = Path(__file__).resolve().parents[2]
    path = root / "primer.yaml"
    if not path.exists():  # the test image keeps it at the root (BE-195)
        path = Path("/primer.yaml")
    verb = yaml.safe_load(path.read_text(encoding="utf-8"))["verbs"]["setrole"]
    assert verb["args"] == ["account", "role"]


# ---------------------------------------------------------------------------
# 2. the support signal's sender
# ---------------------------------------------------------------------------


def _user(**fields) -> User:
    return User(credentials=fields.pop("credentials", {}), **fields)


@pytest.mark.parametrize(
    "fields,expected",
    [
        ({"first_name": "Ann", "email": "a@x.com",
          "credentials": {"telegram_username": "ann"}}, "Ann"),
        ({"credentials": {"telegram_username": "ann"}, "email": "a@x.com"}, "@ann"),
        ({"email": "a@x.com"}, "a@x.com"),
        ({"first_name": "  ", "credentials": {"telegram_username": " "},
          "email": "a@x.com"}, "a@x.com"),
        ({}, "—"),
        ({"first_name": " ", "email": None}, "—"),
    ],
)
def test_the_sender_is_the_name_then_username_then_address(
    fields: dict, expected: str,
) -> None:
    assert _sender_name(_user(**fields)) == expected


# ---------------------------------------------------------------------------
# 3. the console
# ---------------------------------------------------------------------------


async def test_a_master_carries_the_account_address_apart_from_the_card(
    db_session: AsyncSession,
) -> None:
    address = band_email(BAND_MIN + 7)
    uid = await _make_user(email=address, role=UserRole.MASTER.value)
    async with get_session_factory()() as s:
        s.add(MasterProfile(user_id=uid, data={
            "account": {"status": "verified"},
            "profile": {"display_name": "Card", "methods": [], "email": "card@x.com"},
            "availability": {"is_accepting": True},
        }))
        await s.commit()
    detail = await get_master_by_id(uid, db_session)
    assert detail.account_email == address
    assert detail.email == "card@x.com"
    assert detail.telegram_id is None
    # The list row carries it too (its own construction, not inherited).
    page = await list_masters(db_session, limit=100)
    row = next(item for item in page.items if item.id == uid)
    assert row.account_email == address


async def test_a_participant_carries_the_address_or_none(
    db_session: AsyncSession,
) -> None:
    address = band_email(BAND_MIN + 8)
    with_address = await _make_user(email=address)
    without = await _make_user(telegram_id=BAND_MIN + 9)
    page = await list_participants(db_session, limit=100)
    by_id = {item.id: item for item in page.items}
    assert by_id[with_address].email == address
    assert by_id[with_address].telegram_id is None
    assert by_id[without].email is None
