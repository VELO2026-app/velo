"""BE-390: the client's request -- written by him, seen by his master.

Owner's ruling 77 (21.12): what a client comes with is picked from the
instance's list of topics (BE-314) plus his own words. The request lives in
users.credentials (request_topic_ids, request_text), written by
PATCH /users/me through the one rule of topics (topics/service.py
resolve_topic_ids): only shown topics, a hidden one he holds is carried
over, a repeat counts once; the text is trimmed, 1000 at most after the
trim, never a NUL; an empty answer removes its key. The sewn goals went
whole -- field, key and the stored data (migration be390a1b2c3d).

A master sees the request -- the SHOWN topics in the list's order and the
words -- of a person who has booked with him at least once, under its own
setting master_sees_client_request, apart from the email's
(bookings/client_contacts.py): at the participants of his session and on
his client's card; null otherwise, or when nothing of it is left to see.

Band 82280-82319 (plan, rule 6).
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
from sqlalchemy import delete, event, select, text, update
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_engine, get_session_factory
from app.modules.bookings.client_contacts import booked_with, client_contacts
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.masters.groups_models import MasterStudentJoin
from app.modules.masters.models import MasterProfile
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.topics.models import Topic
from app.modules.users.models import User, UserRole
from tests.helpers import (
    InstanceValues,
    auth_headers,
    full_cleanup_range,
    instance_value,
    login_user,
)

_TID_MIN = 82280
_TID_MAX = 82319

ME = "/api/v1/users/me"
APP_SETTINGS = "/api/v1/settings"
ADMIN_SETTINGS = "/api/v1/admin/settings"
REQUEST = "master_sees_client_request"
EMAIL = "master_sees_client_email"

_REVISION = (
    Path(__file__).resolve().parent.parent
    / "migrations/versions/2026_12_21_be390a1b2c3d_client_request.py"
)

# Every topic of this file is labelled so; the cleanup takes only these.
TOPIC_PREFIX = "T390 "
TAG = uuid4().hex[:8]


async def _clean(session: AsyncSession) -> None:
    await full_cleanup_range(session, _TID_MIN, _TID_MAX, delete_users=True)
    await session.execute(delete(Topic).where(Topic.label.like(f"{TOPIC_PREFIX}%")))
    await session.commit()


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await _clean(db_session)
    yield
    await _clean(db_session)


# -- the world ------------------------------------------------------------------


async def _person(client: AsyncClient, n: int, *, role: UserRole | None = None) -> dict:
    auth = await login_user(client, telegram_id=_TID_MIN + n, first_name=f"P{n}")
    uid = UUID(auth["user"]["id"])
    if role is not None:
        async with get_session_factory()() as s:
            user = await s.get(User, uid)
            user.role = role.value
            if role is UserRole.MASTER:
                s.add(
                    MasterProfile(
                        user_id=uid,
                        data={"account": {"status": "verified"}, "profile": {}},
                    )
                )
            await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


async def _topic(name: str, *, order: int = 0, shown: bool = True) -> str:
    async with get_session_factory()() as s:
        row = Topic(
            label=f"{TOPIC_PREFIX}{name} {TAG}", display_order=order, is_active=shown
        )
        s.add(row)
        await s.commit()
        return str(row.id)


async def _show(topic_id: str, shown: bool) -> None:
    async with get_session_factory()() as s:
        await s.execute(
            update(Topic).where(Topic.id == UUID(topic_id)).values(is_active=shown)
        )
        await s.commit()


async def _credentials(person: dict) -> dict:
    async with get_session_factory()() as s:
        return (
            await s.execute(select(User.credentials).where(User.id == person["id"]))
        ).scalar_one()


async def _put_credentials(person: dict, **keys: object) -> None:
    """A blob edited by hand, past the API (the tolerant reading's case)."""
    async with get_session_factory()() as s:
        user = await s.get(User, person["id"])
        user.set_jsonb("credentials", {**(user.credentials or {}), **keys})
        await s.commit()


async def _patch(client: AsyncClient, person: dict, **body: object):
    return await client.patch(ME, headers=person["h"], json=body)


async def _ask(client: AsyncClient, person: dict, **body: object) -> dict:
    resp = await _patch(client, person, **body)
    assert resp.status_code == 200, resp.text
    return resp.json()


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
async def topics() -> dict[str, str]:
    """Three shown topics made in an order that is not the list's (the
    list's: anxiety, sleep, burnout), and a hidden one."""
    return {
        "sleep": await _topic("Sleep", order=2),
        "anxiety": await _topic("Anxiety", order=1),
        "burnout": await _topic("Burnout", order=3),
        "hidden": await _topic("Hidden", order=0, shown=False),
    }


@pytest.fixture
async def world(client: AsyncClient, topics: dict[str, str]) -> dict:
    """A master, his session, and people with requests:
      - `both`: sleep, anxiety and words -- booked on the session;
      - `words`: words only -- attended the session;
      - `none`: no request -- booked on the session;
      - `hidden_only`: the hidden topic only -- booked on the session;
      - `hidden_words`: the hidden topic and words -- pending on the session;
      - `cancelled`: a request; his only booking with the master cancelled;
      - `joined`: a request; joined by the master's link, never booked.
    The hidden topic is put while shown and hidden after, as an admin
    would."""
    master = await _person(client, 1, role=UserRole.MASTER)
    people = {
        name: await _person(client, 10 + i)
        for i, name in enumerate(
            (
                "both",
                "words",
                "none",
                "hidden_only",
                "hidden_words",
                "cancelled",
                "joined",
            )
        )
    }
    await _show(topics["hidden"], True)
    await _ask(
        client,
        people["both"],
        request_topic_ids=[topics["sleep"], topics["anxiety"]],
        request_text="  Сплю плохо  ",
    )
    await _ask(client, people["words"], request_text="Хочу попробовать")
    await _ask(client, people["hidden_only"], request_topic_ids=[topics["hidden"]])
    await _ask(
        client,
        people["hidden_words"],
        request_topic_ids=[topics["hidden"]],
        request_text="Свои слова",
    )
    for name in ("cancelled", "joined"):
        await _ask(client, people[name], request_topic_ids=[topics["burnout"]])
    await _show(topics["hidden"], False)

    session = await _practice(master)
    await _book(session, people["both"])
    await _book(session, people["words"], BookingStatus.ATTENDED)
    await _book(session, people["none"])
    await _book(session, people["hidden_only"])
    await _book(session, people["hidden_words"], BookingStatus.PENDING)
    await _book(await _practice(master), people["cancelled"], BookingStatus.CANCELLED)
    async with get_session_factory()() as s:
        s.add(
            MasterStudentJoin(
                master_id=master["id"], student_user_id=people["joined"]["id"]
            )
        )
        await s.commit()
    return {
        "master": master,
        "people": people,
        "session": session,
        "topics": topics,
        "admin": await _person(client, 0, role=UserRole.ADMIN),
    }


async def _attendance(client: AsyncClient, world: dict, practice: UUID) -> dict:
    resp = await client.get(
        f"/api/v1/practices/{practice}/attendance", headers=world["master"]["h"]
    )
    assert resp.status_code == 200, resp.text
    return {UUID(item["user_id"]): item for item in resp.json()["items"]}


async def _card(client: AsyncClient, world: dict, name: str) -> dict:
    uid = world["people"][name]["id"]
    resp = await client.get(
        f"/api/v1/masters/me/students/{uid}", headers=world["master"]["h"]
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def _refs(world: dict, *names: str) -> list[str]:
    return [world["topics"][name] for name in names]


def _topic_ids(request: dict | None) -> list[str] | None:
    return None if request is None else [t["id"] for t in request["topics"]]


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


async def test_the_setting_starts_off_and_the_admin_turns_it_on(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    """Start false (the migration's); GET /settings answers it to anyone
    signed in, the admin's PATCH changes it, and the next request sees it."""
    assert await instance_value(REQUEST) is False
    person = world["people"]["none"]
    assert (await client.get(APP_SETTINGS, headers=person["h"])).json()[
        REQUEST
    ] is False
    await instance_values(**{REQUEST: False})  # put back at teardown
    resp = await client.patch(
        ADMIN_SETTINGS, json={REQUEST: True}, headers=world["admin"]["h"]
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()[REQUEST] is True
    assert (await client.get(APP_SETTINGS, headers=person["h"])).json()[REQUEST] is True


# -- the migration ----------------------------------------------------------------


async def test_the_migration_deletes_the_goals_and_nothing_else(
    client: AsyncClient,
) -> None:
    """M10, M11. On a set -- the goals with their neighbours (phone, bio,
    birth date, the onboarding flag, the request), the goals alone, the
    custom text alone, no goals with neighbours, an empty blob -- up takes
    exactly "goals" and "goals_custom" away and leaves every other key as
    it was; down drops the setting's column and does NOT bring the goals
    back; up again is the same. In one transaction rolled back: the suite's
    base is not touched."""
    spec = spec_from_file_location("be390", _REVISION)
    rev = module_from_spec(spec)
    spec.loader.exec_module(rev)
    assert (rev.revision, rev.down_revision) == ("be390a1b2c3d", "be365a1b2c3d")

    neighbours = {
        "phone": "+380 44 000 00 00",
        "bio": "о себе",
        "birth_date": "2000-01-01",
        "onboarding_completed": True,
        "request_text": "слова",
    }
    blobs = {
        "with_neighbours": {
            **neighbours,
            "goals": ["less_anxiety", "custom"],
            "goals_custom": "своё",
        },
        "goals_only": {"goals": []},
        "custom_only": {"goals_custom": ""},
        "no_goals": dict(neighbours),
        "empty": {},
    }
    ids: dict[str, UUID] = {}
    for n, (name, blob) in enumerate(blobs.items(), start=30):
        person = await _person(client, n)
        async with get_session_factory()() as s:
            user = await s.get(User, person["id"])
            # The sign-in's own keys stay in the blob: they are neighbours too.
            user.set_jsonb("credentials", {**(user.credentials or {}), **blob})
            await s.commit()
            ids[name] = person["id"]
    before = {}
    async with get_session_factory()() as s:
        for name, uid in ids.items():
            before[name] = (await s.get(User, uid)).credentials

    column = (
        "SELECT column_default FROM information_schema.columns "
        "WHERE table_name = 'instance_settings' AND column_name = :name"
    )
    read = "SELECT id, credentials FROM users WHERE id = ANY(:ids)"

    def blobs_now(conn) -> dict[UUID, dict]:
        return dict(conn.execute(text(read), {"ids": list(ids.values())}).all())

    def steps(conn) -> list:
        with Operations.context(MigrationContext.configure(conn)):
            rev.downgrade()
            gone = conn.execute(text(column), {"name": REQUEST}).all()
            rev.upgrade()
            after_up = blobs_now(conn)
            start = conn.execute(text(f"SELECT {REQUEST} FROM instance_settings")).all()
            default = conn.execute(text(column), {"name": REQUEST}).all()
            rev.downgrade()
            after_down = blobs_now(conn)
            rev.upgrade()
            again = blobs_now(conn)
            return [gone, after_up, start, default, after_down, again]

    async with get_engine().connect() as conn:
        tx = await conn.begin()
        try:
            gone, after_up, start, default, after_down, again = await conn.run_sync(
                steps
            )
        finally:
            await tx.rollback()

    assert gone == []
    assert start == [(False,)]
    assert default == [(None,)]
    for name, uid in ids.items():
        expected = {
            k: v for k, v in before[name].items() if k not in ("goals", "goals_custom")
        }
        assert after_up[uid] == expected, name
        assert after_down[uid] == expected, name  # down does not restore
        assert again[uid] == expected, name
    # The pair: the set did hold goals before, and a neighbour after.
    assert "goals" in before["with_neighbours"]
    assert "goals_custom" in before["custom_only"]
    assert after_up[ids["with_neighbours"]]["bio"] == "о себе"


# -- the writer ------------------------------------------------------------------


async def test_a_new_person_has_no_request_and_no_goals(client: AsyncClient) -> None:
    person = await _person(client, 20)
    body = (await client.get(ME, headers=person["h"])).json()
    assert body["request_topic_ids"] == []
    assert body["request_text"] is None
    assert "goals" not in body and "goals_custom" not in body


async def test_the_shown_topics_and_the_trimmed_words_are_stored(
    client: AsyncClient, topics: dict[str, str]
) -> None:
    """A repeat counts once; the words are trimmed; the answer and the
    next GET say the same; the blob holds UUID strings and the words."""
    person = await _person(client, 20)
    body = await _ask(
        client,
        person,
        request_topic_ids=[topics["sleep"], topics["anxiety"], topics["sleep"]],
        request_text="  Сплю плохо\n",
    )
    assert body["request_topic_ids"] == [topics["sleep"], topics["anxiety"]]
    assert body["request_text"] == "Сплю плохо"
    again = (await client.get(ME, headers=person["h"])).json()
    assert again["request_topic_ids"] == body["request_topic_ids"]
    stored = await _credentials(person)
    assert stored["request_topic_ids"] == [topics["sleep"], topics["anxiety"]]
    assert stored["request_text"] == "Сплю плохо"


async def test_a_hidden_topic_is_refused_and_nothing_of_the_patch_is_written(
    client: AsyncClient, topics: dict[str, str]
) -> None:
    """M6: a hidden id -> 422 topic_unavailable naming it; the birth date
    and the flag sent along are not written either. An unknown id the same."""
    person = await _person(client, 20)
    unknown = str(uuid4())
    resp = await _patch(
        client,
        person,
        request_topic_ids=[topics["sleep"], topics["hidden"], unknown],
        birth_date="2000-01-01",
        onboarding_completed=True,
    )
    assert resp.status_code == 422, resp.text
    assert resp.json()["error"] == "topic_unavailable"
    assert set(resp.json()["topic_ids"]) == {topics["hidden"], unknown}
    stored = await _credentials(person)
    assert "request_topic_ids" not in stored
    assert "birth_date" not in stored
    assert not stored.get("onboarding_completed")


@pytest.mark.parametrize(
    "value",
    [["not-a-uuid"], "x", [1]],
)
async def test_a_topic_id_that_is_no_uuid_is_refused(
    client: AsyncClient, value: object
) -> None:
    person = await _person(client, 20)
    resp = await _patch(client, person, request_topic_ids=value)
    assert resp.status_code == 422, resp.text
    assert "request_topic_ids" not in await _credentials(person)


async def test_at_most_a_hundred_ids_in_one_save(
    client: AsyncClient, topics: dict[str, str]
) -> None:
    """100 is the bound (TOPICS_PER_SAVE): 100 ids pass -- one repeated,
    so one is stored -- and 101 are refused."""
    person = await _person(client, 20)
    body = await _ask(client, person, request_topic_ids=[topics["sleep"]] * 100)
    assert body["request_topic_ids"] == [topics["sleep"]]
    resp = await _patch(client, person, request_topic_ids=[topics["sleep"]] * 101)
    assert resp.status_code == 422, resp.text


async def test_an_empty_list_takes_off_the_shown_topics_and_keeps_the_hidden(
    client: AsyncClient, topics: dict[str, str]
) -> None:
    """M7: [] takes off every SHOWN topic; a hidden one he holds stays and
    comes back when shown again. With nothing left the key goes."""
    person = await _person(client, 20)
    await _show(topics["hidden"], True)
    await _ask(client, person, request_topic_ids=[topics["sleep"], topics["hidden"]])
    await _show(topics["hidden"], False)

    body = await _ask(client, person, request_topic_ids=[])
    assert body["request_topic_ids"] == [topics["hidden"]]
    # A new pick keeps the hidden one too.
    body = await _ask(client, person, request_topic_ids=[topics["burnout"]])
    assert body["request_topic_ids"] == [topics["burnout"], topics["hidden"]]

    other = await _person(client, 21)
    await _ask(client, other, request_topic_ids=[topics["sleep"]])
    body = await _ask(client, other, request_topic_ids=[])
    assert body["request_topic_ids"] == []
    assert "request_topic_ids" not in await _credentials(other)


async def test_blank_words_remove_the_text_and_the_bound_counts_after_the_trim(
    client: AsyncClient,
) -> None:
    """M8, M9: "" and blanks remove the key; 1000 characters with blanks
    around pass, trimmed; 1001 after the trim are refused; a NUL is
    refused (Postgres refuses it in JSONB)."""
    person = await _person(client, 20)
    await _ask(client, person, request_text="слова")
    for blank in ("", "   \n "):
        await _ask(client, person, request_text="слова")
        body = await _ask(client, person, request_text=blank)
        assert body["request_text"] is None
        assert "request_text" not in await _credentials(person)

    body = await _ask(client, person, request_text="  " + "я" * 1000 + "  ")
    assert body["request_text"] == "я" * 1000
    for bad in ("я" * 1001, "  " + "я" * 1001, "до\x00после"):
        resp = await _patch(client, person, request_text=bad)
        assert resp.status_code == 422, resp.text
    assert (await _credentials(person))["request_text"] == "я" * 1000


async def test_null_or_absent_leaves_the_request_as_it_is(
    client: AsyncClient, topics: dict[str, str]
) -> None:
    person = await _person(client, 20)
    await _ask(
        client, person, request_topic_ids=[topics["sleep"]], request_text="слова"
    )
    for body in ({"request_topic_ids": None, "request_text": None}, {"bio": "x"}):
        got = await _ask(client, person, **body)
        assert got["request_topic_ids"] == [topics["sleep"]]
        assert got["request_text"] == "слова"


async def test_a_hand_edited_blob_is_read_tolerantly_and_written_over(
    client: AsyncClient, topics: dict[str, str]
) -> None:
    """Like phone / bio: a value of the wrong shape is skipped, the GET does
    not 500; the writer reads what it holds the same way."""
    person = await _person(client, 20)
    good = topics["sleep"]
    await _put_credentials(
        person,
        request_topic_ids=["junk", 7, good, None, good],
        request_text=["not", "a", "string"],
    )
    body = (await client.get(ME, headers=person["h"])).json()
    assert body["request_topic_ids"] == [good]
    assert body["request_text"] is None

    await _put_credentials(person, request_topic_ids={"a": 1}, request_text="")
    body = (await client.get(ME, headers=person["h"])).json()
    assert body["request_topic_ids"] == []
    assert body["request_text"] is None

    await _put_credentials(person, request_topic_ids=["junk"])
    body = await _ask(client, person, request_topic_ids=[topics["anxiety"]])
    assert body["request_topic_ids"] == [topics["anxiety"]]


# -- what the master sees -----------------------------------------------------------


@pytest.mark.parametrize(
    ("email_on", "request_on"),
    [(False, False), (True, False), (False, True), (True, True)],
)
async def test_each_setting_opens_only_its_own(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
    email_on: bool,
    request_on: bool,
) -> None:
    """M1, M4: the request under its own setting only, the email under its
    own -- every combination, the same page."""
    await instance_values(**{EMAIL: email_on, REQUEST: request_on})
    item = (await _attendance(client, world, world["session"]))[
        world["people"]["both"]["id"]
    ]
    if request_on:
        assert item["request"] is not None
        assert item["request"]["text"] == "Сплю плохо"
    else:
        assert item["request"] is None


async def test_the_participants_show_the_shown_topics_in_the_lists_order(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    """M3: only shown topics, {id, label}, in the list's order (anxiety
    before sleep, picked the other way round); a hidden topic alone is
    nothing to see (null) and with words it leaves the words."""
    await instance_values(**{REQUEST: True, EMAIL: False})
    p = world["people"]
    items = await _attendance(client, world, world["session"])
    both = items[p["both"]["id"]]["request"]
    assert _topic_ids(both) == _refs(world, "anxiety", "sleep")
    assert set(both["topics"][0]) == {"id", "label"}
    assert both["topics"][0]["label"] == f"{TOPIC_PREFIX}Anxiety {TAG}"
    assert items[p["words"]["id"]]["request"] == {
        "topics": [],
        "text": "Хочу попробовать",
    }
    assert items[p["none"]["id"]]["request"] is None
    assert items[p["hidden_only"]["id"]]["request"] is None
    assert items[p["hidden_words"]["id"]]["request"] == {
        "topics": [],
        "text": "Свои слова",
    }
    # Shown again, the hidden topic comes back to the master's view.
    await _show(world["topics"]["hidden"], True)
    items = await _attendance(client, world, world["session"])
    assert _topic_ids(items[p["hidden_only"]["id"]]["request"]) == _refs(
        world, "hidden"
    )


async def test_the_card_shows_the_request_of_one_who_booked_and_no_other(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    """M2: a cancelled booking is "booked at least once" -- the card shows
    his request; one who joined by the master's link only and never
    booked -- null, though his card opens."""
    await instance_values(**{REQUEST: True})
    cancelled = await _card(client, world, "cancelled")
    assert _topic_ids(cancelled["request"]) == _refs(world, "burnout")
    assert cancelled["request"]["text"] is None
    assert (await _card(client, world, "joined"))["request"] is None
    both = await _card(client, world, "both")
    assert _topic_ids(both["request"]) == _refs(world, "anxiety", "sleep")

    await instance_values(**{REQUEST: False})
    assert (await _card(client, world, "cancelled"))["request"] is None


async def test_the_rule_answers_every_person_asked_once(
    world: dict,
    instance_values: InstanceValues,
) -> None:
    """client_contacts directly: a person twice is answered once; one who
    never booked -- nothing; booked_with names who booked, a cancelled
    booking included, and asks nothing for no people."""
    await instance_values(**{REQUEST: True})
    p = world["people"]
    master = world["master"]["id"]
    asked = [p["both"]["id"], p["joined"]["id"], p["both"]["id"], p["cancelled"]["id"]]
    async with get_session_factory()() as s:
        seen = await client_contacts(s, master, asked)
        assert list(seen) == [p["both"]["id"], p["joined"]["id"], p["cancelled"]["id"]]
        assert seen[p["joined"]["id"]].request is None
        assert seen[p["cancelled"]["id"]].request is not None
        assert await booked_with(s, master, asked) == {
            p["both"]["id"],
            p["cancelled"]["id"],
        }
        with _statements() as sent:
            assert await booked_with(s, master, []) == set()
        assert sent == []


async def test_the_page_costs_five_queries_whatever_its_size(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    """M5: with both settings on, the rule asks five times for a page -- the
    settings, who booked, the people, their companies, the topics' labels --
    for one person with topics as for four; never per person."""
    await instance_values(**{REQUEST: True, EMAIL: True})
    p = world["people"]
    topics = world["topics"]
    master = world["master"]["id"]
    four = [await _person(client, 40 + i) for i in range(4)]
    for i, person in enumerate(four):
        await _ask(
            client,
            person,
            request_topic_ids=[topics["sleep"], topics["burnout"]][: 1 + i % 2],
            request_text=f"слова {i}",
        )
        await _book(world["session"], person)
    async with get_session_factory()() as s:
        with _statements() as one:
            seen = await client_contacts(s, master, [p["both"]["id"]])
        assert seen[p["both"]["id"]].request is not None
    async with get_session_factory()() as s:
        with _statements() as many:
            seen = await client_contacts(s, master, [x["id"] for x in four])
        assert all(seen[x["id"]].request is not None for x in four)
    assert len(one) == len(many) == 5
