# =============================================================================
# VELO Backend -- Admin Users Schemas (Phase 3.2)
# =============================================================================

from uuid import UUID

from pydantic import BaseModel, Field, computed_field

from app.modules.masters.documents_schemas import AdminMasterDocumentResponse
from app.modules.masters.schemas import Gender
from app.modules.users.helpers import telegram_username
from app.modules.users.models import UserRole
from app.modules.users.schemas import UserResponse


class AdminUserListItem(UserResponse):
    """One person of the admin's list (BE-254): the account as its owner sees
    it, and the Telegram username -- which the owner's own answer does not
    carry."""

    # mypy sees no property under the decorator, as in UserResponse.
    @computed_field  # type: ignore[prop-decorator]
    @property
    def telegram_username(self) -> str | None:
        """Bare, without "@" (users/helpers.py telegram_username)."""
        return telegram_username(self.credentials_in.get("telegram_username"))


class PaginatedUsersResponse(BaseModel):
    """GET /api/v1/admin/users -- paginated user list."""

    items: list[AdminUserListItem]
    total: int
    limit: int
    offset: int


class AdminMasterListItem(BaseModel):
    """Single item in admin masters list -- user data + master status.

    CR-01: role narrowed from str to UserRole for type safety.

    R8: rich-card fields, additive over the F8-fix shape.
      - methods: read straight off the already-joined MasterProfile.data.profile
        (zero extra cost -- see list_masters).
      - practices_count / students_count: real all-time aggregates, computed in
        ONE batched query each over the page's master_ids (no N+1, mirrors
        practices/enrichment_service.py attendance_counts_for_practices). None
        only if a master somehow falls outside the batch (should not happen;
        honest stub -- FE shows "-").
      - available_cents: MasterProfile.available_cents, a plain column already
        loaded by the list_masters join -- zero extra cost.

    P4/GT-9:
      - schools_count: how many schools this master OWNS, in
        the same batched shape as the two counts above. Counts ACTIVE AND
        FROZEN alike: revoking a master's verification does not dissolve
        their schools, and an admin looking at the person needs to see what
        is still attached to them. Same None semantics as its neighbours --
        null only if a master somehow falls outside the batch, which should
        not happen; the FE shows "-".

    GT-15:
      - can_create_schools: whether the admin has granted this master the
        right to FOUND schools. Read off the profile row the list already
        joined -- zero extra cost, like methods and available_cents.

        ITS NONE-SEMANTICS DELIBERATELY DIFFER FROM ITS NEIGHBOURS above,
        which is why this says so out loud. Those are `int | None` because
        a count can genuinely be unknown: null means "this master fell
        outside the batch". A right cannot be unknown here -- the profile
        is in hand on every row -- so this is a plain bool defaulting to
        false, and false always means "no right", never "could not tell".
        A `| None` would invent a third state that the data cannot
        produce, and the FE would need a "-" branch that never renders.

        Distinct from schools_count next to it: the count says what
        this master already owns (schools survive both a revoked right and
        a revoked verification), the flag says what they may found next.
        A master with three schools and no flag is a normal state.

    BE-127 -- both names: display_name is the master's, of his profile, the
    one the masters' lists and cards show him by; first_name / last_name are
    the account's, his name as a participant.

    BE-254 -- what the search finds a master by, and his schools:
      - telegram_username: bare, without "@" (users/helpers.py).
      - phone: the one of his application (data.profile.phone), the same the
        card shows -- not the account's own (users.credentials.phone).
      - school_names: every school he teaches in or runs, active and frozen,
        companies too -- his own first, then by name. A list and not one name:
        a master may be in several.
    """

    id: UUID
    telegram_id: int | None = None
    # BE-273: the account's CONFIRMED address (users.email, BE-265) -- the
    # other way to tell this person, next to telegram_id, for an account
    # without Telegram. Not the master's contact `email` of the profile
    # card (AdminMasterDetail.email, data.profile): two different facts,
    # hence two names. None = the account has no confirmed address.
    account_email: str | None = None
    display_name: str
    first_name: str | None = None
    last_name: str | None = None
    avatar_url: str | None = None
    role: UserRole
    is_active: bool
    master_status: str = Field(description="MasterProfile account status")
    methods: list[str] = Field(default_factory=list)
    practices_count: int | None = None
    students_count: int | None = None
    schools_count: int | None = None
    available_cents: int | None = None
    can_create_schools: bool = False
    telegram_username: str | None
    phone: str | None
    school_names: list[str]


class AdminMasterDetail(AdminMasterListItem):
    """GET /api/v1/admin/masters/{id} -- single master with profile detail (T3).

    Extends the list item with the profile fields the admin review screen shows:
    ``methods`` (editable via PATCH /admin/masters/{id}/methods), plus
    ``experience_years`` and ``bio`` (display-only). All read from
    MasterProfile.data.profile (additive, no migration).
    """

    methods: list[str] = Field(default_factory=list)
    experience_years: int = 0
    bio: str | None = None
    # Batch H: the remaining master-authored fields the admin edits, read from
    # data.profile. email/phone are
    # ADMIN-ONLY -- they MUST NOT be added to the public MasterPublicResponse
    # (test_master_public forbids them on GET /masters/{id}).
    email: str | None = None
    languages: list[str] = Field(default_factory=list)
    # BE-137 / BE-338: his education documents -- the review of an application
    # and the master's card read them here. A draft is not in the list.
    documents: list[AdminMasterDocumentResponse]
    # BE-314: EVERY topic the master holds, the hidden ones too -- the admin's
    # list (GET /admin/topics) names them all; the master's own profile shows
    # only the shown ones.
    topic_ids: list[UUID]
    # BE-393: as stored, whatever master_gender_enabled says.
    gender: Gender | None


class PaginatedMastersResponse(BaseModel):
    """GET /api/v1/admin/masters -- paginated master list."""

    items: list[AdminMasterListItem]
    total: int
    limit: int
    offset: int


class AdminMasterCounts(BaseModel):
    """GET /api/v1/admin/masters/counts -- the tabs of the masters list, under
    its filters. all holds every profile, the suspended and the withdrawn ones
    too, so it is not the sum of the rest."""

    all: int
    pending: int
    verified: int
    rejected: int


class AdminUserCounts(BaseModel):
    """GET /api/v1/admin/users/counts -- the tabs of the users list, under its
    filters."""

    all: int
    user: int
    master: int
    admin: int
