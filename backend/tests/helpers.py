# =============================================================================
# VELO Backend — Shared Test Helpers
# =============================================================================
#
# Utility functions used across multiple test files.
# Not a conftest (no fixtures here) — just plain functions.
#
# ANTI-REPLAY FIX (build_init_data):
#   _init_data_counter ensures every call produces a unique query_id field.
#   Without it, two login_user() calls for the same telegram_id in the same
#   second (e.g. in _make_verified_master: first login, then re-login after
#   role upgrade) share identical params -> identical HMAC hash -> the 2nd
#   call hits anti-replay protection and gets 400 "initData already used".
#   query_id is a real Telegram initData field, HMAC validation accepts it.
#
# THE BAND OWNS ITS USERS BY TWO KEYS (BE-266). A file's telegram_id band
# (tests/telegram_id_bands.py) is how its cleanup finds its rows. An
# account without telegram_id -- one that signs in by email -- has no tid
# to be found by, so the same band numbers also make the file's ADDRESSES:
# band_email(n) = "<n>@tests.example.com", n inside the band. One registry,
# one set of numbers, no second thing to keep apart. The cleanup helpers
# take a user as the band's when its telegram_id is in the band OR its
# address is a band address (_band_users_clause). example.com because
# email-validator refuses the special-use names (.invalid, .test, .local),
# and a test that signs up through HTTP must get through it.
# =============================================================================

import hashlib
import hmac
import itertools
import json
import time
from collections.abc import Awaitable, Callable
from typing import Any
from unittest.mock import patch
from urllib.parse import urlencode

from httpx import AsyncClient
from sqlalchemy import (
    BigInteger,
    ColumnElement,
    String,
    and_,
    case,
    cast,
    delete,
    func,
    or_,
    select,
    update,
)
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditLog
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.core.events.relay import build_envelope
from app.core.instance_settings import read_instance_settings
from app.modules.auth.models import MiniAppSignatureSeen
from app.modules.bookings.models import Booking
from app.modules.diary.models import Checkin, DiaryEvent, Feedback, Reflection
from app.modules.legal.models import LegalConsent
from app.modules.masters.documents_models import MasterDocument
from app.modules.masters.groups_models import (
    GroupInvite,
    MasterGroup,
    MasterGroupMembership,
    MasterStudent,
    MasterStudentInvite,
    MasterStudentJoin,
)
from app.modules.masters.invite_models import MasterInvite
from app.modules.masters.models import MasterProfile
from app.modules.packages.models import SessionPackage
from app.modules.payments.models import (
    CompanyLedger,
    MasterLedger,
    Purchase,
    UserLedger,
)
from app.modules.practices.models import Practice, PracticeAudienceGroup
from app.modules.practices.one_on_one_models import (
    OneOnOneLink,
    OneOnOneRequest,
)
from app.modules.promos.models import Promo
from app.modules.reports.models import Report
from app.modules.users.models import User, UserRole
from app.modules.velpay.models import TopupInvoice
from app.modules.waitlist.models import Waitlist
from app.modules.withdrawals.models import Withdrawal

BOT_TOKEN = "123456:ABC-DEF"

# Module-level counter: makes every build_init_data() call produce a unique
# query_id field in initData. Without this, two login_user() calls for the
# same telegram_id within the same second generate identical auth_date + user
# params -> identical HMAC hash -> anti-replay protection blocks the 2nd call.
# query_id is a real Telegram initData field, so HMAC validation accepts it.
_init_data_counter = itertools.count(1)

# The domain of every test address (module header, THE BAND OWNS ITS USERS).
TEST_EMAIL_DOMAIN = "tests.example.com"


def band_email(n: int) -> str:
    """The test address of band number `n`: the address a test gives an
    account so that its file's cleanup finds it. `n` is a number of the
    calling file's band, like a telegram_id."""
    return f"{n}@{TEST_EMAIL_DOMAIN}"


def _band_number(email) -> ColumnElement:
    """The band number of a band address, NULL for any other value.

    CASE, not AND: Postgres does not promise the order of an AND's
    operands, so a cast guarded only by a sibling condition can run on
    'abc' and fail the whole cleanup. Up to 18 digits: always a bigint."""
    local = func.split_part(email, "@", 1)
    return case(
        (
            and_(
                func.split_part(email, "@", 2) == TEST_EMAIL_DOMAIN,
                local.op("~")("^[0-9]{1,18}$"),
            ),
            cast(local, BigInteger),
        ),
        else_=None,
    )


def _band_users_clause(ranges: list[tuple[int, int]]) -> ColumnElement:
    """The users the band owns: telegram_id in a range, or a band address
    with its number in a range (module header)."""
    number = _band_number(User.email)
    return or_(
        *(User.telegram_id.between(lo, hi) for lo, hi in ranges),
        *(number.between(lo, hi) for lo, hi in ranges),
    )


async def _settle_band_users(
    session: AsyncSession, ranges: list[tuple[int, int]]
) -> None:
    """What every cleanup does with the band's users whatever it is asked
    to keep (BE-266):

      - an account WITHOUT telegram_id is deleted: no login upserts it back
        into the same row the way a Telegram login does, and the address
        it keeps would make the next test's sign-up of that address a
        conflict;
      - an account WITH telegram_id loses its address and its time, for
        the same reason -- the next test of the band linking that address
        would meet it taken -- and its password, which cannot outlive the
        address (ck_users_password_needs_email, BE-271).

    The caller deletes the rows that reference users first: of the tables
    that point at users, user_ledger, master_ledger, purchases and
    legal_consents (BE-225) RESTRICT the delete, the rest CASCADE or SET NULL."""
    band = _band_users_clause(ranges)
    await session.execute(
        delete(User).where(band, User.telegram_id.is_(None))
    )
    await session.execute(
        update(User)
        .where(band, User.email.is_not(None))
        .values(email=None, email_verified_at=None, password_hash=None)
    )


def build_init_data(
    user_data: dict,
    bot_token: str = BOT_TOKEN,
    auth_date: int | None = None,
    *,
    extra: dict[str, str] | None = None,
) -> str:
    """Build a valid Telegram initData query string with correct HMAC.

    Includes a unique query_id on every call (via _init_data_counter) so
    that multiple calls for the same telegram_id within the same second
    produce different hashes and don't trigger anti-replay protection.

    `extra` adds fields BEFORE signing, so they are covered by the hash the
    way Telegram covers them (e.g. `signature`, BE-187).
    """
    if auth_date is None:
        auth_date = int(time.time())

    params = {
        "user": json.dumps(user_data),
        "auth_date": str(auth_date),
        "query_id": str(next(_init_data_counter)),
        **(extra or {}),
    }

    data_check_string = "\n".join(f"{k}={v}" for k, v in sorted(params.items()))
    secret_key = hmac.new(b"WebAppData", bot_token.encode(), hashlib.sha256).digest()
    computed_hash = hmac.new(
        secret_key, data_check_string.encode(), hashlib.sha256
    ).hexdigest()

    params["hash"] = computed_hash
    return urlencode(params)


async def login_user(
    client: AsyncClient,
    telegram_id: int,
    first_name: str = "TestUser",
    username: str = "testuser",
) -> dict:
    """Create a user via POST /auth/telegram and return the response dict.

    `telegram_id` IS REQUIRED, and used to default to 77001 (T-58). The
    default was a trap laid for whoever wrote the next test file: a
    forgotten argument produced a user in somebody else's band, silently
    and with no way to notice until their cleanup deleted it mid-run.
    Nothing broke when the default was removed -- every one of the 639
    call sites in the suite already passed an id explicitly -- which is
    precisely why it had to go before the first one did not.

    Uses real PostgreSQL and Redis (runs on test VPS).
    Only patches telegram_bot_token for HMAC validation.

    BE-272: with the option login_email on (ci.env), the door answers a
    Telegram the instance does not know with 409 telegram_unknown and holds
    it; this helper then chooses "I am new" (POST .../pending/new) -- the
    person the suite signs in is a new one, as before. The returned dict is
    that route's answer: the door's, plus bot_access_granted.
    """
    user_data = {"id": telegram_id, "first_name": first_name, "username": username}
    init_data = build_init_data(user_data)

    with patch.object(settings, "telegram_bot_token", BOT_TOKEN):
        response = await client.post(
            "/api/v1/auth/telegram",
            json={"init_data": init_data},
        )
    if response.status_code == 409 and response.json().get("error") == (
        "telegram_unknown"
    ):
        response = await client.post(
            "/api/v1/auth/telegram/pending/new",
            json={"pending": response.json()["pending"]},
        )

    assert response.status_code == 200
    return response.json()


def auth_headers(token: str) -> dict:
    """Build Authorization header."""
    return {"Authorization": f"Bearer {token}"}


async def switch_self_to_master(client: AsyncClient, token: str) -> None:
    """Self-switch the caller (a verified applicant) into master mode (T4).

    Since PROMPT №295 admin approval sets status=verified but does NOT flip the
    user's role; the account gains master *capability* and self-switches via
    POST /users/me/role. Test factories that mint a master via apply + admin
    verify call this afterwards so the resulting session resolves role=master
    (the proven capability path, mirrors tests/test_role_switch.py). The
    endpoint commits, so a subsequent request / re-login sees role=master.
    """
    resp = await client.post(
        "/api/v1/users/me/role",
        headers=auth_headers(token),
        json={"role": "master"},
    )
    assert resp.status_code == 200, (
        f"self-switch to master failed: {resp.status_code} {resp.text}"
    )


async def cleanup_range(
    session: AsyncSession,
    tid_min: int,
    tid_max: int,
) -> None:
    """Delete master profiles and reset roles for a telegram_id range.

    The band's users are found by telegram_id or by band address, and the
    accounts without telegram_id are deleted, the others lose their
    address (BE-266, _settle_band_users).

    TD-032: lightweight cleanup for tests that only touch master_profiles
    and roles (no bookings, ledger, practices, etc.).
    Use full_cleanup_range for heavier test suites.

    Args:
        session: Active async session (caller must commit after).
        tid_min: Lower bound of the telegram_id range (inclusive).
        tid_max: Upper bound of the telegram_id range (inclusive).
    """
    in_range = _band_users_clause([(tid_min, tid_max)])
    await session.execute(
        delete(MasterProfile).where(
            MasterProfile.user_id.in_(
                select(User.id).where(in_range)
            )
        )
    )
    await session.execute(
        update(User)
        .where(in_range, User.role != UserRole.USER.value)
        .values(role=UserRole.USER.value)
    )
    # BE-266: the band's accounts without telegram_id go, the others lose
    # their address. Such an account holding a ledger row is refused here
    # (RESTRICT) -- loudly: a test that makes ledgers uses
    # full_cleanup_range.
    await _settle_band_users(session, [(tid_min, tid_max)])


def sent_data(event: OutboxEvent) -> dict:
    """What comms receives as `data` for one outbox row.

    BE-190: the row's payload also keeps the request id the event was made
    in, which travels as the envelope's own field, not in `data` -- so a
    test about the document comms gets reads it here, through the relay's
    build_envelope, not off the payload.
    """
    return json.loads(build_envelope(event)["data"])


async def full_cleanup_range(
    session: AsyncSession,
    tid_min: int,
    tid_max: int,
    *,
    delete_users: bool = False,
    extra_ranges: list[tuple[int, int]] | None = None,
) -> None:
    """Delete all test data for a telegram_id range in FK-safe order.

    TD-032: single source of truth for test cleanup. Replaces per-file
    raw SQL cleanup lists. Covers every table in dependency order so
    FK constraints are never violated.

    When adding a new table to the schema, add a DELETE step here in the
    correct FK position and mark it with a comment:
        # ADD NEW TABLES HERE (above the table they reference)

    Args:
        session: Active async session. Caller must commit after.
        tid_min: Lower bound of telegram_id range (inclusive).
        tid_max: Upper bound of telegram_id range (inclusive).
        delete_users: If True, hard-delete users in the range.
                      Use for tests that count absolute user totals
                      (e.g. test_admin_stats). Default: False (role reset;
                      accounts without telegram_id are deleted anyway and
                      the kept ones lose their address, BE-266).
        extra_ranges: Additional (tid_min, tid_max) ranges cleaned in the
                      SAME pass. H-R2: two back-to-back calls silently
                      undo each other -- the rollback below discards the
                      first call's uncommitted deletes (the H-R1 trap).
                      One call, N ranges, one rollback.
    """
    # Defensive rollback, KEEP IT (H-R2 verdict): cleanup fixtures run
    # first in a test, and the PREVIOUS test may have left the shared
    # session dirty or in a failed transaction -- without this reset the
    # very first DELETE below can blow up with PendingRollbackError
    # across unrelated files (106 call sites depend on it). It has no
    # documented origin (arrived wholesale with the helper, a1d6671),
    # but the protective role stands on its own. Consequence: never call
    # this helper twice without committing in between -- pass
    # extra_ranges instead.
    await session.rollback()

    ranges = [(tid_min, tid_max), *(extra_ranges or [])]
    # BE-266: the band's users by telegram_id OR by band address (module
    # header). The name stays: it is the clause every step below keys on.
    tid_clause = _band_users_clause(ranges)

    # Reusable subqueries.
    user_ids_subq = select(User.id).where(tid_clause)
    practice_ids_subq = select(Practice.id).where(
        Practice.master_id.in_(user_ids_subq)
    )
    group_ids_subq = select(MasterGroup.id).where(
        MasterGroup.master_id.in_(user_ids_subq)
    )
    purchase_ids_subq = select(Purchase.id).where(
        Purchase.user_id.in_(user_ids_subq)
    )
    withdrawal_ids_subq = select(Withdrawal.id).where(
        Withdrawal.user_id.in_(user_ids_subq)
    )
    # BE-311: a top-up invoice's credit names it in company_ledger.
    topup_ids_subq = select(TopupInvoice.id).where(
        TopupInvoice.user_id.in_(user_ids_subq)
    )
    # BE-307: a package's rows name it in company_ledger; bought by or of
    # a person of the range.
    package_ids_subq = select(SessionPackage.id).where(
        or_(
            SessionPackage.user_id.in_(user_ids_subq),
            SessionPackage.master_id.in_(user_ids_subq),
        )
    )

    # BE-368: a «Личная»'s requests -- by a person of the range or on a
    # practice of the range; a hold names its request in company_ledger.
    one_on_one_request_ids_subq = select(OneOnOneRequest.id).where(
        or_(
            OneOnOneRequest.user_id.in_(user_ids_subq),
            OneOnOneRequest.practice_id.in_(practice_ids_subq),
        )
    )

    # String-cast subqueries for JSONB / text-value comparisons.
    user_ids_str_subq = select(cast(User.id, String)).where(tid_clause)
    practice_ids_str_subq = select(cast(Practice.id, String)).where(
        Practice.master_id.in_(user_ids_subq)
    )

    # -----------------------------------------------------------------------
    # 1. outbox_events (Phase 6 / T1: the notifications successor).
    #    No FK to users -- the notification_request payload carries the
    #    target as data->>'target_value' (string user UUID); sync events
    #    carry data->>'recipient_id', except section_membership_changed,
    #    which names its person data->>'operator_id' (BE-172). Delete rows
    #    referencing band users so reruns do not accumulate unpublished
    #    test events. BE-276: a letter to an ADDRESS (target_type address,
    #    comms v4.4) names no user at all -- its target_value is the
    #    address, so a band address finds it (_band_number), whatever user
    #    the address belonged to by then.
    # -----------------------------------------------------------------------
    address_target = _band_number(OutboxEvent.payload["target_value"].astext)
    await session.execute(
        delete(OutboxEvent).where(
            or_(
                *(address_target.between(lo, hi) for lo, hi in ranges),
                OutboxEvent.payload["target_value"].astext.in_(
                    user_ids_str_subq
                ),
                OutboxEvent.payload["recipient_id"].astext.in_(
                    user_ids_str_subq
                ),
                OutboxEvent.payload["operator_id"].astext.in_(
                    user_ids_str_subq
                ),
                OutboxEvent.payload["action_data"][
                    "practice_id"
                ].astext.in_(practice_ids_str_subq),
            )
        )
    )

    # -----------------------------------------------------------------------
    # 3. checkins   FK -> users.id (CASCADE), practices.id (SET NULL)
    # 4. feedbacks  FK -> users.id (CASCADE), practices.id (SET NULL)
    # 4a. reflections  FK -> users.id, practices.id, bookings.id (CASCADE)
    # 4b. diary_events  FK -> users.id (CASCADE). Append-only feed journal
    #     (Diary redesign). No table references it yet (relations socket is
    #     future), so it can be deleted here with the other diary tables.
    # ADD NEW TABLES HERE (diary-like domain tables before audit_logs)
    # -----------------------------------------------------------------------
    await session.execute(
        delete(Checkin).where(Checkin.user_id.in_(user_ids_subq))
    )
    await session.execute(
        delete(Feedback).where(Feedback.user_id.in_(user_ids_subq))
    )
    await session.execute(
        delete(Reflection).where(Reflection.user_id.in_(user_ids_subq))
    )
    await session.execute(
        delete(DiaryEvent).where(DiaryEvent.user_id.in_(user_ids_subq))
    )

    # -----------------------------------------------------------------------
    # 4c. master_invites  FK -> users.id (SET NULL, all three). BE-298: the
    #     users outlive this helper by default, so an invite issued by a band
    #     admin or opened by a band person would stay for the next list.
    # -----------------------------------------------------------------------
    await session.execute(
        delete(MasterInvite).where(
            or_(
                MasterInvite.issued_by_user_id.in_(user_ids_subq),
                MasterInvite.used_by_user_id.in_(user_ids_subq),
            )
        )
    )

    # -----------------------------------------------------------------------
    # 5. audit_logs  FK -> users.id (actor_id)
    # -----------------------------------------------------------------------
    await session.execute(
        delete(AuditLog).where(AuditLog.actor_id.in_(user_ids_subq))
    )

    # -----------------------------------------------------------------------
    # 6. company_ledger
    #    No user FK. reference_id points to purchases, practices,
    #    withdrawals or top-up invoices (BE-311) in this range.
    # ADD NEW TABLES HERE (before company_ledger if they reference it)
    # -----------------------------------------------------------------------
    await session.execute(
        delete(CompanyLedger).where(
            or_(
                CompanyLedger.reference_id.in_(purchase_ids_subq),
                CompanyLedger.reference_id.in_(practice_ids_subq),
                CompanyLedger.reference_id.in_(withdrawal_ids_subq),
                CompanyLedger.reference_id.in_(topup_ids_subq),
                CompanyLedger.reference_id.in_(package_ids_subq),
                CompanyLedger.reference_id.in_(one_on_one_request_ids_subq),
            )
        )
    )

    # -----------------------------------------------------------------------
    # 7. master_ledger  FK -> users.id (RESTRICT), practices.id (SET NULL)
    # 8. user_ledger    FK -> users.id (RESTRICT)
    # -----------------------------------------------------------------------
    await session.execute(
        delete(MasterLedger).where(MasterLedger.user_id.in_(user_ids_subq))
    )
    await session.execute(
        delete(UserLedger).where(UserLedger.user_id.in_(user_ids_subq))
    )

    # -----------------------------------------------------------------------
    # 8a. topup_invoices  FK -> users.id (RESTRICT). BE-311; after
    #     company_ledger, whose rows name an invoice by reference_id.
    # -----------------------------------------------------------------------
    await session.execute(
        delete(TopupInvoice).where(TopupInvoice.user_id.in_(user_ids_subq))
    )

    # -----------------------------------------------------------------------
    # 10. purchases
    #     FK -> users.id (RESTRICT), bookings.id (RESTRICT),
    #           practices.id (RESTRICT), promos.id (SET NULL).
    #     Must precede bookings (RESTRICT on booking_id).
    # -----------------------------------------------------------------------
    await session.execute(
        delete(Purchase).where(Purchase.user_id.in_(user_ids_subq))
    )

    # -----------------------------------------------------------------------
    # 10a. session_packages  FK -> users.id (RESTRICT, user_id and
    #      master_id), practices.id (SET NULL). BE-307; after purchases,
    #      which name a package (RESTRICT), and after company_ledger.
    # -----------------------------------------------------------------------
    await session.execute(
        delete(SessionPackage).where(SessionPackage.id.in_(package_ids_subq))
    )

    # -----------------------------------------------------------------------
    # 11. waitlist    FK -> users.id (CASCADE), practices.id (CASCADE)
    # 12. bookings    FK -> users.id (CASCADE), practices.id (CASCADE)
    # 13. withdrawals FK -> users.id (CASCADE)
    # 14. reports     FK -> users.id (CASCADE, reporter_id)
    # 14a. mini_app_signature_seen  FK -> users.id (CASCADE). BE-201: users
    #      outlive this helper by default (role reset), so their marks
    #      would otherwise reach the next test of the same band.
    # ADD NEW TABLES HERE (domain tables that FK -> users / practices)
    # -----------------------------------------------------------------------
    # 10b. one_on_one_request FK -> users.id, practices.id,
    #      one_on_one_link.id (all RESTRICT); one_on_one_link FK ->
    #      practices.id, users.id (spent_by, both CASCADE). BE-368; the
    #      requests first (RESTRICT on the link), after company_ledger
    #      (whose rows name a request).
    await session.execute(
        delete(OneOnOneRequest).where(
            OneOnOneRequest.id.in_(one_on_one_request_ids_subq)
        )
    )
    await session.execute(
        delete(OneOnOneLink).where(
            or_(
                OneOnOneLink.practice_id.in_(practice_ids_subq),
                OneOnOneLink.spent_by_user_id.in_(user_ids_subq),
            )
        )
    )
    await session.execute(
        delete(Waitlist).where(Waitlist.user_id.in_(user_ids_subq))
    )
    await session.execute(
        delete(Booking).where(Booking.user_id.in_(user_ids_subq))
    )
    await session.execute(
        delete(Withdrawal).where(Withdrawal.user_id.in_(user_ids_subq))
    )
    await session.execute(
        delete(Report).where(Report.reporter_id.in_(user_ids_subq))
    )
    await session.execute(
        delete(MiniAppSignatureSeen).where(
            MiniAppSignatureSeen.user_id.in_(user_ids_subq)
        )
    )

    # -----------------------------------------------------------------------
    # 15. promos  FK -> users.id (CASCADE, master_id), practices.id (SET NULL)
    # -----------------------------------------------------------------------
    await session.execute(
        delete(Promo).where(Promo.master_id.in_(user_ids_subq))
    )

    # -----------------------------------------------------------------------
    # Master GROUPS (P1-P5, PROMPT №590-594): practice_audience_group and
    # group_invite both FK -> master_group.id (CASCADE); practice_audience_
    # group ALSO FK -> practices.id (CASCADE) -- must precede BOTH master_
    # group (below) and practices (below). master_group_membership FK ->
    # master_group.id + users.id (both CASCADE) -- precedes master_group too.
    # Deleted here, ABOVE practices/master_group, for that reason.
    # -----------------------------------------------------------------------
    await session.execute(
        delete(PracticeAudienceGroup).where(
            or_(
                PracticeAudienceGroup.practice_id.in_(practice_ids_subq),
                PracticeAudienceGroup.group_id.in_(group_ids_subq),
            )
        )
    )
    await session.execute(
        delete(GroupInvite).where(GroupInvite.group_id.in_(group_ids_subq))
    )
    await session.execute(
        delete(MasterGroupMembership).where(
            or_(
                MasterGroupMembership.group_id.in_(group_ids_subq),
                MasterGroupMembership.student_user_id.in_(user_ids_subq),
            )
        )
    )

    # -----------------------------------------------------------------------
    # 16. practices       FK -> users.id (master_id)
    # 17. master_profiles FK -> users.id
    # ADD NEW TABLES HERE (before master_profiles / practices)
    # -----------------------------------------------------------------------
    await session.execute(
        delete(Practice).where(Practice.master_id.in_(user_ids_subq))
    )
    await session.execute(
        delete(MasterProfile).where(MasterProfile.user_id.in_(user_ids_subq))
    )
    # BE-137: of the person, not of the profile (FK -> users.id, CASCADE) --
    # a file that keeps its users keeps no document of theirs.
    await session.execute(
        delete(MasterDocument).where(MasterDocument.user_id.in_(user_ids_subq))
    )
    # legal_consents  FK -> users.id (RESTRICT). BE-225.
    await session.execute(
        delete(LegalConsent).where(LegalConsent.user_id.in_(user_ids_subq))
    )

    # -----------------------------------------------------------------------
    # master_group / master_student (P1, PROMPT №590): both FK -> users.id
    # only (CASCADE), no ordering dependency between them -- both must still
    # precede nothing further downstream. master_group.id is what group_
    # ids_subq (above) resolves, so this delete must come AFTER the three
    # child-table deletes above, not before.
    # -----------------------------------------------------------------------
    await session.execute(
        delete(MasterGroup).where(MasterGroup.master_id.in_(user_ids_subq))
    )
    await session.execute(
        delete(MasterStudent).where(
            or_(
                MasterStudent.master_id.in_(user_ids_subq),
                MasterStudent.student_user_id.in_(user_ids_subq),
            )
        )
    )
    # BE-370: the master's link into his students and the joins by it --
    # FK -> users.id only (CASCADE), no ordering dependency.
    await session.execute(
        delete(MasterStudentInvite).where(
            MasterStudentInvite.master_id.in_(user_ids_subq)
        )
    )
    await session.execute(
        delete(MasterStudentJoin).where(
            or_(
                MasterStudentJoin.master_id.in_(user_ids_subq),
                MasterStudentJoin.student_user_id.in_(user_ids_subq),
            )
        )
    )

    # -----------------------------------------------------------------------
    # 18. Reset role + balance (when keeping users).
    # 19. users — only when delete_users=True.
    # -----------------------------------------------------------------------
    if not delete_users:
        await session.execute(
            update(User)
            .where(tid_clause)
            .values(role=UserRole.USER.value, balance_cents=0)
        )
        # BE-266: accounts without telegram_id are deleted even here, and
        # the kept ones lose their address (_settle_band_users).
        await _settle_band_users(session, ranges)
    else:
        await session.execute(
            delete(User).where(tid_clause)
        )


# ===========================================================================
# T-19 CONVENTION -- reading the database AFTER an HTTP request
# ===========================================================================


async def fresh_get(model, pk):
    """Read one row by primary key through a NEW session. USE THIS (or
    fresh_execute below) FOR EVERY DB READ THAT FOLLOWS AN HTTP CALL.

    Why the fixture session is the wrong tool after HTTP -- two distinct
    failure modes, one of them silent:

    1. FLAKE. The fixture session detaches its connection on commit; the
       first read after the request checks a connection back out of the
       pool, and the pre-ping that guards that checkout runs outside a
       greenlet. If the pool's connection died meanwhile (CI restarts,
       recycling), the read explodes with MissingGreenlet -- at a line
       that has nothing to do with the failure.

    2. LIE. `db_session.get(Model, pk)` after HTTP can skip the database
       entirely: with expire_on_commit=False the identity map serves the
       object AS IT WAS BEFORE THE REQUEST. The assert then verifies the
       past and stays green no matter what the endpoint actually wrote.

    A fresh session has neither problem: no pooled state to trip over, no
    identity map to answer from. It sees exactly what the request
    committed -- which is the only thing a post-request assert should be
    looking at. Objects come back detached; read loaded columns, do not
    lazy-load relationships through them.

    First applied in test_review_suggestions_hr4.py (_reread) and
    test_purchase.py; promoted here by the T-19 sweep.
    """
    factory = get_session_factory()
    async with factory() as s:
        return await s.get(model, pk)


async def fresh_execute(stmt, params=None):
    """Execute a SELECT through a NEW session -- see fresh_get for why.

    The returned Result is fully buffered, so .scalar_one() / .scalars()
    / .all() work after the session is gone. `params` exists for the
    text() form (`fresh_execute(text(...), {...})`); ORM selects don't
    need it.

    SELECTs ONLY. A write through here would silently roll back: the
    session closes without a commit -- by design, a reader has nothing to
    commit. (The T-19 sweep hit exactly this: two audit positions turned
    out to be backdating UPDATEs, and routing them through a fresh
    session undid the test's own setup.)
    """
    factory = get_session_factory()
    async with factory() as s:
        return await s.execute(stmt, params)


# ===========================================================================
# BE-360 -- the instance's settings in tests
# ===========================================================================

# The type of conftest's `instance_values` fixture: `await
# instance_values(name=value, ...)` puts values for one test.
InstanceValues = Callable[..., Awaitable[None]]


async def instance_value(name: str) -> Any:
    """One value of the instance's settings as the store holds it now --
    read in a session of its own, so it is what the next request reads."""
    async with get_session_factory()() as session:
        return getattr(await read_instance_settings(session), name)
