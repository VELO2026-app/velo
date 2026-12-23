# =============================================================================
# VELO Backend -- Master Service (updated RACE-06)
# =============================================================================
#
# Business logic for master applications.
#
# APPLY FLOW:
#   1. Check user.role == USER (masters can't reapply)
#      (first of all the person's users row is taken: RACE CONDITION GUARD)
#   2. Check if MasterProfile exists:
#      a) No profile -> create with status "pending"
#      b) Profile with any other status but "pending"/"verified" --
#         "rejected", "cancelled_by_user" (withdrawn), "suspended"
#         (revoked) -> update data, reset to "pending" (a REAPPLICATION)
#      c) Profile with status "pending" -> ConflictError (already pending)
#      d) Profile with status "verified" -> should not happen (role=master)
#   3. Notify (BE-104): master.application_received to group:admins and
#      master.application_submitted to the applicant, same transaction
#   4. Send the uploaded education documents with it: every draft becomes
#      "on review" (BE-137, masters/documents_service.py)
#   5. Return updated/created MasterProfile
#
# RACE CONDITION GUARD:
#   apply_for_master takes the person's users row FIRST (lock_user_row, LOCK
#   ORDER of users/service.py), on each of its paths. Two applications of one
#   person go one after another: the second finds the profile of the first.
#   So do an application and an upload or a deletion of a draft (BE-137):
#   what the application counts is what it sends.
#
#   RACE-06: Reapplication path (status=rejected -> pending) now uses
#   SELECT ... FOR UPDATE. Without this, two concurrent reapplications
#   both see status=rejected and both call set_jsonb -- last write wins,
#   potentially losing rejection history from the first write.
#
# JSONB SAFETY:
#   All mutations to MasterProfile.data use set_jsonb() (from JSONBMixin).
#   NEVER assign profile.data = ... directly.
#
# PUBLIC PROFILE (Calendar iteration, S-4):
#   get_public_master_profile() builds the user-facing MasterPublicResponse
#   for GET /masters/{user_id}. Only verified masters are exposed (404
#   otherwise -- we do not reveal pending/rejected applications). The two
#   counters are LIVE ORM aggregates (ORM-only, no raw SQL), NOT read from
#   the stale data.stats JSONB cache.
#
# THE MASTER'S FIELDS OF BE-314 / BE-393 / BE-391:
#   - topics (data.profile.topic_ids) -- ids of the instance's list, through
#     topics/service.py resolve_topic_ids in every writer; required where
#     master_topics_enabled is on;
#   - gender (data.profile.gender) -- female / male; required in the
#     application where master_gender_enabled is on, and shown to others
#     only then (ruling 78);
#   - «О себе» (data.profile.bio) -- one rule of the schema (BioText).
#   And, where education_document_required is on (BE-338), at least one
#   education document of the person -- a draft or one sent before.
#   The application checks them ONCE, in apply_for_master before its three
#   paths part (first application, self-provision, reapplication), so none
#   of them passes by.
#
# THE MASTER'S OWN WRITERS (BE-403): languages, payout details (set and
#   clear), the method change-request, topics, gender, «О себе» -- each
#   takes its profile row FOR UPDATE, as the admin's writers do, and writes
#   the copy of `data` read under that lock (_lock_own_profile). A copy read
#   before the lock wrote an admin's edit over -- a revocation included:
#   the suspended master came back verified. Under the lock the status is
#   checked again (refuse_unverified_profile): get_current_master read it in
#   its own session, before this one, and a master revoked in between
#   writes nothing. The master takes no users row: the order users ->
#   master_profiles (users/service.py) is the admin's, and one row taken
#   alone cannot close a cycle.
# =============================================================================

import copy
import hashlib
from datetime import UTC, datetime
from uuid import UUID, uuid4

import structlog
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import record_audit
from app.core.events import GROUP_MASTERS, sync_membership_delta  # Phase 6 / T0
from app.core.exceptions import (
    ConflictError,
    ForbiddenError,
    NotFoundError,
    VeloError,
)
from app.core.instance_settings import read_instance_settings
from app.modules.diary.models import Feedback
from app.modules.masters.bio_translation import shown_translation
from app.modules.masters.documents_schemas import public_document
from app.modules.masters.documents_service import (
    count_documents,
    list_public_documents,
    submit_document,
    submit_drafts,
)
from app.modules.masters.invite_models import MasterInvite
from app.modules.masters.models import MasterProfile
from app.modules.masters.schemas import MasterApplyRequest, MasterPublicResponse
from app.modules.practices.models import Practice, PracticeStatus, PracticeType
from app.modules.topics.service import resolve_topic_ids, shown_topic_refs
from app.modules.users.models import User, UserRole
from app.modules.users.service import lock_user_row

logger = structlog.get_logger()

# Master account status that is publicly visible via GET /masters/{id}.
# Only verified masters are exposed; pending/rejected resolve to 404 so we
# do not reveal the existence of an unverified application.
_PUBLIC_MASTER_STATUS = "verified"

# Practice statuses excluded from the public practices_count aggregate.
# draft and deleted are not "real" practices for a public profile.
_NON_COUNTABLE_PRACTICE_STATUSES = (
    PracticeStatus.DRAFT.value,
    PracticeStatus.DELETED.value,
)


def _build_data(body: MasterApplyRequest, topic_ids: list[str]) -> dict:
    """Build JSONB data from application request.

    topic_ids: the application's topics as resolve_topic_ids made them
    (apply_for_master)."""
    return {
        "account": {
            "status": "pending",
            "applied_at": datetime.now(UTC).isoformat(),
            "verification": None,
            "rejections": [],
        },
        "profile": {
            "display_name": body.profile.display_name,
            "email": body.profile.email,
            "phone": body.profile.phone,
            "bio": body.experience.bio,
            "methods": body.experience.methods,
            "languages": body.experience.languages,
            "topic_ids": topic_ids,
            "gender": body.profile.gender,
            "experience_years": body.experience.experience_years,
        },
        "availability": {
            "is_accepting": False,
            "note": None,
        },
        "settings": {
            "auto_confirm_bookings": True,
            "max_participants_default": 20,
        },
        "stats": {
            "total_practices": 0,
            "total_participants": 0,
            "avg_rating": None,
        },
    }


def _build_verified_data(body: MasterApplyRequest, topic_ids: list[str]) -> dict:
    """Build VERIFIED JSONB data for master self-provision (PROMPT №307).

    A role=master account with NO profile (in practice an admin who switched
    into master mode) fills the same apply form and is verified IMMEDIATELY
    -- no approval loop (operator ruling). Mirrors
    _build_data but flips account.status to 'verified', stamps a self-provision
    verification block, and opens availability so the master zone is usable at
    once. Same profile fields (methods / experience / bio) as the pending path.
    """
    now_iso = datetime.now(UTC).isoformat()
    data = _build_data(body, topic_ids)
    data["account"]["status"] = "verified"
    data["account"]["verification"] = {
        "verified_at": now_iso,
        "verified_by": "self_provision",
        "notes": None,
    }
    data["availability"]["is_accepting"] = True
    return data


def _build_reapply_data(
    existing_data: dict, body: MasterApplyRequest, topic_ids: list[str],
) -> dict:
    """Rebuild JSONB data for reapplication, preserving rejection history."""
    new_data = _build_data(body, topic_ids)

    # Carry over rejection history from previous application.
    old_rejections = existing_data.get("account", {}).get("rejections", [])
    old_status = existing_data.get("account", {}).get("status")

    # Archive the previous rejection into history.
    if old_status == "rejected":
        rejection_record = {
            "rejected_at": existing_data.get("account", {}).get(
                "rejected_at"
            ),
            "reason": existing_data.get("account", {}).get(
                "rejection_reason"
            ),
        }
        old_rejections = [*old_rejections, rejection_record]

    new_data["account"]["rejections"] = old_rejections

    return new_data


async def _application_fields(
    user_id: UUID, body: MasterApplyRequest, session: AsyncSession,
) -> list[str]:
    """The application's topics as stored; refuses a missing gender where
    master_gender_enabled is on, and no education document where
    education_document_required is (BE-338) -- counted under the person's
    users row. Nothing held to carry: an application writes the profile
    anew."""
    instance = await read_instance_settings(session)
    if (
        instance.education_document_required
        and await count_documents(session, user_id) == 0
    ):
        raise VeloError(
            "An education document is required",
            code="education_document_required",
            status_code=422,
        )
    if instance.master_gender_enabled and body.profile.gender is None:
        raise VeloError(
            "Gender is required",
            code="gender_required",
            status_code=422,
        )
    return await resolve_topic_ids(
        session,
        sent=body.experience.topic_ids,
        held=[],
        required=instance.master_topics_enabled,
    )


async def apply_for_master(
    user: User,
    body: MasterApplyRequest,
    session: AsyncSession,
) -> MasterProfile:
    """Submit or resubmit a master application.

    Creates a new MasterProfile or updates an existing rejected one.
    """
    # The person's users row before anything is read: LOCK ORDER users ->
    # master_profiles (users/service.py). The self-provision writes it (the
    # comms roles, BE-324); every path counts and sends the person's
    # education documents under it (BE-137, module header).
    await lock_user_row(session, user.id)
    # BE-314 / BE-393 / BE-338: the instance's rules for topics, gender and
    # the education document, checked here, before the three paths part
    # (module header).
    topic_ids = await _application_fields(user.id, body, session)

    # Self-provision (PROMPT №307): a role=master account WITHOUT a profile --
    # an admin who switched into master mode -- fills this same form and gets
    # a VERIFIED profile immediately (no approval loop).
    # A role=master WITH a profile is already a master -> 409. Real masters
    # (invite -> apply -> approve -> switch) always have a profile, so they never
    # reach the verified-create branch.
    if user.role == UserRole.MASTER:
        stmt = (
            select(MasterProfile)
            .where(MasterProfile.user_id == user.id)
            .with_for_update()
        )
        existing = (await session.execute(stmt)).scalar_one_or_none()
        if existing is not None:
            raise ConflictError(
                message="Already a master", code="already_master"
            )
        profile = MasterProfile(
            user_id=user.id,
            data=_build_verified_data(body, topic_ids),
        )
        session.add(profile)
        await session.flush()
        await submit_drafts(session, user.id)
        # Phase 6 / T0: self-provision creates a VERIFIED profile out
        # of nothing -- a master-capability gain (had none: the guard
        # above 409s when a profile exists). Same transaction (ID-2).
        await sync_membership_delta(
            session, user, group_key=GROUP_MASTERS, had=False, has=True
        )
        # BE-59: a verified profile out of nothing is a verification, so
        # every school that offered this person a master role asks them
        # now. Imported here, not at the top: schools/service.py
        # imports this module at load, and a top-level import back would
        # be a cycle.
        from app.modules.schools.service import (
            announce_pending_master_offers,
        )

        await announce_pending_master_offers(user.id, session)
        # BE-104, owner ruling: NO master.verified here. Nobody else decided
        # anything -- the person filled the form and sees the verified
        # profile in the response to their own request.
        logger.info("master_self_provisioned", user_id=str(user.id))
        return profile

    # Only regular users can apply (the normal application path).
    if user.role != UserRole.USER:
        raise ForbiddenError("Only users with role 'user' can apply")

    # RACE-06: FOR UPDATE prevents two concurrent reapplications from
    # both seeing status=rejected and overwriting each other's set_jsonb.
    # The second request will block until the first commits, then see
    # status=pending -> ConflictError.
    stmt = (
        select(MasterProfile)
        .where(MasterProfile.user_id == user.id)
        .with_for_update()
    )
    result = await session.execute(stmt)
    existing = result.scalar_one_or_none()

    if existing is not None:
        status = existing.data.get("account", {}).get("status")

        if status == "pending":
            raise ConflictError("Application already pending")

        if status == "verified":
            # Should not happen (user.role would be MASTER), but guard anyway.
            raise ConflictError("Already verified as master")

        # Any other status -- "rejected", "cancelled_by_user" (withdrawn),
        # "suspended" (revoked, role back to user) -- is a reapplication.
        # Uses set_jsonb() to ensure SQLAlchemy detects the JSONB change.
        existing.set_jsonb(
            "data", _build_reapply_data(existing.data, body, topic_ids),
        )
        await submit_drafts(session, user.id)
        applied_at = existing.data["account"]["applied_at"]
        await _emit_application_received(session, user, applied_at=applied_at)
        await _emit_application_submitted(
            session, user.id, applied_at=applied_at,
        )
        logger.info(
            "master_reapplication_submitted",
            user_id=str(user.id),
        )
        return existing

    # No existing profile -- create new one. Nobody else is creating it: the
    # users row is held (RACE CONDITION GUARD, module header).
    profile = MasterProfile(
        user_id=user.id,
        data=_build_data(body, topic_ids),
    )
    session.add(profile)
    await session.flush()
    await submit_drafts(session, user.id)

    applied_at = profile.data["account"]["applied_at"]
    await _emit_application_received(session, user, applied_at=applied_at)
    await _emit_application_submitted(session, user.id, applied_at=applied_at)

    logger.info(
        "master_application_submitted",
        user_id=str(user.id),
    )

    return profile


async def _emit_application_received(
    session: AsyncSession, user: User, *, applied_at: str,
) -> None:
    """Comms (T1, dictionary §2): master.application_received to
    group:admins -- a COMMUNICATION audience, so it goes as ONE emit
    and comms expands it over its synced contact book (C-boundary
    ID-4; the admins group is maintained by the T0 sync). Category-
    less (decision A): admins always hear about new applications.

    `applied_at` identifies the APPLICATION (account.applied_at, stamped
    fresh by _build_data): one profile row carries every reapplication
    after a rejection, so the user id alone would name only the first.
    """
    from app.core.events.notify import (
        TARGET_GROUP_ADMINS,
        emit_notification,
    )
    applicant = " ".join(
        part for part in (user.first_name, user.last_name) if part
    ) or "Пользователь"
    target_type, target_value = TARGET_GROUP_ADMINS
    await emit_notification(
        session,
        idempotency_key=f"master-application:{user.id}:{applied_at}",
        type="master.application_received",
        target_type=target_type,
        target_value=target_value,
        action_data={
            "action": "open_admin_masters",
            "params": {"user_id": str(user.id)},
            "applicant_name": applicant,
        },
    )


# ---------------------------------------------------------------------------
# BE-104: status notifications to the APPLICANT
# ---------------------------------------------------------------------------
#
# Three types, one per transition of the applicant's own status, emitted in
# the transaction of the transition (outbox, ID-2):
#   master.application_submitted -- apply_for_master, first application and
#       every reapplication (not the self-provision branch);
#   master.verified -- verify_master (pending -> verified) and make_master
#       ONLY when the person was not a master before (not had_master): the
#       notification is on the TRANSITION "not a master -> master", the same
#       condition announce_pending_master_offers runs on;
#   master.rejected -- reject_master (pending -> rejected), with the reason;
#   master.suspended -- revoke_master (verified -> suspended), at ANY role:
#       a role='master' holder, an approved applicant who never switched
#       and an admin with a verified profile each lose the capability.
# scripts/set_role.py sends none of them (operator tool, owner ruling); since
# BE-384 it moves no master status at all.
#
# NO CATEGORY in comms-profile/types.yaml, like every master.* status type
# (decision A): the person cannot mute news about their own status.
#
# IDEMPOTENCY KEYS live in their own namespace, master-status-<kind>:, and
# name a TRANSITION, not a person (comms keeps one job per key forever and
# silently drops a repeat):
#   submitted -- account.applied_at, stamped fresh by _build_data on every
#       application (the same reason _emit_application_received uses it);
#   rejected  -- account.rejected_at, stamped fresh by every reject_master;
#   suspended -- a uuid4 minted per call: revoke_master stamps no time of its
#       own, and the key must name the transition (a re-granted master
#       revoked again is a second one). Same reasoning as verified below;
#   verified  -- a uuid4 minted per call, NOT verification.verified_at.
#       The key has to name the TRANSITION, and a uuid4 per call does that by
#       construction; a data stamp names it only for as long as every path
#       into "verified" keeps writing a fresh one, and a key must not rest on
#       what each future writer remembers to stamp. The same remedy as
#       announce_pending_master_offers (schools/service.py). A uuid4
#       does not send twice: a rolled-back request takes its outbox row with
#       it, and a request repeated after a commit meets its own guard (409)
#       before it gets here.
#
# ACTIONS (the front maps them; an unmapped action is "mark as read"):
# open_master_application -- the applicant's application screen;
# open_master_zone -- the master zone, or the offer to switch into it for a
# role='user' account that holds the capability; open_support -- the support
# chat (master.suspended: there is nothing to reapply for, the decision was
# an admin's). No params: the target is the reader's own account.

MASTER_APPLICATION_SUBMITTED_TYPE = "master.application_submitted"
MASTER_VERIFIED_TYPE = "master.verified"
MASTER_REJECTED_TYPE = "master.rejected"
MASTER_SUSPENDED_TYPE = "master.suspended"

ACTION_OPEN_MASTER_APPLICATION = "open_master_application"
ACTION_OPEN_MASTER_ZONE = "open_master_zone"
ACTION_OPEN_SUPPORT = "open_support"


async def _emit_master_status(
    session: AsyncSession,
    user_id: UUID,
    *,
    kind: str,
    discriminator: str,
    type_: str,
    action: str,
    variables: dict[str, str] | None = None,
) -> None:
    """One user-targeted master-status notification (BE-104, header above)."""
    from app.core.events.notify import emit_notification

    await emit_notification(
        session,
        idempotency_key=f"master-status-{kind}:{user_id}:{discriminator}",
        type=type_,
        target_type="user",
        target_value=str(user_id),
        action_data={"action": action, "params": {}, **(variables or {})},
    )


async def _emit_application_submitted(
    session: AsyncSession, user_id: UUID, *, applied_at: str,
) -> None:
    """master.application_submitted to the applicant (BE-104)."""
    await _emit_master_status(
        session,
        user_id,
        kind="submitted",
        discriminator=applied_at,
        type_=MASTER_APPLICATION_SUBMITTED_TYPE,
        action=ACTION_OPEN_MASTER_APPLICATION,
    )


async def emit_master_verified(session: AsyncSession, user_id: UUID) -> None:
    """master.verified to the person who just became a master (BE-104).

    ONE helper for verify_master and make_master, so the text cannot drift
    between the two: it says nothing about an application, because
    make_master grants without one. Call it only on the transition -- the
    callers' guards are what keep it to one per transition (header above).
    """
    await _emit_master_status(
        session,
        user_id,
        kind="verified",
        discriminator=str(uuid4()),
        type_=MASTER_VERIFIED_TYPE,
        action=ACTION_OPEN_MASTER_ZONE,
    )


async def emit_master_rejected(
    session: AsyncSession, user_id: UUID, *, rejected_at: str, reason: str,
) -> None:
    """master.rejected to the applicant, with the admin's reason (BE-104).

    The reason is the one the applicant already sees on their application
    screen (RejectMasterRequest: "shown to applicant"); it travels in
    action_data because the telegram sheets read {reason}, and a variable
    the letter does not carry renders as the literal "{reason}".
    """
    await _emit_master_status(
        session,
        user_id,
        kind="rejected",
        discriminator=rejected_at,
        type_=MASTER_REJECTED_TYPE,
        action=ACTION_OPEN_MASTER_APPLICATION,
        variables={"reason": reason},
    )


async def emit_master_suspended(session: AsyncSession, user_id: UUID) -> None:
    """master.suspended to the person whose master status was revoked.

    revoke_master's guard admits only verified, so a repeated revoke 409s
    before reaching this. No reason exists to carry: revoke takes none.
    "Ваши данные сохранены" is the body of revoke_master: every row is kept.
    """
    await _emit_master_status(
        session,
        user_id,
        kind="suspended",
        discriminator=str(uuid4()),
        type_=MASTER_SUSPENDED_TYPE,
        action=ACTION_OPEN_SUPPORT,
    )


# ---------------------------------------------------------------------------
# F4: candidate withdraws their own PENDING application
# ---------------------------------------------------------------------------
#
# PRODUCT DECISION (operator, 2026-07-15): "человек отозвал заявку, а не
# аккаунт" -- status flip ONLY. The User row, role, and history are
# untouched; the applicant is still an ordinary user and can re-apply at any
# time (apply_for_master's reapply branch handles any non-pending/verified
# status generically, so no special-casing is needed for it to work again).
# Only a "pending" application can be withdrawn -- once verified/rejected the
# admin has already acted, and there is nothing left to withdraw.


async def withdraw_master_application(
    user: User,
    session: AsyncSession,
) -> MasterProfile:
    """Withdraw the caller's own pending master application.

    Flips MasterProfile.data.account.status to "cancelled_by_user" -- the
    same JSONB-status-write shape as reject/verify, just from the applicant
    side. FOR UPDATE mirrors the reapply race guard (RACE-06): two concurrent
    withdraw/apply requests must not interleave.

    Raises:
        NotFoundError: no application exists for this user.
        ConflictError: the application is not "pending" (already verified,
            rejected, or already withdrawn -- nothing to withdraw).
    """
    stmt = (
        select(MasterProfile)
        .where(MasterProfile.user_id == user.id)
        .with_for_update()
    )
    result = await session.execute(stmt)
    profile = result.scalar_one_or_none()

    if profile is None:
        raise NotFoundError("No master application found")

    account_status = profile.data.get("account", {}).get("status")
    if account_status != "pending":
        raise ConflictError("Only a pending application can be withdrawn")

    new_data = copy.deepcopy(profile.data)
    new_data.setdefault("account", {})
    new_data["account"]["status"] = "cancelled_by_user"
    profile.set_jsonb("data", new_data)

    logger.info(
        "master_application_withdrawn",
        user_id=str(user.id),
    )

    return profile


async def get_master_profile(
    user_id: UUID,
    session: AsyncSession,
) -> MasterProfile | None:
    """Fetch MasterProfile by user_id. Returns None if not found."""
    stmt = select(MasterProfile).where(MasterProfile.user_id == user_id)
    result = await session.execute(stmt)
    return result.scalar_one_or_none()


async def get_master_display_name(
    master_id: UUID,
    session: AsyncSession,
) -> str:
    """Get master's display name for notification templates.

    NEW-01: Extracted from reminders.py to shared location.
    Used by reminders, waitlist notifications, and any future
    module that needs a human-readable master name.

    Lookup order:
      1. MasterProfile.data.profile.display_name
      2. User.first_name
      3. Fallback: "Master"
    """
    return await find_master_display_name(master_id, session) or "Master"


async def find_master_display_name(
    master_id: UUID,
    session: AsyncSession,
) -> str | None:
    """The first two steps of get_master_display_name; None for a master who
    gave no name -- where a word in its place would be wrong (BE-405: the
    public page says "master" on no instance)."""
    profile = await session.get(MasterProfile, master_id)
    if profile:
        display_name = (
            profile.data.get("profile", {}).get("display_name")
        )
        if display_name:
            return display_name

    user = await session.get(User, master_id)
    return user.first_name or None if user else None


async def get_master_full_name(
    master_id: UUID,
    session: AsyncSession,
) -> str:
    """Get master's "First Last" name from Telegram profile data (W7 fix).

    Mirrors practices/service.master_full_name's convention exactly
    (Telegram first_name + last_name, ignoring MasterProfile.display_name),
    so the same practice shows the same master name in the diary feed as
    it does on practice cards. Previously the diary feed used
    get_master_display_name (which prefers MasterProfile.display_name) --
    the two disagreed whenever a master had set a custom display name.
    """
    user = await session.get(User, master_id)
    if user is None:
        return "Мастер"

    parts = [p for p in (user.first_name, user.last_name) if p]
    return " ".join(parts) if parts else "Мастер"


async def is_master_verified(
    master_id: UUID,
    session: AsyncSession,
) -> bool:
    """Whether a master's account status is "verified".

    Used by the diary projections to snapshot the verified badge as-of the
    event (the feed is an append-only historical record). Reads the same
    data.account.status as get_public_master_profile. Returns False when no
    profile exists. Cheap in the projection path: the caller
    (_practice_snapshot) primes the MasterProfile into the session identity
    map first, so this session.get is a cache hit there.
    """
    profile = await session.get(MasterProfile, master_id)
    if profile is None:
        return False
    status = profile.data.get("account", {}).get("status")
    return status == _PUBLIC_MASTER_STATUS


async def get_master_avatar_url(
    master_id: UUID,
    session: AsyncSession,
) -> str | None:
    """Master avatar URL (User.avatar_url, synced from Telegram photo_url).

    Used by the diary projections to snapshot the avatar as-of the event
    (same pattern/rationale as is_master_verified). Returns None when the
    user has no Telegram photo. Cheap in the projection path: the caller
    (_practice_snapshot) primes the User into the session identity map first,
    so this session.get is a cache hit there.
    """
    user = await session.get(User, master_id)
    return user.avatar_url if user else None


async def get_public_master_profile(
    user_id: UUID,
    session: AsyncSession,
    *,
    viewer_id: UUID,
    viewer_language: str | None,
) -> MasterPublicResponse:
    """Build the user-facing public master profile (S-4).

    BE-394: `bio` is the master's own text; `bio_translated` its stored
    auto-translation into the viewer's language (`viewer_language`, the
    viewer's users.language -- settings.language_of picks the instance's
    language for it), or None (masters/bio_translation.py
    shown_translation).

    Returns a MasterPublicResponse with display fields, avatar, and two
    live ORM aggregate counters. Only verified masters are exposed.

    Visibility (P-08 style -- do not reveal existence):
      - No MasterProfile row for user_id          -> 404
      - MasterProfile status != "verified"        -> 404

    Counters (ORM-only, never the stale data.stats cache):
      practices_count -- Practice rows for this master, excluding
                         draft/deleted statuses.
      reviews_count   -- Feedback rows across all of this master's
                         practices (joined Feedback -> Practice).

    avatar_url is User.avatar_url (synced from Telegram photo_url on login);
    None when the master has no Telegram photo. The MasterProfile is joined
    via its user_id PK to the users row to read first_name fallback + avatar.
    """
    # Load the profile + owning user in one outer-joined row. MasterProfile
    # PK is user_id (see get_master_display_name), so we match on it.
    stmt = (
        select(MasterProfile, User.first_name, User.avatar_url)
        .join(User, MasterProfile.user_id == User.id)
        .where(MasterProfile.user_id == user_id)
    )
    result = await session.execute(stmt)
    row = result.one_or_none()

    if row is None:
        raise NotFoundError("Master not found")

    profile, first_name, avatar_url = row

    account = profile.data.get("account", {})
    if account.get("status") != _PUBLIC_MASTER_STATUS:
        # Pending/rejected: do not reveal the unverified application.
        raise NotFoundError("Master not found")

    prof = profile.data.get("profile", {})

    # The two counters below run sequentially, not via asyncio.gather:
    # a single AsyncSession does not allow concurrent operations
    # (SQLAlchemy raises "another operation is in progress"), and spinning
    # up a second session/connection just to parallelize two cheap indexed
    # COUNTs on a cold path (profile open) is not worth the overhead.

    # -- Live counter: public practices (excludes draft/deleted) --
    # BE-247: a closed school's student counts only what his closed school
    # leaves him (closed_school_clause, the one mechanism of
    # practices/audience_service.py) -- the count must not tell him of
    # practices he can neither see nor book. For everyone else the clause is
    # true and the count is what it always was.
    from app.modules.practices.audience_service import closed_school_clause

    # BE-368: a «Личная» is nobody's to see but its few -- not in the
    # public count of anyone (its review not in reviews_count either).
    practices_count_stmt = select(func.count(Practice.id)).where(
        Practice.master_id == user_id,
        Practice.status.notin_(_NON_COUNTABLE_PRACTICE_STATUSES),
        Practice.practice_type != PracticeType.ONE_ON_ONE.value,
        closed_school_clause(viewer_id),
    )
    practices_count = (
        await session.execute(practices_count_stmt)
    ).scalar_one()

    # -- Live counter: all feedback across this master's practices --
    # Intentionally NOT filtered by Practice.status: this counts every
    # feedback the master ever received (variant A). It is asymmetric with
    # practices_count (which excludes draft/deleted) on purpose -- the two
    # are independent stats on the profile, not a matched pair, so feedback
    # on a since-deleted/cancelled practice still counts as a real review.
    reviews_count_stmt = (
        select(func.count(Feedback.id))
        .join(Practice, Feedback.practice_id == Practice.id)
        .where(
            Practice.master_id == user_id,
            Practice.practice_type != PracticeType.ONE_ON_ONE.value,
        )
    )
    reviews_count = (
        await session.execute(reviews_count_stmt)
    ).scalar_one()

    # display_name falls back to User.first_name when the profile field is
    # empty (mirrors get_master_display_name lookup order).
    display_name = prof.get("display_name") or first_name

    # BE-314: only the shown topics, in the list's order. BE-393 + ruling
    # 78: the gender only where the instance shows it -- the catalog's facet
    # answers by the same setting (practices/listing_service.py).
    instance = await read_instance_settings(session)

    return MasterPublicResponse(
        user_id=profile.user_id,
        status=account.get("status", _PUBLIC_MASTER_STATUS),
        display_name=display_name,
        bio=prof.get("bio"),
        bio_translated=await shown_translation(
            session,
            master_id=profile.user_id,
            bio=prof.get("bio"),
            viewer_language=viewer_language,
        ),
        methods=prof.get("methods", []),
        languages=prof.get("languages", []),
        topics=await shown_topic_refs(session, prof.get("topic_ids", [])),
        gender=prof.get("gender") if instance.master_gender_enabled else None,
        experience_years=prof.get("experience_years"),
        education_documents=[
            public_document(row)
            for row in await list_public_documents(session, user_id, instance)
        ],
        avatar_url=avatar_url,
        practices_count=practices_count,
        reviews_count=reviews_count,
    )


# ---------------------------------------------------------------------------
# E16: master updates their languages (freely editable, no moderation)
# ---------------------------------------------------------------------------


async def update_master_languages(
    user_id: UUID,
    languages: list[str],
    session: AsyncSession,
) -> MasterProfile:
    """Replace the master's language set (E16, Q2=A -- no moderation).

    Writes data.profile.languages wholesale, on the row taken under the
    lock (_lock_own_profile, BE-403). Caller does flush + refresh.
    """
    profile = await _lock_own_profile(session, user_id)
    _write_profile_key(profile, "languages", list(languages))

    logger.info(
        "master_languages_updated",
        user_id=str(user_id),
        count=len(languages),
    )

    return profile


# ---------------------------------------------------------------------------
# BE-314 / BE-393 / BE-391: the master edits his topics, gender and «О себе»
# ---------------------------------------------------------------------------


def refuse_unverified_profile(profile: MasterProfile) -> None:
    """403 master_profile_not_verified unless the profile, read under its
    row lock, is verified -- the answer get_current_master gives for the
    status (BE-403).

    The dependency reads the status in its own session, before the
    writer's: an admin who revokes the master in between (revoke_master
    writes the role and the status in one transaction) leaves a request
    that passed it. The master's own writers (_lock_own_profile) and his
    withdrawal (withdrawals/service.py create_withdrawal) call this on the
    row they hold, so the revoked master writes nothing. The status alone
    decides: the role is the users row, which the master's writers do not
    take, and a suspended status under the lock means the revocation -- and
    its role change -- committed."""
    status = (profile.data or {}).get("account", {}).get("status")
    if status != "verified":
        raise ForbiddenError(
            "Master profile not verified",
            code="master_profile_not_verified",
        )


async def _lock_own_profile(
    session: AsyncSession, user_id: UUID,
) -> MasterProfile:
    """The master's own profile row, FOR UPDATE -- the strength the admin's
    writers take (admin/masters/service.py): the copy of `data` written
    by every writer of the master's own (module header) is the one read
    under the lock, and the status is checked on it
    (refuse_unverified_profile). populate_existing: a locking SELECT does
    not refresh an instance the session already holds -- none does today
    (the dependency reads in its own session, the router reads nothing),
    and the read does not depend on that.

    No profile under the lock -> 404: only a deletion of the user outside
    the app removes the row (ON DELETE CASCADE), the app deletes no user."""
    profile = (
        await session.execute(
            select(MasterProfile)
            .where(MasterProfile.user_id == user_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if profile is None:
        raise NotFoundError("Master profile not found")
    refuse_unverified_profile(profile)
    return profile


def _write_profile_key(profile: MasterProfile, key: str, value: object) -> None:
    new_data = copy.deepcopy(profile.data)
    new_data.setdefault("profile", {})[key] = value
    profile.set_jsonb("data", new_data)


async def update_master_topics(
    user_id: UUID, sent: list[UUID], session: AsyncSession,
) -> MasterProfile:
    """Replace the shown part of the master's topics; the hidden ones he
    holds stay (topics/service.py resolve_topic_ids). Caller flushes."""
    profile = await _lock_own_profile(session, user_id)
    instance = await read_instance_settings(session)
    topic_ids = await resolve_topic_ids(
        session,
        sent=sent,
        held=(profile.data.get("profile") or {}).get("topic_ids", []),
        required=instance.master_topics_enabled,
    )
    _write_profile_key(profile, "topic_ids", topic_ids)
    logger.info(
        "master_topics_updated", user_id=str(user_id), count=len(topic_ids),
    )
    return profile


async def update_master_gender(
    user_id: UUID, gender: str, session: AsyncSession,
) -> MasterProfile:
    """Set the master's gender (no moderation). Caller flushes."""
    profile = await _lock_own_profile(session, user_id)
    _write_profile_key(profile, "gender", gender)
    logger.info("master_gender_updated", user_id=str(user_id))
    return profile


async def update_master_bio(
    user_id: UUID, bio: str | None, session: AsyncSession,
) -> MasterProfile:
    """Set «О себе» of the master's profile (no moderation). The person's
    own users.credentials.bio is another field and stays. Caller flushes."""
    profile = await _lock_own_profile(session, user_id)
    _write_profile_key(profile, "bio", bio)
    logger.info("master_bio_updated", user_id=str(user_id))
    return profile


# ---------------------------------------------------------------------------
# Phase 6.6 / M3: the master's payout details (BE-403: here, under the lock)
# ---------------------------------------------------------------------------


async def set_master_payout(
    user_id: UUID,
    method: str,
    details: dict,
    session: AsyncSession,
) -> dict:
    """Set the master's payout details (data.payout), snapshotted into each
    Withdrawal at its creation. Returns the stored payout. Caller flushes."""
    profile = await _lock_own_profile(session, user_id)
    payout = {"method": method, "details": details}
    new_data = copy.deepcopy(profile.data)
    new_data["payout"] = payout
    profile.set_jsonb("data", new_data)
    logger.info("payout_details_updated", user_id=str(user_id), method=method)
    return payout


async def clear_master_payout(user_id: UUID, session: AsyncSession) -> None:
    """Clear the master's payout details (remove data["payout"]).

    Without payout details the answer is the same -- nothing to clear, no
    payout after -- but the row is still written: the copy of `data`, equal
    to the stored one, goes through set_jsonb, which flags the column.
    Past withdrawals keep their own snapshot. Caller flushes."""
    profile = await _lock_own_profile(session, user_id)
    new_data = copy.deepcopy(profile.data)
    new_data.pop("payout", None)
    profile.set_jsonb("data", new_data)
    logger.info("payout_details_deleted", user_id=str(user_id))


# ---------------------------------------------------------------------------
# M3 (E19-FLAT): master submits a method change-request
# ---------------------------------------------------------------------------


async def submit_method_change_request(
    user_id: UUID,
    proposed_methods: list[str],
    session: AsyncSession,
    *,
    comment: str | None = None,
    document_id: UUID | None = None,
) -> MasterProfile:
    """Record a pending method change-request on the master's profile.

    FLAT branch (M3): stores the proposed flat method list under
    data.profile.method_change_request with status "pending". Does NOT touch
    data.profile.methods -- the live method set only changes when an admin
    approves (admin/masters/service.approve_method_change).

    comment (BE-258): the master's words to the admin, stored with the
    request and gone with it on approval; not in the audit row, which holds
    what was asked for.

    document_id (BE-258): the person's document that goes with it. The
    request holds the id alone: approved, the request is gone and the document
    stays the master's; refused, both stay. An admin may delete the document
    while the request waits -- the request is then without one.

    "Already pending" is decided on the row taken under the lock
    (_lock_own_profile, BE-403): a second press waits for the first and
    finds its request.

    Raises:
        ConflictError (method_change_pending): a request is already pending.
        NotFoundError (document_not_found): no such document of his.
    """
    profile = await _lock_own_profile(session, user_id)
    prof = profile.data.get("profile", {})
    existing = prof.get("method_change_request")
    if isinstance(existing, dict) and existing.get("status") == "pending":
        raise ConflictError(
            "A method change request is already pending",
            code="method_change_pending",
        )

    if document_id is not None:
        await submit_document(session, user_id, document_id)

    # P-03: deepcopy + set_jsonb for safe JSONB mutation.
    new_data = copy.deepcopy(profile.data)
    new_data.setdefault("profile", {})
    new_data["profile"]["method_change_request"] = {
        "status": "pending",
        "proposed_methods": list(proposed_methods),
        "comment": comment,
        "document_id": None if document_id is None else str(document_id),
        "submitted_at": datetime.now(UTC).isoformat(),
        "decided_at": None,
        "decided_by": None,
        "reject_reason": None,
    }
    profile.set_jsonb("data", new_data)

    await record_audit(
        event="master_method_change_requested",
        actor_id=profile.user_id,
        actor_type="master",
        target_type="master_profile",
        target_id=profile.user_id,
        data={
            "proposed_methods": list(proposed_methods),
            **({} if document_id is None else {"document_id": str(document_id)}),
        },
        session=session,
    )

    logger.info(
        "master_method_change_requested",
        user_id=str(profile.user_id),
    )

    return profile


# ---------------------------------------------------------------------------
# Batch-INVITE: claim a generic one-time master invite
# ---------------------------------------------------------------------------


def invite_token_hash(token: str) -> str:
    """What is kept of an invite's token (masters/invite_models.py)."""
    return hashlib.sha256(token.encode()).hexdigest()


async def claim_master_invite(
    token: str, user_id: UUID, session: AsyncSession,
) -> datetime:
    """Open a one-time master invite; returns when it was first opened.

    The first opener takes the link: one conditional UPDATE of its row, so of
    two at once -- or of a claim and an admin's revocation -- the second waits
    and finds the condition false. Becoming a master still goes through the
    regular apply wizard + admin approval loop; nothing is verified here. Any
    signed-in person may open it.

    THE SAME PERSON AGAIN gets the first answer: the answer of his first claim
    may have been lost on the way, and "the link is used" would be the only
    thing he ever read. While the link lives: past expires_at it is dead for
    everybody.

    Raises:
        NotFoundError (invite_invalid): unknown, opened by somebody else,
            revoked or expired -- one answer, the difference is not told.
    """
    now = datetime.now(UTC)
    alive = (
        MasterInvite.token_hash == invite_token_hash(token),
        MasterInvite.revoked_at.is_(None),
        MasterInvite.expires_at > now,
    )
    used_at = await session.scalar(
        update(MasterInvite)
        .where(*alive, MasterInvite.used_at.is_(None))
        .values(used_at=now, used_by_user_id=user_id)
        .returning(MasterInvite.used_at)
    )
    if used_at is not None:
        logger.info("master_invite_claimed", user_id=str(user_id))
        return used_at
    first = await session.scalar(
        select(MasterInvite.used_at).where(
            *alive, MasterInvite.used_by_user_id == user_id,
        )
    )
    if first is None:
        raise NotFoundError(
            "Invite link is invalid or already used",
            code="invite_invalid",
        )
    return first
