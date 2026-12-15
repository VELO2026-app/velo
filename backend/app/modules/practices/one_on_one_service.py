# =============================================================================
# VELO Backend -- the format «Личная» (one_on_one): for one person (BE-368)
# =============================================================================
#
# Owner's rulings 49, 56, 57 (15.12): "Тет-а-тет" in VELO, "Личная сессия" in
# GooDo -- a one_on_one practice is for ONE person, its addressee, and for
# everyone else it does not exist (practices/audience_service.py, the
# audience 'addressee'). One seat, never a series (the schemas and the
# CHECKs of practices).
#
# THREE PATHS IN ONE WINDOW OF CREATION (ruling 49):
#   1. the person is on the master's «Мои ученики» (ruling 54): the creator
#      names him (Practice.addressee_user_id) -- check_addressee; he is told
#      (practice.one_on_one_assigned) when the practice is published, and he
#      books it himself, paying as for any practice;
#   2./3. he is not, or not in the app at all: the creator issues a ONE-TIME
#      LINK (issue_link -- the master, the curator of the school, an admin:
#      ruling 51); the first signed-in person who opens it in the app spends
#      it (open_link) -- a messenger's preview of the /i/ page spends
#      nothing, the page reads nothing (core/app_links.py) -- and sends a
#      REQUEST (create_request); ONLY THE MASTER decides it (accept_request,
#      decline_request -- "Все равно Мастер").
#
# MONEY OF A REQUEST (ruling 49, gate R7). A booking's purchase needs the
# booking (Purchase.booking_id is NOT NULL UNIQUE), and a request is no
# booking. So the money is HELD at the request, as a package holds its
# sessions' money (BE-307): user_ledger -price and company_ledger +price
# (REQUEST_HOLD), the request's held_cents -- when the wallet is who would
# pay (_wallet_pays: not free, not the company, not a package of his). The
# hold is given back whole (_end_request): at the acceptance -- in the same
# transaction the booking is made and its purchase pays as for any booking,
# so in the end the wallet pays once --, at the decline, the expiry, the
# cancellation, a block. Held 0 and nothing to pay with at the acceptance
# (the company or the package no longer pays): not a refusal but "to the
# payment page" (ruling 57) -- the person becomes the addressee and the
# master's student without a booking, is told as on path 1, and books
# himself.
#
# THE END OF A REQUEST, besides the master's decision: the practice starts
# (end_open_requests from the lifecycle worker's start step, under its lock
# of the practice -- expired), it is cancelled (practices/cancel_service.py
# -- cancelled, the person told by practice.cancelled as the booked ones),
# the master or the school blocks the person (decline_requests_of --
# declined). Every end gives the hold back and revokes the master's
# "a request came".
#
# LOCK ORDER (the module's own writers; every one follows the line of
# masters/groups_service.py and of a booking):
#   master_student_invite (a request and an acceptance: FOR SHARE, the
#   meeting point with a block, hold_student_invite_share) -> the person's
#   member row in the practice's school (KEY SHARE,
#   lock_school_member_key_share -- as a booking) -> Practice (FOR UPDATE;
#   the opening of a link FOR SHARE) -> one_on_one_link ->
#   one_on_one_request -> Booking (create_booking) -> users (the hold FOR
#   NO KEY UPDATE, the purchase FOR UPDATE) -> master_profiles.
#   The block's own order, and why the link row is where the two meet:
#   masters/groups_service.py, LOCK ORDER -- the one record of it.
#
# SESSION RULES: no commit here -- the caller's session (P-01).
# =============================================================================

import hashlib
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID, uuid4

import structlog
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.app_links import PERSONAL_INVITE, invite_url
from app.core.audit import record_audit
from app.core.events.notify import emit_notification, emit_reminder_cancel
from app.core.events.reminders import (
    ONE_ON_ONE_ADDRESSEE_TYPES,
    ONE_ON_ONE_REQUEST_TYPES,
    format_event_time,
    one_on_one_request_correlation,
    practice_correlation,
    user_timezones,
)
from app.core.exceptions import (
    BadRequestError,
    ConflictError,
    ForbiddenError,
    NotFoundError,
)
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.masters.groups_models import MasterStudentJoin
from app.modules.payments.models import CompanyLedgerType
from app.modules.payments.service import (
    record_company_ledger,
    record_user_ledger,
)
from app.modules.practices.audience_service import (
    assert_viewer_can_access_practice,
    clause_true_for,
    lock_school_member_key_share,
    reachable_clause,
)
from app.modules.practices.models import (
    AudienceKind,
    Practice,
    PracticeStatus,
    PracticeType,
)
from app.modules.practices.one_on_one_models import (
    OneOnOneLink,
    OneOnOneRequest,
    OneOnOneRequestStatus,
)
from app.modules.users.helpers import display_name
from app.modules.users.models import User, UserRole

logger = structlog.get_logger()

ONE_ON_ONE = PracticeType.ONE_ON_ONE.value

# The four types of the format (gate R9; their words are the brands',
# BE-379, BE-380).
ASSIGNED_TYPE = "practice.one_on_one_assigned"
REQUESTED_TYPE = "practice.one_on_one_requested"
DECLINED_TYPE = "practice.one_on_one_declined"
EXPIRED_TYPE = "practice.one_on_one_expired"

_NOT_FOUND = "Practice not found"
_REQUEST_NOT_FOUND = "Request not found"

# A booking that holds the addressee's seat: the addressee is not changed
# under it (gate R4).
_LIVE_BOOKING_STATUSES = (
    BookingStatus.PENDING.value,
    BookingStatus.CONFIRMED.value,
)


def _hash(token: str) -> str:
    """The stored form of a link's token: its sha256, never the token."""
    return hashlib.sha256(token.encode()).hexdigest()


def _started(practice: Practice) -> bool:
    return practice.scheduled_at <= datetime.now(UTC)


async def _locked_practice(
    practice_id: UUID, session: AsyncSession, *, share: bool = False,
) -> Practice | None:
    """The practice under its lock, the row as it stands (populate_existing,
    as create_booking reads it, BE-363)."""
    return (
        await session.execute(
            select(Practice)
            .where(Practice.id == practice_id)
            .with_for_update(read=share)
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()


async def _open_request_of(
    practice_id: UUID, session: AsyncSession, *, lock: bool = False,
) -> OneOnOneRequest | None:
    stmt = select(OneOnOneRequest).where(
        OneOnOneRequest.practice_id == practice_id,
        OneOnOneRequest.status == OneOnOneRequestStatus.OPEN.value,
    )
    if lock:
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
    return (await session.execute(stmt)).scalar_one_or_none()


async def _manager_or_404(
    practice: Practice, user: User, session: AsyncSession,
) -> None:
    """Who acts on a «Личная» for its master (ruling 51): the master, the
    curator of its school -- the one rule of practices/service.py, the
    curator's right re-checked under the school lock as every writer does
    -- or an admin. Anyone else: 404, the answer of no practice."""
    if user.role == UserRole.ADMIN.value:
        return
    from app.modules.practices.service import (
        _manager_of_practice_or_404,
        _relock_school_or_404,
    )
    school_id = await _manager_of_practice_or_404(practice, user, session)
    if school_id is not None:
        await _relock_school_or_404(user, school_id, session)


async def _person_name(user_id: UUID, session: AsyncSession) -> str:
    person = await session.get(User, user_id)
    return display_name(
        person.first_name if person else None,
        person.last_name if person else None,
    )


# ---------------------------------------------------------------------------
# Path 1: the addressee
# ---------------------------------------------------------------------------


async def check_addressee(
    practice: Practice, addressee_id: UUID, session: AsyncSession,
) -> None:
    """May `addressee_id` be this practice's addressee (gate R4)? The
    practice's row exists (flushed) -- the personal reach is read against it.

      400 addressee_is_master   -- its own master;
      400 addressee_not_student -- not on the master's «Мои ученики» (ruling
                                   54, the list's own definition), and also
                                   nobody at all: one answer, or the refusal
                                   would tell whether an account exists;
      400 addressee_unavailable -- blocked by the master, in the practice's
                                   school, or kept out by a closed school:
                                   the booking would refuse him anyway.
    """
    from app.modules.masters.students_service import is_my_student

    if addressee_id == practice.master_id:
        raise BadRequestError(
            "The master cannot be the addressee of his own practice",
            code="addressee_is_master",
        )
    if not await is_my_student(practice.master_id, addressee_id, session):
        raise BadRequestError(
            "The addressee must be one of the master's students",
            code="addressee_not_student",
        )
    if not await clause_true_for(
        practice.id, reachable_clause(addressee_id), session,
    ):
        raise BadRequestError(
            "This person cannot take part in the master's practices",
            code="addressee_unavailable",
        )


async def tell_addressee(practice: Practice, session: AsyncSession) -> None:
    """practice.one_on_one_assigned to the practice's addressee -- "this
    practice is for you" -- in HIS zone. An earlier one not yet delivered
    (to an addressee replaced since) is revoked first. Only a published
    practice tells: a draft is told at its publication (_after_publish)."""
    if practice.addressee_user_id is None:
        return
    await emit_reminder_cancel(
        session,
        types=ONE_ON_ONE_ADDRESSEE_TYPES,
        correlation=practice_correlation(str(practice.id)),
    )
    reader = str(practice.addressee_user_id)
    zone = (await user_timezones(session, [reader])).get(reader, "UTC")
    await emit_notification(
        session,
        idempotency_key=f"one-on-one-assigned:{practice.id}:{reader}:{uuid4()}",
        type=ASSIGNED_TYPE,
        target_type="user",
        target_value=reader,
        correlation=practice_correlation(str(practice.id)),
        action_data={
            "action": "open_practice",
            "params": {"practice_id": str(practice.id)},
            "master_name": await _person_name(practice.master_id, session),
            "practice_title": practice.title,
            "scheduled_at": format_event_time(practice.scheduled_at, zone),
        },
    )


async def _revoke_links(practice_id: UUID, session: AsyncSession) -> None:
    """Every link of the practice not revoked yet stops being one: the live
    one, and a spent one whose holder has not asked -- he loses the
    practice. A spent link with a request keeps its request's story."""
    await session.execute(
        update(OneOnOneLink)
        .where(
            OneOnOneLink.practice_id == practice_id,
            OneOnOneLink.revoked_at.is_(None),
        )
        .values(revoked_at=datetime.now(UTC))
    )


async def change_addressee(
    practice: Practice,
    new_addressee: UUID | None,
    session: AsyncSession,
    *,
    tell: bool,
) -> bool:
    """The addressee of a «Личная» set, changed or removed by an edit
    (update_practice, the practice FOR UPDATE, its new column values
    applied). True when it changed.

      409 addressee_locked -- the practice is past its draft/scheduled
          life or has started, the addressee holds a live booking, or a
          request is open (gate R4): the seat is somebody's;
      check_addressee's refusals for a new person.
    A new person stops every link (_revoke_links) and is told when `tell`
    -- the practice was published before this edit; a draft tells at its
    publication (_after_publish). Removing him (null) sends the practice
    back to waiting for its link, his undelivered word revoked."""
    if new_addressee == practice.addressee_user_id:
        return False
    locked = practice.status not in (
        PracticeStatus.DRAFT.value, PracticeStatus.SCHEDULED.value,
    ) or (
        practice.status == PracticeStatus.SCHEDULED.value and _started(practice)
    )
    if not locked and practice.addressee_user_id is not None:
        locked = (
            await session.execute(
                select(Booking.id).where(
                    Booking.practice_id == practice.id,
                    Booking.user_id == practice.addressee_user_id,
                    Booking.status.in_(_LIVE_BOOKING_STATUSES),
                ).limit(1)
            )
        ).first() is not None
    if not locked:
        locked = await _open_request_of(practice.id, session) is not None
    if locked:
        raise ConflictError(
            "The addressee cannot be changed now", code="addressee_locked",
        )
    if new_addressee is not None:
        await check_addressee(practice, new_addressee, session)
        await _revoke_links(practice.id, session)
    practice.addressee_user_id = new_addressee
    await session.flush()
    if new_addressee is None:
        await emit_reminder_cancel(
            session,
            types=ONE_ON_ONE_ADDRESSEE_TYPES,
            correlation=practice_correlation(str(practice.id)),
        )
    elif tell:
        await tell_addressee(practice, session)
    return True


@dataclass(frozen=True)
class AddresseeEdit:
    """What prepare_update took out of an edit for finish_update: whether
    the addressee was sent, and its value."""

    sent: bool
    value: UUID | None


async def prepare_update(
    practice: Practice, update_data: dict, session: AsyncSession,
) -> AddresseeEdit:
    """The format «Личная» in an edit (update_practice), BEFORE anything of
    it is applied: refusals, and update_data brought to the format's
    final state. The addressee is taken out (not a plain column write --
    finish_update applies it after the rest).

      409 one_on_one_type_locked -- the format changes to or from
          one_on_one past the draft (gate R5: a published practice's
          format is what its people saw);
      400 -- one_on_one with an audience other than 'addressee', a
          capacity other than 1 (null keeps 1), a series (a parent or
          children); any other format with an addressee
          (addressee_not_one_on_one) or the audience 'addressee', or
          leaving one_on_one without choosing an audience.
    """
    old_type = practice.practice_type
    new_type = update_data.get("practice_type") or old_type
    if (
        new_type != old_type
        and ONE_ON_ONE in (old_type, new_type)
        and practice.status != PracticeStatus.DRAFT.value
    ):
        raise ConflictError(
            "The format one_on_one is changed only in a draft",
            code="one_on_one_type_locked",
        )
    edit = AddresseeEdit(
        sent="addressee_user_id" in update_data,
        value=update_data.pop("addressee_user_id", None),
    )
    if new_type == ONE_ON_ONE:
        audience = update_data.get("audience_kind")
        if audience is not None and audience != AudienceKind.ADDRESSEE.value:
            raise BadRequestError(
                "A one_on_one practice's audience is its addressee",
            )
        if update_data.get("max_participants") not in (None, 1):
            raise BadRequestError("A one_on_one practice has exactly one seat")
        if new_type != old_type:
            has_children = (
                await session.execute(
                    select(Practice.id)
                    .where(Practice.parent_practice_id == practice.id)
                    .limit(1)
                )
            ).first() is not None
            if practice.parent_practice_id is not None or has_children:
                raise BadRequestError("A one_on_one practice cannot be a series")
            update_data["audience_kind"] = AudienceKind.ADDRESSEE.value
            update_data["max_participants"] = 1
        elif "max_participants" in update_data:
            update_data["max_participants"] = 1
        return edit
    if edit.sent and edit.value is not None:
        raise BadRequestError(
            "Only a one_on_one practice has an addressee",
            code="addressee_not_one_on_one",
        )
    if update_data.get("audience_kind") == AudienceKind.ADDRESSEE.value:
        raise BadRequestError(
            "audience_kind='addressee' belongs to a one_on_one practice",
        )
    if old_type == ONE_ON_ONE:
        # Leaving the format (a draft: no link, no request, nobody told).
        if "audience_kind" not in update_data:
            raise BadRequestError(
                "Choose the audience of a practice that stops being "
                "one_on_one",
            )
        practice.addressee_user_id = None
    return edit


async def finish_update(
    practice: Practice,
    edit: AddresseeEdit,
    old_status: str,
    session: AsyncSession,
) -> None:
    """Apply the addressee prepare_update took out, after the rest of the
    edit (its type, its status) is applied. The new person is told now
    only when the practice was already published -- a publication in the
    same edit tells him through _after_publish, once."""
    if practice.practice_type != ONE_ON_ONE or not edit.sent:
        return
    await change_addressee(
        practice,
        edit.value,
        session,
        tell=old_status == PracticeStatus.SCHEDULED.value,
    )


# ---------------------------------------------------------------------------
# Paths 2, 3: the one-time link
# ---------------------------------------------------------------------------


async def issue_link(
    practice_id: UUID, user: User, session: AsyncSession,
) -> str:
    """A new one-time link of the practice; returns its url (the /i/ page).

    Who: the master, the curator of the school, an admin (ruling 51) --
    anyone else 404. When: a one_on_one practice (else 409
    not_one_on_one), published and not started (409 practice_not_open),
    without an addressee (409 addressee_set) and without an open request
    (409 request_open -- the seat is being decided). Every earlier link
    stops being one ("мастер одной кнопкой выпускает новую"). The token is
    shown once: the database keeps its sha256 only."""
    from app.modules.masters.groups_service import _require_bot_url

    practice = await _locked_practice(practice_id, session)
    if practice is None:
        raise NotFoundError(_NOT_FOUND)
    await _manager_or_404(practice, user, session)
    if practice.practice_type != ONE_ON_ONE:
        raise ConflictError(
            "Only a one_on_one practice has a one-time link",
            code="not_one_on_one",
        )
    if practice.status != PracticeStatus.SCHEDULED.value or _started(practice):
        raise ConflictError(
            "The practice is not open for a link", code="practice_not_open",
        )
    if practice.addressee_user_id is not None:
        raise ConflictError(
            "The practice already has its addressee", code="addressee_set",
        )
    if await _open_request_of(practice.id, session) is not None:
        raise ConflictError(
            "A request is waiting for the master's decision",
            code="request_open",
        )
    _require_bot_url()
    await _revoke_links(practice.id, session)
    token = secrets.token_urlsafe(32)
    link = OneOnOneLink(
        practice_id=practice.id,
        token_sha256=_hash(token),
        issued_by_user_id=user.id,
    )
    session.add(link)
    await session.flush()
    await record_audit(
        event="one_on_one_link_issued",
        actor_id=user.id,
        actor_type="user",
        target_type="practice",
        target_id=practice.id,
        data={"link_id": str(link.id), "master_id": str(practice.master_id)},
        session=session,
    )
    return invite_url(PERSONAL_INVITE, token)


async def open_link(token: str, user: User, session: AsyncSession) -> dict:
    """The signed-in person opens a one-time link in the app: the link is
    SPENT by him, and from now he sees the practice -- until the master's
    decision on his request (audience_service._addressee_clause).

      404 link_not_found -- no link has this token;
      409 own_link       -- the practice's master; nothing spent;
      403 blocked        -- blocked by the master or in the practice's
                            school, kept out by a closed school; nothing
                            spent (as BE-370's link: a link brings nobody
                            back from «Удалённые»);
      409 link_used      -- spent by someone else, revoked by a newer link,
                            or the practice has its addressee;
      409 practice_not_open -- the practice is no longer open (started,
                            cancelled, ...); nothing spent;
      200 again          -- the same person opening it again, nothing
                            changes.
    Answers {practice_id}. Two openings at once meet on the link's row."""
    practice_id = (
        await session.execute(
            select(OneOnOneLink.practice_id).where(
                OneOnOneLink.token_sha256 == _hash(token),
            )
        )
    ).scalar_one_or_none()
    if practice_id is None:
        raise NotFoundError("Link not found", code="link_not_found")
    practice = await _locked_practice(practice_id, session, share=True)
    link = (
        await session.execute(
            select(OneOnOneLink)
            .where(OneOnOneLink.token_sha256 == _hash(token))
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    if practice.master_id == user.id:
        raise ConflictError("This is your own link", code="own_link")
    if link.spent_by_user_id == user.id and link.revoked_at is None:
        return {"practice_id": practice.id}
    if (
        link.spent_at is not None
        or link.revoked_at is not None
        or practice.addressee_user_id is not None
    ):
        raise ConflictError("The link is already used", code="link_used")
    if practice.status != PracticeStatus.SCHEDULED.value or _started(practice):
        raise ConflictError(
            "The practice is not open any more", code="practice_not_open",
        )
    if not await clause_true_for(practice.id, reachable_clause(user.id), session):
        raise ForbiddenError(
            "This master has restricted your access", code="blocked",
        )
    link.spent_at = datetime.now(UTC)
    link.spent_by_user_id = user.id
    await session.flush()
    logger.info(
        "one_on_one_link_spent",
        practice_id=str(practice.id),
        link_id=str(link.id),
        user_id=str(user.id),
    )
    return {"practice_id": practice.id}


# ---------------------------------------------------------------------------
# The request and its money
# ---------------------------------------------------------------------------


async def _wallet_pays(
    practice: Practice, user_id: UUID, session: AsyncSession,
) -> bool:
    """Would a booking of `user_id` made now be paid out of his wallet --
    the order of payments/purchase.py WHO PAYS: not a free practice, not
    the company (BE-317), not a package of his (BE-307). The caller holds
    the person's users row, as the purchase decides under it."""
    if practice.is_free or practice.price_cents <= 0:
        return False
    from app.modules.company_limits.service import decide_payer
    from app.modules.packages.service import pick_package

    if await decide_payer(session, user_id=user_id, practice=practice) is not None:
        return False
    package = await pick_package(
        session, user_id=user_id, practice=practice, lock=False,
    )
    return package is None


async def _hold(
    request: OneOnOneRequest, practice: Practice, session: AsyncSession,
) -> int:
    """Hold the practice's price from the requester's wallet, when it is
    who would pay (module header); the held amount. The buyer's row FIRST,
    fresh (populate_existing, BE-362), and who pays decided under it -- as
    the purchase decides (payments/purchase.py WHO PAYS): a request and a
    booking of one person are decided one after the other. FOR NO KEY
    UPDATE, the strength of the wallet's own writer (record_user_ledger,
    lock_people): it excludes a purchase's FOR UPDATE and every other
    balance writer, and lets through the KEY SHARE a block's master_student
    upsert holds on this row while it waits for this practice
    (practices/service.py PRACTICE ROW ORDER, "Second cycle"). 400
    insufficient_balance as a purchase answers -- the client leads to the
    top-up, as for a booking."""
    if practice.is_free or practice.price_cents <= 0:
        return 0
    buyer = (
        await session.execute(
            select(User)
            .where(User.id == request.user_id)
            .with_for_update(key_share=True)
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    if not await _wallet_pays(practice, request.user_id, session):
        return 0
    price = practice.price_cents
    if buyer.balance_cents < price:
        raise BadRequestError("Insufficient balance", code="insufficient_balance")
    reason = f"request_hold:request={request.id}"
    await record_user_ledger(
        user_id=request.user_id, amount_cents=-price, reason=reason,
        session=session,
    )
    await record_company_ledger(
        amount_cents=price,
        ledger_type=CompanyLedgerType.REQUEST_HOLD.value,
        reason=reason,
        reference_id=request.id,
        session=session,
    )
    return price


async def _release(request: OneOnOneRequest, session: AsyncSession) -> None:
    """Give the hold back whole -- the mirror of _hold."""
    if request.held_cents <= 0:
        return
    reason = f"request_release:request={request.id}"
    await record_user_ledger(
        user_id=request.user_id, amount_cents=request.held_cents,
        reason=reason, session=session,
    )
    await record_company_ledger(
        amount_cents=-request.held_cents,
        ledger_type=CompanyLedgerType.REQUEST_HOLD.value,
        reason=reason,
        reference_id=request.id,
        session=session,
    )


async def create_request(
    practice_id: UUID, user: User, session: AsyncSession,
) -> OneOnOneRequest:
    """The holder of the practice's spent link asks to be its addressee.

    404 for whoever does not hold a link of it, and for a holder the
    practice is closed to (a block -- the audience's 404); 409
    practice_not_open past its start or when it is not scheduled; 400
    insufficient_balance when the wallet pays and lacks the price. The
    same holder asking again while his request is open: that request,
    nothing new. The master is told (practice.one_on_one_requested).
    """
    from app.modules.masters.groups_service import hold_student_invite_share

    master_id = (
        await session.execute(
            select(Practice.master_id).where(
                Practice.id == practice_id,
                Practice.practice_type == ONE_ON_ONE,
            )
        )
    ).scalar_one_or_none()
    if master_id is None:
        raise NotFoundError(_NOT_FOUND)
    # The meeting point with a block of this person by the master (module
    # header): read unlocked, the master of a practice never changes.
    await hold_student_invite_share(master_id, session)
    await lock_school_member_key_share(user.id, practice_id, session)
    practice = await _locked_practice(practice_id, session)
    link = (
        await session.execute(
            select(OneOnOneLink)
            .where(
                OneOnOneLink.practice_id == practice.id,
                OneOnOneLink.spent_by_user_id == user.id,
                OneOnOneLink.revoked_at.is_(None),
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if link is None:
        raise NotFoundError(_NOT_FOUND)
    earlier = (
        await session.execute(
            select(OneOnOneRequest).where(OneOnOneRequest.link_id == link.id)
        )
    ).scalar_one_or_none()
    if earlier is not None:
        if earlier.status == OneOnOneRequestStatus.OPEN.value:
            return earlier
        raise NotFoundError(_NOT_FOUND)
    await assert_viewer_can_access_practice(user.id, practice, session)
    if practice.status != PracticeStatus.SCHEDULED.value or _started(practice):
        raise ConflictError(
            "The practice is not open any more", code="practice_not_open",
        )
    request = OneOnOneRequest(
        practice_id=practice.id, link_id=link.id, user_id=user.id,
    )
    session.add(request)
    try:
        async with session.begin_nested():
            await session.flush()
    except IntegrityError:
        # The one open request of the practice is someone else's: unreachable
        # while a new link needs no open one (issue_link), kept as the index's
        # answer.
        raise ConflictError(
            "A request is waiting for the master's decision",
            code="request_open",
        ) from None
    request.held_cents = await _hold(request, practice, session)
    await session.flush()
    await emit_notification(
        session,
        idempotency_key=f"one-on-one-requested:{request.id}",
        type=REQUESTED_TYPE,
        target_type="user",
        target_value=str(practice.master_id),
        correlation=one_on_one_request_correlation(str(request.id)),
        action_data={
            "action": "open_practice",
            "params": {"practice_id": str(practice.id)},
            "requester_name": display_name(user.first_name, user.last_name),
            "practice_title": practice.title,
            # The reader is the master -> the practice's zone, as every word
            # to a master about his practice (_tell_master_of_act).
            "scheduled_at": format_event_time(
                practice.scheduled_at, practice.timezone,
            ),
        },
    )
    logger.info(
        "one_on_one_request_created",
        practice_id=str(practice.id),
        request_id=str(request.id),
        user_id=str(user.id),
        held_cents=request.held_cents,
    )
    return request


async def _end_request(
    request: OneOnOneRequest,
    practice: Practice,
    status: OneOnOneRequestStatus,
    session: AsyncSession,
    *,
    decided_by: UUID | None = None,
) -> None:
    """End an open request other than by its acceptance: the hold back,
    the master's "a request came" revoked, the person told -- declined
    (by the master or a block), expired, or cancelled (the practice's own
    practice.cancelled, the one its booked people get). The caller holds
    the practice and the request FOR UPDATE."""
    request.status = status.value
    request.decided_at = datetime.now(UTC)
    request.decided_by_user_id = decided_by
    await session.flush()
    await _release(request, session)
    await emit_reminder_cancel(
        session,
        types=ONE_ON_ONE_REQUEST_TYPES,
        correlation=one_on_one_request_correlation(str(request.id)),
    )
    reader = str(request.user_id)
    # The practice is closed to him from now (its page would answer 404):
    # the link of the word is the wallet screen -- the templates' button
    # is «Открыть кошелёк» -- whatever was held (dispatcher, 15.12).
    action = {"action": "open_wallet", "params": {}}
    if status is OneOnOneRequestStatus.CANCELLED:
        zone = (await user_timezones(session, [reader])).get(reader, "UTC")
        await emit_notification(
            session,
            idempotency_key=f"practice-cancelled:{practice.id}:{reader}",
            type="practice.cancelled",
            target_type="user",
            target_value=reader,
            correlation=practice_correlation(str(practice.id)),
            # The shape cancel_service gives every booked reader of the
            # same type: one type, one envelope.
            action_data={
                "action": "open_wallet",
                "params": {"practice_id": str(practice.id)},
                "practice_title": practice.title,
                "scheduled_at": format_event_time(practice.scheduled_at, zone),
            },
        )
    else:
        await emit_notification(
            session,
            idempotency_key=f"one-on-one-{status.value}:{request.id}",
            type=(
                EXPIRED_TYPE
                if status is OneOnOneRequestStatus.EXPIRED
                else DECLINED_TYPE
            ),
            target_type="user",
            target_value=reader,
            correlation=one_on_one_request_correlation(str(request.id)),
            action_data={
                **action,
                "master_name": await _person_name(practice.master_id, session),
                "practice_title": practice.title,
            },
        )
    logger.info(
        "one_on_one_request_ended",
        practice_id=str(practice.id),
        request_id=str(request.id),
        status=status.value,
        released_cents=request.held_cents,
    )


async def _request_for_master_or_404(
    request_id: UUID, user: User, session: AsyncSession,
) -> OneOnOneRequest:
    """The request, if `user` is the master of its practice -- ONLY the
    master decides (ruling 49, "Все равно Мастер"): the curator and an
    admin get the answer of no request, 404."""
    request = await session.get(OneOnOneRequest, request_id)
    if request is None:
        raise NotFoundError(_REQUEST_NOT_FOUND)
    master_id = (
        await session.execute(
            select(Practice.master_id).where(Practice.id == request.practice_id)
        )
    ).scalar_one()
    if master_id != user.id:
        raise NotFoundError(_REQUEST_NOT_FOUND)
    return request


async def _lock_decision(
    request: OneOnOneRequest, session: AsyncSession,
) -> tuple[Practice, OneOnOneRequest]:
    """The practice, then the request, under their locks, fresh; 409
    request_decided for a request that is no longer open, 409
    request_expired past the practice's start (the worker ends it at its
    next start step, as for every open request)."""
    practice = await _locked_practice(request.practice_id, session)
    request = (
        await session.execute(
            select(OneOnOneRequest)
            .where(OneOnOneRequest.id == request.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    if request.status != OneOnOneRequestStatus.OPEN.value:
        raise ConflictError(
            "The request is already decided", code="request_decided",
        )
    if practice.status != PracticeStatus.SCHEDULED.value or _started(practice):
        raise ConflictError("The request has expired", code="request_expired")
    return practice, request


async def decline_request(
    request_id: UUID, user: User, session: AsyncSession,
) -> OneOnOneRequest:
    """The master declines: the person loses the practice (his link's
    request has ended), the hold comes back, he is told
    (practice.one_on_one_declined); the link stays spent -- the master
    issues a new one (issue_link)."""
    request = await _request_for_master_or_404(request_id, user, session)
    practice, request = await _lock_decision(request, session)
    await _end_request(
        request, practice, OneOnOneRequestStatus.DECLINED, session,
        decided_by=user.id,
    )
    return request


async def accept_request(
    request_id: UUID, user: User, session: AsyncSession,
) -> tuple[OneOnOneRequest, Booking | None]:
    """The master accepts: the person becomes the practice's addressee and
    the master's student (master_student_join -- «Мои ученики», ruling
    54), and is booked as for any practice -- the hold given back and the
    purchase paying in the same transaction, one payment in the end.
    Returns (the request, the booking -- None when it waits for the
    person's payment: held 0 and nothing to pay with, ruling 57; he is
    then told as on path 1 and books himself).

    LOCK ORDER (module header): the master's link row FOR SHARE -- the
    meeting point with a block --, the person's member row in the school,
    the practice, the request; then create_booking takes the same two again
    (held already) and goes on as for any booking.
    """
    from app.modules.bookings.service import create_booking
    from app.modules.masters.groups_service import hold_student_invite_share

    request = await _request_for_master_or_404(request_id, user, session)
    await hold_student_invite_share(user.id, session)
    await lock_school_member_key_share(
        request.user_id, request.practice_id, session,
    )
    practice, request = await _lock_decision(request, session)
    if not await clause_true_for(
        practice.id, reachable_clause(request.user_id), session,
    ):
        # A block by the master ends the blocked person's open requests
        # under the same meeting point (decline_requests_of); a block in
        # the school or a closed school that keeps him out of it -- its
        # writer declines too. Kept as the predicate's answer, the same
        # as for a request decided.
        raise ConflictError(
            "The request is already decided", code="request_decided",
        )
    request.status = OneOnOneRequestStatus.ACCEPTED.value
    request.decided_at = datetime.now(UTC)
    request.decided_by_user_id = user.id
    practice.addressee_user_id = request.user_id
    await session.execute(
        pg_insert(MasterStudentJoin)
        .values(master_id=practice.master_id, student_user_id=request.user_id)
        .on_conflict_do_nothing(
            index_elements=[
                MasterStudentJoin.master_id, MasterStudentJoin.student_user_id,
            ],
        )
    )
    await session.flush()
    await _release(request, session)
    await emit_reminder_cancel(
        session,
        types=ONE_ON_ONE_REQUEST_TYPES,
        correlation=one_on_one_request_correlation(str(request.id)),
    )
    holder = await session.get(User, request.user_id)
    booking: Booking | None
    if request.held_cents > 0 or not await _payment_may_fail(
        practice, request, session,
    ):
        booking = await create_booking(holder, practice.id, session)
    else:
        try:
            async with session.begin_nested():
                booking = await create_booking(holder, practice.id, session)
        except BadRequestError as refusal:
            if refusal.code != "insufficient_balance":
                raise
            booking = None
            await tell_addressee(practice, session)
    logger.info(
        "one_on_one_request_accepted",
        practice_id=str(practice.id),
        request_id=str(request.id),
        user_id=str(request.user_id),
        booking_id=str(booking.id) if booking is not None else None,
    )
    return request, booking


async def _payment_may_fail(
    practice: Practice, request: OneOnOneRequest, session: AsyncSession,
) -> bool:
    """Held 0 on a paid practice: the company or a package was to pay --
    the booking's purchase may find neither now (ruling 57)."""
    return request.held_cents == 0 and not practice.is_free and (
        practice.price_cents > 0
    )


# ---------------------------------------------------------------------------
# The other ends: the start, the cancellation, a block
# ---------------------------------------------------------------------------


async def end_open_requests(
    practice: Practice,
    status: OneOnOneRequestStatus,
    session: AsyncSession,
) -> int:
    """End the practice's open request, if any, as `status` -- expired (the
    start, bookings/service.py auto_start_practice and the finalization) or
    cancelled (practices/cancel_service.py). The caller holds the practice
    FOR UPDATE. Returns how many ended (0 or 1)."""
    if practice.practice_type != ONE_ON_ONE:
        return 0
    request = await _open_request_of(practice.id, session, lock=True)
    if request is None:
        return 0
    await _end_request(request, practice, status, session)
    return 1


async def open_requester_id(
    practice: Practice, session: AsyncSession,
) -> UUID | None:
    """The person of the practice's open request, if any -- a writer that
    ends it after other refunds takes his users row with theirs, in one
    sorted lock_people, before any owner's profile (payments/purchase.py
    LOCKS). Read under the caller's lock of the practice: the request's
    only writers hold it too."""
    if practice.practice_type != ONE_ON_ONE:
        return None
    request = await _open_request_of(practice.id, session)
    return request.user_id if request is not None else None


async def open_request_practice_ids(
    user_id: UUID,
    session: AsyncSession,
    *,
    master_id: UUID | None = None,
    school_id: UUID | None = None,
) -> set[UUID]:
    """The practices -- of `master_id`, or of `school_id` -- where `user_id`
    has an open request: a block adds them to the practices it locks, in
    its one statement (masters/groups_service.py block_student,
    schools/service.py _close_school_practices_to). Read unlocked; the
    caller re-reads under its locks (decline_requests_of)."""
    stmt = (
        select(OneOnOneRequest.practice_id)
        .join(Practice, OneOnOneRequest.practice_id == Practice.id)
        .where(
            OneOnOneRequest.user_id == user_id,
            OneOnOneRequest.status == OneOnOneRequestStatus.OPEN.value,
        )
    )
    if master_id is not None:
        stmt = stmt.where(Practice.master_id == master_id)
    if school_id is not None:
        stmt = stmt.where(Practice.school_id == school_id)
    return set((await session.execute(stmt)).scalars().all())


async def decline_requests_of(
    user_id: UUID, practice_ids: set[UUID], session: AsyncSession,
) -> int:
    """A block ends the blocked person's open requests on these practices,
    which the caller holds FOR UPDATE: declined, the hold back, the person
    told (gate В4: practice.one_on_one_declined). Returns how many."""
    if not practice_ids:
        return 0
    rows = (
        await session.execute(
            select(OneOnOneRequest, Practice)
            .join(Practice, OneOnOneRequest.practice_id == Practice.id)
            .where(
                OneOnOneRequest.practice_id.in_(practice_ids),
                OneOnOneRequest.user_id == user_id,
                OneOnOneRequest.status == OneOnOneRequestStatus.OPEN.value,
            )
            .order_by(OneOnOneRequest.practice_id)
            .with_for_update(of=OneOnOneRequest)
            .execution_options(populate_existing=True)
        )
    ).all()
    for request, practice in rows:
        await _end_request(
            request, practice, OneOnOneRequestStatus.DECLINED, session,
        )
    return len(rows)


async def my_request(
    practice_id: UUID, user: User, session: AsyncSession,
) -> OneOnOneRequest:
    """The person's own latest request on this practice -- what became of
    it (open, accepted, declined, expired, cancelled); 404 when he has
    none. His own record: the practice itself may be closed to him by now."""
    request = (
        await session.execute(
            select(OneOnOneRequest)
            .where(
                OneOnOneRequest.practice_id == practice_id,
                OneOnOneRequest.user_id == user.id,
            )
            .order_by(OneOnOneRequest.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if request is None:
        raise NotFoundError(_REQUEST_NOT_FOUND)
    return request


async def list_requests(
    practice_id: UUID, user: User, session: AsyncSession,
) -> list[OneOnOneRequest]:
    """The practice's requests, newest first -- for those who act on it
    (the master, the curator, an admin: _manager_or_404)."""
    practice = await session.get(Practice, practice_id)
    if practice is None or practice.practice_type != ONE_ON_ONE:
        raise NotFoundError(_NOT_FOUND)
    if user.role != UserRole.ADMIN.value:
        from app.modules.practices.service import _manager_of_practice_or_404
        await _manager_of_practice_or_404(practice, user, session)
    return list(
        (
            await session.execute(
                select(OneOnOneRequest)
                .where(OneOnOneRequest.practice_id == practice_id)
                .order_by(OneOnOneRequest.created_at.desc())
            )
        ).scalars().all()
    )


async def has_open_request(practice_id: UUID, session: AsyncSession) -> bool:
    """Does the practice have an open request -- its price is then held
    (practices/service.py resolve_price_change, gate R7)."""
    return await _open_request_of(practice_id, session) is not None


def is_one_on_one(practice: Practice) -> bool:
    return practice.practice_type == ONE_ON_ONE


async def assert_one_on_one_reader(
    practice: Practice, user_id: UUID, session: AsyncSession,
) -> None:
    """404 for whoever a «Личная» does not exist for, on the paths that
    read a practice by its id without the audience gate of their own (the
    Zoom entry, a report, a diary link): it exists for its master, the
    curator of its school (he manages it) and its audience -- the
    addressee, the holder of its spent link before the decision
    (audience_service). Any other practice: nothing is checked here."""
    if practice.practice_type != ONE_ON_ONE or practice.master_id == user_id:
        return
    from app.modules.schools.service import curated_school_id_for_practice

    if await curated_school_id_for_practice(practice, user_id, session):
        return
    try:
        await assert_viewer_can_access_practice(user_id, practice, session)
    except ForbiddenError:
        raise NotFoundError(_NOT_FOUND) from None
