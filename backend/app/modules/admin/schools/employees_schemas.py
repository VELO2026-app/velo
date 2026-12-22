# =============================================================================
# VELO Backend -- Admin: a company's employees (BE-315)
# =============================================================================
#
# A company is a closed school (BE-247), and its employees are its students
# (BE-317). The admin sees every one of them with the address the company
# checks its staff by (owner 08.12: the list of employees' emails), excludes
# one -- the school block of BE-79 -- and binds a person by a confirmed
# email (owner ruling 40 (2)). No domains (owner ruling 42).
# =============================================================================

import enum
from datetime import datetime
from typing import Annotated
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, StringConstraints

from app.core.text import blank_is_none, no_nul
from app.modules.schools.models import MEMBER_NOTE_LENGTH


class AdminEmployeeStatus(enum.StrEnum):
    """member -- a student of the company now; excluded -- blocked in it
    as a student (by the admin, or by the curator: the block is one)."""

    MEMBER = "member"
    EXCLUDED = "excluded"


class AdminCompanyEmployee(BaseModel):
    """One employee of a company, as the admin's list shows them.

    email -- the account's confirmed address (users.email); null for an
    account without one: a student who joined while the school was open,
    one brought back by lifting a block, a master made a student -- the
    paths that do not ask for an address (BE-316). telegram_username --
    the one reader's form (users/helpers.py telegram_username); null when
    there is none. joined_at -- when the person joined the school; a block
    carries it over. excluded_at -- when the person was blocked; null for a
    member. note -- the admins' own words about the person (BE-392), null --
    none; nobody but an admin is ever shown it.
    """

    user_id: UUID
    display_name: str
    email: str | None
    telegram_username: str | None
    joined_at: datetime
    status: AdminEmployeeStatus
    excluded_at: datetime | None
    note: str | None


class PaginatedAdminCompanyEmployees(BaseModel):
    """GET /api/v1/admin/schools/{school_id}/employees."""

    items: list[AdminCompanyEmployee]
    total: int
    limit: int
    offset: int


class BindEmployeeRequest(BaseModel):
    """POST /api/v1/admin/schools/{school_id}/employees: the person, by the
    confirmed email on his account. Checked as velo looks an address up
    (auth/email_login.py check_address): trimmed, lower-cased, one address;
    anything else is 422 address_invalid."""

    model_config = ConfigDict(extra="forbid")

    email: str


# Cut at its edges, at most 500 long after the cut, nothing left -> null.
EmployeeNote = Annotated[
    Annotated[
        str,
        StringConstraints(strip_whitespace=True, max_length=MEMBER_NOTE_LENGTH),
    ]
    | None,
    AfterValidator(blank_is_none),
    AfterValidator(no_nul),
]


class SetEmployeeNoteRequest(BaseModel):
    """PUT /api/v1/admin/schools/{school_id}/employees/{user_id}/note. Null,
    empty or blank erases the note."""

    model_config = ConfigDict(extra="forbid")

    note: EmployeeNote


class BindOutcome(enum.StrEnum):
    """joined -- a student now; already_member -- was one, nothing written;
    restored -- was excluded, the block lifted and the membership back as
    it was."""

    JOINED = "joined"
    ALREADY_MEMBER = "already_member"
    RESTORED = "restored"


class BindEmployeeResponse(BaseModel):
    """The employee as he is now, and what the binding did."""

    employee: AdminCompanyEmployee
    outcome: BindOutcome
