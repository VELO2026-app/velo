# =============================================================================
# VELO -- support: the console's tab counts and the person's panel (FE-391)
# =============================================================================
# Band 71540-71579 (71500-71539 is the "mine" / by-day file of BE-259 and
# BE-260; this file is a file of its own so that it does not share one with
# the part of BE-260 that is still in review).
#
# What is under test, and why each one exists:
#
#   1. TAB COUNTS: GET /support/tickets answers `counts` {open, mine, closed}
#      -- exact totals of what each tab lists. They follow the filters the
#      list takes (category, rating, created_from / created_to) and none of
#      the rest: not `status`, not `claimed_by_me`, not the page. "Mine" is
#      the caller's own; "closed" is every closing status together, spam
#      included.
#   2. THE PERSON'S PANEL: GET /support/tickets/{id} answers
#      `opener_context` -- role, practices attended, the next practice they
#      hold a confirmed booking on, what they paid (purchases not given
#      back), the currency, and their appeals without spam. The list's rows
#      do not carry it.
#
# Every ticket here is created in a past window of its own (August 2020), and
# every list read names that window through created_from / created_to:
# tickets other files leave in the table are never in the answer, so the
# assertions are about this band alone.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import Purchase, PurchaseStatus
from app.modules.practices.models import Practice, PracticeStatus, PracticeType
from app.modules.support.models import TOPICS, SupportThread, SupportTicket
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, instance_value, login_user

BAND_MIN, BAND_MAX = 71540, 71579

TICKETS_URL = "/api/v1/support/tickets"


@pytest.fixture(autouse=True)
async def _band(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()


async def _person(
    client: AsyncClient,
    db_session: AsyncSession,
    offset: int,
    *,
    admin: bool = False,
    role: UserRole | None = None,
) -> dict:
    """A user of the band; an admin when asked (logged in again, so the
    session carries the role)."""
    tid = BAND_MIN + offset
    name = f"FE391-{offset}"
    auth = await login_user(client, telegram_id=tid, first_name=name)
    user = await db_session.get(User, UUID(auth["user"]["id"]))
    if admin:
        user.role = UserRole.ADMIN.value
    elif role is not None:
        user.role = role.value
    await db_session.commit()
    if admin:
        auth = await login_user(client, telegram_id=tid, first_name=name)
    return auth


async def _ticket(
    db_session: AsyncSession,
    user_id: str,
    created_at: datetime,
    *,
    status: str = "open",
    topic: str = "technical",
    claimed_by: str | None = None,
    rating: int | None = None,
) -> UUID:
    thread_id = uuid4()
    pointer = SupportThread(comms_thread_id=thread_id, client_user_id=UUID(user_id))
    db_session.add(pointer)
    await db_session.flush()
    db_session.add(
        SupportTicket(
            support_thread_id=pointer.id,
            topic=topic,
            category=TOPICS[topic].category,
            status=status,
            status_changed_at=created_at,
            created_at=created_at,
            claimed_by_user_id=UUID(claimed_by) if claimed_by else None,
            rating=rating,
            rated_at=created_at if rating is not None else None,
            version=1,
        )
    )
    await db_session.commit()
    return thread_id


def _utc(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> datetime:
    return datetime(year, month, day, hour, minute, tzinfo=UTC)


# The window every list read of this band names.
AUGUST = {
    "created_from": _utc(2020, 8, 1).isoformat(),
    "created_to": _utc(2020, 8, 2).isoformat(),
}


def _august(minute: int) -> datetime:
    return _utc(2020, 8, 1, 10, minute)


# ---------------------------------------------------------------------------
# 1. Tab counts
# ---------------------------------------------------------------------------


async def _list(client: AsyncClient, who: dict, **params) -> dict:
    resp = await client.get(
        TICKETS_URL,
        params={**AUGUST, **params},
        headers=auth_headers(who["session_token"]),
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _tab_lengths(client: AsyncClient, who: dict, **filters) -> dict[str, int]:
    """What the three tabs list, walked to the end -- the count's reference."""

    async def walk(**params) -> int:
        total, cursor = 0, None
        for _ in range(50):  # a bound, not an expectation
            body = await _list(
                client,
                who,
                limit=2,
                **params,
                **({"cursor": cursor} if cursor else {}),
                **filters,
            )
            total += len(body["tickets"])
            cursor = body["next_cursor"]
            if cursor is None:
                return total
        raise AssertionError("the list never ended")

    return {
        "open": await walk(status="open"),
        "mine": await walk(status="open", claimed_by_me="true"),
        "closed": sum(
            [
                await walk(status=s)
                for s in ("resolved", "rejected", "duplicate", "spam")
            ]
        ),
    }


class TestTabCounts:
    async def test_each_count_is_the_length_of_its_tab(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        me = await _person(client, db_session, 1, admin=True)
        other = await _person(client, db_session, 2, admin=True)
        user = await _person(client, db_session, 3)
        uid, mine_id, other_id = (
            user["user"]["id"],
            me["user"]["id"],
            other["user"]["id"],
        )
        # open: two mine, one theirs, one nobody's
        await _ticket(db_session, uid, _august(1), claimed_by=mine_id)
        await _ticket(db_session, uid, _august(2), claimed_by=mine_id)
        await _ticket(db_session, uid, _august(3), claimed_by=other_id)
        await _ticket(db_session, uid, _august(4))
        # closed: every closing status once -- one of them mine, still closed
        await _ticket(
            db_session, uid, _august(5), status="resolved", claimed_by=mine_id
        )
        await _ticket(db_session, uid, _august(6), status="rejected")
        await _ticket(db_session, uid, _august(7), status="duplicate")
        await _ticket(db_session, uid, _august(8), status="spam")

        counts = (await _list(client, me))["counts"]

        assert counts == {"open": 4, "mine": 2, "closed": 4}
        assert counts == await _tab_lengths(client, me)

    async def test_mine_is_the_callers_own(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        me = await _person(client, db_session, 4, admin=True)
        other = await _person(client, db_session, 5, admin=True)
        user = await _person(client, db_session, 6)
        uid = user["user"]["id"]
        await _ticket(db_session, uid, _august(1), claimed_by=me["user"]["id"])
        await _ticket(db_session, uid, _august(2), claimed_by=other["user"]["id"])
        await _ticket(db_session, uid, _august(3), claimed_by=other["user"]["id"])

        assert (await _list(client, me))["counts"] == {
            "open": 3,
            "mine": 1,
            "closed": 0,
        }
        assert (await _list(client, other))["counts"] == {
            "open": 3,
            "mine": 2,
            "closed": 0,
        }

    async def test_the_filters_of_the_list_narrow_them(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        """Category (repeatable), rating and the period count like they list;
        a tab's count stays the length of its list under the same filters."""
        me = await _person(client, db_session, 7, admin=True)
        user = await _person(client, db_session, 8)
        uid, mine_id = user["user"]["id"], me["user"]["id"]
        await _ticket(
            db_session, uid, _august(1), topic="technical", claimed_by=mine_id
        )
        await _ticket(db_session, uid, _august(2), topic="payment")
        await _ticket(db_session, uid, _august(3), topic="complaint_master", rating=5)
        await _ticket(
            db_session, uid, _august(4), topic="payment", status="resolved", rating=2
        )
        await _ticket(db_session, uid, _august(5), topic="technical", status="spam")
        # a ticket of another day: outside the window of every read below
        await _ticket(db_session, uid, _utc(2020, 8, 5, 10), topic="payment")

        everything = (await _list(client, me))["counts"]
        assert everything == {"open": 3, "mine": 1, "closed": 2}

        for filters, expected in (
            ({"category": "payments"}, {"open": 1, "mine": 0, "closed": 1}),
            ({"category": ["payments", "tech"]}, {"open": 2, "mine": 1, "closed": 2}),
            ({"rating": "5"}, {"open": 1, "mine": 0, "closed": 0}),
            ({"rating": ["none", "2"]}, {"open": 2, "mine": 1, "closed": 2}),
            (
                {"category": "payments", "rating": "2"},
                {"open": 0, "mine": 0, "closed": 1},
            ),
        ):
            body = await _list(client, me, **filters)
            assert body["counts"] == expected, filters
            assert body["counts"] == await _tab_lengths(client, me, **filters), filters

        # The period is the other filter: wide enough to take the fifth.
        wide = await _list(client, me, created_to=_utc(2020, 8, 6).isoformat())
        assert wide["counts"] == {"open": 4, "mine": 1, "closed": 2}

    async def test_status_the_flag_and_the_page_do_not_move_them(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        me = await _person(client, db_session, 9, admin=True)
        user = await _person(client, db_session, 10)
        uid, mine_id = user["user"]["id"], me["user"]["id"]
        for minute in (1, 2, 3):
            await _ticket(db_session, uid, _august(minute), claimed_by=mine_id)
        await _ticket(db_session, uid, _august(4))
        await _ticket(db_session, uid, _august(5), status="resolved")
        expected = {"open": 4, "mine": 3, "closed": 1}

        assert (await _list(client, me))["counts"] == expected
        for params in (
            {"status": "resolved"},
            {"status": "spam"},
            {"claimed_by_me": "true"},
            {"status": "open", "claimed_by_me": "true", "limit": 1},
        ):
            assert (await _list(client, me, **params))["counts"] == expected, params

        # The second page of a walk carries the same totals.
        first = await _list(client, me, limit=2)
        assert first["next_cursor"] is not None
        second = await _list(client, me, limit=2, cursor=first["next_cursor"])
        assert second["counts"] == expected

    async def test_no_tickets_count_as_zeros(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        me = await _person(client, db_session, 11, admin=True)

        assert (await _list(client, me))["counts"] == {
            "open": 0,
            "mine": 0,
            "closed": 0,
        }

    async def test_a_person_who_is_not_an_admin_has_no_counts(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        user = await _person(client, db_session, 12)

        resp = await client.get(
            TICKETS_URL,
            params=AUGUST,
            headers=auth_headers(user["session_token"]),
        )

        assert resp.status_code == 403


# ---------------------------------------------------------------------------
# 2. The person's panel
# ---------------------------------------------------------------------------


async def _master(client: AsyncClient, db_session: AsyncSession, offset: int) -> str:
    auth = await _person(client, db_session, offset, role=UserRole.MASTER)
    user_id = auth["user"]["id"]
    db_session.add(
        MasterProfile(
            user_id=user_id,
            data={"account": {"status": "verified"}, "profile": {"bio": "m"}},
        )
    )
    await db_session.commit()
    return user_id


async def _practice(
    db_session: AsyncSession,
    master_id: str,
    scheduled_at: datetime,
    *,
    status: str,
) -> Practice:
    practice = Practice(
        master_id=master_id,
        title="FE-391 practice",
        description="x",
        practice_type=PracticeType.LIVE.value,
        status=status,
        scheduled_at=scheduled_at,
        duration_minutes=60,
        timezone="UTC",
        max_participants=20,
        current_participants=0,
        is_free=True,
        price_cents=0,
    )
    db_session.add(practice)
    await db_session.flush()
    return practice


async def _booked(
    db_session: AsyncSession,
    master_id: str,
    user_id: str,
    *,
    when: datetime,
    practice_status: str,
    booking_status: str,
    purchase: tuple[str, int] | None = None,
) -> None:
    """A booking of the person on a practice of its own; `purchase` is
    (status, paid_cents) when the booking was paid for."""
    practice = await _practice(db_session, master_id, when, status=practice_status)
    booking = Booking(practice_id=practice.id, user_id=user_id, status=booking_status)
    db_session.add(booking)
    await db_session.flush()
    if purchase is not None:
        status, paid = purchase
        db_session.add(
            Purchase(
                user_id=user_id,
                practice_id=practice.id,
                booking_id=booking.id,
                amount_cents=paid,
                discount_cents=0,
                paid_cents=paid,
                currency=settings.currency,
                platform_share_percent=await instance_value("platform_share_percent"),
                school_share_percent=0,
                status=status,
            )
        )
        await db_session.flush()
    await db_session.commit()


async def _card(client: AsyncClient, who: dict, ticket_id: UUID) -> dict:
    resp = await client.get(
        f"{TICKETS_URL}/{ticket_id}",
        headers=auth_headers(who["session_token"]),
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


class TestOpenerContext:
    async def test_the_panel_tells_what_the_person_did(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        me = await _person(client, db_session, 20, admin=True)
        master_id = await _master(client, db_session, 21)
        user = await _person(client, db_session, 22)
        stranger = await _person(client, db_session, 23)
        uid, sid = user["user"]["id"], stranger["user"]["id"]
        now = datetime.now(UTC)
        done, live = PracticeStatus.COMPLETED.value, PracticeStatus.SCHEDULED.value
        attended, confirmed = (
            BookingStatus.ATTENDED.value,
            BookingStatus.CONFIRMED.value,
        )
        paid, pending = PurchaseStatus.COMPLETED.value, PurchaseStatus.PENDING.value

        # Attended twice, one of them paid and one free.
        await _booked(
            db_session,
            master_id,
            uid,
            when=now - timedelta(days=9),
            practice_status=done,
            booking_status=attended,
            purchase=(paid, 1500),
        )
        await _booked(
            db_session,
            master_id,
            uid,
            when=now - timedelta(days=8),
            practice_status=done,
            booking_status=attended,
            purchase=(paid, 0),
        )
        # Two ahead and confirmed: the nearer is "next". One of them paid, held.
        await _booked(
            db_session,
            master_id,
            uid,
            when=now + timedelta(days=3),
            practice_status=live,
            booking_status=confirmed,
            purchase=(pending, 500),
        )
        nearest = now + timedelta(days=1)
        await _booked(
            db_session,
            master_id,
            uid,
            when=nearest,
            practice_status=live,
            booking_status=confirmed,
        )
        # Not "next": a confirmed one that started already, a cancelled one
        # ahead (its money came back), and a no-show whose purchase was
        # cancelled. None of them is attended, none of the two returns is paid.
        await _booked(
            db_session,
            master_id,
            uid,
            when=now - timedelta(hours=5),
            practice_status=done,
            booking_status=confirmed,
        )
        await _booked(
            db_session,
            master_id,
            uid,
            when=now + timedelta(hours=5),
            practice_status=live,
            booking_status=BookingStatus.CANCELLED.value,
            purchase=(PurchaseStatus.REFUNDED.value, 700),
        )
        await _booked(
            db_session,
            master_id,
            uid,
            when=now - timedelta(days=7),
            practice_status=done,
            booking_status=BookingStatus.NO_SHOW.value,
            purchase=(PurchaseStatus.CANCELLED.value, 300),
        )
        # Somebody else's facts do not leak into the panel.
        await _booked(
            db_session,
            master_id,
            sid,
            when=now + timedelta(hours=1),
            practice_status=live,
            booking_status=confirmed,
            purchase=(pending, 9900),
        )
        await _booked(
            db_session,
            master_id,
            sid,
            when=now - timedelta(days=6),
            practice_status=done,
            booking_status=attended,
            purchase=(paid, 8800),
        )
        # Three appeals, one of them spam; the one opened is the open one.
        opened = await _ticket(db_session, uid, _august(1))
        await _ticket(db_session, uid, _august(2), status="resolved")
        await _ticket(db_session, uid, _august(3), status="spam")
        await _ticket(db_session, sid, _august(4))

        context = (await _card(client, me, opened))["opener_context"]

        assert context == {
            "role": "user",
            "practices_count": 2,
            "next_practice_at": context["next_practice_at"],
            "paid_cents": 2000,
            "currency": settings.currency,
            "tickets_count": 2,
        }
        assert datetime.fromisoformat(context["next_practice_at"]) == nearest

    async def test_a_person_with_no_history_has_zeros_and_no_next_practice(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        me = await _person(client, db_session, 24, admin=True)
        user = await _person(client, db_session, 25, role=UserRole.MASTER)
        opened = await _ticket(db_session, user["user"]["id"], _august(1))

        context = (await _card(client, me, opened))["opener_context"]

        assert context == {
            "role": "master",
            "practices_count": 0,
            "next_practice_at": None,
            "paid_cents": 0,
            "currency": settings.currency,
            "tickets_count": 1,
        }

    async def test_the_card_of_a_spam_ticket_opens_without_counting_it(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        me = await _person(client, db_session, 26, admin=True)
        user = await _person(client, db_session, 27)
        uid = user["user"]["id"]
        spam = await _ticket(db_session, uid, _august(1), status="spam")
        await _ticket(db_session, uid, _august(2))

        card = await _card(client, me, spam)

        assert card["status"] == "spam"
        assert card["opener_context"]["tickets_count"] == 1

    async def test_the_list_row_has_no_panel(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        """The list does not pay for the panel per row: only the one-ticket
        read carries it, beside everything the row has."""
        me = await _person(client, db_session, 28, admin=True)
        user = await _person(client, db_session, 29)
        opened = await _ticket(db_session, user["user"]["id"], _august(1))

        (row,) = (await _list(client, me))["tickets"]
        card = await _card(client, me, opened)

        assert "opener_context" not in row
        assert {k: v for k, v in card.items() if k != "opener_context"} == row

    async def test_a_person_who_is_not_an_admin_cannot_read_a_card(
        self, client: AsyncClient, db_session: AsyncSession
    ) -> None:
        user = await _person(client, db_session, 30)
        opened = await _ticket(db_session, user["user"]["id"], _august(1))

        resp = await client.get(
            f"{TICKETS_URL}/{opened}",
            headers=auth_headers(user["session_token"]),
        )

        assert resp.status_code == 403
