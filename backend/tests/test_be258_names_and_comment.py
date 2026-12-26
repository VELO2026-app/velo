# =============================================================================
# VELO -- BE-226, BE-227, BE-258: the master's name in the payouts, the names
# and the category in the reports, the master's comment on his method
# change-request
# =============================================================================
# telegram_id band: 82880-82899.
# =============================================================================
from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session_factory
from app.modules.masters.models import MasterProfile
from app.modules.payments.service import record_master_ledger
from app.modules.reports.models import Report
from app.modules.users.models import UserRole
from app.modules.withdrawals.models import Withdrawal
from tests.be254_world import admin, person, practice
from tests.helpers import full_cleanup_range

BAND_MIN, BAND_MAX = 82880, 82899

WITHDRAWALS = "/api/v1/admin/withdrawals"
REPORTS = "/api/v1/admin/reports"
REQUESTS = "/api/v1/admin/masters/method-change-requests"
SUBMIT = "/api/v1/masters/me/method-change-request"


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


@pytest.fixture
async def boss(client: AsyncClient) -> dict:
    return await admin(client, BAND_MIN)


async def _master(
    client: AsyncClient, n: int, *name: str | None, studio: str = "Studio", **kw,
) -> dict:
    return await person(
        client, BAND_MIN + n, *name, role=UserRole.MASTER,
        profile={"display_name": studio, "methods": ["yoga"]}, **kw,
    )


# -- BE-226: payouts -------------------------------------------------------------


async def _payout(master: dict, amount: int = 5000) -> UUID:
    """A pending request with its money frozen, as create_withdrawal leaves
    it."""
    async with get_session_factory()() as s:
        row = Withdrawal(
            user_id=master["id"], amount_cents=amount, fee_cents=100,
            currency="eur", payout_details={"method": "bank", "details": {}},
        )
        s.add(row)
        await record_master_ledger(
            user_id=master["id"], amount_cents=amount, reason="test:hold",
            is_frozen=True, session=s,
        )
        await s.commit()
        return row.id


async def test_the_payouts_name_their_masters(
    client: AsyncClient, boss: dict,
) -> None:
    """The name of the application and not of the account (BE-127; it was the
    account's "First Last", "Мастер" for one without): the account of a master
    may be nameless; a revoked one keeps a row with his name; the filter takes
    one master."""
    ira = await _master(client, 1, "Ira", "Bondar")
    nameless = await _master(client, 2, None, None, studio="Studio Two")
    revoked = await _master(
        client, 3, "Taras", None, studio="Studio Three", status="suspended",
    )
    for who in (ira, ira, nameless, revoked):
        await _payout(who)

    async def names(**params) -> list[str]:
        resp = await client.get(
            WITHDRAWALS, headers=boss["h"], params={"limit": 100, **params},
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["total"] == len(body["items"])
        return [item["master_name"] for item in body["items"]]

    assert await names(master_id=str(ira["id"])) == ["Studio"] * 2
    assert await names(master_id=str(nameless["id"])) == ["Studio Two"]
    assert await names(master_id=str(revoked["id"])) == ["Studio Three"]
    assert await names(master_id=str(ira["id"]), status="approved") == []
    assert await names(master_id=str(uuid4())) == []
    assert {"Studio", "Studio Two", "Studio Three"} <= set(await names())


@pytest.mark.parametrize(
    ("act", "body"), [("approve", {}), ("reject", {"note": "wrong account"})],
)
async def test_a_decision_answers_with_the_name(
    client: AsyncClient, boss: dict, act: str, body: dict,
) -> None:
    ira = await _master(client, 1, "Ira", "Bondar")
    payout = await _payout(ira)
    resp = await client.post(
        f"{WITHDRAWALS}/{payout}/{act}", headers=boss["h"], json=body,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["master_name"] == "Studio"
    assert resp.json()["payout_details"]["method"] == "bank"


# -- BE-227, BE-258: reports --------------------------------------------------------


async def _report(
    by: dict, target_type: str, target_id: UUID, reason: str = "other",
) -> str:
    async with get_session_factory()() as s:
        row = Report(
            reporter_id=by["id"], target_type=target_type, target_id=target_id,
            reason=reason,
        )
        s.add(row)
        await s.commit()
        return str(row.id)


async def _found(client: AsyncClient, boss: dict, **params) -> dict[str, dict]:
    resp = await client.get(
        REPORTS, headers=boss["h"], params={"limit": 100, **params},
    )
    assert resp.status_code == 200, resp.text
    return {item["id"]: item for item in resp.json()["items"]}


async def test_the_reports_name_both_sides(
    client: AsyncClient, boss: dict,
) -> None:
    """A master reported is named by his application, one who reports -- a
    person, as any other -- by his account."""
    ira = await _master(client, 1, "Ira", "Bondar")
    mute = await person(client, BAND_MIN + 2, None, None)
    session_id = await practice(ira, "Morning", datetime.now(UTC))
    deleted = await practice(ira, "Gone draft", datetime.now(UTC), status="deleted")
    expected = {
        await _report(mute, "master", ira["id"]): ("Участник", "Studio"),
        await _report(mute, "practice", session_id): ("Участник", "Morning"),
        await _report(mute, "practice", deleted): ("Участник", "Gone draft"),
        await _report(mute, "practice", uuid4()): ("Участник", None),
        await _report(mute, "user", uuid4()): ("Участник", None),
        await _report(ira, "user", mute["id"]): ("Ira Bondar", "Участник"),
    }
    rows = await _found(client, boss)
    named = {
        key: (rows[key]["reporter_name"], rows[key]["target_name"])
        for key in expected
    }
    assert named == expected
    for key, names in expected.items():
        card = (await client.get(f"{REPORTS}/{key}", headers=boss["h"])).json()
        assert (card["reporter_name"], card["target_name"]) == names


async def test_a_master_without_an_account_name_is_named_as_masters_are(
    client: AsyncClient, boss: dict,
) -> None:
    """By his application, as every master is; "Мастер" for him is gone with
    the state it named (BE-127): no master is without a name."""
    mute = await _master(client, 1, None, None)
    who = await person(client, BAND_MIN + 2, "Lev")
    key = await _report(who, "master", mute["id"])
    assert (await _found(client, boss))[key]["target_name"] == "Studio"


@pytest.mark.parametrize(
    ("act", "body"), [("resolve", {"resolution_note": "done"}), ("dismiss", {})],
)
async def test_a_verdict_answers_with_the_names(
    client: AsyncClient, boss: dict, act: str, body: dict,
) -> None:
    lev = await person(client, BAND_MIN + 1, "Lev")
    ira = await person(client, BAND_MIN + 2, "Ira")
    key = await _report(lev, "user", ira["id"])
    resp = await client.post(f"{REPORTS}/{key}/{act}", headers=boss["h"], json=body)
    assert resp.status_code == 200, resp.text
    assert (resp.json()["reporter_name"], resp.json()["target_name"]) == ("Lev", "Ira")


async def test_the_person_is_not_told_the_names(client: AsyncClient) -> None:
    lev = await person(client, BAND_MIN + 1, "Lev")
    await _report(lev, "user", uuid4())
    body = (await client.get("/api/v1/reports/me", headers=lev["h"])).json()
    assert body["items"] and "target_name" not in body["items"][0]


async def test_reports_by_category(client: AsyncClient, boss: dict) -> None:
    """The codes are what stands before " — ", split by ", "."""
    lev = await person(client, BAND_MIN + 1, "Lev")
    reasons = {
        "one": "spam",
        "two": "abuse, spam",
        "said": "fraud — spam, abuse, all of it",
        "commented": "abuse, other — he wrote — twice",
        "old": "Спам в чате",
        "near": "spammer",
        "hyphen": "spam - and a comment",
    }
    keys = {
        await _report(lev, "user", uuid4(), reason): name
        for name, reason in reasons.items()
    }

    async def named(**params) -> set[str]:
        rows = await _found(client, boss, **params)
        return {keys[key] for key in rows if key in keys}

    assert await named(category="spam") == {"one", "two"}
    assert await named(category="abuse") == {"two", "commented"}
    assert await named(category="fraud") == {"said"}
    assert await named(category="other") == {"commented"}
    assert await named(category="disrupted_practice") == set()
    assert await named() == set(reasons)
    assert await named(category="spam", status="resolved") == set()
    assert await named(category="spam", target_type="practice") == set()


@pytest.mark.parametrize("category", ["payments", "", "SPAM"])
async def test_an_unknown_category_is_422(
    client: AsyncClient, boss: dict, category: str,
) -> None:
    resp = await client.get(REPORTS, headers=boss["h"], params={"category": category})
    assert resp.status_code == 422


# -- BE-258: the comment of a method change-request ------------------------------------


async def _submit(client: AsyncClient, master: dict, **body):
    return await client.post(
        SUBMIT, headers=master["h"],
        json={"proposed_methods": ["breathwork"], **body},
    )


async def _request(client: AsyncClient, boss: dict, master: dict) -> dict | None:
    body = (
        await client.get(REQUESTS, headers=boss["h"], params={"limit": 100})
    ).json()
    return next(
        (i for i in body["items"] if i["user_id"] == str(master["id"])), None,
    )


@pytest.mark.parametrize(
    ("sent", "kept"),
    [
        ({"comment": "  Finished the course.  "}, "Finished the course."),
        ({"comment": "x" * 1000}, "x" * 1000),
        ({"comment": f"  {'x' * 1000}  "}, "x" * 1000),
        ({"comment": "   "}, None),
        ({"comment": ""}, None),
        ({"comment": None}, None),
        ({}, None),
    ],
)
async def test_the_comment_reaches_the_admin_and_the_master(
    client: AsyncClient, boss: dict, sent: dict, kept: str | None,
) -> None:
    ira = await _master(client, 1, "Ira")
    resp = await _submit(client, ira, **sent)
    assert resp.status_code == 201, resp.text
    assert resp.json()["method_change_request"]["comment"] == kept
    assert (await _request(client, boss, ira))["comment"] == kept


@pytest.mark.parametrize("comment", ["x" * 1001, "a\x00b"])
async def test_a_comment_that_cannot_be_kept_is_422(
    client: AsyncClient, boss: dict, comment: str,
) -> None:
    ira = await _master(client, 1, "Ira")
    assert (await _submit(client, ira, comment=comment)).status_code == 422
    assert await _request(client, boss, ira) is None


async def test_a_request_from_before_the_comment_is_read(
    client: AsyncClient, boss: dict,
) -> None:
    ira = await _master(client, 1, "Ira")
    async with get_session_factory()() as s:
        profile = await s.get(MasterProfile, ira["id"])
        profile.set_jsonb("data", {
            **profile.data,
            "profile": {
                **profile.data["profile"],
                "method_change_request": {
                    "status": "pending",
                    "proposed_methods": ["x"],
                    "submitted_at": datetime.now(UTC).isoformat(),
                },
            },
        })
        await s.commit()
    assert (await _request(client, boss, ira))["comment"] is None
    me = (await client.get("/api/v1/masters/me", headers=ira["h"])).json()
    assert me["method_change_request"]["comment"] is None


async def test_the_comment_outlives_a_second_press_and_a_refusal(
    client: AsyncClient, boss: dict,
) -> None:
    """A second request while the first waits is 409 and leaves the first
    comment; a refused request keeps it; an approved one takes it away."""
    ira = await _master(client, 1, "Ira")
    base = f"/api/v1/admin/masters/{ira['id']}/method-change-request"
    assert (await _submit(client, ira, comment="first")).status_code == 201
    assert (await _submit(client, ira, comment="second")).status_code == 409
    assert (await _request(client, boss, ira))["comment"] == "first"

    refusal = await client.post(
        f"{base}/reject", headers=boss["h"], json={"reason": "no"},
    )
    assert refusal.status_code == 200, refusal.text
    me = (await client.get("/api/v1/masters/me", headers=ira["h"])).json()
    assert me["method_change_request"]["comment"] == "first"

    assert (await _submit(client, ira, comment="third")).status_code == 201
    assert (
        await client.post(f"{base}/approve", headers=boss["h"], json={})
    ).status_code == 200
    me = (await client.get("/api/v1/masters/me", headers=ira["h"])).json()
    assert me["method_change_request"] is None
