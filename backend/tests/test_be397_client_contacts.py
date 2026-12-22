"""BE-397: a master sees his client's email and companies -- under a setting.

The instance's setting master_sees_client_email (an admin's value, false at
the start, migration be397a1b2c3d) opens to a master, at the participants of
his session (GET /practices/{id}/attendance) and on his client's card
(GET /masters/me/students/{id}), the confirmed email and the companies --
the closed, active schools the person is a student of, by name -- of a
person who has booked with him at least once, a cancelled booking included.
Off, or a person reached by a wider link only (a join by his link, a lawful
block): null and []. The phone never (bookings/client_contacts.py).

Band 82040-82079 (plan, rule 6: the second half of BE-389 + BE-397's).
"""

from collections.abc import AsyncGenerator, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from httpx import AsyncClient
from sqlalchemy import event, select, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditLog
from app.core.database import get_engine, get_session_factory
from app.core.instance_settings import read_instance_settings
from app.modules.bookings.client_contacts import client_contacts
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.masters.groups_models import MasterStudent, MasterStudentJoin
from app.modules.masters.models import MasterProfile
from app.modules.practices.audience_service import (
    closed_school_names_of_students,
    closed_schools_of_student,
)
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.schools.models import School, SchoolMember, SchoolMemberKind
from app.modules.users.models import User, UserRole
from tests.helpers import (
    InstanceValues,
    auth_headers,
    full_cleanup_range,
    instance_value,
    login_user,
)

_TID_MIN = 82040
_TID_MAX = 82079

ADMIN_SETTINGS = "/api/v1/admin/settings"
APP_SETTINGS = "/api/v1/settings"
FLAG = "master_sees_client_email"

_REVISION = (
    Path(__file__).resolve().parent.parent
    / "migrations/versions/2026_12_21_be397a1b2c3d_master_sees_client_email.py"
)

TAG = uuid4().hex[:8]
ALPHA, BETA, GAMMA, SAME = (f"{w} {TAG}" for w in ("Alpha", "Beta", "Gamma", "Same"))
OPEN, FROZEN, MASTERS_ONLY = (f"{w} {TAG}" for w in ("Open", "Frozen", "Masters"))


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()


# -- the world ------------------------------------------------------------------


async def _person(
    client: AsyncClient,
    n: int,
    *,
    role: UserRole | None = None,
    status: str = "verified",
    email: bool = False,
) -> dict:
    auth = await login_user(client, telegram_id=_TID_MIN + n, first_name=f"P{n}")
    uid = UUID(auth["user"]["id"])
    address = f"be397-{n}-{TAG}@example.test" if email else None
    async with get_session_factory()() as s:
        user = await s.get(User, uid)
        if role is not None:
            user.role = role.value
        if email:
            user.email = address
            user.email_verified_at = datetime.now(UTC)
        if role is UserRole.MASTER:
            s.add(
                MasterProfile(
                    user_id=uid,
                    data={"account": {"status": status}, "profile": {"bio": "m"}},
                )
            )
        await s.commit()
    return {"id": uid, "email": address, "h": auth_headers(auth["session_token"])}


async def _school(curator: dict, name: str, *, closed: bool = True) -> UUID:
    async with get_session_factory()() as s:
        school = School(curator_user_id=curator["id"], name=name, is_closed=closed)
        s.add(school)
        await s.commit()
        return school.id


async def _member(
    school: UUID,
    person: dict,
    kind: SchoolMemberKind = SchoolMemberKind.STUDENT,
) -> None:
    async with get_session_factory()() as s:
        s.add(SchoolMember(school_id=school, user_id=person["id"], kind=kind.value))
        await s.commit()


async def _practice(master: dict) -> UUID:
    async with get_session_factory()() as s:
        practice = Practice(
            master_id=master["id"],
            practice_type="live",
            status=PracticeStatus.SCHEDULED.value,
            title="T",
            scheduled_at=datetime.now(UTC) + timedelta(days=3),
            duration_minutes=60,
            timezone="UTC",
            is_free=True,
            price_cents=0,
            audience_kind="public",
            data={},
        )
        s.add(practice)
        await s.commit()
        return practice.id


async def _book(
    practice: UUID,
    person: dict,
    status: BookingStatus = BookingStatus.CONFIRMED,
) -> None:
    async with get_session_factory()() as s:
        s.add(Booking(practice_id=practice, user_id=person["id"], status=status.value))
        await s.commit()


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    """A master and his session of four clients; a client whose only
    booking with him is cancelled; two people reached by a wider link only;
    and the schools around them:
      - `mail`: email; a student of the closed active Beta and Alpha (made in
        that order), of an open school, of a closed school whose curator is
        not verified now, and a master (not a student) of a closed one;
      - `none`: no email, no school;
      - `one`: email, the closed Gamma;
      - `twins`: email, two closed schools of one name (two curators)."""
    master = await _person(client, 1, role=UserRole.MASTER)
    curator = await _person(client, 2, role=UserRole.MASTER)
    frozen_curator = await _person(client, 3, role=UserRole.MASTER, status="pending")
    # A school's name is unique per curator: two companies of one name have two.
    second_curator = await _person(client, 4, role=UserRole.MASTER)
    people = {
        "mail": await _person(client, 10, email=True),
        "none": await _person(client, 11),
        "one": await _person(client, 12, email=True),
        "twins": await _person(client, 13, email=True),
        "cancelled": await _person(client, 14, email=True),
        "joined": await _person(client, 15, email=True),
        "blocked": await _person(client, 16, email=True),
    }
    beta = await _school(curator, BETA)
    alpha = await _school(curator, ALPHA)
    await _member(beta, people["mail"])
    await _member(alpha, people["mail"])
    await _member(await _school(curator, OPEN, closed=False), people["mail"])
    await _member(await _school(frozen_curator, FROZEN), people["mail"])
    await _member(
        await _school(curator, MASTERS_ONLY),
        people["mail"],
        SchoolMemberKind.MASTER,
    )
    await _member(await _school(curator, GAMMA), people["one"])
    for twin_curator in (curator, second_curator):
        await _member(await _school(twin_curator, SAME), people["twins"])
    for person in (people["joined"], people["blocked"]):
        await _member(alpha, person)

    session = await _practice(master)
    await _book(session, people["mail"])
    await _book(session, people["none"], BookingStatus.ATTENDED)
    await _book(session, people["one"], BookingStatus.PENDING)
    await _book(session, people["twins"])
    other = await _practice(master)
    await _book(other, people["cancelled"], BookingStatus.CANCELLED)
    async with get_session_factory()() as s:
        s.add(
            MasterStudentJoin(
                master_id=master["id"], student_user_id=people["joined"]["id"]
            )
        )
        s.add(
            MasterStudent(
                master_id=master["id"],
                student_user_id=people["blocked"]["id"],
                blocked_at=datetime.now(UTC),
                blocked_with_link=True,
            )
        )
        await s.commit()
    return {
        "master": master,
        "people": people,
        "session": session,
        "admin": await _person(client, 0, role=UserRole.ADMIN),
    }


async def _attendance(
    client: AsyncClient, world: dict, practice: UUID
) -> dict[UUID, dict]:
    resp = await client.get(
        f"/api/v1/practices/{practice}/attendance",
        headers=world["master"]["h"],
    )
    assert resp.status_code == 200, resp.text
    return {UUID(item["user_id"]): item for item in resp.json()["items"]}


async def _card(client: AsyncClient, world: dict, person: str) -> dict:
    uid = world["people"][person]["id"]
    resp = await client.get(
        f"/api/v1/masters/me/students/{uid}",
        headers=world["master"]["h"],
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def _seen(item: dict) -> tuple[str | None, list[str]]:
    return item["email"], item["companies"]


@contextmanager
def _statements() -> Iterator[list[str]]:
    """The SQL statements sent while inside, every engine's."""
    sent: list[str] = []

    def count(_conn, _cursor, statement, *_args) -> None:
        sent.append(statement)

    event.listen(Engine, "before_cursor_execute", count)
    try:
        yield sent
    finally:
        event.remove(Engine, "before_cursor_execute", count)


# -- the setting ----------------------------------------------------------------


async def test_the_setting_starts_off_and_the_app_reads_it(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    """Start false (the migration's); GET /settings answers it to anyone
    signed in, GET /admin/settings to the admin -- and the next request
    sees a change."""
    assert await instance_value(FLAG) is False
    person = world["people"]["none"]
    resp = await client.get(APP_SETTINGS, headers=person["h"])
    assert resp.status_code == 200, resp.text
    assert resp.json()[FLAG] is False
    resp = await client.get(ADMIN_SETTINGS, headers=world["admin"]["h"])
    assert resp.json()[FLAG] is False

    await instance_values(**{FLAG: True})
    assert (await client.get(APP_SETTINGS, headers=person["h"])).json()[FLAG] is True


async def _audits(world: dict) -> list[dict]:
    async with get_session_factory()() as s:
        rows = (
            (
                await s.execute(
                    select(AuditLog.data)
                    .where(
                        AuditLog.event == "instance_setting_set",
                        AuditLog.actor_id == world["admin"]["id"],
                    )
                    .order_by(AuditLog.created_at)
                )
            )
            .scalars()
            .all()
        )
    return [row for row in rows if row["name"] == FLAG]


async def test_the_admin_turns_it_on_and_off_and_each_change_is_audited(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    await instance_values(**{FLAG: False})  # put back at teardown
    h = world["admin"]["h"]
    for value in (True, True, False):
        resp = await client.patch(ADMIN_SETTINGS, json={FLAG: value}, headers=h)
        assert resp.status_code == 200, resp.text
        assert resp.json()[FLAG] is value
        assert await instance_value(FLAG) is value
    # The same value again wrote nothing: two changes, two audit rows.
    assert await _audits(world) == [
        {"name": FLAG, "from": False, "to": True},
        {"name": FLAG, "from": True, "to": False},
    ]


@pytest.mark.parametrize("value", ["true", 1, 0, None, "yes"])
async def test_a_value_that_is_not_a_boolean_is_refused(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
    value: object,
) -> None:
    await instance_values(**{FLAG: False})
    resp = await client.patch(
        ADMIN_SETTINGS, json={FLAG: value}, headers=world["admin"]["h"]
    )
    assert resp.status_code == 422, resp.text
    assert FLAG in resp.text
    assert await instance_value(FLAG) is False


async def test_only_an_admin_changes_it(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    await instance_values(**{FLAG: False})
    resp = await client.patch(
        ADMIN_SETTINGS, json={FLAG: True}, headers=world["master"]["h"]
    )
    assert resp.status_code == 403, resp.text
    assert await instance_value(FLAG) is False


async def test_the_migration_goes_down_and_up_again() -> None:
    """Down drops the column; up adds it again at its start false, with no
    default left in the base (the value is the admin's). In one transaction
    rolled back: the suite's base is not touched."""
    spec = spec_from_file_location("be397", _REVISION)
    rev = module_from_spec(spec)
    spec.loader.exec_module(rev)
    assert (rev.revision, rev.down_revision) == ("be397a1b2c3d", "be368a1b2c3d")

    column = (
        "SELECT column_default FROM information_schema.columns "
        "WHERE table_name = 'instance_settings' AND column_name = :name"
    )

    def steps(conn) -> list:
        with Operations.context(MigrationContext.configure(conn)):
            rev.downgrade()
            gone = conn.execute(text(column), {"name": FLAG}).all()
            rev.upgrade()
            back = conn.execute(text(f"SELECT {FLAG} FROM instance_settings")).all()
            default = conn.execute(text(column), {"name": FLAG}).all()
            rev.downgrade()
            rev.upgrade()
            again = conn.execute(text(f"SELECT {FLAG} FROM instance_settings")).all()
            return [gone, back, default, again]

    async with get_engine().connect() as conn:
        tx = await conn.begin()
        try:
            gone, back, default, again = await conn.run_sync(steps)
        finally:
            await tx.rollback()
    assert gone == []
    assert back == [(False,)] == again
    assert default == [(None,)]


# -- the participants of a session ------------------------------------------------


async def test_off_the_participants_show_no_email_and_no_company(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    """M3: off, nobody's email or company -- the people have both. Pair:
    the same page shows them on (next test)."""
    await instance_values(**{FLAG: False})
    items = await _attendance(client, world, world["session"])
    assert len(items) == 4
    assert all(_seen(item) == (None, []) for item in items.values())


async def test_on_the_participants_show_their_email_and_companies(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    """The email or null; the companies by name (Alpha before Beta, made
    the other way round -- M6) or []; two of one name, both. Every item has
    both fields and no phone.

    The item's keys were exactly these ten until BE-390 added `request` --
    the client's request under its OWN setting, master_sees_client_request
    (ruling 77): eleven now, the exact comparison stays, and with only this
    setting on the request is null for everyone (the email's setting opens
    nothing of it)."""
    await instance_values(**{FLAG: True})
    p = world["people"]
    items = await _attendance(client, world, world["session"])
    assert _seen(items[p["mail"]["id"]]) == (p["mail"]["email"], [ALPHA, BETA])
    assert _seen(items[p["none"]["id"]]) == (None, [])
    assert _seen(items[p["one"]["id"]]) == (p["one"]["email"], [GAMMA])
    assert _seen(items[p["twins"]["id"]]) == (p["twins"]["email"], [SAME, SAME])
    for item in items.values():
        assert set(item) == {
            "booking_id",
            "user_id",
            "status",
            "joined_at",
            "left_at",
            "user_display_name",
            "user_avatar_url",
            "checkin",
            "email",
            "companies",
            "request",
        }
        assert item["request"] is None


async def test_a_company_is_only_a_closed_active_school_he_is_a_student_of(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    """M5: an open school, a closed one whose curator is not verified now,
    a closed one where he is a master -- none is his company. Pair: his
    two companies are there."""
    await instance_values(**{FLAG: True})
    item = (await _attendance(client, world, world["session"]))[
        world["people"]["mail"]["id"]
    ]
    assert not {OPEN, FROZEN, MASTERS_ONLY} & set(item["companies"])
    assert item["companies"] == [ALPHA, BETA]


async def test_the_page_costs_the_same_queries_for_one_participant_and_for_four(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    """M7: email and companies for the page, not per person."""
    await instance_values(**{FLAG: True})
    small = await _practice(world["master"])
    await _book(small, world["people"]["mail"])
    with _statements() as one:
        assert len(await _attendance(client, world, small)) == 1
    with _statements() as four:
        assert len(await _attendance(client, world, world["session"])) == 4
    assert len(one) == len(four)
    assert len(one) > 0


async def test_no_people_ask_nothing() -> None:
    """An empty page: no query at all, not even the setting's."""
    async with get_session_factory()() as s:
        with _statements() as sent:
            assert await client_contacts(s, uuid4(), []) == {}
    assert sent == []


# -- the client's card ------------------------------------------------------------


async def test_on_the_card_shows_the_email_and_companies_of_one_who_booked(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    await instance_values(**{FLAG: True})
    p = world["people"]
    assert _seen(await _card(client, world, "mail")) == (
        p["mail"]["email"],
        [ALPHA, BETA],
    )
    assert _seen(await _card(client, world, "none")) == (None, [])


async def test_a_cancelled_booking_is_a_booking(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    """M8: "booked at least once" -- his only booking with the master is
    cancelled, and the card shows his email (gate B5)."""
    await instance_values(**{FLAG: True})
    card = await _card(client, world, "cancelled")
    assert card["email"] == world["people"]["cancelled"]["email"]


async def test_a_card_opened_by_a_wider_link_shows_nothing(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    """M4: a join by the master's link (BE-370) and a lawful block open the
    card (200), but neither is a booking: null and [] -- though both people
    have an email and a company. Pair: `mail` on the same instance shows
    his (test above)."""
    await instance_values(**{FLAG: True})
    for person in ("joined", "blocked"):
        assert _seen(await _card(client, world, person)) == (None, []), person


async def test_off_the_card_shows_nothing(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    await instance_values(**{FLAG: False})
    assert _seen(await _card(client, world, "mail")) == (None, [])


# -- the one definition of a company -------------------------------------------------

# closed_schools_of_student as it compiled at 7966d40d, before its body
# became _closed_school_student (BE-397): the extraction changed no SQL.
_BEFORE_BE397 = (
    "SELECT school.id \n"
    "FROM school \n"
    "WHERE school.is_closed IS true AND (EXISTS (SELECT master_profiles.user_id \n"
    "FROM master_profiles \n"
    "WHERE master_profiles.user_id = school.curator_user_id AND "
    "CAST((master_profiles.data[%(data_1)s::TEXT] ->> %(param_1)s::TEXT) AS VARCHAR) "
    "= %(param_2)s::VARCHAR)) AND (EXISTS (SELECT school_member.id \n"
    "FROM school_member \n"
    "WHERE school_member.school_id = school.id AND school_member.user_id = "
    "%(user_id_1)s::UUID AND school_member.kind = %(kind_1)s::VARCHAR))"
)


def test_closed_schools_of_student_compiles_as_before() -> None:
    """M10: the same SQL and the same parameters as before the extraction."""
    person = UUID(int=7)
    compiled = closed_schools_of_student(person).compile(dialect=postgresql.dialect())
    assert str(compiled) == _BEFORE_BE397
    assert compiled.params == {
        "data_1": "account",
        "param_1": "status",
        "param_2": "verified",
        "user_id_1": person,
        "kind_1": "student",
    }


async def test_the_batch_is_the_one_definition_person_by_person(world: dict) -> None:
    """closed_school_names_of_students for everybody at once equals
    closed_schools_of_student asked for each person alone -- the shape a
    column of an outer query would break (gate BE-397). Pair: somebody has
    companies, somebody has none."""
    people = [person["id"] for person in world["people"].values()]
    async with get_session_factory()() as s:
        batch: dict[UUID, list[str]] = {}
        for uid, name in (
            await s.execute(closed_school_names_of_students(people))
        ).all():
            batch.setdefault(uid, []).append(name)
        for uid in people:
            alone = (
                await s.scalars(
                    select(School.name)
                    .where(School.id.in_(closed_schools_of_student(uid)))
                    .order_by(School.name, School.id)
                )
            ).all()
            assert batch.get(uid, []) == list(alone), uid
    assert batch[world["people"]["mail"]["id"]] == [ALPHA, BETA]
    assert world["people"]["none"]["id"] not in batch


async def test_the_setting_is_read_where_it_is_used(
    world: dict,
    instance_values: InstanceValues,
) -> None:
    """No cache: the rule reads the row at the moment of use (BE-360)."""
    people = [world["people"]["mail"]["id"]]
    master = world["master"]["id"]
    async with get_session_factory()() as s:
        await instance_values(**{FLAG: True})
        assert (await client_contacts(s, master, people))[people[0]].email is not None
        await instance_values(**{FLAG: False})
        assert (await client_contacts(s, master, people))[people[0]].email is None
        assert (await read_instance_settings(s)).master_sees_client_email is False
