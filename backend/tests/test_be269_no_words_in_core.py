# =============================================================================
# VELO Backend -- Tests: no words in the core (BE-269 part 2)
# =============================================================================
#
# The words of every message are the brands' templates (comms v4.4, part E):
# a job of a `words: core` type carries its variables alone, a `words:
# request` type (the announcement) carries the words a person wrote. Held
# here: the seam (emit_notification -- both words or neither, none in the
# envelope when there are none), the guard's new verdicts, and the source
# itself -- the types sent with words are exactly the announcement and the
# account letters the guard still tolerates (tests/notification_guard.py,
# KNOWN CEILING), so the tolerance cannot outlive the words.
# =============================================================================
import ast
from pathlib import Path

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.events.models import OutboxEvent
from app.core.events.notify import emit_notification
from tests.notification_guard import WORDS_TOLERATED, check, contract

APP = Path(__file__).resolve().parents[1] / "app"
_KEY = "be269-no-words"
_USER = "00000000-0000-4000-8000-000000000269"


def _vars(type_key: str) -> dict:
    return {name: "x" for name in contract()[type_key]["variables"]}


async def _emitted(db_session: AsyncSession, key: str) -> dict:
    row = (
        await db_session.execute(
            select(OutboxEvent).where(
                OutboxEvent.payload["idempotency_key"].astext == key
            )
        )
    ).scalar_one()
    return row.payload


# ---------------------------------------------------------------------------
# The seam
# ---------------------------------------------------------------------------


async def test_a_core_job_carries_no_words_in_its_envelope(
    db_session: AsyncSession,
) -> None:
    await emit_notification(
        db_session,
        idempotency_key=f"{_KEY}:core",
        type="booking.confirmed",
        target_type="user",
        target_value=_USER,
        action_data={
            "action": "open_practice",
            "params": {},
            **_vars("booking.confirmed"),
        },
    )
    payload = await _emitted(db_session, f"{_KEY}:core")
    await db_session.rollback()
    assert "title" not in payload and "body" not in payload
    assert payload["action_data"]["practice_title"] == "x"


async def test_a_persons_words_go_as_written(db_session: AsyncSession) -> None:
    await emit_notification(
        db_session,
        idempotency_key=f"{_KEY}:request",
        type="system.announcement",
        target_type="all",
        target_value="*",
        title="Закрываемся на ремонт",
        body="До понедельника.",
    )
    payload = await _emitted(db_session, f"{_KEY}:request")
    await db_session.rollback()
    assert (payload["title"], payload["body"]) == (
        "Закрываемся на ремонт",
        "До понедельника.",
    )


@pytest.mark.parametrize("words", [{"title": "T"}, {"body": "B"}])
async def test_one_word_without_the_other_is_refused(
    db_session: AsyncSession,
    words: dict,
) -> None:
    with pytest.raises(ValueError, match="title and body go together"):
        await emit_notification(
            db_session,
            idempotency_key=f"{_KEY}:half",
            type="system.announcement",
            target_type="all",
            target_value="*",
            **words,
        )


# ---------------------------------------------------------------------------
# The guard
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "words", [{"title": "T"}, {"body": "B"}, {"title": "T", "body": "B"}]
)
def test_a_core_type_with_words_is_a_violation(words: dict) -> None:
    payload = {
        "type": "wallet.topup_confirmed",
        "action_data": _vars("wallet.topup_confirmed"),
    }
    names = " and ".join(k for k in ("title", "body") if k in words)
    assert check({**payload, **words}) == [
        f"wallet.topup_confirmed: sends {names} -- its templates write them"
    ]
    assert check(payload) == []


def test_the_tolerated_letters_pass_with_their_words() -> None:
    for type_key in WORDS_TOLERATED:
        assert contract()[type_key]["words"] == "core"
        assert (
            check(
                {
                    "type": type_key,
                    "title": "T",
                    "body": "B",
                    **{"action_data": _vars(type_key)},
                }
            )
            == []
        )


# ---------------------------------------------------------------------------
# The source
# ---------------------------------------------------------------------------


def _module_strings() -> dict[str, str]:
    """Module-level NAME = "string" bindings of app/, by name -- a type
    constant is often imported from the module that declares it."""
    bound: dict[str, str] = {}
    for path in APP.rglob("*.py"):
        for node in ast.parse(path.read_text(encoding="utf-8")).body:
            if isinstance(node, ast.Assign) and isinstance(node.value, ast.Constant):
                for target in node.targets:
                    if isinstance(target, ast.Name) and isinstance(
                        node.value.value, str
                    ):
                        bound[target.id] = node.value.value
    return bound


def _types_sent_with_words() -> set[str]:
    """Every type an emit_notification call in app/ sends with title or
    body: the `type=` a string, or a module-level name bound to one (in its
    own module or imported). One that resolves to neither is reported by
    its place, so it cannot slip past."""
    names = _module_strings()
    found: set[str] = set()
    for path in APP.rglob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if not (
                isinstance(node, ast.Call)
                and getattr(node.func, "id", getattr(node.func, "attr", None))
                == "emit_notification"
            ):
                continue
            kw = {k.arg: k.value for k in node.keywords}
            if "title" not in kw and "body" not in kw:
                continue
            value = kw.get("type")
            if isinstance(value, ast.Constant):
                found.add(value.value)
            elif isinstance(value, ast.Name) and value.id in names:
                found.add(names[value.id])
            else:
                found.add(f"<{path.relative_to(APP)}:{node.lineno}>")
    return found


def test_the_tolerated_letters_still_carry_words() -> None:
    """The types sent with words are EXACTLY the announcement (a person's
    words) and the account letters the guard tolerates. A core type that
    gains words fails here; a tolerated letter whose words are gone fails
    here too -- then its name leaves WORDS_TOLERATED (KNOWN CEILING, point 4)."""
    assert _types_sent_with_words() == {"system.announcement", *WORDS_TOLERATED}
