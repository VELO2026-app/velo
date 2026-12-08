# =============================================================================
# VELO -- BE-296: Stripe and the top-up stub out, `payments` dropped
# =============================================================================
# Band 88840-88859 (a free window of the 88xxx space, telegram_id_bands.py).
#
# What is under test:
#   1. POST /api/v1/payments/topup refuses every top-up with 503
#      no_payment_service and writes nothing: no ledger row, no audit row,
#      the balance as it was. Repeated, the same. A malformed body is 422,
#      no session is 401 -- the refusal is not a catch-all.
#   2. The table `payments` is gone (be296a1b2c3d), and the money tables the
#      approval of a withdrawal writes are there.
#   3. Settings carries no Stripe or stub attribute, and the role is still
#      a field (its one remaining use: the prod refusal of `payments`).
#
# Not here: the option `payments` off -> 404 on this route
# (tests/test_options.py derives it from the router).
# =============================================================================

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from tests.helpers import auth_headers, fresh_execute, full_cleanup_range, login_user

BAND_MIN, BAND_MAX = 88840, 88859

_PERSON = BAND_MIN

TOPUP_URL = "/api/v1/payments/topup"


@pytest.fixture(autouse=True)
async def _clean(db_session: AsyncSession):
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()


async def _footprint(user_id: str) -> tuple[int, int, int]:
    """The person's balance, user_ledger rows and audit rows, read fresh."""
    row = (
        await fresh_execute(
            text(
                "SELECT "
                "  (SELECT balance_cents FROM users WHERE id = :uid) AS balance, "
                "  (SELECT count(*) FROM user_ledger WHERE user_id = :uid) AS ledger, "
                "  (SELECT count(*) FROM audit_logs WHERE actor_id = :uid "
                "     AND event LIKE 'payment%') AS audit"
            ),
            {"uid": user_id},
        )
    ).one()
    return row.balance, row.ledger, row.audit


# ---------------------------------------------------------------------------
# 1. The refusal
# ---------------------------------------------------------------------------


async def test_a_topup_is_refused_and_writes_nothing(client: AsyncClient) -> None:
    person = await login_user(client, _PERSON)
    user_id = person["user"]["id"]
    before = await _footprint(user_id)
    assert before == (0, 0, 0)

    resp = await client.post(
        TOPUP_URL,
        json={"amount_cents": 1000},
        headers=auth_headers(person["session_token"]),
    )

    assert resp.status_code == 503
    assert resp.json()["error"] == "no_payment_service"
    assert await _footprint(user_id) == before


async def test_a_repeated_topup_is_refused_alike(client: AsyncClient) -> None:
    person = await login_user(client, _PERSON)
    headers = auth_headers(person["session_token"])

    answers = [
        await client.post(TOPUP_URL, json={"amount_cents": 500}, headers=headers)
        for _ in range(2)
    ]

    assert [a.status_code for a in answers] == [503, 503]
    assert {a.json()["error"] for a in answers} == {"no_payment_service"}
    assert await _footprint(person["user"]["id"]) == (0, 0, 0)


@pytest.mark.parametrize(
    "body",
    [{}, {"amount_cents": 0}, {"amount_cents": -5}, {"amount_cents": "abc"}],
)
async def test_a_malformed_body_is_422_not_the_refusal(
    client: AsyncClient, body: dict
) -> None:
    person = await login_user(client, _PERSON)

    resp = await client.post(
        TOPUP_URL, json=body, headers=auth_headers(person["session_token"])
    )

    assert resp.status_code == 422


async def test_without_a_session_is_401(client: AsyncClient) -> None:
    resp = await client.post(TOPUP_URL, json={"amount_cents": 1000})

    assert resp.status_code == 401


# ---------------------------------------------------------------------------
# 2. The schema
# ---------------------------------------------------------------------------


async def test_payments_is_gone_and_the_money_tables_are_there() -> None:
    names = set(
        (
            await fresh_execute(
                text(
                    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' "
                    "AND tablename IN ('payments', 'withdrawals', 'user_ledger', "
                    "'master_ledger', 'company_ledger')"
                )
            )
        ).scalars()
    )

    assert "payments" not in names
    assert names == {"withdrawals", "user_ledger", "master_ledger", "company_ledger"}


# ---------------------------------------------------------------------------
# 3. Settings
# ---------------------------------------------------------------------------


def test_settings_carry_no_stripe_and_no_stub() -> None:
    stripe_like = [
        name
        for name in (*Settings.model_fields, *vars(Settings))
        if "stripe" in name or "topup" in name
    ]

    assert stripe_like == []
    assert "server_role" in Settings.model_fields
