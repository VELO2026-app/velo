# =============================================================================
# VELO -- a closed practice before a stranger: the /z/ page (BE-402, BE-405),
# the kind of the link (BE-406), the detail and the price (BE-374)
# =============================================================================
# telegram_id band: 83120-83159.
#
# The grid is the gate's. The page, the kind and the guests' entry are one
# rule (stream/links.py LinkAccess), so every shape of a practice is asked of
# the page and of the master's answer in one test.
# =============================================================================
from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.app_links import INVITATION_MESSAGE, INVITATION_TITLE
from app.core.database import get_session_factory
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.masters.groups_models import MasterStudent
from app.modules.practices.models import Practice
from app.modules.practices.service_kind_models import PracticeServiceKind
from app.modules.schools.models import School, SchoolMember
from app.modules.stream.links import encode_practice_code
from app.modules.stream.models import PracticeMeeting
from app.modules.users.models import UserRole
from tests.be254_world import person
from tests.helpers import InstanceValues, full_cleanup_range
from tests.stream_world import page_service

BAND_MIN, BAND_MAX = 83120, 83159
HOST, STRANGER, CURATOR = 83120, 83121, 83122

TITLE = "Развод и дети"
EVENT_KIND = "be402_webinar"
PRICE = 150_000

PRACTICES = "/api/v1/practices"
CLOSED = ("students", "groups", "schools")
BUTTON = "Открыть в Telegram"


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.execute(
            delete(PracticeServiceKind).where(PracticeServiceKind.value == EVENT_KIND)
        )
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


@pytest.fixture
async def host(client: AsyncClient) -> dict:
    return await person(
        client, HOST, "Account", role=UserRole.MASTER,
        profile={"display_name": "Анна Смирнова"},
    )


@pytest.fixture
async def stranger(client: AsyncClient) -> dict:
    return await person(client, STRANGER, "Чужой")


async def _practice(
    host: dict,
    *,
    audience: str = "public",
    paid: bool = False,
    status: str = "scheduled",
    school_id: UUID | None = None,
    kind: str | None = None,
    practice_type: str = "live",
    hour: int = 17,
) -> UUID:
    async with get_session_factory()() as s:
        row = Practice(
            master_id=host["id"],
            title=TITLE,
            practice_type=practice_type,
            status=status,
            scheduled_at=datetime(2030, 12, 24, hour, 0, tzinfo=UTC),
            duration_minutes=60,
            timezone="Europe/Kyiv",
            max_participants=1 if practice_type == "one_on_one" else None,
            is_free=not paid,
            price_cents=PRICE if paid else 0,
            audience_kind=audience,
            school_id=school_id,
            service_kind=kind,
        )
        s.add(row)
        await s.commit()
        return row.id


async def _school(curator: dict, *, closed: bool = False) -> UUID:
    async with get_session_factory()() as s:
        row = School(
            curator_user_id=curator["id"],
            name=f"S{uuid4().hex[:8]}",
            is_closed=closed,
        )
        s.add(row)
        await s.commit()
        return row.id


async def _event(host: dict, **shape) -> UUID:
    async with get_session_factory()() as s:
        s.add(
            PracticeServiceKind(
                value=EVENT_KIND, label="Вебинар", billed_per_event=True,
            )
        )
        await s.commit()
    return await _practice(
        host, school_id=await _school(host, closed=True), kind=EVENT_KIND, **shape,
    )


async def _pages(client: AsyncClient, practice_id: UUID) -> list:
    """The landing and both guest handlers."""
    url = f"/z/{encode_practice_code(practice_id)}"
    return [
        await client.get(url, follow_redirects=False),
        await client.get(f"{url}/guest", follow_redirects=False),
        await client.post(f"{url}/guest", data={"name": "Я"}, follow_redirects=False),
    ]


async def _kind(client: AsyncClient, host: dict, practice_id: UUID) -> str | None:
    """link_access as the master is told it -- the same in the detail and in
    his list, which reads it for a page of practices at once."""
    detail = (await client.get(f"{PRACTICES}/{practice_id}", headers=host["h"])).json()
    listed = await client.get(
        "/api/v1/masters/me/practices", headers=host["h"], params={"limit": 100},
    )
    assert listed.status_code == 200, listed.text
    [mine] = [i for i in listed.json()["items"] if i["id"] == str(practice_id)]
    assert mine["link_access"] == detail["link_access"]
    assert (detail["link_access"] is None) == (detail["public_link"] is None)
    return detail["link_access"]


def _assert_neutral(resp) -> None:
    assert resp.status_code == 200
    assert f"content='{INVITATION_TITLE}'" in resp.text.replace('"', "'")
    assert resp.text.count(INVITATION_MESSAGE) >= 2  # the page and the preview
    assert BUTTON in resp.text
    for leak in (TITLE, "24 декабря", "19:00", "Анна", "Смирнова", "гостем"):
        assert leak not in resp.text, leak


def _assert_words(text: str) -> None:
    """BE-405: neither brand's words, in no state."""
    lowered = text.lower()
    for word in ("мастер", "практик", "master"):
        assert word not in lowered, word


# -- the page of its own people, and the kind ---------------------------------


@pytest.mark.parametrize("paid", [False, True], ids=["free", "paid"])
@pytest.mark.parametrize("audience", CLOSED)
async def test_a_practice_for_ones_own_people_names_nothing(
    client: AsyncClient, host: dict, audience: str, paid: bool,
) -> None:
    school = await _school(host) if audience == "schools" else None
    practice = await _practice(host, audience=audience, paid=paid, school_id=school)
    for page in await _pages(client, practice):
        _assert_neutral(page)
    assert await _kind(client, host, practice) == "own"


@pytest.mark.parametrize("status", ["live", "completed", "cancelled"])
async def test_it_names_nothing_in_every_state(
    client: AsyncClient, host: dict, status: str,
) -> None:
    practice = await _practice(host, audience="students", status=status)
    for page in await _pages(client, practice):
        _assert_neutral(page)
        assert "отменена" not in page.text


async def test_it_is_the_page_of_an_invite(client: AsyncClient, host: dict) -> None:
    """One page and one set of words; the way in differs alone."""
    practice = await _practice(host, audience="groups")
    code = encode_practice_code(practice)
    own = (await client.get(f"/z/{code}")).text
    invite = (await client.get("/i/students__abc")).text
    assert own.replace(f"meeting__{code}", "X") == invite.replace("students__abc", "X")


@pytest.mark.parametrize("page", [False, True], ids=["app", "page"])
@pytest.mark.parametrize("paid,kind", [(False, "guests"), (True, "booked")])
async def test_an_open_practice_is_shown(
    client: AsyncClient,
    host: dict,
    monkeypatch: pytest.MonkeyPatch,
    paid: bool,
    kind: str,
    page: bool,
) -> None:
    """Whether the service takes its guests from the page or inside the app."""
    service = page_service(monkeypatch)
    if not page:
        service.guest_page = None
    practice = await _practice(host, paid=paid)
    async with get_session_factory()() as s:
        s.add(
            PracticeMeeting(
                practice_id=practice,
                connection="main",
                connector="c-main",
                external_id="x",
                status="active",
            )
        )
        await s.commit()
    landing, guest, enter = await _pages(client, practice)
    assert TITLE in landing.text
    assert "24 декабря в 19:00. Ведёт Анна Смирнова." in landing.text
    for answer in (landing, guest, enter):
        assert INVITATION_MESSAGE not in answer.text
        _assert_words(answer.text)
    assert await _kind(client, host, practice) == kind


@pytest.mark.parametrize("audience", ["public", "students", "schools"])
@pytest.mark.parametrize("paid", [False, True], ids=["free", "paid"])
async def test_a_company_event_is_for_guests_whatever_its_audience(
    client: AsyncClient, host: dict, audience: str, paid: bool,
) -> None:
    practice = await _event(host, audience=audience, paid=paid)
    landing, *_ = await _pages(client, practice)
    assert TITLE in landing.text
    assert await _kind(client, host, practice) == "guests"


async def test_a_company_event_of_an_opened_school_is_closed_again(
    client: AsyncClient, host: dict,
) -> None:
    """The kind is read now, by the page and by the answer."""
    practice = await _event(host, audience="schools")
    assert await _kind(client, host, practice) == "guests"
    async with get_session_factory()() as s:
        await s.execute(
            update(School)
            .where(School.curator_user_id == host["id"])
            .values(is_closed=False)
        )
        await s.commit()
    _assert_neutral((await _pages(client, practice))[0])
    assert await _kind(client, host, practice) == "own"


@pytest.mark.parametrize("paid", [False, True], ids=["free", "paid"])
async def test_an_open_cancelled_practice_says_so_in_neutral_words(
    client: AsyncClient, host: dict, paid: bool,
) -> None:
    practice = await _practice(host, paid=paid, status="cancelled")
    landing, *_ = pages = await _pages(client, practice)
    assert "Встреча отменена. Ведёт Анна Смирнова." in landing.text
    assert "Расписание — в приложении." in landing.text
    for page in pages:
        _assert_words(page.text)


@pytest.mark.parametrize(
    "status,said",
    [("scheduled", "24 декабря в 19:00."), ("cancelled", "Встреча отменена.")],
)
async def test_a_master_without_an_account_name_is_named_too(
    client: AsyncClient, status: str, said: str,
) -> None:
    """By his application (BE-127), escaped as a value of the page is. The
    page used to read the account's first name and to say nothing of a master
    without one."""
    host = await person(
        client, HOST, None, role=UserRole.MASTER,
        profile={"display_name": "Анна <Смирнова>"},
    )
    practice = await _practice(host, status=status)
    landing = (await _pages(client, practice))[0].text
    assert f"{said} Ведёт Анна &lt;Смирнова&gt;." in landing
    _assert_words(landing)


@pytest.mark.parametrize("status", ["draft", "deleted"])
@pytest.mark.parametrize("audience", ["public", "students"])
async def test_an_unpublished_practice_is_not_a_link(
    client: AsyncClient, host: dict, status: str, audience: str,
) -> None:
    practice = await _practice(host, status=status, audience=audience)
    for page in await _pages(client, practice):
        assert page.status_code == 404
        assert "Возможно, встречу удалили" in page.text
        assert INVITATION_MESSAGE not in page.text
        _assert_words(page.text)


async def test_a_personal_session_and_a_broken_code_are_not_links(
    client: AsyncClient, host: dict,
) -> None:
    practice = await _practice(
        host, practice_type="one_on_one", audience="addressee",
    )
    for page in await _pages(client, practice):
        assert page.status_code == 404
        assert INVITATION_MESSAGE not in page.text
    assert await _kind(client, host, practice) is None
    assert (await client.get("/z/not-a-code")).status_code == 404


async def test_the_kind_is_told_to_the_master_alone(
    client: AsyncClient, host: dict, stranger: dict,
) -> None:
    curator = await person(
        client, CURATOR, "Куратор", role=UserRole.MASTER, profile={},
    )
    school = await _school(curator)
    practice = await _practice(host, school_id=school)
    for who in (stranger, curator):
        seen = (await client.get(f"{PRACTICES}/{practice}", headers=who["h"])).json()
        assert (seen["title"], seen["link_access"]) == (TITLE, None)
        assert seen["public_link"] is None
    listed = await client.get(
        f"/api/v1/masters/me/schools/{school}/practices/manage",
        headers=curator["h"],
    )
    assert listed.status_code == 200, listed.text
    assert [i["link_access"] for i in listed.json()["items"]] == [None]
    assert await _kind(client, host, practice) == "guests"


async def test_the_kind_is_in_every_answer_with_the_link(
    client: AsyncClient, host: dict,
) -> None:
    """The edit and the cancellation answer with the link too."""
    practice = await _practice(host, paid=True)
    edited = await client.patch(
        f"{PRACTICES}/{practice}", headers=host["h"], json={"title": "Другое"},
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["link_access"] == "booked"
    cancelled = await client.post(f"{PRACTICES}/{practice}/cancel", headers=host["h"])
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["link_access"] == "booked"


# -- BE-374: the detail and the price -----------------------------------------


async def _reads(client: AsyncClient, who: dict, practice_id: UUID) -> list:
    return [
        await client.get(f"{PRACTICES}/{practice_id}", headers=who["h"]),
        await client.post(
            f"{PRACTICES}/{practice_id}/preview-purchase", headers=who["h"],
        ),
    ]


def _assert_hidden(resp) -> None:
    assert resp.status_code == 404, resp.text
    assert resp.json() == {"error": "not_found", "message": "Practice not found"}


_CODES = {
    "students": "not_a_student",
    "groups": "not_in_audience",
    "schools": "not_in_audience",
}


@pytest.mark.parametrize("status", ["scheduled", "live", "completed", "cancelled"])
@pytest.mark.parametrize("audience", CLOSED)
async def test_a_stranger_is_told_whose_it_is_where_turned_on(
    client: AsyncClient,
    host: dict,
    stranger: dict,
    instance_values: InstanceValues,
    audience: str,
    status: str,
) -> None:
    school = await _school(host) if audience == "schools" else None
    practice = await _practice(
        host, audience=audience, status=status, school_id=school,
    )
    for resp in await _reads(client, stranger, practice):
        _assert_hidden(resp)

    await instance_values(closed_practice_reveals_master=True)
    for resp in await _reads(client, stranger, practice):
        assert resp.status_code == 403, resp.text
        body = resp.json()
        body.pop("message")
        # Nothing else of the practice.
        assert body == {
            "error": _CODES[audience],
            "master_id": str(host["id"]),
            "master_name": "Анна Смирнова",
        }
        assert TITLE not in resp.text


@pytest.mark.parametrize("status", ["draft", "deleted"])
async def test_an_unpublished_closed_practice_is_hidden_everywhere(
    client: AsyncClient,
    host: dict,
    stranger: dict,
    instance_values: InstanceValues,
    status: str,
) -> None:
    await instance_values(closed_practice_reveals_master=True)
    practice = await _practice(host, audience="students", status=status)
    for resp in await _reads(client, stranger, practice):
        _assert_hidden(resp)


async def test_a_personal_session_and_no_practice_are_hidden_everywhere(
    client: AsyncClient,
    host: dict,
    stranger: dict,
    instance_values: InstanceValues,
) -> None:
    await instance_values(closed_practice_reveals_master=True)
    personal = await _practice(
        host, practice_type="one_on_one", audience="addressee",
    )
    for practice in (personal, uuid4()):
        for resp in await _reads(client, stranger, practice):
            _assert_hidden(resp)


async def test_a_blocked_person_is_not_told(
    client: AsyncClient,
    host: dict,
    stranger: dict,
    instance_values: InstanceValues,
) -> None:
    await instance_values(closed_practice_reveals_master=True)
    async with get_session_factory()() as s:
        s.add(
            MasterStudent(
                master_id=host["id"],
                student_user_id=stranger["id"],
                blocked_at=datetime.now(UTC),
            )
        )
        await s.commit()
    for hour, audience in ((16, "public"), (17, "students")):
        practice = await _practice(host, audience=audience, hour=hour)
        for resp in await _reads(client, stranger, practice):
            _assert_hidden(resp)


@pytest.mark.parametrize("audience", ["public", "students"])
async def test_a_closed_schools_student_is_not_told(
    client: AsyncClient,
    host: dict,
    stranger: dict,
    instance_values: InstanceValues,
    audience: str,
) -> None:
    await instance_values(closed_practice_reveals_master=True)
    curator = await person(
        client, CURATOR, "Куратор", role=UserRole.MASTER, profile={},
    )
    school = await _school(curator, closed=True)
    async with get_session_factory()() as s:
        s.add(SchoolMember(school_id=school, user_id=stranger["id"], kind="student"))
        await s.commit()
    practice = await _practice(host, audience=audience)
    for resp in await _reads(client, stranger, practice):
        _assert_hidden(resp)


async def test_its_own_people_see_it(
    client: AsyncClient,
    host: dict,
    stranger: dict,
    instance_values: InstanceValues,
) -> None:
    await instance_values(closed_practice_reveals_master=True)
    practice = await _practice(host, audience="students")
    async with get_session_factory()() as s:
        s.add(
            Booking(
                practice_id=practice,
                user_id=stranger["id"],
                status=BookingStatus.CONFIRMED.value,
            )
        )
        await s.commit()
    for who in (stranger, host):
        resp = await client.get(f"{PRACTICES}/{practice}", headers=who["h"])
        assert resp.status_code == 200, resp.text
        assert resp.json()["title"] == TITLE


async def test_a_nameless_master_has_the_name_of_the_card(
    client: AsyncClient, stranger: dict, instance_values: InstanceValues,
) -> None:
    await instance_values(closed_practice_reveals_master=True)
    host = await person(client, HOST, None, role=UserRole.MASTER, profile={})
    closed = await _practice(host, audience="students")
    shown = await _practice(host, hour=16)
    name = (await client.get(f"{PRACTICES}/{shown}", headers=stranger["h"])).json()[
        "master_name"
    ]
    refused = await client.get(f"{PRACTICES}/{closed}", headers=stranger["h"])
    assert refused.json()["master_name"] == name
