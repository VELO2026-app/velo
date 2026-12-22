# =============================================================================
# VELO Backend -- Master Students Schemas (E5)
# =============================================================================
#
# Master-facing "my students" CRM aggregate, projected from bookings +
# practices + diary (checkins / feedbacks). A "student" on the list is any
# user with at least one ATTENDED booking on this master's practices, or
# one who joined by his link into his students (BE-370, owner's ruling 54 --
# students_service.py header).
#
# StudentInviteResponse:      the master's link into his students (BE-370).
# JoinStudentInviteRequest / JoinStudentInviteResponse: a join by it.
#
# StudentListItem:            one student row (GET /masters/me/students).
# PaginatedStudentsResponse:  paginated + searchable list.
# StudentCheckinItem:         one recent check-in on the detail screen.
# StudentFeedbackItem:        one feedback on the detail screen.
# StudentDetailResponse:      GET /masters/me/students/{id}.
#
# BE-397: the card carries the client's email and companies when the
# instance's setting master_sees_client_email is on and he has booked with
# this master at least once (bookings/client_contacts.py) -- null and []
# otherwise, a card opened by a chat or a block included. Never the phone.
# BE-390: and his request (bookings/schemas.py ClientRequest) under its own
# setting, master_sees_client_request, by the same rule -- null otherwise.
# =============================================================================

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.modules.bookings.schemas import ClientRequest


class StudentListItem(BaseModel):
    """One student in the master's students list.

    practices_count is the number of his practices the student attended --
    0 for one who is on the list by a join by the master's link only.

    needs_attention is True when the student's MOST RECENT feedback on this
    master's practices needs attention (rating 1-4, zones bad and low --
    BE-77) -- the same
    signal that feeds the dashboard "needs attention" block (consistent with
    the reviews projection).
    """

    id: UUID
    name: str
    avatar_url: str | None
    practices_count: int
    needs_attention: bool


class PaginatedStudentsResponse(BaseModel):
    """GET /api/v1/masters/me/students -- paginated, searchable list."""

    items: list[StudentListItem]
    total: int
    limit: int
    offset: int


class StudentCheckinItem(BaseModel):
    """One recent check-in by the student (on this master's practices)."""

    mood: int
    comment: str | None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class StudentFeedbackItem(BaseModel):
    """One feedback left by the student (on this master's practices)."""

    rating: int
    comment: str | None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class StudentDetailResponse(BaseModel):
    """GET /api/v1/masters/me/students/{id} -- per-student aggregate.

    name / avatar_url -- the student's identity, same source as StudentListItem
                       (so a direct/refreshed deep-link renders the real name,
                       not a fallback).
    practices_count -- number of this master's practices the student attended.
    hours           -- attended duration_minutes summed, in hours (1 decimal).
    satisfaction_pct-- round(avg(rating) * 10) over the student's feedbacks on
                       this master's practices; null when they left no feedback.
    recent_checkins -- newest-first, capped.
    feedbacks       -- newest-first, capped.
    blocked         -- T24-20 (PROMPT №638): True iff MasterStudent.blocked_at
                       is set for THIS master. Lets the frontend swap the
                       bottom action ("Заблокировать" / "Разблокировать")
                       instead of guessing from the fact the request merely
                       succeeded. Only this dossier can return
                       blocked=True: its gate (has_master_link, INTERNAL --
                       BE-46 FIX) admits this master's lawful block, while
                       the derived "Ученики" list excludes blocked students.
    can_add_to_group-- BE-185: True iff POST /masters/me/groups/{id}/members
                       would accept this student, i.e. has_master_link
                       (GRANT_ACCESS) -- the strict link: a booking at any
                       status, a waitlist entry, or membership of one of this
                       master's groups. The dossier opens on the wider
                       INTERNAL link (a chat, a lawful block), so a contact
                       reached only that way gets False here and the same 404
                       from the POST. Informational: the POST re-checks the
                       link itself and stays the only gate.
    email / companies-- BE-397: with the instance's setting
                       master_sees_client_email on and a booking of any
                       status with this master behind the person, his
                       confirmed email (or null) and the names of his
                       companies -- the closed, active schools he is a
                       student of -- by name (or []). Otherwise null and [],
                       whatever opened the card (a chat, a block, a group,
                       the master's link). One rule with the participants
                       of a session: bookings/client_contacts.py.
    request         -- BE-390: with the instance's setting
                       master_sees_client_request on (its own switch) and
                       the same booking behind the person, his request --
                       the shown topics and his own words (ClientRequest);
                       otherwise null, as for the email.
    """

    name: str
    avatar_url: str | None
    practices_count: int
    hours: float
    satisfaction_pct: int | None
    recent_checkins: list[StudentCheckinItem]
    feedbacks: list[StudentFeedbackItem]
    blocked: bool
    can_add_to_group: bool
    email: str | None
    companies: list[str]
    request: ClientRequest | None


class StudentInviteResponse(BaseModel):
    """POST /masters/me/students/invite and /invite/reset (BE-370): the
    master's one link into his students -- the same url on every get, a new
    one after a reset."""

    invite_url: str


class JoinStudentInviteRequest(BaseModel):
    """POST /masters/students/join (BE-370): the token from the
    students__{token} link. The bounds of JoinGroupRequest.token -- both are
    secrets.token_urlsafe(32) outputs."""

    token: str = Field(..., min_length=16, max_length=128)


class JoinStudentInviteResponse(BaseModel):
    """POST /masters/students/join (BE-370): whose student the person is
    now -- the same answer on a repeat."""

    master_id: UUID
    master_name: str
