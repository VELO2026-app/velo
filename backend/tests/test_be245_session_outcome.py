# =============================================================================
# VELO Backend -- Tests: the outcome of a session (BE-245)
# =============================================================================
#
# bookings/outcome_service.py: one outcome per booking, written where its
# fate becomes final -- attendance (the proxy at finalize, Zoom's report),
# cancellation (the user's, in the same branch of the deadline as the
# money; the master's cancel of the practice; blocks) -- once, ON CONFLICT DO
# NOTHING; with the snapshots of that moment (B2B by the company that pays
# the purchase, BE-317; direction, date, master). An admin corrects with a
# reason, audited.
# The deadline is the instance's settings' cancellation_deadline_hours (BE-360;
# the passport's CANCELLATION_DEADLINE_HOURS before it).
# =============================================================================
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditLog
from app.core.config import settings
from app.modules.bookings import service as bookings_service
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import (
    BILLABLE_OUTCOMES,
    SessionOutcome,
    SessionOutcomeRow,
)
from app.modules.bookings.outcome_service import record_session_outcome
from app.modules.masters.models import MasterProfile
from app.modules.payments.models import Purchase, PurchaseStatus
from app.modules.payments.refund import refund_all_bookings_for_practice
from app.modules.practices.models import Practice, PracticeStatus, PracticeType
from app.modules.practices.taxonomy_models import TaxonomyDirection
from app.modules.schools.models import School, SchoolMember, SchoolMemberKind
from app.modules.users.models import User, UserRole
from app.modules.zoom.attendance_service import ingest_report_for_meeting
from app.modules.zoom.models import (
    ZoomMeeting,
    ZoomMeetingStatus,
    ZoomRegistrant,
    ZoomRegistrantRole,
    ZoomRegistrantStatus,
)
from tests.helpers import auth_headers, full_cleanup_range, instance_value, login_user

BAND_MIN, BAND_MAX = 88940, 88959


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()
    yield
    await db_session.rollback()
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()


async def _user(
    client: AsyncClient,
    db: AsyncSession,
    n: int,
    role: UserRole | None = None,
) -> tuple[UUID, dict]:
    auth = await login_user(client, telegram_id=BAND_MIN + n, first_name="U")
    uid = UUID(auth["user"]["id"])
    if role is not None:
        user = await db.get(User, uid)
        user.role = role.value
        if role == UserRole.MASTER:
            db.add(
                MasterProfile(
                    user_id=uid,
                    data={
                        "account": {"status": "verified", "can_create_schools": True},
                    },
                )
            )
        await db.flush()
    return uid, auth_headers(auth["session_token"])


async def _practice(
    db: AsyncSession,
    master_id: UUID,
    *,
    hours_ahead: float = 48,
    school_id: UUID | None = None,
    direction: str | None = "yoga",
) -> Practice:
    practice = Practice(
        master_id=master_id,
        title="T",
        description="x",
        practice_type=PracticeType.LIVE.value,
        status=PracticeStatus.SCHEDULED.value,
        scheduled_at=datetime.now(UTC) + timedelta(hours=hours_ahead),
        duration_minutes=60,
        timezone="UTC",
        max_participants=10,
        current_participants=0,
        is_free=True,
        price_cents=0,
        school_id=school_id,
        data={"taxonomy": {"direction": direction}} if direction else {},
    )
    db.add(practice)
    await db.flush()
    return practice


async def _booking(db: AsyncSession, practice: Practice, user_id: UUID) -> Booking:
    booking = Booking(
        practice_id=practice.id,
        user_id=user_id,
        status=BookingStatus.CONFIRMED.value,
    )
    db.add(booking)
    await db.flush()
    return booking


async def _api_booking(
    client: AsyncClient,
    db: AsyncSession,
    practice: Practice,
    headers: dict,
) -> UUID:
    """A booking as the app makes it -- with its purchase, which a cancel's
    money path needs."""
    practice_id = practice.id
    await db.commit()
    resp = await client.post(
        "/api/v1/bookings",
        json={"practice_id": str(practice_id)},
        headers=headers,
    )
    assert resp.status_code == 201, resp.text
    return UUID(resp.json()["id"])


async def _outcome(db: AsyncSession, booking_id: UUID) -> SessionOutcomeRow | None:
    return (
        await db.execute(
            select(SessionOutcomeRow).where(SessionOutcomeRow.booking_id == booking_id)
        )
    ).scalar_one_or_none()


# ---------------------------------------------------------------------------
# Cancellation: the same branch of the same deadline as the money
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "hours_ahead,expected",
    [(48, SessionOutcome.NOT_BILLABLE), (2, SessionOutcome.LATE_CANCEL)],
)
async def test_a_cancel_outcome_follows_the_deadline(
    client: AsyncClient,
    db_session: AsyncSession,
    hours_ahead: float,
    expected: SessionOutcome,
) -> None:
    master, _ = await _user(client, db_session, 1, UserRole.MASTER)
    _student, h = await _user(client, db_session, 2)
    practice = await _practice(db_session, master, hours_ahead=hours_ahead)
    scheduled_at = practice.scheduled_at
    booking_id = await _api_booking(client, db_session, practice, h)
    resp = await client.delete(f"/api/v1/bookings/{booking_id}", headers=h)
    assert resp.status_code in (200, 204), resp.text
    db_session.expire_all()
    row = await _outcome(db_session, booking_id)
    assert row.outcome == expected.value
    assert (row.segment, row.school_id, row.direction) == ("b2c", None, "yoga")
    assert row.master_id == master and row.session_at == scheduled_at
    assert row.decided_by == "system"


async def test_a_cancel_exactly_on_the_deadline_is_late_as_the_money(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    master, _ = await _user(client, db_session, 3, UserRole.MASTER)
    _student, h = await _user(client, db_session, 4)
    practice = await _practice(db_session, master, hours_ahead=30)
    scheduled_at = practice.scheduled_at
    booking_id = await _api_booking(client, db_session, practice, h)
    deadline = scheduled_at - timedelta(
        hours=await instance_value("cancellation_deadline_hours"),
    )

    class _AtTheDeadline(datetime):
        @classmethod
        def now(cls, tz=None):
            return deadline

    monkeypatch.setattr(bookings_service, "datetime", _AtTheDeadline)
    resp = await client.delete(f"/api/v1/bookings/{booking_id}", headers=h)
    assert resp.status_code in (200, 204), resp.text
    db_session.expire_all()
    assert (await _outcome(db_session, booking_id)).outcome == "late_cancel"


async def test_the_masters_cancel_of_the_practice_is_not_billable(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    master, _ = await _user(client, db_session, 5, UserRole.MASTER)
    _student, h = await _user(client, db_session, 6)
    practice = await _practice(db_session, master, hours_ahead=2)
    practice_id = practice.id
    booking_id = await _api_booking(client, db_session, practice, h)
    db_session.expire_all()
    practice = await db_session.get(Practice, practice_id)
    await refund_all_bookings_for_practice(practice=practice, session=db_session)
    assert (await _outcome(db_session, booking_id)).outcome == "not_billable"


# ---------------------------------------------------------------------------
# Attendance: the proxy at finalize, Zoom's report
# ---------------------------------------------------------------------------


async def test_the_proxy_writes_attended_and_no_show_for_a_free_practice(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    master, _ = await _user(client, db_session, 7, UserRole.MASTER)
    here, _ = await _user(client, db_session, 8)
    away, _ = await _user(client, db_session, 9)
    practice = await _practice(db_session, master, hours_ahead=-2)
    joined = await _booking(db_session, practice, here)
    joined.joined_at = practice.scheduled_at
    missed = await _booking(db_session, practice, away)
    await bookings_service.resolve_bookings_via_legacy_proxy(
        [joined, missed],
        practice.id,
        db_session,
    )
    assert (await _outcome(db_session, joined.id)).outcome == "attended"
    no_show = await _outcome(db_session, missed.id)
    assert no_show.outcome == "no_show"
    assert SessionOutcome(no_show.outcome) in BILLABLE_OUTCOMES


async def test_zooms_report_writes_the_outcome(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    master, _ = await _user(client, db_session, 10, UserRole.MASTER)
    student, _ = await _user(client, db_session, 11)
    practice = await _practice(db_session, master, hours_ahead=-2)
    practice.status = PracticeStatus.COMPLETED.value
    meeting = ZoomMeeting(
        practice_id=practice.id,
        zoom_meeting_id=f"m{uuid4().hex[:8]}",
        zoom_meeting_uuid=f"u{uuid4().hex[:8]}",
        status=ZoomMeetingStatus.ACTIVE.value,
    )
    db_session.add(meeting)
    await db_session.flush()
    booking = await _booking(db_session, practice, student)
    db_session.add(
        ZoomRegistrant(
            zoom_meeting_id=meeting.id,
            user_id=student,
            booking_id=booking.id,
            role=ZoomRegistrantRole.STUDENT.value,
            registration_email=f"user-{student}@users.velo.invalid",
            zoom_registrant_id="zoom-reg-245",
            join_url="https://zoom.us/w/1?tk=r",
            status=ZoomRegistrantStatus.REGISTERED.value,
        )
    )
    await db_session.flush()
    assert await ingest_report_for_meeting(meeting, practice, db_session) is True
    row = await _outcome(db_session, booking.id)
    assert row is not None and row.outcome == "no_show"


# ---------------------------------------------------------------------------
# Once; the snapshots
# ---------------------------------------------------------------------------


async def test_a_second_system_write_changes_nothing(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    master, _ = await _user(client, db_session, 12, UserRole.MASTER)
    student, _ = await _user(client, db_session, 13)
    practice = await _practice(db_session, master, hours_ahead=-2)
    booking = await _booking(db_session, practice, student)
    await record_session_outcome(db_session, booking, practice, SessionOutcome.NO_SHOW)
    await record_session_outcome(db_session, booking, practice, SessionOutcome.ATTENDED)
    assert (await _outcome(db_session, booking.id)).outcome == "no_show"


async def _purchase(
    db: AsyncSession,
    booking: Booking,
    practice: Practice,
    company_school_id: UUID | None,
) -> None:
    """The purchase of a booking as create_purchase_for_booking leaves it,
    with who pays it (BE-317) -- the snapshot the outcome reads."""
    db.add(
        Purchase(
            user_id=booking.user_id,
            practice_id=practice.id,
            booking_id=booking.id,
            amount_cents=0,
            discount_cents=0,
            paid_cents=0,
            currency=settings.currency,
            commission_cents=0,
            platform_share_percent=await instance_value("platform_share_percent"),
            school_share_percent=0,
            company_school_id=company_school_id,
            status=PurchaseStatus.PENDING.value,
        )
    )
    await db.flush()


async def test_b2b_is_the_purchase_the_company_pays_not_the_membership_at_the_outcome(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """The segment and the company are the purchase's (BE-317): what was
    decided when the booking was made.

    Until BE-317 this test held that B2B is a closed school's student on
    its practice AT THE OUTCOME -- a student who left the company before
    the outcome was B2C, an open school's student B2C. That was right
    while every booking of a company's student was the company's. BE-317
    (owner 09.12, 10.12) made it the company's only within its limit: an
    employee past it pays himself, and the session is B2C although he is
    still the company's -- and a booking the company agreed to pay stays
    its own after the employee left it, or the school was opened.
    """
    master, _ = await _user(client, db_session, 14, UserRole.MASTER)
    leaves, _ = await _user(client, db_session, 15)
    pays_himself, _ = await _user(client, db_session, 16)
    school = School(curator_user_id=master, name="Company", is_closed=True)
    db_session.add(school)
    await db_session.flush()
    for uid in (leaves, pays_himself):
        db_session.add(
            SchoolMember(
                school_id=school.id,
                user_id=uid,
                kind=SchoolMemberKind.STUDENT.value,
            )
        )
    await db_session.flush()
    practice = await _practice(db_session, master, hours_ahead=-2, school_id=school.id)
    b_company = await _booking(db_session, practice, leaves)
    await _purchase(db_session, b_company, practice, school.id)
    b_self = await _booking(db_session, practice, pays_himself)
    await _purchase(db_session, b_self, practice, None)
    # The company's employee leaves it, and the school is opened, before
    # the outcome.
    member = (
        await db_session.execute(
            select(SchoolMember).where(SchoolMember.user_id == leaves)
        )
    ).scalar_one()
    await db_session.delete(member)
    school.is_closed = False
    await db_session.flush()
    for b in (b_company, b_self):
        await record_session_outcome(db_session, b, practice, SessionOutcome.ATTENDED)
    company_row = await _outcome(db_session, b_company.id)
    assert (company_row.segment, company_row.school_id) == ("b2b", school.id)
    # Still a student of the school when the outcome is written, but he
    # paid himself: B2C.
    self_row = await _outcome(db_session, b_self.id)
    assert (self_row.segment, self_row.school_id) == ("b2c", None)


async def test_a_retired_direction_stays_in_the_snapshot(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    master, _ = await _user(client, db_session, 17, UserRole.MASTER)
    student, _ = await _user(client, db_session, 18)
    practice = await _practice(db_session, master, hours_ahead=-2, direction="tantra")
    booking = await _booking(db_session, practice, student)
    await db_session.execute(
        update(TaxonomyDirection)
        .where(TaxonomyDirection.value == "tantra")
        .values(is_active=False)
    )
    await record_session_outcome(db_session, booking, practice, SessionOutcome.ATTENDED)
    assert (await _outcome(db_session, booking.id)).direction == "tantra"


# ---------------------------------------------------------------------------
# The admin: the roster and the correction
# ---------------------------------------------------------------------------


async def test_the_admin_corrects_with_a_reason_twice_audited_and_sees_it(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    master, _ = await _user(client, db_session, 19, UserRole.MASTER)
    student, _ = await _user(client, db_session, 20)
    admin, admin_h = await _user(client, db_session, 21, UserRole.ADMIN)
    practice = await _practice(db_session, master, hours_ahead=-2)
    practice.status = PracticeStatus.COMPLETED.value
    booking = await _booking(db_session, practice, student)
    undecided = await _booking(db_session, practice, admin)
    cancelled = await _booking(db_session, practice, master)
    cancelled.status = BookingStatus.CANCELLED.value
    await record_session_outcome(db_session, booking, practice, SessionOutcome.NO_SHOW)
    await record_session_outcome(
        db_session,
        cancelled,
        practice,
        SessionOutcome.LATE_CANCEL,
    )
    await db_session.commit()

    url = f"/api/v1/admin/bookings/{booking.id}/outcome"
    blank = await client.patch(
        url, json={"outcome": "attended", "reason": "  "}, headers=admin_h
    )
    assert blank.status_code == 422
    for outcome, reason in (
        ("attended", "was there, joined by phone"),
        ("no_show", "the call was someone else"),
    ):
        resp = await client.patch(
            url, json={"outcome": outcome, "reason": reason}, headers=admin_h
        )
        assert resp.status_code == 200, resp.text
    body = resp.json()
    assert (body["outcome"], body["decided_by"]) == ("no_show", "admin")
    audits = (
        (
            await db_session.execute(
                select(AuditLog)
                .where(
                    AuditLog.event == "session_outcome_corrected",
                    AuditLog.target_id == booking.id,
                )
                .order_by(AuditLog.created_at)
            )
        )
        .scalars()
        .all()
    )
    assert [(a.data["from"], a.data["to"]) for a in audits] == [
        ("no_show", "attended"),
        ("attended", "no_show"),
    ]
    # A system write after the correction moves nothing.
    await record_session_outcome(db_session, booking, practice, SessionOutcome.ATTENDED)
    await db_session.commit()
    assert (await _outcome(db_session, booking.id)).outcome == "no_show"

    no_outcome = await client.patch(
        f"/api/v1/admin/bookings/{undecided.id}/outcome",
        json={"outcome": "attended", "reason": "x"},
        headers=admin_h,
    )
    assert no_outcome.status_code == 409
    unknown = await client.patch(
        f"/api/v1/admin/bookings/{uuid4()}/outcome",
        json={"outcome": "attended", "reason": "x"},
        headers=admin_h,
    )
    assert unknown.status_code == 404
    not_admin = await client.patch(
        url,
        json={"outcome": "attended", "reason": "x"},
        headers=(await _user(client, db_session, 22))[1],
    )
    assert not_admin.status_code == 403

    detail = await client.get(f"/api/v1/admin/practices/{practice.id}", headers=admin_h)
    roster = {r["booking_id"]: r for r in detail.json()["roster"]}
    assert roster[str(cancelled.id)]["status"] == "cancelled"
    assert roster[str(cancelled.id)]["outcome"] == "late_cancel"
    assert roster[str(booking.id)]["outcome_decided_by"] == "admin"
    assert roster[str(booking.id)]["outcome_reason"] == "the call was someone else"
    assert roster[str(undecided.id)]["outcome"] is None


# ---------------------------------------------------------------------------
# The blocks: a school's, a master's -- not billable
# ---------------------------------------------------------------------------


async def test_a_block_in_the_school_is_not_billable(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    from app.modules.schools.service import _close_school_practices_to

    master, _ = await _user(client, db_session, 24, UserRole.MASTER)
    student, h = await _user(client, db_session, 25)
    school = School(curator_user_id=master, name="Block", is_closed=False)
    db_session.add(school)
    await db_session.flush()
    school_id = school.id
    practice = await _practice(db_session, master, hours_ahead=48, school_id=school_id)
    booking_id = await _api_booking(client, db_session, practice, h)
    await _close_school_practices_to(school_id, student, db_session)
    assert (await _outcome(db_session, booking_id)).outcome == "not_billable"


async def test_a_block_by_the_master_is_not_billable(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    from app.modules.masters.groups_service import block_student

    master, _ = await _user(client, db_session, 26, UserRole.MASTER)
    student, h = await _user(client, db_session, 27)
    practice = await _practice(db_session, master, hours_ahead=48)
    booking_id = await _api_booking(client, db_session, practice, h)
    await block_student(master, student, db_session)
    assert (await _outcome(db_session, booking_id)).outcome == "not_billable"
