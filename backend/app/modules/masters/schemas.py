# =============================================================================
# VELO Backend -- Master Schemas (updated Phase F7)
# =============================================================================
#
# INPUT: MasterApplyRequest -- 3-step form collected on frontend, sent as
#   one POST. Fields map to data JSONB sections in MasterProfile.
#
# PAYOUT (Phase 6.6): PayoutDetailsUpdate -- flexible JSONB with minimal
#   validation. Stored in MasterProfile.data.payout, snapshotted into
#   each Withdrawal record at creation time.
#
# F7: MasterProfileResponse now includes payout field (PayoutDetails
#   or None). Extracted from data.get("payout") in _make_profile_response().
#
# CR-01: MasterProfileResponse gains min_withdrawal_cents and
#   withdrawal_fee_cents (the instance's settings). Frontend no longer
#   needs to hardcode these values in utils/constants.ts.
#
# DOCUMENTS (BE-137): not in the application's body. The files are uploaded
#   one by one before it (POST /masters/me/documents, documents_router.py)
#   and go with it when it is sent (documents_service.py submit_drafts).
#
# PUBLIC PROFILE (Calendar iteration, S-4):
#   MasterPublicResponse -- the user-facing master profile shown when a
#   user taps "Подробнее" on a practice's master card (frame 4) or opens
#   the master profile screen (node 541:2065). It exposes ONLY safe public
#   fields plus two live ORM aggregate counters (practices_count,
#   reviews_count). It deliberately does NOT include any financial data
#   (frozen/available balance, payout, withdrawal limits) or contact data
#   (email, phone) -- those live only in the master-private
#   MasterProfileResponse returned by GET /me.
# =============================================================================

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, BaseModel, EmailStr, Field, StringConstraints

from app.core.text import PersonName, blank_is_none, no_nul
from app.modules.masters.documents_schemas import PublicMasterDocument
from app.modules.topics.schemas import TopicRef

# Constrained string for list items (methods, languages) to prevent
# oversized payloads. Must be 1-200 characters.
ShortStr = Annotated[str, StringConstraints(min_length=1, max_length=200)]


# «О себе» of a master (data.profile.bio) -- ONE rule for its three writers,
# the application, the master himself and the admin (BE-391 gate, B-4): cut
# at its edges, at most 2000 long after the cut, nothing left -> null.
BioText = Annotated[
    Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]
    | None,
    AfterValidator(blank_is_none),
]



# What a master says to the admin about his method change-request (BE-258):
# cut at its edges, at most 1000 long after the cut, nothing left -> null.
MethodChangeComment = Annotated[
    Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)]
    | None,
    AfterValidator(blank_is_none),
    AfterValidator(no_nul),
]

# A master's gender (BE-393): one of two; the labels are the front's.
Gender = Literal["female", "male"]

# One save names at most this many topics (BE-314 gate, B-5): a bound of the
# schema, as of every list -- the real bound is the instance's list.
TOPICS_PER_SAVE = 100


# ---------------------------------------------------------------------------
# Step 1: Profile info
# ---------------------------------------------------------------------------
class MasterApplyProfile(BaseModel):
    """Step 1 of master application -- basic profile."""

    display_name: PersonName
    email: EmailStr | None = Field(default=None)
    phone: str | None = Field(default=None, max_length=30)
    # BE-393: required where master_gender_enabled is on (masters/service.py).
    gender: Gender | None = Field(default=None)


# ---------------------------------------------------------------------------
# Step 2: Experience
# ---------------------------------------------------------------------------
class MasterApplyExperience(BaseModel):
    """Step 2 of master application -- professional background."""

    methods: list[ShortStr] = Field(min_length=1, max_length=20)
    experience_years: int = Field(ge=0, le=50)
    bio: BioText = None
    # E16: languages the master runs practices in -- the stored values of the
    # front's one dictionary of languages (endonyms); the back holds no
    # dictionary. Flat string list, optional at apply time (default []).
    # Freely editable on the profile later (no moderation, Q2=A).
    languages: list[ShortStr] = Field(default_factory=list, max_length=10)
    # BE-314: shown topics of the instance's list; at least one where
    # master_topics_enabled is on (topics/service.py resolve_topic_ids).
    topic_ids: list[UUID] = Field(default_factory=list, max_length=TOPICS_PER_SAVE)


# ---------------------------------------------------------------------------
# Full application request
# ---------------------------------------------------------------------------
class MasterApplyRequest(BaseModel):
    """The master application's two steps of fields; the third, the
    education documents, is uploaded apart (module header)."""

    profile: MasterApplyProfile
    experience: MasterApplyExperience


# ---------------------------------------------------------------------------
# Response
# ---------------------------------------------------------------------------
class MasterApplyResponse(BaseModel):
    """Response after submitting master application."""

    user_id: UUID
    status: str
    created_at: datetime


# ---------------------------------------------------------------------------
# One-time master invite claim (Batch-INVITE, C1=B)
# ---------------------------------------------------------------------------
class ClaimMasterInviteRequest(BaseModel):
    """POST /masters/invite/claim -- the token from the deeplink.

    The first person to claim takes the link and may repeat the claim; an
    unknown, taken, revoked or expired one 404s (invite_invalid).
    """

    token: str = Field(..., min_length=16, max_length=128)


class ClaimMasterInviteResponse(BaseModel):
    """POST /masters/invite/claim -- claim confirmation.

    Claiming only validates + consumes the one-time marker; becoming a
    master still goes through the regular apply wizard + admin approval.
    """

    claimed_at: datetime


# ---------------------------------------------------------------------------
# Payout details (Phase 6.6)
# ---------------------------------------------------------------------------


class PayoutDetailsUpdate(BaseModel):
    """PATCH /api/v1/masters/me/payout -- request body.

    Flexible JSONB with minimal validation. The ``method`` field
    is required; ``details`` is freeform and depends on method:
      bank_transfer: {iban, bank_name, account_holder, swift}
      paypal:        {email}
      revolut:       {tag or phone}
    """

    method: str = Field(min_length=1, max_length=50)
    details: dict = Field(min_length=1)  # At least one key required


class MasterLanguagesUpdate(BaseModel):
    """PATCH /api/v1/masters/me/languages -- freely-editable language set (E16).

    Q2=A: no moderation (unlike methods). Replaces data.profile.languages
    wholesale with the sent flat list. Empty list clears it.
    """

    languages: list[ShortStr] = Field(default_factory=list, max_length=10)


class MasterTopicsUpdate(BaseModel):
    """PATCH /api/v1/masters/me/topics -- the master's shown topics (BE-314).

    No moderation. The sent list is the shown part of his topics; the hidden
    ones he holds stay with him (topics/service.py resolve_topic_ids)."""

    topic_ids: list[UUID] = Field(max_length=TOPICS_PER_SAVE)


class MasterGenderUpdate(BaseModel):
    """PATCH /api/v1/masters/me/gender -- no moderation (BE-393). There is
    no clearing it: null is a 422."""

    gender: Gender


class MasterDisplayNameUpdate(BaseModel):
    """PATCH /api/v1/masters/me/display-name -- the name of the master's
    profile, no moderation (BE-127). The account's name (PATCH /users/me) is
    another field and is not touched. There is no clearing it."""

    display_name: PersonName


class MasterBioUpdate(BaseModel):
    """PATCH /api/v1/masters/me/bio -- «О себе» of the master's profile, no
    moderation (BE-391). The person's own «О себе» (users.credentials.bio,
    PATCH /users/me) is another field and is not touched."""

    bio: BioText


class PayoutDetails(BaseModel):
    """Payout details stored in MasterProfile.data.payout.

    CR-01: renamed from PayoutDetailsResponse -- this is an embedded
    object, not a top-level response. Name now matches frontend usage.
    """

    method: str
    details: dict = Field(default_factory=dict)


# ---------------------------------------------------------------------------
# Method change-request (M3 / E19-FLAT). Additive JSONB, no migration.
# ---------------------------------------------------------------------------
class MethodChangeRequestSubmit(BaseModel):
    """POST /masters/me/method-change-request -- proposed flat method set.

    M3 ships FLAT: the request carries a plain list of method strings (same
    shape/limits as MasterApplyExperience.methods). The two-level
    direction->kind taxonomy (E19) is deferred / out of scope.
    """

    proposed_methods: list[ShortStr] = Field(min_length=1, max_length=20)
    comment: MethodChangeComment = None
    # BE-258: a document of mine that goes with the request -- a draft
    # uploaded for it (POST /masters/me/documents), or one sent before.
    document_id: UUID | None = None


class MethodChangeRequest(BaseModel):
    """Embedded method change-request, projected onto MasterProfileResponse.

    Stored at data.profile.method_change_request. status is one of
    "pending" | "rejected" (approved requests are cleared once the master's
    methods are updated, so the field returns to None). None on the response
    means the master has no outstanding or recently-rejected request.

    comment (BE-258): the master's own words to the admin; null -- none, or a
    request from before the field. document_id (BE-258): the document sent
    with it, as he sent it -- an admin may have deleted it since.
    """

    status: str
    proposed_methods: list[str] = Field(default_factory=list)
    comment: str | None = None
    document_id: UUID | None = None
    submitted_at: datetime
    decided_at: datetime | None = None
    decided_by: UUID | None = None
    reject_reason: str | None = None


# ---------------------------------------------------------------------------
# Master profile response (updated Phase F7 + CR-01, M3)
# ---------------------------------------------------------------------------
class MasterProfileResponse(BaseModel):
    """Self-only master profile representation (GET/PATCH /masters/me/*).

    NOT public -- carries financial fields (frozen_cents, available_cents,
    payout) and is only ever returned from get_current_master-gated
    endpoints. MasterPublicResponse below is the actual public schema and
    MUST stay financial-field-free (see its own docstring).

    F7: payout field added -- extracted from data.get("payout").
    None when master has not configured payout details yet.

    CR-01: min_withdrawal_cents and withdrawal_fee_cents added from the
    instance's settings (BE-360) so frontend does not hardcode them.
    """

    user_id: UUID
    status: str
    display_name: str
    bio: str | None = None
    methods: list[str] = Field(default_factory=list)
    # E16: languages the master runs practices in (freely editable, Q2=A).
    languages: list[str] = Field(default_factory=list)
    # BE-314: his SHOWN topics, in the list's order -- what he chooses among;
    # the hidden ones he holds are carried by every save (topics/service.py).
    topic_ids: list[UUID]
    # BE-393: as stored, whatever master_gender_enabled says -- it is his.
    gender: Gender | None
    experience_years: int | None = None
    frozen_cents: int
    available_cents: int
    # CR-01: withdrawal limits, the instance's settings (BE-360).
    min_withdrawal_cents: int
    withdrawal_fee_cents: int
    # F7: payout details (None until master sets them via PATCH /me/payout)
    payout: PayoutDetails | None = None
    created_at: datetime
    updated_at: datetime | None = None
    # E14: rejection reason surfaced to the applicant. Persisted by admin-reject
    # in the master JSONB under data.account.rejection_reason (service.py); the
    # router projects it here. None unless the current status is rejected.
    rejection_reason: str | None
    # M3 (F-M3-3): the master's pending / recently-rejected method-change
    # request, projected from data.profile.method_change_request. Optional
    # (default None) -- no frozen key-set breaks. None when there is none.
    method_change_request: MethodChangeRequest | None = None


# ---------------------------------------------------------------------------
# Public master profile (Calendar iteration, S-4)
# ---------------------------------------------------------------------------
class MasterPublicResponse(BaseModel):
    """User-facing master profile -- safe public subset + live counters.

    Returned by GET /api/v1/masters/{user_id} for any authenticated user.
    Used by the practice detail "Подробнее" link (frame 4) and the master
    profile screen (node 541:2065).

    SECURITY: this schema is the isolation boundary between public and
    private master data. It MUST NOT carry any financial fields
    (frozen_cents, available_cents, payout, withdrawal limits) or contact
    fields (email, phone). Only a verified master is exposed; pending /
    rejected / non-master ids resolve to 404 in the service (we do not
    reveal the existence of an unverified application).

    practices_count and reviews_count are LIVE ORM aggregates computed in
    the service, NOT read from the stale data.stats JSONB cache:
      practices_count -- Practice rows for this master, excluding
                         draft and deleted statuses.
      reviews_count   -- Feedback rows across all of this master's
                         practices (every feedback, regardless of text).
    """

    user_id: UUID
    status: str
    display_name: str
    bio: str | None = None
    # BE-394: the auto-translation of `bio` -- of the text above, not an
    # older one -- into the viewer's interface language; null while there is
    # none (in work, not needed, declined, failed, no text). `bio` stays the
    # original either way.
    bio_translated: str | None
    methods: list[str] = Field(default_factory=list)
    # BE-341: as the master stores them; [] when he names none.
    languages: list[str]
    # BE-314: his shown topics, in the list's order (a hidden one is not
    # here).
    topics: list[TopicRef]
    # BE-393 + ruling 78: null where master_gender_enabled is off, whatever
    # is stored.
    gender: Gender | None
    experience_years: int | None = None
    # BE-338: his VERIFIED documents of education, where
    # education_documents_public is on; [] otherwise. A file is opened at
    # GET /masters/{user_id}/documents/{id}/file.
    education_documents: list[PublicMasterDocument]
    # Master avatar (User.avatar_url, synced from Telegram photo_url).
    avatar_url: str | None = None
    # Live ORM aggregate counters (see class docstring).
    practices_count: int
    reviews_count: int
