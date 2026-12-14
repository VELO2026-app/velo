# =============================================================================
# VELO -- BE-330: the held velpay facts for the admin and the mark
# "refund made"
# =============================================================================
# telegram_id band: 80620-80659 (the plan's band for BE-330).
#
# One test per state of the BE-330 gate (the report maps them): what the
# server reads out of a held fact and cleans; the invoice and the person
# of its key; the rule of the mark (owner's ruling 47); the list's filters,
# order and pages; the mark set, taken back, the same value again, its
# refusals and a race of two admins; the rights and the option; the
# migration down and up.
#
# THE WORLD: every held row is made by the real writer -- apply_fact, the
# reader of the feed's own function -- so no row here is one the reader
# could not hold (the migration's test alone writes a row by hand, its
# columns being the subject). Invoices are sown as rows, as
# test_be311_velpay_feed.py sows them: their writer is BE-312. velpay's
# own tables are wiped around every test, as that file wipes them.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from httpx import AsyncClient
from sqlalchemy import delete, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditLog
from app.core.config import settings
from app.core.database import get_engine, get_session_factory
from app.modules.users.helpers import display_name
from app.modules.users.models import User, UserRole
from app.modules.velpay import held as held_module
from app.modules.velpay.facts import Applied, apply_fact, digest
from app.modules.velpay.held import set_refunded
from app.modules.velpay.models import (
    TopupInvoice,
    VelpayFact,
    VelpayHeldFact,
    VelpayProfile,
)
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 80620, 80659

HELD = "/api/v1/admin/velpay/held-facts"

_REVISION = (
    Path(__file__).resolve().parent.parent
    / "migrations/versions/2026_12_14_be330a1b2c3d_held_fact_refund_mark.py"
)

AT = "2026-12-09T10:15:02Z"
AT_MOMENT = datetime(2026, 12, 9, 10, 15, 2, tzinfo=UTC)
UPPER = settings.currency.upper()
# A currency that is not the instance's.
OTHER = "EUR" if UPPER != "EUR" else "PLN"

_seq = {"next": 5000}


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


async def _wipe_feed(session: AsyncSession) -> None:
    """velpay's own tables, as test_be311_velpay_feed.py wipes them."""
    await session.execute(delete(VelpayFact))
    await session.execute(delete(VelpayHeldFact))
    await session.execute(delete(VelpayProfile))


@pytest.fixture(autouse=True)
async def _clean(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    # The cleanup rolls back what came before it (helpers.py, H-R1): the
    # feed's tables are wiped after it, in the same transaction.
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await _wipe_feed(db_session)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await _wipe_feed(db_session)
    await db_session.commit()


async def _login(client: AsyncClient, n: int, name: str, *, admin: bool) -> dict:
    auth = await login_user(client, telegram_id=BAND_MIN + n, first_name=name)
    uid = UUID(auth["user"]["id"])
    if admin:
        async with get_session_factory()() as s:
            (await s.get(User, uid)).role = UserRole.ADMIN.value
            await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


async def _row_user(n: int, first: str | None, last: str | None) -> UUID:
    async with get_session_factory()() as s:
        user = User(telegram_id=BAND_MIN + n, first_name=first, last_name=last)
        s.add(user)
        await s.commit()
        return user.id


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    """Two admins, a client who is no admin, a person with a name and one
    without -- the people of the invoices."""
    return {
        "admin": await _login(client, 0, "Olena", admin=True),
        "admin2": await _login(client, 1, "Taras", admin=True),
        "user": await _login(client, 2, "Ivan", admin=False),
        "named": await _row_user(10, "Pavlo", "Koval"),
        "nameless": await _row_user(11, None, None),
    }


async def _invoice(
    user_id: UUID,
    *,
    status: str = "issued",
    amount: int = 50000,
    currency: str | None = None,
) -> TopupInvoice:
    """An invoice as BE-312 issues it, in velo's lowercase currency."""
    now = datetime.now(UTC).replace(microsecond=0)
    row = TopupInvoice(
        key=f"t{uuid4().hex}",
        user_id=user_id,
        idempotency_key=uuid4().hex,
        amount_cents=amount,
        currency=currency or settings.currency,
        lang="en",
        issued_at=now,
        expires_at=now + timedelta(days=1),
        status=status,
    )
    if status == "paid":
        row.paid_at = now
        row.paid_fact_id = uuid4()
    async with get_session_factory()() as s:
        s.add(row)
        await s.commit()
        await s.refresh(row)
    return row


def _fact(kind: str, key: str | None = None, *, data: Any = None, **over) -> dict:
    """A fact of the feed with a fresh id and the next seq (contract 5.1);
    a paid or overpaid one carries 500.00 of the instance's currency."""
    _seq["next"] += 1
    out: dict[str, Any] = {
        "id": str(uuid4()),
        "seq": _seq["next"],
        "kind": "profile" if kind == "profile.changed" else "invoice",
        "type": kind,
        "at": AT,
    }
    if key is not None:
        out["key"] = key
    if data is not None:
        out["data"] = data
    elif kind in ("invoice.paid", "invoice.overpaid"):
        out["data"] = {"amount": 50000, "currency": UPPER, "payment": "pay-1"}
    out.update(over)
    return out


async def _hold(*facts: Any) -> list[UUID]:
    """Each fact through the reader's own apply_fact, all in ONE
    transaction (they share held_at); the ids of their held rows."""
    async with get_session_factory()() as s:
        for one in facts:
            assert await apply_fact(s, one) == Applied.HELD, one
        await s.commit()
        rows = {
            row.digest: row.id
            for row in (await s.execute(select(VelpayHeldFact))).scalars()
        }
    return [rows[digest(one)] for one in facts]


async def _row(held_id: UUID) -> VelpayHeldFact:
    async with get_session_factory()() as s:
        return await s.get(VelpayHeldFact, held_id)


async def _audits(held_id: UUID) -> list[AuditLog]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(AuditLog)
                    .where(AuditLog.target_id == held_id)
                    .order_by(AuditLog.created_at)
                )
            ).scalars()
        )


async def _list(client: AsyncClient, who: dict, **params) -> dict:
    resp = await client.get(HELD, params=params, headers=who["h"])
    assert resp.status_code == 200, resp.text
    return resp.json()


def _by_id(body: dict, held_id: UUID) -> dict:
    return next(i for i in body["items"] if i["id"] == str(held_id))


async def _only(client: AsyncClient, world: dict, held_id: UUID) -> dict:
    return _by_id(await _list(client, world["admin"]), held_id)


async def _put(client: AsyncClient, who: dict, held_id: UUID, body: Any):
    return await client.put(f"{HELD}/{held_id}", json=body, headers=who["h"])


def _moment(value: str | None) -> datetime | None:
    return datetime.fromisoformat(value) if value is not None else None


# ---------------------------------------------------------------------------
# A held fact of each reason, by the reader
# ---------------------------------------------------------------------------


@pytest.fixture
async def zoo(world: dict) -> dict[str, UUID]:
    """One held fact per reason, and unknown_key of each kind of type --
    every one made by apply_fact."""
    issued = await _invoice(world["named"])
    paid = await _invoice(world["named"], status="paid")
    foreign = await _invoice(world["named"], currency=OTHER.lower())
    names = [
        "overpaid",
        "key_already_paid",
        "amount_mismatch",
        "currency_mismatch",
        "currency_not_instance",
        "unknown_key_paid",
        "unknown_key_overpaid",
        "unknown_key_expired",
        "bad_field",
        "bad_profile",
    ]
    ids = await _hold(
        _fact("invoice.overpaid", issued.key),
        _fact("invoice.paid", paid.key),
        _fact(
            "invoice.paid",
            issued.key,
            data={"amount": 1, "currency": UPPER},
        ),
        _fact(
            "invoice.paid",
            issued.key,
            data={"amount": 50000, "currency": OTHER},
        ),
        _fact(
            "invoice.paid",
            foreign.key,
            data={"amount": 50000, "currency": OTHER},
        ),
        _fact("invoice.paid", "no-such-key-1"),
        _fact("invoice.overpaid", "no-such-key-2"),
        _fact("invoice.expired", "no-such-key-3"),
        # A payment with its money of form but no key: bad_field (ruling
        # 47 -- no mark, velpay's breach of contract 5.1).
        _fact("invoice.paid"),
        _fact("profile.changed", data={"currency": 5}),
    )
    return dict(zip(names, ids, strict=True))


REFUNDABLE = {
    "overpaid": True,
    "key_already_paid": True,
    "amount_mismatch": True,
    "currency_mismatch": True,
    "currency_not_instance": True,
    "unknown_key_paid": True,
    "unknown_key_overpaid": True,
    "unknown_key_expired": False,
    "bad_field": False,
    "bad_profile": False,
}


async def test_each_reason_is_held_and_listed_with_its_reason(
    client: AsyncClient, world: dict, zoo: dict[str, UUID],
) -> None:
    body = await _list(client, world["admin"])
    assert body["total"] == len(zoo)
    reasons = {name: _by_id(body, held_id)["reason"] for name, held_id in zoo.items()}
    assert reasons == {
        name: "unknown_key" if name.startswith("unknown_key") else name
        for name in zoo
    }


async def test_the_mark_is_for_money_that_left_the_card_alone(
    client: AsyncClient, world: dict, zoo: dict[str, UUID],
) -> None:
    """Owner's ruling 47: the five reasons and unknown_key of a paid or an
    overpaid fact; not bad_field (a payment without its key included), not
    bad_profile, not unknown_key of a type with no money."""
    body = await _list(client, world["admin"])
    assert {
        name: _by_id(body, held_id)["refundable"] for name, held_id in zoo.items()
    } == REFUNDABLE


@pytest.mark.parametrize(
    "reason",
    [
        "overpaid",
        "key_already_paid",
        "unknown_key",
        "amount_mismatch",
        "currency_mismatch",
        "currency_not_instance",
        "bad_field",
        "bad_profile",
    ],
)
async def test_the_reason_filter_and_its_total(
    client: AsyncClient, world: dict, zoo: dict[str, UUID], reason: str,
) -> None:
    body = await _list(client, world["admin"], reason=reason)
    expected = {
        str(held_id)
        for name, held_id in zoo.items()
        if name == reason or (reason == "unknown_key" and name.startswith(reason))
    }
    assert {i["id"] for i in body["items"]} == expected
    assert body["total"] == len(expected)
    assert {i["reason"] for i in body["items"]} == {reason}


async def test_a_foreign_reason_is_refused(client: AsyncClient, world: dict) -> None:
    resp = await client.get(
        HELD, params={"reason": "lost"}, headers=world["admin"]["h"],
    )
    assert resp.status_code == 422


async def test_a_reason_given_twice_answers_by_one(
    client: AsyncClient, world: dict, zoo: dict[str, UUID],
) -> None:
    resp = await client.get(
        f"{HELD}?reason=overpaid&reason=bad_field", headers=world["admin"]["h"],
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert len({i["reason"] for i in body["items"]}) == 1
    assert body["total"] == 1


@pytest.mark.parametrize("refundable", [True, False])
async def test_the_refundable_filter_is_the_rule(
    client: AsyncClient, world: dict, zoo: dict[str, UUID], refundable: bool,
) -> None:
    body = await _list(client, world["admin"], refundable=str(refundable).lower())
    expected = {
        str(zoo[name]) for name, value in REFUNDABLE.items() if value is refundable
    }
    assert {i["id"] for i in body["items"]} == expected
    assert body["total"] == len(expected)


async def test_what_is_left_to_refund(
    client: AsyncClient, world: dict, zoo: dict[str, UUID],
) -> None:
    """refundable=true&refunded=false: the refundable facts without the
    mark; refunded=false alone holds the facts with no money too."""
    resp = await _put(client, world["admin"], zoo["overpaid"], {"refunded": True})
    assert resp.status_code == 200, resp.text

    left = await _list(client, world["admin"], refundable="true", refunded="false")
    assert {i["id"] for i in left["items"]} == {
        str(zoo[name])
        for name, value in REFUNDABLE.items()
        if value and name != "overpaid"
    }
    unmarked = await _list(client, world["admin"], refunded="false")
    assert unmarked["total"] == len(zoo) - 1
    marked = await _list(client, world["admin"], refunded="true")
    assert [i["id"] for i in marked["items"]] == [str(zoo["overpaid"])]


# ---------------------------------------------------------------------------
# What is read out of a fact, and cleaned
# ---------------------------------------------------------------------------


async def test_an_overpaid_fact_whole(client: AsyncClient, world: dict) -> None:
    invoice = await _invoice(world["named"])
    fact = _fact("invoice.overpaid", invoice.key)
    [held_id] = await _hold(fact)
    row = await _row(held_id)

    item = await _only(client, world, held_id)
    assert _moment(item.pop("held_at")) == row.held_at
    assert _moment(item.pop("fact_at")) == AT_MOMENT
    assert _moment(item["invoice"].pop("issued_at")) == invoice.issued_at
    assert item == {
        "id": str(held_id),
        "reason": "overpaid",
        "fact_id": fact["id"],
        "fact_type": "invoice.overpaid",
        "key": invoice.key,
        "amount_cents": 50000,
        "currency": UPPER,
        "payment": "pay-1",
        "invoice": {
            "id": str(invoice.id),
            "status": "issued",
            "amount_cents": 50000,
            # velo's form, lower case -- the fact's is upper case.
            "currency": settings.currency,
        },
        "person": {"id": str(world["named"]), "name": "Pavlo Koval"},
        "fact": fact,
        "refundable": True,
        "refunded_at": None,
        "refunded_by": None,
    }


@pytest.mark.parametrize(
    ("data", "reason", "amount", "currency"),
    [
        # The amount of the wrong form: bad_field; the currency still read.
        ({"amount": 0, "currency": UPPER}, "bad_field", None, UPPER),
        ({"amount": -5, "currency": UPPER}, "bad_field", None, UPPER),
        ({"amount": 1.5, "currency": UPPER}, "bad_field", None, UPPER),
        ({"amount": True, "currency": UPPER}, "bad_field", None, UPPER),
        ({"amount": "100", "currency": UPPER}, "bad_field", None, UPPER),
        ({"currency": UPPER}, "bad_field", None, UPPER),
        # The currency of the wrong form: the amount still read.
        (
            {"amount": 50000, "currency": UPPER.lower()},
            "currency_mismatch",
            50000,
            None,
        ),
        ({"amount": 50000, "currency": "UA"}, "currency_mismatch", 50000, None),
        ({"amount": 50000, "currency": 980}, "bad_field", 50000, None),
        ({"amount": 50000}, "bad_field", 50000, None),
        # `data` not an object.
        ("money", "bad_field", None, None),
    ],
    ids=[
        "amount_0", "amount_negative", "amount_float", "amount_true",
        "amount_string", "amount_none", "currency_lower", "currency_short",
        "currency_number", "currency_none", "data_not_object",
    ],
)
async def test_the_amount_and_the_currency_are_read_apart_and_cleaned(
    client: AsyncClient,
    world: dict,
    data: Any,
    reason: str,
    amount: int | None,
    currency: str | None,
) -> None:
    invoice = await _invoice(world["named"])
    [held_id] = await _hold(_fact("invoice.paid", invoice.key, data=data))

    item = await _only(client, world, held_id)
    assert (item["reason"], item["amount_cents"], item["currency"]) == (
        reason, amount, currency,
    )
    # A field of the wrong form is null; the fact whole is there, and its
    # invoice -- its key is good.
    assert item["fact"]["data"] == data
    assert item["invoice"]["id"] == str(invoice.id)


@pytest.mark.parametrize(
    ("payment", "shown"),
    [("pay-1", "pay-1"), ("", None), (123, None), (None, None)],
    ids=["string", "empty", "number", "none"],
)
async def test_the_payment_is_a_string_not_empty(
    client: AsyncClient, world: dict, payment: Any, shown: str | None,
) -> None:
    data: dict[str, Any] = {"amount": 50000, "currency": UPPER}
    if payment is not None:
        data["payment"] = payment
    [held_id] = await _hold(_fact("invoice.overpaid", "no-such-key", data=data))
    assert (await _only(client, world, held_id))["payment"] == shown


@pytest.mark.parametrize(
    ("at", "shown"),
    [
        ("2026-12-09T10:15:02Z", AT_MOMENT),
        ("2026-12-09T12:15:02+02:00", AT_MOMENT),
        ("2026-12-09T10:15:02", None),
        ("2026-12-09", None),
        ("yesterday", None),
        (5, None),
        (None, None),
    ],
    ids=["utc", "offset", "naive", "date", "words", "number", "none"],
)
async def test_the_moment_of_a_fact_needs_its_zone(
    client: AsyncClient, world: dict, at: Any, shown: datetime | None,
) -> None:
    fact = _fact("invoice.overpaid", "no-such-key")
    if at is None:
        del fact["at"]
    else:
        fact["at"] = at
    [held_id] = await _hold(fact)
    assert _moment((await _only(client, world, held_id))["fact_at"]) == shown


@pytest.mark.parametrize(
    "fact",
    [[1, 2], "a fact", 7, None],
    ids=["list", "string", "number", "null"],
)
async def test_a_fact_that_is_no_object_shows_itself_alone(
    client: AsyncClient, world: dict, fact: Any,
) -> None:
    [held_id] = await _hold(fact)
    item = await _only(client, world, held_id)
    assert item["reason"] == "bad_field"
    assert item["fact"] == fact
    assert {
        k: item[k]
        for k in (
            "fact_id", "fact_type", "fact_at", "key", "amount_cents",
            "currency", "payment", "invoice", "person",
        )
    } == dict.fromkeys(
        (
            "fact_id", "fact_type", "fact_at", "key", "amount_cents",
            "currency", "payment", "invoice", "person",
        )
    )
    assert item["refundable"] is False


async def test_an_object_without_its_type_or_with_a_long_one(
    client: AsyncClient, world: dict,
) -> None:
    no_type = _fact("invoice.paid", "no-such-key")
    del no_type["type"]
    long_type = _fact("x" * 65, id="not-a-uuid")
    profile = _fact("profile.changed", data={"currency": UPPER})
    ids = await _hold(no_type, long_type, profile)
    body = await _list(client, world["admin"])
    assert [_by_id(body, i)["fact_type"] for i in ids] == [
        None, None, "profile.changed",
    ]
    assert [_by_id(body, i)["reason"] for i in ids] == [
        "bad_field", "bad_field", "bad_profile",
    ]
    # No good id: none is shown, the row has none.
    assert _by_id(body, ids[1])["fact_id"] is None


# ---------------------------------------------------------------------------
# The invoice and its person
# ---------------------------------------------------------------------------


async def test_the_invoice_of_the_key_in_each_status(
    client: AsyncClient, world: dict,
) -> None:
    invoices = {
        status: await _invoice(world["named"], status=status)
        for status in ("issued", "expired", "refused", "paid")
    }
    wrong = {"amount": 1, "currency": UPPER}
    ids = await _hold(
        _fact("invoice.paid", invoices["issued"].key, data=wrong),
        _fact("invoice.paid", invoices["expired"].key, data=wrong),
        _fact("invoice.paid", invoices["refused"].key, data=wrong),
        _fact("invoice.paid", invoices["paid"].key),
    )
    body = await _list(client, world["admin"])
    shown = [_by_id(body, i) for i in ids]
    assert [(i["reason"], i["invoice"]["status"]) for i in shown] == [
        ("amount_mismatch", "issued"),
        ("amount_mismatch", "expired"),
        ("amount_mismatch", "refused"),
        ("key_already_paid", "paid"),
    ]
    assert [i["invoice"]["id"] for i in shown] == [
        str(invoices[s].id) for s in ("issued", "expired", "refused", "paid")
    ]


async def test_no_invoice_without_a_key_or_of_an_unknown_one(
    client: AsyncClient, world: dict,
) -> None:
    no_key, unknown = await _hold(
        _fact("invoice.paid"), _fact("invoice.paid", "no-such-key"),
    )
    body = await _list(client, world["admin"])
    assert [
        (_by_id(body, i)["key"], _by_id(body, i)["invoice"], _by_id(body, i)["person"])
        for i in (no_key, unknown)
    ] == [(None, None, None), ("no-such-key", None, None)]


async def test_a_person_without_a_name_is_named_as_velo_names_one(
    client: AsyncClient, world: dict,
) -> None:
    invoice = await _invoice(world["nameless"])
    [held_id] = await _hold(_fact("invoice.overpaid", invoice.key))
    assert (await _only(client, world, held_id))["person"] == {
        "id": str(world["nameless"]),
        "name": display_name(None, None),
    }


# ---------------------------------------------------------------------------
# The list: order and pages
# ---------------------------------------------------------------------------


async def test_newest_first_then_by_id_when_held_together(
    client: AsyncClient, world: dict,
) -> None:
    """Six facts held in one transaction share held_at: they go by id,
    descending; a fact held later comes before them."""
    together = await _hold(
        *(_fact("invoice.overpaid", f"no-such-key-{n}") for n in range(6))
    )
    [later] = await _hold(_fact("invoice.overpaid", "no-such-key-later"))
    assert len({(await _row(i)).held_at for i in together}) == 1

    body = await _list(client, world["admin"])
    assert [i["id"] for i in body["items"]] == [
        str(later),
        *sorted((str(i) for i in together), reverse=True),
    ]


@pytest.mark.parametrize(
    ("limit", "offset", "page"),
    [
        (2, 0, [0, 1]),
        (2, 4, [4]),
        (1, 2, [2]),
        (100, 0, [0, 1, 2, 3, 4]),
        (5, 5, []),
        (5, 50, []),
    ],
    ids=["first", "last_part", "one", "most", "at_edge", "beyond"],
)
async def test_a_page_and_its_total(
    client: AsyncClient, world: dict, limit: int, offset: int, page: list[int],
) -> None:
    ids = []
    for n in range(5):
        ids += await _hold(_fact("invoice.overpaid", f"no-such-key-{n}"))
    newest_first = list(reversed(ids))

    body = await _list(client, world["admin"], limit=limit, offset=offset)
    assert [i["id"] for i in body["items"]] == [str(newest_first[n]) for n in page]
    assert (body["total"], body["limit"], body["offset"]) == (5, limit, offset)


async def test_the_default_page(client: AsyncClient, world: dict) -> None:
    body = await _list(client, world["admin"])
    assert (body["items"], body["total"], body["limit"], body["offset"]) == (
        [], 0, 20, 0,
    )


@pytest.mark.parametrize(
    "params",
    [{"limit": 0}, {"limit": 101}, {"offset": -1}],
    ids=["limit_0", "limit_101", "offset_negative"],
)
async def test_pages_beyond_their_bounds_are_refused(
    client: AsyncClient, world: dict, params: dict,
) -> None:
    resp = await client.get(HELD, params=params, headers=world["admin"]["h"])
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# The mark
# ---------------------------------------------------------------------------


async def test_the_mark_is_set_and_taken_back_each_move_audited(
    client: AsyncClient, world: dict,
) -> None:
    admin = world["admin"]
    invoice = await _invoice(world["named"])
    [held_id] = await _hold(_fact("invoice.overpaid", invoice.key))

    before = datetime.now(UTC)
    resp = await _put(client, admin, held_id, {"refunded": True})
    assert resp.status_code == 200, resp.text
    item = resp.json()
    async with get_session_factory()() as s:
        name = display_name(*(
            await s.execute(
                select(User.first_name, User.last_name).where(User.id == admin["id"])
            )
        ).one())
    assert item["refunded_by"] == {"id": str(admin["id"]), "name": name}
    row = await _row(held_id)
    assert (row.refunded_by_user_id, _moment(item["refunded_at"])) == (
        admin["id"], row.refunded_at,
    )
    assert row.refunded_at >= before
    # The list shows what the answer showed.
    assert await _only(client, world, held_id) == item

    [set_audit] = await _audits(held_id)
    assert (set_audit.event, set_audit.actor_id, set_audit.target_type) == (
        "held_fact_refunded", admin["id"], "velpay_held_fact",
    )
    assert set_audit.data == {
        "reason": "overpaid",
        "key": invoice.key,
        "fact_id": item["fact_id"],
        "amount_cents": 50000,
        "currency": UPPER,
        "payment": "pay-1",
        "refunded_at": row.refunded_at.isoformat(),
    }

    resp = await _put(client, world["admin2"], held_id, {"refunded": False})
    assert resp.status_code == 200, resp.text
    assert (resp.json()["refunded_at"], resp.json()["refunded_by"]) == (None, None)
    cleared = await _row(held_id)
    assert (cleared.refunded_at, cleared.refunded_by_user_id) == (None, None)
    audits = await _audits(held_id)
    assert [a.event for a in audits] == ["held_fact_refunded", "held_fact_unrefunded"]
    assert (audits[1].actor_id, audits[1].data["refunded_at"]) == (
        world["admin2"]["id"], row.refunded_at.isoformat(),
    )


async def test_the_same_value_again_changes_nothing_and_audits_nothing(
    client: AsyncClient, world: dict,
) -> None:
    [held_id] = await _hold(_fact("invoice.overpaid", "no-such-key"))

    # No mark, and none asked for.
    resp = await _put(client, world["admin"], held_id, {"refunded": False})
    assert resp.status_code == 200, resp.text
    assert (resp.json()["refunded_at"], await _audits(held_id)) == (None, [])

    await _put(client, world["admin"], held_id, {"refunded": True})
    first = await _row(held_id)
    resp = await _put(client, world["admin2"], held_id, {"refunded": True})
    assert resp.status_code == 200, resp.text
    again = await _row(held_id)
    assert (again.refunded_at, again.refunded_by_user_id) == (
        first.refunded_at, world["admin"]["id"],
    )
    assert [a.event for a in await _audits(held_id)] == ["held_fact_refunded"]


async def test_no_such_held_fact(client: AsyncClient, world: dict) -> None:
    resp = await _put(client, world["admin"], uuid4(), {"refunded": True})
    assert resp.status_code == 404
    assert resp.json()["error"] == "held_fact_not_found"


@pytest.mark.parametrize("refunded", [True, False])
@pytest.mark.parametrize(
    "name", ["bad_field", "bad_profile", "unknown_key_expired"],
)
async def test_a_fact_without_money_has_no_mark_whatever_the_body(
    client: AsyncClient,
    world: dict,
    zoo: dict[str, UUID],
    name: str,
    refunded: bool,
) -> None:
    held_id = zoo[name]
    resp = await _put(client, world["admin"], held_id, {"refunded": refunded})
    assert resp.status_code == 409
    assert resp.json()["error"] == "held_fact_not_refundable"
    row = await _row(held_id)
    assert (row.refunded_at, row.refunded_by_user_id, await _audits(held_id)) == (
        None, None, [],
    )


@pytest.mark.parametrize(
    "body",
    [{"refunded": "true"}, {"refunded": 1}, {"refunded": True, "by": "me"}, {}],
    ids=["string", "number", "extra_field", "missing"],
)
async def test_a_body_not_of_its_form_is_refused(
    client: AsyncClient, world: dict, body: dict,
) -> None:
    [held_id] = await _hold(_fact("invoice.overpaid", "no-such-key"))
    resp = await _put(client, world["admin"], held_id, body)
    assert resp.status_code == 422
    assert ((await _row(held_id)).refunded_at, await _audits(held_id)) == (None, [])


async def test_two_admins_at_once_one_mark_and_one_audit(
    world: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The holder stands under the row's lock, its mark decided, before its
    audit; the rival waits on the row, then finds the holder's mark and
    writes nothing."""
    [held_id] = await _hold(_fact("invoice.overpaid", "no-such-key"))

    def mark(admin_id: UUID):
        async def call(session: AsyncSession) -> object:
            admin = await session.get(User, admin_id)
            return await set_refunded(session, admin, held_id, True)

        return call

    result = await race(
        monkeypatch,
        holder=mark(world["admin"]["id"]),
        pause_in=(held_module, "_audit"),
        rival=mark(world["admin2"]["id"]),
    )
    assert_no_deadlock(result)
    assert (result.holder.committed, result.rival.committed) == (True, True)
    assert result.rival_waited
    row = await _row(held_id)
    assert row.refunded_by_user_id == world["admin"]["id"]
    assert [(a.event, a.actor_id) for a in await _audits(held_id)] == [
        ("held_fact_refunded", world["admin"]["id"]),
    ]


# ---------------------------------------------------------------------------
# Rights and the option
# ---------------------------------------------------------------------------


async def test_a_client_who_is_no_admin_is_refused(
    client: AsyncClient, world: dict,
) -> None:
    [held_id] = await _hold(_fact("invoice.overpaid", "no-such-key"))
    listed = await client.get(HELD, headers=world["user"]["h"])
    marked = await _put(client, world["user"], held_id, {"refunded": True})
    assert (listed.status_code, marked.status_code) == (403, 403)
    assert (await _row(held_id)).refunded_at is None


async def test_nobody_signed_in_is_refused(client: AsyncClient, world: dict) -> None:
    [held_id] = await _hold(_fact("invoice.overpaid", "no-such-key"))
    listed = await client.get(HELD)
    marked = await client.put(f"{HELD}/{held_id}", json={"refunded": True})
    assert (listed.status_code, marked.status_code) == (401, 401)


async def test_payments_off_closes_both(
    client: AsyncClient, world: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    [held_id] = await _hold(_fact("invoice.overpaid", "no-such-key"))
    monkeypatch.setattr(settings, "option_payments", False)
    listed = await client.get(HELD, headers=world["admin"]["h"])
    marked = await _put(client, world["admin"], held_id, {"refunded": True})
    assert (listed.status_code, marked.status_code) == (404, 404)
    assert (await _row(held_id)).refunded_at is None


# ---------------------------------------------------------------------------
# The migration
# ---------------------------------------------------------------------------


async def test_both_columns_of_the_mark_or_neither(world: dict) -> None:
    [held_id] = await _hold(_fact("invoice.overpaid", "no-such-key"))
    for values in (
        {"refunded_at": datetime.now(UTC)},
        {"refunded_by_user_id": world["admin"]["id"]},
    ):
        with pytest.raises(IntegrityError, match="ck_velpay_held_refund_mark"):
            async with get_session_factory()() as s:
                row = await s.get(VelpayHeldFact, held_id)
                for name, value in values.items():
                    setattr(row, name, value)
                await s.commit()


def _revision():
    spec = spec_from_file_location("be330", _REVISION)
    rev = module_from_spec(spec)
    spec.loader.exec_module(rev)
    return rev


_COLUMNS = (
    "SELECT count(*) FROM information_schema.columns WHERE table_name = "
    "'velpay_held_facts' AND column_name IN ('refunded_at', 'refunded_by_user_id')"
)


async def _down_and_up() -> list:
    """Down, then up, in one transaction rolled back: the suite's base is
    not touched. A row is written by hand between them -- a row of before
    the migration."""
    rev = _revision()

    def steps(conn) -> list:
        with Operations.context(MigrationContext.configure(conn)):
            rows = conn.execute(
                text("SELECT count(*) FROM velpay_held_facts")
            ).scalar_one()
            rev.downgrade()
            gone = conn.execute(text(_COLUMNS)).scalar_one()
            conn.execute(
                text(
                    "INSERT INTO velpay_held_facts (id, digest, fact, reason) "
                    "VALUES (:id, :digest, '{}'::jsonb, 'overpaid')"
                ),
                {"id": uuid4(), "digest": "b" * 64},
            )
            rev.upgrade()
            back = conn.execute(text(_COLUMNS)).scalar_one()
            marks = conn.execute(
                text(
                    "SELECT count(*), count(refunded_at), count(refunded_by_user_id) "
                    "FROM velpay_held_facts"
                )
            ).one()
            return [rows, gone, back, tuple(marks)]

    async with get_engine().connect() as conn:
        tx = await conn.begin()
        try:
            return await conn.run_sync(steps)
        finally:
            await tx.rollback()


async def test_the_migration_goes_down_and_up_on_an_empty_table() -> None:
    """Up leaves the row written before it without a mark."""
    assert await _down_and_up() == [0, 0, 2, (1, 0, 0)]


async def test_the_migration_goes_down_and_up_on_a_filled_table(
    client: AsyncClient, world: dict,
) -> None:
    """Down drops the mark set (its history is in the audit log); up leaves
    every row without one."""
    marked, plain = await _hold(
        _fact("invoice.overpaid", "no-such-key-1"),
        _fact("invoice.overpaid", "no-such-key-2"),
    )
    resp = await _put(client, world["admin"], marked, {"refunded": True})
    assert resp.status_code == 200, resp.text
    assert await _down_and_up() == [2, 0, 2, (3, 0, 0)]
    # Rolled back: the mark is where it was.
    assert (await _row(marked)).refunded_at is not None
    assert (await _row(plain)).refunded_at is None
