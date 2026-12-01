# =============================================================================
# VELO -- Tests: the unsubscribe link of mailings (BE-276)
# =============================================================================
#
# telegram_id band: none -- nothing here signs a person in; the jobs are
# emitted directly and taken back.
#
# What is pinned (core/events/notify.py, MAILINGS): every type of
# MAILING_TYPES carries unsubscribe_url = <app>/open/notification_settings,
# no other type does, and the contract (contracts/comms-texts.yaml) lists
# it for exactly these types.
# =============================================================================

from pathlib import Path

import pytest
import yaml
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.events.notify import (
    MAILING_TYPES,
    UNSUBSCRIBE_PATH,
    emit_notification,
)

_CONTRACT = yaml.safe_load(
    (Path(__file__).resolve().parents[2] / "contracts" / "comms-texts.yaml").read_text()
)["types"]


def _variables(type_: str) -> dict[str, str]:
    """What an emit site sends the type: its contract variables but the one
    emit_notification adds itself."""
    return {
        name: f"v-{name}"
        for name in _CONTRACT[type_]["variables"]
        if name != "unsubscribe_url"
    }


async def _emitted(session: AsyncSession, type_: str) -> dict:
    """One job of the type, its payload; the caller rolls it back. Words
    only for a type whose words a person writes (BE-269 part 2: a `words:
    core` job carries none -- the guard refuses them; this helper sent "t"
    and "b" for every type before)."""
    words = (
        {"title": "t", "body": "b"}
        if _CONTRACT[type_]["words"] == "request"
        else {}
    )
    event = await emit_notification(
        session,
        idempotency_key=f"be276-{type_}",
        type=type_,
        target_type="all",
        target_value="*",
        action_data=_variables(type_) or None,
        **words,
    )
    await session.flush()
    return event.payload


# ===========================================================================
# The unsubscribe link
# ===========================================================================


def test_the_contract_lists_the_link_for_the_mailings_only() -> None:
    """The code's set and the contract agree in both directions."""
    with_link = {
        t for t, r in _CONTRACT.items() if "unsubscribe_url" in r.get("variables", [])
    }
    assert with_link == MAILING_TYPES


@pytest.mark.parametrize(
    "type_",
    sorted(t for t in MAILING_TYPES if _CONTRACT[t].get("emitted") is not False),
)
async def test_a_mailing_carries_the_link_to_the_settings(
    db_session: AsyncSession, type_: str
) -> None:
    payload = await _emitted(db_session, type_)
    data = payload.get("data", payload)
    assert data["action_data"]["unsubscribe_url"] == (
        f"https://{settings.domain_frontend}{UNSUBSCRIBE_PATH}"
    )
    # Pair: the emit site's own variables are all there too.
    for name, value in _variables(type_).items():
        assert data["action_data"][name] == value
    await db_session.rollback()


@pytest.mark.parametrize("type_", ["booking.confirmed", "account.password_changed"])
async def test_a_transactional_type_carries_no_link(
    db_session: AsyncSession, type_: str
) -> None:
    payload = await _emitted(db_session, type_)
    data = payload.get("data", payload)
    assert "unsubscribe_url" not in (data.get("action_data") or {})
    await db_session.rollback()
