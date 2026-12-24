# =============================================================================
# BE-422 -- the practices of the removed service go whole
# (migrations/versions/2026_12_24_be422a1b2c3d_first_service_removed.py)
# =============================================================================
#
# The revision itself, on rows written as before it, in one transaction that is
# rolled back. The tables it looks for are made here by the names it holds
# itself: this file names none.
#
# What is pinned here:
#   1. a paid and completed practice goes although purchases are RESTRICT, and
#      no row of any table names it afterwards but the audit journal and the
#      cancels themselves -- found by reading every column of every table;
#   2. the three ledgers sum to zero before and after, the cached balances are
#      their ledgers' sums;
#   3. a package bought on it stays with its person, its rows forget the
#      practice, the session spent on it is available again;
#      -- and the pair of it: a package an admin refunded already takes no
#      session back and nobody is paid for it: that person's wallet and every
#      row of his ledger are, to the byte, what they were. NO ROW IS ADDED to
#      any ledger: what stands there after stood there before;
#   4. a practice of meet stays with its money, an old row of the removed
#      service or not;
#   5. NO NETWORK: what comms holds is cancelled by rows of the outbox, not
#      sent yet; a practice older than 30 days gets none;
#   6. RESTRICT is there afterwards;
#   7. a database with nothing to remove passes.
# =============================================================================

import socket
from datetime import UTC, datetime
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from types import ModuleType
from uuid import UUID, uuid4

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import Connection, inspect, text
from sqlalchemy.exc import IntegrityError

from app.core.database import get_engine

_REVISION = (
    Path(__file__).resolve().parents[1]
    / "migrations/versions/2026_12_24_be422a1b2c3d_first_service_removed.py"
)


def _revision() -> ModuleType:
    spec = spec_from_file_location("be422a", _REVISION)
    rev = module_from_spec(spec)
    spec.loader.exec_module(rev)
    assert (rev.revision, rev.down_revision) == ("be422a1b2c3d", "be319a1b2c3d")
    return rev


async def _rolled_back(steps) -> None:
    async with get_engine().connect() as conn:
        tx = await conn.begin()
        try:
            await conn.run_sync(steps)
        finally:
            await tx.rollback()


def _tables_of_before(conn: Connection, rev: ModuleType) -> str:
    """meet_meetings and the removed service's tables, as much of them as the
    revision reads. Returns the name of the latter's meetings."""
    conn.execute(
        text(
            "CREATE TABLE meet_meetings "
            "(practice_id uuid REFERENCES practices (id) ON DELETE CASCADE, "
            "generation int, status varchar(20))"
        )
    )
    for name in rev._TABLES:
        conn.execute(text(f"CREATE TABLE {name} (practice_id uuid)"))
    return rev._TABLES[-1]


def _insert(conn: Connection, table: str, **values: object) -> UUID:
    values = {"id": uuid4()} | values
    if table == "master_profiles":
        del values["id"]
    conn.execute(
        text(
            f"INSERT INTO {table} ({', '.join(values)}) "
            f"VALUES ({', '.join(':' + v for v in values)})"
        ),
        values,
    )
    return values.get("id")


def _practice(conn: Connection, master: UUID, days: int, status: str) -> UUID:
    row = uuid4()
    conn.execute(
        text(
            "INSERT INTO practices (id, scheduled_at, duration_minutes, master_id, "
            "title, practice_type, timezone, status, price_cents) VALUES (:id, "
            "now() + make_interval(days => :days), 60, :master, "
            "'be422 ' || CAST(:id AS uuid), 'live', "
            "'Europe/Kyiv', :status, 1000)"
        ),
        {"id": row, "days": days, "master": master, "status": status},
    )
    return row


def _bought(
    conn: Connection, practice: UUID, person: UUID, master: UUID, **over: object
) -> tuple[UUID, UUID]:
    """A booking, its purchase of 1000 and the ledgers' rows of it."""
    booking = _insert(
        conn, "bookings", practice_id=practice, user_id=person, status="confirmed"
    )
    purchase = _insert(
        conn,
        "purchases",
        booking_id=booking,
        user_id=person,
        practice_id=practice,
        school_share_percent=0,
        platform_share_percent=0,
        currency="eur",
        amount_cents=1000,
        paid_cents=1000,
        status="completed",
        **over,
    )
    package = over.get("package_id")
    if package is None:
        _insert(
            conn,
            "user_ledger",
            user_id=person,
            amount_cents=-1000,
            reason=f"purchase:practice={practice}",
        )
    else:
        _insert(
            conn,
            "company_ledger",
            amount_cents=-1000,
            type="package",
            reason=f"package_session:practice={practice}",
            reference_id=package,
        )
    _insert(
        conn,
        "master_ledger",
        user_id=master,
        amount_cents=1000,
        is_frozen=False,
        reason=f"sale:practice={practice}",
        practice_id=practice,
    )
    return booking, purchase


_SUMS = {
    "user_ledger": "user_id IN (:person, :other)",
    "master_ledger": "user_id = :master",
    "company_ledger": "reason LIKE '%be422%' OR reason LIKE '%practice=%' "
    "OR reason LIKE 'package%'",
}


def _sum(conn: Connection, table: str, **ids: UUID) -> int:
    return conn.execute(
        text(
            f"SELECT coalesce(sum(amount_cents), 0) FROM {table} WHERE {_SUMS[table]}"
        ),
        ids,
    ).scalar_one()


def _ledger_ids(conn: Connection) -> dict[str, set[UUID]]:
    return {
        table: set(conn.execute(text(f"SELECT id FROM {table}")).scalars())
        for table in _SUMS
    }


def _money_of(conn: Connection, person: UUID) -> list[str]:
    """A person's wallet, the rows of his ledger and his packages, as text."""
    return list(
        conn.execute(
            text(
                "SELECT balance_cents::text FROM users WHERE id = :u UNION ALL "
                "(SELECT to_jsonb(l)::text FROM user_ledger l WHERE user_id = :u "
                "ORDER BY id) UNION ALL "
                "(SELECT to_jsonb(s)::text FROM session_packages s "
                "WHERE user_id = :u ORDER BY id)"
            ),
            {"u": person},
        ).scalars()
    )


def _naming(conn: Connection, *ids: UUID) -> set[str]:
    """The tables with a row any column of which holds one of the ids."""
    found = set()
    for table in inspect(conn).get_table_names():
        rows = conn.execute(
            text(
                f'SELECT count(*) FROM "{table}" x WHERE EXISTS (SELECT 1 FROM '
                "unnest(CAST(:ids AS text[])) i "
                "WHERE strpos(to_jsonb(x)::text, i) > 0)"
            ),
            {"ids": [str(i) for i in ids]},
        ).scalar_one()
        if rows:
            found.add(table)
    return found


async def test_the_practices_of_the_removed_service_go_whole(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rev = _revision()

    def steps(conn: Connection) -> None:
        meetings = _tables_of_before(conn, rev)
        conn.execute(text("DELETE FROM outbox_events"))
        conn.execute(text("DELETE FROM company_ledger"))
        person = _insert(conn, "users")
        master = _insert(conn, "users")
        _insert(conn, "master_profiles", user_id=master)
        paid = _practice(conn, master, -2, "completed")
        packaged = _practice(conn, master, 2, "scheduled")
        moved = _practice(conn, master, 2, "scheduled")
        old = _practice(conn, master, -60, "completed")
        kept = _practice(conn, master, 2, "scheduled")
        other = _insert(conn, "users")
        draft = _practice(conn, master, 2, "draft")
        for practice in (paid, packaged, old, kept):
            conn.execute(text(f"INSERT INTO {meetings} VALUES (:p)"), {"p": practice})
        for practice, generation, status in (
            (moved, 1, "replaced"),
            (moved, 2, "moved"),
            (kept, 1, "moved"),  # an earlier one: the current row decides
            (kept, 2, "active"),
        ):
            conn.execute(
                text("INSERT INTO meet_meetings VALUES (:p, :g, :s)"),
                {"p": practice, "g": generation, "s": status},
            )

        _insert(conn, "user_ledger", user_id=person, amount_cents=9000, reason="topup")
        _insert(
            conn,
            "company_ledger",
            amount_cents=-9000,
            type="topup",
            reason="topup be422",
        )
        package = _insert(
            conn,
            "session_packages",
            user_id=person,
            master_id=master,
            practice_id=packaged,
            price_cents=1000,
            sessions_bought=3,
            sessions_available=1,
            idempotency_key="be422",
        )
        reason = f"package:package={package},practice={packaged}"
        _insert(conn, "user_ledger", user_id=person, amount_cents=-3000, reason=reason)
        _insert(
            conn,
            "company_ledger",
            amount_cents=3000,
            type="package",
            reason=reason,
            reference_id=package,
        )
        gone = [*_bought(conn, paid, person, master)]
        gone += _bought(conn, packaged, person, master, package_id=package)
        gone += _bought(conn, old, person, master)
        # The pair: another person's package of two, one session spent on the
        # practice that goes, the other paid back when an admin refunded it.
        refunded = _insert(
            conn,
            "session_packages",
            user_id=other,
            master_id=master,
            price_cents=1000,
            sessions_bought=2,
            sessions_available=0,
            idempotency_key="be422 refunded",
            status="refunded",
            refunded_at=datetime.now(UTC),
            refunded_by=master,
        )
        for table, sign, more in (
            ("user_ledger", 1, {"user_id": other}),
            ("company_ledger", -1, {"type": "package"}),
        ):
            for cents, why in ((-2000, "package"), (1000, "package_refund")):
                _insert(
                    conn,
                    table,
                    amount_cents=sign * cents,
                    reason=f"{why}:package={refunded}",
                    **more,
                )
        _insert(conn, "user_ledger", user_id=other, amount_cents=2000, reason="topup")
        _insert(
            conn,
            "company_ledger",
            amount_cents=-2000,
            type="topup",
            reason="topup be422",
        )
        conn.execute(
            text("UPDATE users SET balance_cents = 1000 WHERE id = :u"), {"u": other}
        )
        gone += _bought(conn, packaged, other, master, package_id=refunded)
        stays = _bought(conn, kept, person, master, package_id=package)
        checkin = _insert(
            conn,
            "checkins",
            practice_id=paid,
            user_id=person,
            booking_id=gone[0],
            mood=3,
        )
        note = _insert(
            conn, "diary_entries", user_id=person, content="n", practice_id=paid
        )
        for kind, source, ident in (
            ("checkin", "checkin", checkin),
            ("note", "diary_entry", note),
        ):
            conn.execute(
                text(
                    "INSERT INTO diary_events "
                    "(id, user_id, occurred_at, source_id, kind, source_type) "
                    "VALUES (gen_random_uuid(), :u, now(), :i, :k, :s)"
                ),
                {"u": person, "i": ident, "k": kind, "s": source},
            )
        _insert(
            conn,
            "reports",
            reporter_id=person,
            target_id=paid,
            target_type="practice",
            reason="r",
        )
        school = _insert(conn, "school", name="be422", curator_user_id=master)
        for practice in (packaged, kept):
            conn.execute(
                text(
                    "INSERT INTO school_event (id, school_id, actor_id, event, data) "
                    "VALUES (gen_random_uuid(), :s, :a, 'practice_cancelled', "
                    "jsonb_build_object('practice_id', CAST(:p AS text)))"
                ),
                {"s": school, "a": master, "p": str(practice)},
            )
        _insert(
            conn,
            "audit_logs",
            event="practice_published",
            actor_type="master",
            target_type="practice",
            target_id=paid,
        )
        conn.execute(
            text(
                "INSERT INTO outbox_events (event_type, payload, published_at) "
                "SELECT 'notification_request', jsonb_build_object("
                "'type', 'booking.confirmed', 'correlation', "
                "'booking:' || CAST(:b AS text)), x "
                "FROM unnest(ARRAY[now(), NULL]) x"
            ),
            {"b": str(gone[0])},
        )
        ids = {"person": person, "other": other, "master": master}

        def zero() -> int:
            return sum(
                _sum(
                    conn,
                    table,
                    **{k: v for k, v in ids.items() if f":{k}" in _SUMS[table]},
                )
                for table in _SUMS
            )

        assert zero() == 0
        rows_before = _ledger_ids(conn)
        others_before = _money_of(conn, other)

        def no_network(*_: object) -> None:
            raise AssertionError("the migration goes to the network")

        with monkeypatch.context() as patched:
            patched.setattr(socket.socket, "connect", no_network)
            patched.setattr(socket, "getaddrinfo", no_network)
            with Operations.context(MigrationContext.configure(conn)):
                rev.upgrade()

        # 1, 4
        left = conn.execute(
            text("SELECT id FROM practices WHERE title LIKE 'be422 %'")
        ).scalars()
        assert set(left) == {kept, draft}
        assert _naming(conn, paid, packaged, moved, old) == {
            "audit_logs",
            "outbox_events",
        }
        assert _naming(conn, *gone, checkin, note) == {"outbox_events"}
        assert _naming(conn, stays[1]) == {"purchases"}
        # 2
        assert zero() == 0
        wallet = conn.execute(
            text("SELECT balance_cents FROM users WHERE id = :u"), {"u": person}
        ).scalar_one()
        ledger = conn.execute(
            text("SELECT sum(amount_cents) FROM user_ledger WHERE user_id = :u"),
            {"u": person},
        ).scalar_one()
        assert wallet == ledger == 6000
        assert conn.execute(
            text(
                "SELECT frozen_cents, available_cents FROM master_profiles "
                "WHERE user_id = :u"
            ),
            {"u": master},
        ).one() == (0, 1000)
        # 3
        assert conn.execute(
            text(
                "SELECT practice_id, sessions_available, sessions_bought, status "
                "FROM session_packages WHERE id = :p"
            ),
            {"p": package},
        ).one() == (None, 2, 3, "active")
        for table, cents in (("user_ledger", -3000), ("company_ledger", 3000)):
            assert conn.execute(
                text(f"SELECT reason, amount_cents FROM {table} WHERE reason LIKE :r"),
                {"r": f"package:package={package}%"},
            ).all() == [(f"package:package={package}", cents)]
        assert _money_of(conn, other) == others_before
        assert others_before[0] == "1000" and len(others_before) == 5
        for table, rows in _ledger_ids(conn).items():
            assert rows <= rows_before[table], f"{table}: a row was added"
        assert "school_event" in _naming(conn, kept)
        # 5
        events = conn.execute(
            text(
                "SELECT event_type, payload ->> 'correlation', published_at "
                "FROM outbox_events"
            )
        ).all()
        assert {(kind, sent) for kind, _, sent in events} == {("reminder_cancel", None)}
        assert {correlation for _, correlation, _ in events} == {
            f"practice:{paid}",
            f"practice:{packaged}",
            f"practice:{moved}",
            f"booking:{gone[0]}",
            f"booking:{gone[2]}",
            f"booking:{gone[6]}",
        }
        # 6
        with pytest.raises(IntegrityError), conn.begin_nested():
            conn.execute(text("DELETE FROM practices WHERE id = :p"), {"p": kept})

    await _rolled_back(steps)


async def test_a_database_with_nothing_to_remove_passes() -> None:
    rev = _revision()

    def steps(conn: Connection) -> None:
        conn.execute(text("CREATE TABLE meet_meetings (practice_id uuid)"))
        before = conn.execute(text("SELECT count(*) FROM practices")).scalar_one()
        with Operations.context(MigrationContext.configure(conn)):
            rev.upgrade()
        after = conn.execute(text("SELECT count(*) FROM practices")).scalar_one()
        assert after == before

    await _rolled_back(steps)
