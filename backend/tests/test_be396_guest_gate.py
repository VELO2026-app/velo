# =============================================================================
# VELO -- Tests: which practices the public /z/ link lets a guest into (BE-396)
# =============================================================================
#
# telegram_id band: 81020-81059 (plan rule 6, BE-396).
#
# WHAT IS UNDER TEST. Owner decision 72: the anonymous /z/{code} page gives a
# guest entry only to a FREE PUBLIC practice and to a COMPANY EVENT. A paid
# practice (any audience) and a practice for the master's students, groups
# or school give none: no «Войти гостем» button, and both /z/{code}/guest
# handlers answer "unavailable" -- before any guest name is claimed and
# before Zoom is asked for anything. The rule is ONE function,
# zoom/service.py guest_entry; the button and both handlers ask it alone.
#
# Every test publishes a free public practice through the API (a real
# ACTIVE meeting from the stub path, with a shared registrant) and then
# gives it the shape under test on the model -- price, audience, school,
# service kind, status.
#
# A closed practice is checked on all three surfaces at once (_assert_closed)
# and an open one likewise (_assert_open), so a rule copied into one surface
# and forgotten in another cannot pass.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.masters.models import MasterProfile
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.practices.service_kind_models import PracticeServiceKind
from app.modules.schools.models import School
from app.modules.users.models import User, UserRole
from app.modules.zoom import service as zoom_service
from app.modules.zoom.models import ZoomGuestName, ZoomMeeting
from app.modules.zoom.service import encode_practice_code
from tests.helpers import auth_headers, full_cleanup_range, login_user

_TID_MIN = 81020
_TID_MAX = 81059

PRACTICES_URL = "/api/v1/practices"
_SHARED = "https://zoom.us/w/shared?tk=be396"

# Service kinds of this file, removed by prefix around every test.
_EVENT_KIND = "be396_webinar"      # billed_per_event: a company's event
_SESSION_KIND = "be396_session"    # an ordinary kind, not billed per event
_PRICE = 150_000

_UNAVAILABLE = "Гостевой вход сейчас недоступен."
_BUTTON = "Войти гостем"
_NEUTRAL = "Вас пригласили. Откройте приглашение в Telegram."
_TITLE = "Тема закрытой встречи"


async def _clean(db_session: AsyncSession) -> None:
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.execute(
        delete(PracticeServiceKind).where(PracticeServiceKind.value.like("be396_%"))
    )
    await db_session.commit()


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await _clean(db_session)
    yield
    await _clean(db_session)


class _Zoom:
    """create_registrant, recorded: a closed practice must never reach it."""

    def __init__(self) -> None:
        self.calls: list[dict] = []

    async def __call__(self, **kwargs: str) -> dict:
        self.calls.append(kwargs)
        n = len(self.calls)
        return {
            "registrant_id": f"be396-{n}",
            "join_url": f"https://us06web.zoom.us/w/be396-{n}?tk=x",
        }


@pytest.fixture
def zoom(monkeypatch: pytest.MonkeyPatch) -> _Zoom:
    recorder = _Zoom()
    monkeypatch.setattr(zoom_service, "create_registrant", recorder)
    return recorder


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


async def _published(
    client: AsyncClient, db_session: AsyncSession, telegram_id: int, zoom: _Zoom,
) -> tuple[UUID, str]:
    """A free public practice, scheduled, with an ACTIVE meeting and a
    shared registrant. Publishing's own Zoom calls are cleared."""
    auth = await login_user(client, telegram_id=telegram_id, first_name="Host")
    user = await db_session.get(User, UUID(auth["user"]["id"]))
    user.role = UserRole.MASTER.value
    db_session.add(
        MasterProfile(user_id=user.id, data={"account": {"status": "verified"}})
    )
    await db_session.commit()
    headers = auth_headers(auth["session_token"])
    resp = await client.post(PRACTICES_URL, headers=headers, json={
        "practice_type": "live", "direction": "meditation",
        "difficulty": "beginner", "title": _TITLE,
        "scheduled_at": (datetime.now(UTC) + timedelta(hours=48)).isoformat(),
        "duration_minutes": 60, "timezone": "Europe/Moscow",
        "is_free": True, "price_cents": 0,
    })
    assert resp.status_code == 201, resp.text
    practice_id = UUID(resp.json()["id"])
    publish = await client.patch(
        f"{PRACTICES_URL}/{practice_id}", json={"status": "scheduled"},
        headers=headers,
    )
    assert publish.status_code == 200, publish.text
    meeting = (
        await db_session.execute(
            select(ZoomMeeting).where(ZoomMeeting.practice_id == practice_id)
        )
    ).scalar_one()
    meeting.shared_join_url = _SHARED
    await db_session.commit()
    zoom.calls.clear()
    return practice_id, encode_practice_code(practice_id)


async def _kinds(db_session: AsyncSession) -> None:
    db_session.add_all([
        PracticeServiceKind(
            value=_EVENT_KIND, label="Вебинар", billed_per_event=True,
        ),
        PracticeServiceKind(
            value=_SESSION_KIND, label="Занятие", billed_per_event=False,
        ),
    ])
    await db_session.commit()


async def _school(
    db_session: AsyncSession, practice_id: UUID, *, closed: bool,
) -> UUID:
    """A school curated by the practice's own master."""
    practice = await db_session.get(Practice, practice_id)
    school = School(
        curator_user_id=practice.master_id,
        name=f"S{uuid4().hex[:8]}",
        is_closed=closed,
    )
    db_session.add(school)
    await db_session.commit()
    return school.id


async def _shape(
    db_session: AsyncSession,
    practice_id: UUID,
    *,
    paid: bool = False,
    audience: str = "public",
    school_id: UUID | None = None,
    kind: str | None = None,
    status: str | None = None,
) -> None:
    """Give the practice its shape on the model; the pair is kept as every
    writer keeps it (free -> 0, paid -> > 0)."""
    db_session.expire_all()
    practice = await db_session.get(Practice, practice_id)
    practice.is_free = not paid
    practice.price_cents = _PRICE if paid else 0
    practice.school_id = school_id
    practice.audience_kind = audience
    practice.service_kind = kind
    if status is not None:
        practice.status = status
    await db_session.commit()


async def _set_school_closed(
    db_session: AsyncSession, school_id: UUID, closed: bool,
) -> None:
    db_session.expire_all()
    school = await db_session.get(School, school_id)
    school.is_closed = closed
    await db_session.commit()


async def _names(db_session: AsyncSession, practice_id: UUID) -> int:
    db_session.expire_all()
    return (
        await db_session.execute(
            select(func.count()).select_from(ZoomGuestName).where(
                ZoomGuestName.practice_id == practice_id,
            )
        )
    ).scalar_one()


# ---------------------------------------------------------------------------
# The two verdicts, each on all three surfaces
# ---------------------------------------------------------------------------


async def _assert_open(
    client: AsyncClient, db_session: AsyncSession, practice_id: UUID, code: str,
    zoom: _Zoom,
) -> None:
    """Button on the landing; the name page on GET (a name claimed); POST
    303 into Zoom through a freshly minted registrant."""
    landing = await client.get(f"/z/{code}", follow_redirects=False)
    assert landing.status_code == 200
    assert _BUTTON in landing.text
    assert f"/z/{code}/guest" in landing.text

    page = await client.get(f"/z/{code}/guest", follow_redirects=False)
    assert page.status_code == 200
    assert "guest_name_id" in page.text
    assert await _names(db_session, practice_id) == 1

    enter = await client.post(
        f"/z/{code}/guest", data={"name": "Марина"}, follow_redirects=False,
    )
    assert enter.status_code == 303
    assert enter.headers["location"].startswith("https://us06web.zoom.us/")
    assert len(zoom.calls) == 1


async def _assert_closed(
    client: AsyncClient, db_session: AsyncSession, practice_id: UUID, code: str,
    zoom: _Zoom, *, own: bool = False,
) -> None:
    """No button; both guest handlers answer a page with no redirect;
    nothing claimed, nothing minted. The page is a page (200), not a 404:
    the link is real.

    What the page says was the practice's title for every closed practice,
    and that was right until BE-402: a practice for the master's own people
    (own=True) now answers one neutral page on all three surfaces, without
    the title and without the "unavailable" words; a paid open one still
    shows its title."""
    landing = await client.get(f"/z/{code}", follow_redirects=False)
    assert landing.status_code == 200
    assert (_TITLE in landing.text) is not own
    assert (_NEUTRAL in landing.text) is own
    assert _BUTTON not in landing.text
    assert f"/z/{code}/guest" not in landing.text

    page = await client.get(f"/z/{code}/guest", follow_redirects=False)
    enter = await client.post(
        f"/z/{code}/guest", data={"name": "Марина"}, follow_redirects=False,
    )
    for answer in (page, enter):
        assert answer.status_code == 200
        assert (_UNAVAILABLE in answer.text) is not own
        assert (_NEUTRAL in answer.text) is own
        assert (_TITLE in answer.text) is not own
        assert "location" not in answer.headers
        assert "guest_name_id" not in answer.text

    assert await _names(db_session, practice_id) == 0
    assert zoom.calls == []


# ---------------------------------------------------------------------------
# T1-T10
# ---------------------------------------------------------------------------


async def test_t1_free_public_practice_lets_a_guest_in(
    client: AsyncClient, db_session: AsyncSession, zoom: _Zoom,
) -> None:
    """T1, the control: the one cell outside company events that decision
    72 leaves open. Pair to every closed test below -- _assert_closed is not
    vacuous, because the same three surfaces answer here."""
    practice_id, code = await _published(client, db_session, 81020, zoom)
    await _assert_open(client, db_session, practice_id, code, zoom)


async def test_t2_paid_public_practice_gives_no_guest_entry(
    client: AsyncClient, db_session: AsyncSession, zoom: _Zoom,
) -> None:
    """T2: paid and open to everyone -- entered by buying it."""
    practice_id, code = await _published(client, db_session, 81021, zoom)
    await _shape(db_session, practice_id, paid=True)
    await _assert_closed(client, db_session, practice_id, code, zoom)


@pytest.mark.parametrize("audience", ["students", "groups", "schools"])
async def test_t3_free_members_only_practice_gives_no_guest_entry(
    client: AsyncClient, db_session: AsyncSession, zoom: _Zoom, audience: str,
) -> None:
    """T3: free, but for the master's own people -- entered by being one.
    The school is OPEN, so it is not a company event."""
    practice_id, code = await _published(client, db_session, 81022, zoom)
    school_id = (
        await _school(db_session, practice_id, closed=False)
        if audience == "schools" else None
    )
    await _shape(db_session, practice_id, audience=audience, school_id=school_id)
    await _assert_closed(client, db_session, practice_id, code, zoom, own=True)


@pytest.mark.parametrize("audience", ["students", "groups", "schools"])
async def test_t4_paid_members_only_practice_gives_no_guest_entry(
    client: AsyncClient, db_session: AsyncSession, zoom: _Zoom, audience: str,
) -> None:
    """T4: paid and for the master's own people."""
    practice_id, code = await _published(client, db_session, 81023, zoom)
    school_id = (
        await _school(db_session, practice_id, closed=False)
        if audience == "schools" else None
    )
    await _shape(
        db_session, practice_id, paid=True, audience=audience, school_id=school_id,
    )
    await _assert_closed(client, db_session, practice_id, code, zoom, own=True)


async def test_t5_company_event_lets_a_guest_in_whatever_its_price_and_audience(
    client: AsyncClient, db_session: AsyncSession, zoom: _Zoom,
) -> None:
    """T5: a company event -- a billed-per-event kind in a closed school --
    is entered by the link, nobody books (PM-33). Paid and for the school's
    audience, both of which would close it on their own."""
    practice_id, code = await _published(client, db_session, 81024, zoom)
    await _kinds(db_session)
    school_id = await _school(db_session, practice_id, closed=True)
    await _shape(
        db_session, practice_id, paid=True, audience="schools",
        school_id=school_id, kind=_EVENT_KIND,
    )
    await _assert_open(client, db_session, practice_id, code, zoom)


async def test_t6_company_event_whose_school_opens_stops_letting_guests_in(
    client: AsyncClient, db_session: AsyncSession, zoom: _Zoom,
) -> None:
    """T6: the flag is read now, not snapshotted (BE-323). The same practice
    as T5 -- open first, on the landing -- loses guest entry the moment its
    school is opened, without anything written to the practice."""
    practice_id, code = await _published(client, db_session, 81025, zoom)
    await _kinds(db_session)
    school_id = await _school(db_session, practice_id, closed=True)
    await _shape(
        db_session, practice_id, paid=True, audience="schools",
        school_id=school_id, kind=_EVENT_KIND,
    )
    before = await client.get(f"/z/{code}", follow_redirects=False)
    assert _BUTTON in before.text

    await _set_school_closed(db_session, school_id, False)

    await _assert_closed(client, db_session, practice_id, code, zoom, own=True)


async def test_t7_event_kind_in_an_open_school_falls_to_price_and_audience(
    client: AsyncClient, db_session: AsyncSession, zoom: _Zoom,
) -> None:
    """T7: a billed-per-event kind in an OPEN school is not a company event,
    so the rest of the rule decides -- free and public, so open, as T1."""
    practice_id, code = await _published(client, db_session, 81026, zoom)
    await _kinds(db_session)
    school_id = await _school(db_session, practice_id, closed=False)
    await _shape(
        db_session, practice_id, school_id=school_id, kind=_EVENT_KIND,
    )
    await _assert_open(client, db_session, practice_id, code, zoom)


@pytest.mark.parametrize(
    "kind", [None, _SESSION_KIND], ids=["no-kind", "not-per-event"],
)
async def test_t8_closed_school_without_an_event_kind_is_not_a_company_event(
    client: AsyncClient, db_session: AsyncSession, zoom: _Zoom, kind: str | None,
) -> None:
    """T8, the SHORTAGE axis: half the company-event flag. A closed school
    with no kind, or with a kind not billed per event, is no company event,
    so a paid practice there stays closed, as T2."""
    practice_id, code = await _published(client, db_session, 81027, zoom)
    await _kinds(db_session)
    school_id = await _school(db_session, practice_id, closed=True)
    await _shape(
        db_session, practice_id, paid=True, school_id=school_id, kind=kind,
    )
    await _assert_closed(client, db_session, practice_id, code, zoom)


async def test_t9_finished_paid_practice_gets_no_shared_link(
    client: AsyncClient, db_session: AsyncSession, zoom: _Zoom,
) -> None:
    """T9: past the naming window a practice that lets guests in answers
    GET /guest with a 307 to the shared registrant (the BE-66 grid in
    test_guest_path_limits.py). A paid one must not: the rule stands before
    that step, so the shared registrant is no back door."""
    practice_id, code = await _published(client, db_session, 81028, zoom)
    await _shape(
        db_session, practice_id, paid=True, status=PracticeStatus.COMPLETED.value,
    )
    page = await client.get(f"/z/{code}/guest", follow_redirects=False)
    assert page.status_code == 200
    assert _UNAVAILABLE in page.text
    assert "location" not in page.headers
    assert _SHARED not in page.text
    await _assert_closed(client, db_session, practice_id, code, zoom)


async def test_t9_pair_finished_free_public_practice_still_redirects(
    client: AsyncClient, db_session: AsyncSession, zoom: _Zoom,
) -> None:
    """Pair to T9: the same finished practice, free and public, still gets
    its 307 -- so T9's refusal comes from the price, not from the status."""
    practice_id, code = await _published(client, db_session, 81029, zoom)
    await _shape(db_session, practice_id, status=PracticeStatus.COMPLETED.value)
    page = await client.get(f"/z/{code}/guest", follow_redirects=False)
    assert page.status_code == 307
    assert page.headers["location"] == _SHARED


async def test_t10_free_practice_turned_paid_loses_the_button_on_the_next_request(
    client: AsyncClient, db_session: AsyncSession, zoom: _Zoom,
) -> None:
    """T10, the REPETITION axis: the same link asked twice, the practice
    changed in between -- nothing about the answer is kept."""
    practice_id, code = await _published(client, db_session, 81030, zoom)
    before = await client.get(f"/z/{code}", follow_redirects=False)
    assert _BUTTON in before.text

    await _shape(db_session, practice_id, paid=True)

    await _assert_closed(client, db_session, practice_id, code, zoom)
