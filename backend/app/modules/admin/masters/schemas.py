# =============================================================================
# VELO Backend -- Admin Master Schemas (Phase 2.3, moved Phase 3.1, NO-LITERALS)
# =============================================================================
#
# NO-LITERALS: note/reason field limits sourced from
#   settings.admin_action_note_max_length -- change once, applies everywhere.
# =============================================================================

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, EmailStr, Field, StringConstraints

from app.core.config import settings
from app.core.text import PersonName
from app.modules.masters.documents_schemas import AdminMasterDocumentResponse
from app.modules.masters.schemas import (
    TOPICS_PER_SAVE,
    BioText,
    Gender,
    ShortStr,
)

# Constrained method string, mirroring masters/schemas.ShortStr (defined here
# to avoid a cross-module import). Non-empty, capped at 200 chars.
_MethodStr = Annotated[str, StringConstraints(min_length=1, max_length=200)]


# ---------------------------------------------------------------------------
# Requests
# ---------------------------------------------------------------------------
class VerifyMasterRequest(BaseModel):
    """POST /admin/masters/{user_id}/verify -- request body.

    promote (PROMPT №503 commit 3, mirrors ApproveMethodChangeRequest.promote
    below): optional list of custom method labels from the applicant's own
    `methods` that the admin chose to add to the taxonomy catalog. Before this,
    only an ALREADY-VERIFIED master's later method-change request had any
    promotion path -- a brand-new applicant's «Свой вариант» text could never
    become a real catalog chip, no matter what the admin did. Absent/empty ->
    no catalog write, identical to before this field existed. Deduped against
    existing rows (_promote_custom_methods) -- admin-picked, not automatic, same
    editorial-control rationale as the method-change-request flow (operator
    decision 3=B): a custom label becomes SHARED vocabulary for every future
    master/admin the moment it's promoted, so it stays a deliberate admin
    choice rather than something typo'd free text can trigger unreviewed.
    """

    notes: str | None = Field(
        default=None,
        max_length=settings.admin_action_note_max_length,
        description="Optional admin notes about verification decision",
    )
    promote: list[str] = Field(default_factory=list)
    master_only: list[str] = Field(
        default_factory=list,
        description=(
            "T22-6 (PROMPT №561): custom method labels approved for THIS "
            "master only -- each gets a master-scoped taxonomy row, never "
            "visible to another master's picker."
        ),
    )
    can_create_schools: bool = Field(
        default=False,
        description=(
            "GT-15: may this master found schools? The "
            "admin's second decision in the same dialog, defaulting to no. "
            "Absent or false writes nothing at all -- see verify_master."
        ),
    )


class SetMasterSchoolRightRequest(BaseModel):
    """PATCH /admin/masters/{user_id}/can-create-schools -- request body.

    GT-15. ONE toggle rather than a grant endpoint and a revoke endpoint:
    the thing being set is a single boolean, and a pair of verbs would make
    "grant twice" and "revoke what was never granted" two separate
    questions to answer instead of one idempotent write.

    Not routed through a second verification: verify_master goes through
    _load_pending_profile, which answers 409 on anything that is not
    pending -- so an already-verified master could never be reached that
    way, which is precisely the master this endpoint exists for.
    """

    can_create_schools: bool


class RejectMasterRequest(BaseModel):
    """POST /admin/masters/{user_id}/reject -- request body."""

    reason: str = Field(
        ...,
        min_length=1,
        max_length=settings.admin_action_note_max_length,
        description="Reason for rejection (shown to applicant)",
    )


class EditMasterMethodsRequest(BaseModel):
    """PATCH /admin/masters/{user_id}/methods -- new flat method set (T3).

    Admin-authored direct edit of a master's methods during review. Mirrors the
    apply-side rule (min 1, max 20). Distinct from the master's own
    method-change request (M3).
    """

    methods: list[_MethodStr] = Field(min_length=1, max_length=20)


class AdminMasterProfileUpdate(BaseModel):
    """PATCH /admin/masters/{user_id}/profile -- partial admin edit of EVERY
    master-authored field (batch H).

    ALL fields optional; only the keys the client actually SENDS are applied
    (the service reads model_dump(exclude_unset=True)), so a partial PATCH never
    clobbers an unsent sibling. Constraints are reused from the apply form
    (MasterApplyProfile / MasterApplyExperience, masters/schemas.py:49-70) and
    users/me (UserUpdate first/last, users/schemas.py:577-578) so admin-edit
    validation can never drift from what the master could originally submit.

    Field homes:
      display_name / email / phone / bio / methods / experience_years /
      languages / gender / topic_ids
                                  -> MasterProfile.data.profile.*
      first_name / last_name      -> User.* (the account name)

    bio is BioText, the one rule of «О себе» of the three writers (BE-391).
    topic_ids (BE-314) is the shown part of the master's topics, through the
    same rule as his own PATCH (topics/service.py resolve_topic_ids): the
    hidden ones he holds stay. gender (BE-393) is never null -- a null is a
    422; the admin fills it for the masters who came before the setting.
    display_name and first_name (BE-127) are never null either: a master and
    an account keep a name; last_name is cleared by null.
    """

    # -- data.profile.* (JSONB) --
    display_name: PersonName = Field(default=None)
    email: EmailStr | None = Field(default=None)
    phone: str | None = Field(default=None, max_length=30)
    bio: BioText = None
    # Non-nullable: experience is always an int (0-50); a null is rejected (422)
    # rather than written, which would break the non-optional detail read
    # (AdminMasterDetail.experience_years: int). Unsent -> omitted via exclude_unset.
    experience_years: int = Field(default=0, ge=0, le=50)
    # List fields use default_factory (not | None) so the generated TS type is
    # `string[]` (matching the apply schemas + MasterLanguagesUpdate). A partial
    # PATCH still omits an unsent list via exclude_unset; sending [] for methods
    # is rejected (min 1, the apply rule); [] clears languages.
    methods: list[ShortStr] = Field(
        default_factory=list, min_length=1, max_length=20
    )
    languages: list[ShortStr] = Field(default_factory=list, max_length=10)
    topic_ids: list[UUID] = Field(default_factory=list, max_length=TOPICS_PER_SAVE)
    gender: Gender = Field(default=None)

    # -- User.* (account name, C1=C: both names editable) --
    first_name: PersonName = Field(default=None)
    last_name: PersonName | None = Field(default=None)


# ---------------------------------------------------------------------------
# Response
# ---------------------------------------------------------------------------
class AdminMasterActionResponse(BaseModel):
    """Response for verify/reject actions."""

    user_id: UUID
    status: str


class MasterSchoolRightResponse(BaseModel):
    """PATCH /admin/masters/{user_id}/can-create-schools -- the right, after.

    Returns the flag rather than the account status: the status is not what
    this call changes, and echoing it would invite the reader to think it
    might be. The value is what was just written, so an idempotent second
    call answers exactly like the first.
    """

    user_id: UUID
    can_create_schools: bool


class RevokeMasterAdvisory(BaseModel):
    """Advisory signals for revoke-preview + revoke (A1, WARN-not-block).

    The admin endpoint does NOT block on them (operator decision Б): a revoke
    soft-freezes the profile and preserves every row regardless. Surfaced so
    the admin sees what stays behind before confirming.
    """

    scheduled_or_live_practices: int
    available_cents: int
    frozen_cents: int
    pending_withdrawals: int
    has_warnings: bool


class InviteMasterResponse(BaseModel):
    """POST /admin/masters/invite -- the composed generic invite link.

    Account-agnostic: the link is not bound to a target user. When it expires
    is in the list of the links (AdminMasterInvite).
    """

    invite_link: str
    issued_at: datetime


class AdminMasterInvite(BaseModel):
    """One issued invite link (BE-298; masters/invite_models.py).

    link_tail -- the last characters of the link: tells links apart, opens
    nothing.
    used_by_name -- who OPENED the link. Opening leads to the application
    form; whether that person became a master is not said here.
    A name is null when the account is gone, used_by_name also while nobody
    has opened the link.
    """

    id: UUID
    link_tail: str
    status: Literal["active", "used", "revoked", "expired"]
    issued_by_name: str | None
    issued_at: datetime
    expires_at: datetime
    used_by_name: str | None
    used_at: datetime | None
    revoked_at: datetime | None


class AdminMasterInvitesPage(BaseModel):
    """GET /admin/masters/invites -- every issued link, newest first."""

    items: list[AdminMasterInvite]
    total: int
    limit: int
    offset: int


# ---------------------------------------------------------------------------
# M3 (E19-FLAT): method change-request moderation
# ---------------------------------------------------------------------------
class AdminMethodChangeItem(BaseModel):
    """One pending method change-request in the admin moderation list.

    Carries the master's identity + the current vs proposed flat method sets
    so the admin can decide without a second fetch.
    """

    user_id: UUID
    display_name: str
    first_name: str | None = None
    last_name: str | None = None
    avatar_url: str | None = None
    current_methods: list[str] = Field(default_factory=list)
    proposed_methods: list[str] = Field(default_factory=list)
    # BE-258: the master's words about the request; null -- none.
    comment: str | None
    # BE-258: the document he sent with it; null -- none, or an admin has
    # deleted it since. The file: GET /admin/masters/{user_id}/documents/{id}/file.
    document: AdminMasterDocumentResponse | None
    submitted_at: datetime


class PaginatedMethodChangeRequestsResponse(BaseModel):
    """GET /admin/masters/method-change-requests -- paginated pending list."""

    items: list[AdminMethodChangeItem]
    total: int
    limit: int
    offset: int


class RejectMethodChangeRequest(BaseModel):
    """POST /admin/masters/{user_id}/method-change-request/reject -- body."""

    reason: str = Field(
        ...,
        min_length=1,
        max_length=settings.admin_action_note_max_length,
        description="Reason for rejecting the method change (shown to master)",
    )


class ApproveMethodChangeRequest(BaseModel):
    """POST /admin/masters/{user_id}/method-change-request/approve -- body.

    R5 stage 4 (operator decision 3=B): promote is OPTIONAL and defaults to
    empty, so a bare `{}` body (every caller before this stage, and every
    approval where the admin didn't pick "add to catalog") behaves exactly
    as before -- no catalog write. Each entry becomes a new custom
    direction in the taxonomy catalog (deduped against existing rows).
    """

    promote: list[str] = Field(default_factory=list)
    master_only: list[str] = Field(
        default_factory=list,
        description=(
            "T22-6 (PROMPT №561): custom method labels approved for THIS "
            "master only -- each gets a master-scoped taxonomy row, never "
            "visible to another master's picker."
        ),
    )


class MethodChangeActionResponse(BaseModel):
    """Response for approve/reject method-change actions.

    status is the resulting request state: "approved" (methods updated,
    request cleared) or "rejected".
    """

    user_id: UUID
    status: str
