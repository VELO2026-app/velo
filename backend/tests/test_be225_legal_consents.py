# =============================================================================
# VELO -- BE-225: the consents to the legal documents
# =============================================================================
# telegram_id band: 83040-83119.
#
# The grid is the gate's:
#   1. a consent: first, again, a new version, an old one after it, a
#      document no brand has, the same pair twice in one request;
#   2. what is refused, and that a refusal records nothing;
#   3. who: no sign-in, a switched-off account, a person before the end of the
#      onboarding, an account by e-mail, a user with the master's document;
#   4. nothing else asks for a consent: the onboarding, the application;
#   5. the "deleted" account that comes back; the delete the database refuses;
#   6. the admin's page, its filters, the versions;
#   7. the races, over tests/school_race_harness.py and by hand;
#   8. the forms of an id and a version: one here and in the package's check.
# =============================================================================
import asyncio
import re
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.core.redis import get_redis
from app.modules.auth.service import SESSION_METHOD_REGISTRATION, create_session
from app.modules.legal import service
from app.modules.legal.models import (
    DOCUMENT_PATTERN,
    VERSION_PATTERN,
    LegalConsent,
)
from app.modules.legal.schemas import LegalConsentsRequest
from app.modules.users.models import User, UserRole
from tests.be254_world import admin as make_admin
from tests.be254_world import person
from tests.helpers import auth_headers, band_email, fresh_execute, full_cleanup_range
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 83040, 83119
ANNA, BORIS, CONSOLE, MAILED = 83040, 83041, 83042, 83043

OWN = "/api/v1/users/me/legal-consents"
ADMIN = "/api/v1/admin/legal-consents"
VERSIONS = f"{ADMIN}/versions"

# Of this file alone: the admin's lists are shared by the suite.
TERMS = "t225-terms"
PRIVACY = "t225-privacy"
MASTER = "t225-master-agreement"


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


@pytest.fixture
async def anna(client: AsyncClient) -> dict:
    return await person(client, ANNA, "Anna", "Marsh", username="anna225")


@pytest.fixture
async def boris(client: AsyncClient) -> dict:
    return await person(client, BORIS, "Boris")


@pytest.fixture
async def console(client: AsyncClient) -> dict:
    return await make_admin(client, CONSOLE)


def _body(*pairs: tuple[str, str], language: str = "ru") -> dict:
    return {
        "language": language,
        "documents": [{"document": d, "version": v} for d, v in pairs],
    }


async def _send(client: AsyncClient, who: dict, *pairs, language: str = "ru"):
    body = _body(*pairs, language=language)
    return await client.post(OWN, headers=who["h"], json=body)


async def _rows(user_id: UUID) -> list[LegalConsent]:
    result = await fresh_execute(
        select(LegalConsent)
        .where(LegalConsent.user_id == user_id)
        .order_by(LegalConsent.document, LegalConsent.version)
    )
    return list(result.scalars())


async def _age(user_id: UUID, days: int) -> None:
    """Every consent of the person becomes `days` days older."""
    async with get_session_factory()() as s:
        await s.execute(
            update(LegalConsent)
            .where(LegalConsent.user_id == user_id)
            .values(accepted_at=LegalConsent.accepted_at - timedelta(days=days))
        )
        await s.commit()


def _pairs(answer: dict) -> set[tuple[str, str]]:
    return {(c["document"], c["version"]) for c in answer["consents"]}


# -- 1. a consent -------------------------------------------------------------


async def test_a_consent_is_who_what_which_language_and_when(
    client: AsyncClient, anna: dict, boris: dict,
) -> None:
    before = datetime.now(UTC) - timedelta(seconds=5)
    resp = await _send(client, anna, (TERMS, "0.1"), (PRIVACY, "0.1"), language="uk")
    assert resp.status_code == 200, resp.text
    assert _pairs(resp.json()) == {(TERMS, "0.1"), (PRIVACY, "0.1")}

    rows = await _rows(anna["id"])
    assert [(r.document, r.version, r.language) for r in rows] == [
        (PRIVACY, "0.1", "uk"), (TERMS, "0.1", "uk"),
    ]
    after = datetime.now(UTC) + timedelta(seconds=5)
    assert all(before < r.accepted_at < after for r in rows)

    # The person sees his own and nobody else's.
    assert (await client.get(OWN, headers=anna["h"])).json() == resp.json()
    assert (await client.get(OWN, headers=boris["h"])).json() == {"consents": []}


async def test_the_moment_is_the_servers(client: AsyncClient, anna: dict) -> None:
    body = _body((TERMS, "0.1")) | {"accepted_at": "2020-01-01T00:00:00Z"}
    resp = await client.post(OWN, headers=anna["h"], json=body)
    assert resp.status_code == 422
    assert await _rows(anna["id"]) == []


async def test_again_keeps_the_first_moment_and_language(
    client: AsyncClient, anna: dict,
) -> None:
    await _send(client, anna, (TERMS, "0.1"), language="ru")
    await _age(anna["id"], 3)
    [first] = await _rows(anna["id"])

    resp = await _send(client, anna, (TERMS, "0.1"), (PRIVACY, "0.1"), language="en")
    assert resp.status_code == 200, resp.text
    privacy, terms = await _rows(anna["id"])
    assert (terms.id, terms.accepted_at, terms.language) == (
        first.id, first.accepted_at, "ru",
    )
    # The pair: what was new in the same request is recorded.
    assert (privacy.document, privacy.language) == (PRIVACY, "en")
    # The latest first.
    assert [c["document"] for c in resp.json()["consents"]] == [PRIVACY, TERMS]


async def test_a_new_version_stands_beside_the_old_one(
    client: AsyncClient, anna: dict,
) -> None:
    await _send(client, anna, (TERMS, "0.1"))
    await _send(client, anna, (TERMS, "1.0"))
    assert [r.version for r in await _rows(anna["id"])] == ["0.1", "1.0"]


async def test_an_old_version_after_the_new_one_is_recorded(
    client: AsyncClient, anna: dict,
) -> None:
    """A page opened before a rollout: the person accepted what he saw."""
    await _send(client, anna, (TERMS, "1.0"))
    resp = await _send(client, anna, (TERMS, "0.1"))
    assert resp.status_code == 200
    assert _pairs(resp.json()) == {(TERMS, "0.1"), (TERMS, "1.0")}


async def test_the_same_pair_twice_in_a_request_is_one_row(
    client: AsyncClient, anna: dict,
) -> None:
    resp = await _send(client, anna, (TERMS, "0.1"), (TERMS, "0.1"))
    assert resp.status_code == 200, resp.text
    assert len(await _rows(anna["id"])) == 1


async def test_a_document_no_brand_has_is_recorded(
    client: AsyncClient, anna: dict,
) -> None:
    """The backend does not read the brand's package (service.py, KNOWN
    CEILING): the form is all it knows."""
    resp = await _send(client, anna, ("t225-nobody-has-it", "9999.9999"))
    assert resp.status_code == 200, resp.text
    assert len(await _rows(anna["id"])) == 1


# -- 2. what is refused -------------------------------------------------------


@pytest.mark.parametrize(
    "pair",
    [
        ("", "0.1"), ("Terms", "0.1"), ("1terms", "0.1"), ("-terms", "0.1"),
        ("ter ms", "0.1"), ("условия", "0.1"), ("a" * 65, "0.1"),
        ("terms\n", "0.1"), ("ter\x00ms", "0.1"),
        (TERMS, ""), (TERMS, "1"), (TERMS, "01.0"), (TERMS, "1.00"),
        (TERMS, "1.0.0"), (TERMS, "v1.0"), (TERMS, "10000.0"), (TERMS, "1.0\n"),
        (TERMS, "-1.0"),
    ],
)
async def test_a_wrong_form_records_nothing_of_the_request(
    client: AsyncClient, anna: dict, pair: tuple[str, str],
) -> None:
    resp = await _send(client, anna, (PRIVACY, "0.1"), pair)
    assert resp.status_code == 422, resp.text
    assert await _rows(anna["id"]) == []


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"language": "ru"},
        {"language": "ru", "documents": []},
        {"language": "ru", "documents": None},
        {"documents": [{"document": TERMS, "version": "0.1"}]},
        {"language": None, "documents": [{"document": TERMS, "version": "0.1"}]},
        {"language": "ru", "documents": [{"document": TERMS}]},
        {"language": "ru", "documents": [{"version": "0.1"}]},
        {"language": "ru", "documents": [{"document": TERMS, "version": 0.1}]},
        {
            "language": "ru",
            "documents": [{"document": TERMS, "version": "0.1", "set": "user"}],
        },
        _body(*((TERMS, f"0.{n}") for n in range(21))),
    ],
    ids=[
        "nothing", "no-documents", "empty", "null", "no-language",
        "null-language", "no-version", "no-document", "number", "extra", "21",
    ],
)
async def test_a_body_short_of_something_is_refused(
    client: AsyncClient, anna: dict, body: dict,
) -> None:
    resp = await client.post(OWN, headers=anna["h"], json=body)
    assert resp.status_code == 422, resp.text
    assert await _rows(anna["id"]) == []


async def test_twenty_documents_are_taken(client: AsyncClient, anna: dict) -> None:
    resp = await _send(client, anna, *((TERMS, f"0.{n}") for n in range(20)))
    assert resp.status_code == 200, resp.text
    assert len(await _rows(anna["id"])) == 20


@pytest.mark.parametrize("language", ["de", "", "RU", "ru-RU", "ru\x00"])
async def test_a_language_the_instance_has_not_is_refused(
    client: AsyncClient, anna: dict, language: str,
) -> None:
    resp = await _send(client, anna, (TERMS, "0.1"), language=language)
    assert resp.status_code == 422, resp.text
    assert resp.json()["error"] == "language_unknown"
    assert await _rows(anna["id"]) == []


async def test_a_language_of_velo_the_instance_turned_off_is_refused(
    client: AsyncClient, anna: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "languages", ["ru"])
    assert (await _send(client, anna, (TERMS, "0.1"), language="uk")).status_code == 422
    assert (await _send(client, anna, (TERMS, "0.1"), language="ru")).status_code == 200


async def test_over_thirty_requests_an_hour_wait(
    client: AsyncClient, anna: dict, boris: dict,
) -> None:
    await get_redis().set(f"legal_consents:{anna['id']}", service.SEND_LIMIT - 1, ex=60)
    assert (await _send(client, anna, (TERMS, "0.1"))).status_code == 200
    refused = await _send(client, anna, (TERMS, "0.2"))
    assert refused.status_code == 429
    assert [r.version for r in await _rows(anna["id"])] == ["0.1"]
    # Reading is not counted, and another person has his own count.
    assert (await client.get(OWN, headers=anna["h"])).status_code == 200
    assert (await _send(client, boris, (TERMS, "0.1"))).status_code == 200


# -- 3. who -------------------------------------------------------------------


async def test_without_a_sign_in_there_is_nobody_to_record(client: AsyncClient) -> None:
    """A sign-up by e-mail before its code is this too: there is no account."""
    assert (await client.post(OWN, json=_body((TERMS, "0.1")))).status_code == 401
    assert (await client.get(OWN)).status_code == 401
    assert (await client.get(ADMIN)).status_code == 401
    assert (await client.get(VERSIONS)).status_code == 401


async def test_a_switched_off_account_is_refused(client: AsyncClient) -> None:
    who = await person(client, ANNA, is_active=False)
    assert (await _send(client, who, (TERMS, "0.1"))).status_code == 403
    assert await _rows(who["id"]) == []


async def test_a_person_before_the_end_of_the_onboarding_accepts(
    client: AsyncClient, anna: dict,
) -> None:
    me = (await client.get("/api/v1/users/me", headers=anna["h"])).json()
    assert me["onboarding_completed"] is False
    assert (await _send(client, anna, (TERMS, "0.1"))).status_code == 200


async def test_an_account_by_email_accepts(client: AsyncClient) -> None:
    async with get_session_factory()() as s:
        user = User(
            telegram_id=None,
            first_name="Mail",
            email=band_email(MAILED),
            email_verified_at=datetime.now(UTC),
        )
        s.add(user)
        await s.commit()
        token = await create_session(
            user, method=SESSION_METHOD_REGISTRATION, user_agent=None,
        )
    who = {"id": user.id, "h": auth_headers(token)}
    assert (await _send(client, who, (TERMS, "0.1"))).status_code == 200
    assert len(await _rows(user.id)) == 1


async def test_a_user_accepts_the_masters_document(
    client: AsyncClient, anna: dict,
) -> None:
    """An applicant is not a master yet; the sets are the brand's."""
    assert (await _send(client, anna, (MASTER, "0.1"))).status_code == 200


# -- 4. nothing else asks for a consent ---------------------------------------


async def test_the_onboarding_ends_without_a_consent(
    client: AsyncClient, anna: dict,
) -> None:
    resp = await client.patch(
        "/api/v1/users/me", headers=anna["h"], json={"onboarding_completed": True},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["onboarding_completed"] is True
    assert await _rows(anna["id"]) == []


async def test_an_application_goes_without_a_consent(
    client: AsyncClient, anna: dict,
) -> None:
    resp = await client.post(
        "/api/v1/masters/apply",
        headers=anna["h"],
        json={
            "profile": {
                "display_name": "Anna",
                "email": "anna@example.com",
                "phone": "+380501112233",
            },
            "experience": {"methods": ["breathwork"], "experience_years": 3},
        },
    )
    assert resp.status_code in (200, 201), resp.text
    assert await _rows(anna["id"]) == []


# -- 5. the account that goes and comes back ----------------------------------


async def test_a_deleted_account_comes_back_with_its_consents(
    client: AsyncClient, anna: dict,
) -> None:
    await _send(client, anna, (TERMS, "0.1"))
    await _age(anna["id"], 3)
    [first] = await _rows(anna["id"])
    with pytest.MonkeyPatch.context() as mp:
        async def _none(_user_id: UUID) -> None:
            return None

        mp.setattr("app.modules.mcp.connections.revoke_all_connections", _none)
        gone = await client.delete("/api/v1/users/me", headers=anna["h"])
    assert gone.status_code == 204, gone.text

    back = await person(client, ANNA, "Anna")
    assert back["id"] == anna["id"]
    seen = (await client.get(OWN, headers=back["h"])).json()
    assert _pairs(seen) == {(TERMS, "0.1")}
    assert (await _send(client, back, (TERMS, "0.1"))).status_code == 200
    [row] = await _rows(anna["id"])
    assert (row.id, row.accepted_at) == (first.id, first.accepted_at)


async def test_the_database_refuses_to_delete_a_person_who_accepted(
    client: AsyncClient, anna: dict, boris: dict, db_session: AsyncSession,
) -> None:
    await _send(client, anna, (TERMS, "0.1"))
    with pytest.raises(IntegrityError, match="legal_consents"):
        await db_session.execute(delete(User).where(User.id == anna["id"]))
    await db_session.rollback()
    # The pair: without a consent the row goes.
    await db_session.execute(delete(User).where(User.id == boris["id"]))
    await db_session.rollback()


# -- 6. the admin -------------------------------------------------------------


async def test_the_admin_sees_who_accepted_which_version(
    client: AsyncClient, anna: dict, boris: dict, console: dict,
) -> None:
    await _send(client, anna, (TERMS, "0.1"), language="uk")
    await _age(anna["id"], 5)
    await _send(client, anna, (TERMS, "1.0"))
    await _send(client, boris, (TERMS, "0.1"))

    async def found(**params) -> list[tuple[str, str]]:
        resp = await client.get(ADMIN, headers=console["h"], params=params)
        assert resp.status_code == 200, resp.text
        page = resp.json()
        assert page["total"] == len(page["items"])
        return [(i["user_id"], i["version"]) for i in page["items"]]

    a, b = str(anna["id"]), str(boris["id"])
    # The latest first.
    assert await found(document=TERMS) == [(b, "0.1"), (a, "1.0"), (a, "0.1")]
    assert await found(document=TERMS, version="0.1") == [(b, "0.1"), (a, "0.1")]
    assert await found(document=TERMS, version="1.0") == [(a, "1.0")]
    assert await found(user_id=a) == [(a, "1.0"), (a, "0.1")]
    assert await found(user_id=b, version="1.0") == []
    assert await found(document="t225-none") == []
    assert await found(document=TERMS, version="1") == []
    assert await found(user_id=str(uuid4())) == []

    page = (
        await client.get(
            ADMIN, headers=console["h"], params={"user_id": a, "version": "0.1"},
        )
    ).json()
    [item] = page["items"]
    assert datetime.fromisoformat(item.pop("accepted_at")) < datetime.now(UTC)
    assert item == {
        "document": TERMS,
        "version": "0.1",
        "language": "uk",
        "user_id": a,
        "first_name": "Anna",
        "last_name": "Marsh",
        "email": None,
        "telegram_username": "anna225",
    }


async def test_the_pages_neither_repeat_nor_lose_a_row(
    client: AsyncClient, anna: dict, console: dict,
) -> None:
    """The rows of one request share their moment."""
    await _send(client, anna, *((TERMS, f"0.{n}") for n in range(7)))
    seen = []
    for offset in range(0, 9, 3):
        page = (
            await client.get(
                ADMIN,
                headers=console["h"],
                params={"document": TERMS, "limit": 3, "offset": offset},
            )
        ).json()
        assert (page["total"], page["limit"], page["offset"]) == (7, 3, offset)
        seen += [i["version"] for i in page["items"]]
    assert sorted(seen) == [f"0.{n}" for n in range(7)]
    past = await client.get(
        ADMIN, headers=console["h"], params={"document": TERMS, "offset": 50},
    )
    assert (past.json()["items"], past.json()["total"]) == ([], 7)


@pytest.mark.parametrize(
    "params",
    [
        {"limit": 0}, {"limit": 101}, {"offset": -1}, {"user_id": "x"},
        {"document": "a" * 65}, {"document": "a\x00"}, {"version": "\x00"},
    ],
)
async def test_a_wrong_filter_is_refused(
    client: AsyncClient, console: dict, params: dict,
) -> None:
    resp = await client.get(ADMIN, headers=console["h"], params=params)
    assert resp.status_code == 422, resp.text


async def test_the_versions_somebody_accepted(
    client: AsyncClient, anna: dict, boris: dict, console: dict,
) -> None:
    await _send(client, anna, (TERMS, "1.9"), (PRIVACY, "0.1"))
    await _age(anna["id"], 2)
    await _send(client, anna, (TERMS, "1.10"))
    await _send(client, boris, (TERMS, "1.9"))
    resp = await client.get(VERSIONS, headers=console["h"])
    assert resp.status_code == 200, resp.text
    ours = [v for v in resp.json()["versions"] if v["document"].startswith("t225-")]
    # By document, then by number: 1.10 is newer than 1.9.
    assert [(v["document"], v["version"], v["people"]) for v in ours] == [
        (PRIVACY, "0.1", 1), (TERMS, "1.10", 1), (TERMS, "1.9", 2),
    ]
    oldest = ours[2]
    first = datetime.fromisoformat(oldest["first_accepted_at"])
    last = datetime.fromisoformat(oldest["last_accepted_at"])
    assert last - first > timedelta(days=1)


@pytest.mark.parametrize("path", [ADMIN, VERSIONS])
@pytest.mark.parametrize("role", [UserRole.USER, UserRole.MASTER])
async def test_the_list_is_the_admins(
    client: AsyncClient, console: dict, path: str, role: UserRole,
) -> None:
    who = await person(client, ANNA, role=role)
    assert (await client.get(path, headers=who["h"])).status_code == 403
    assert (await client.get(path, headers=console["h"])).status_code == 200


# -- 7. the races -------------------------------------------------------------


def _request(*pairs: tuple[str, str], language: str = "ru") -> LegalConsentsRequest:
    return LegalConsentsRequest.model_validate(_body(*pairs, language=language))


async def test_race_the_same_consent_twice_at_once_is_one_row(
    anna: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    result = await race(
        monkeypatch,
        holder=lambda s: service.accept(s, anna["id"], _request((TERMS, "0.1"))),
        pause_in=(service, "list_own"),
        rival=lambda s: service.accept(
            s, anna["id"], _request((TERMS, "0.1"), language="en"),
        ),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed, result
    [row] = await _rows(anna["id"])
    assert row.language == "ru"
    # The one who came second is told what stands.
    assert [r.id for r in result.rival.result] == [row.id]


async def test_race_two_orders_of_the_same_documents_do_not_deadlock(
    anna: dict,
) -> None:
    """Both requests are stopped at the middle document, which a third
    transaction holds: in the order they came they would now hold one end
    each and, once released, wait for each other."""
    a, m, z = (TERMS, "0.1"), (TERMS, "0.2"), (TERMS, "0.3")
    factory = get_session_factory()

    async def _accept(*pairs: tuple[str, str]) -> None:
        async with factory() as s:
            await service.accept(s, anna["id"], _request(*pairs))
            await s.commit()

    async def _waiting() -> int:
        async with factory() as s:
            return (
                await s.execute(
                    text(
                        "SELECT count(*) FROM pg_stat_activity WHERE "
                        "wait_event_type = 'Lock' AND query LIKE "
                        "'INSERT INTO legal_consents%'"
                    )
                )
            ).scalar_one()

    async with factory() as blocker:
        await service.accept(blocker, anna["id"], _request(m))
        tasks = []
        for count, order in enumerate(((a, m, z), (z, m, a)), start=1):
            tasks.append(asyncio.create_task(_accept(*order)))
            async with asyncio.timeout(10):
                while True:
                    if await _waiting() >= count:
                        break
                    await asyncio.sleep(0.01)
        await blocker.rollback()
    await asyncio.gather(*tasks)
    assert len(await _rows(anna["id"])) == 3


# -- 8. one form of an id and of a version ------------------------------------


def test_the_forms_are_those_of_the_packages_check() -> None:
    """A document validate-texts lets into a brand is one a person can
    accept, and the other way round."""
    root = Path(__file__).resolve().parents[2]
    lib = (root / "frontend/scripts/lib/texts-package.mjs").read_text(encoding="utf-8")
    assert re.findall(r"^const LEGAL_ID = /(.+)/$", lib, re.M) == [DOCUMENT_PATTERN]
    assert re.findall(r"^const LEGAL_VERSION = /(.+)/$", lib, re.M) == [VERSION_PATTERN]


async def test_the_database_holds_the_same_forms(
    anna: dict, db_session: AsyncSession,
) -> None:
    for values in ({"document": "Terms"}, {"version": "1"}, {"version": "01.0"}):
        db_session.add(
            LegalConsent(
                **{
                    "user_id": anna["id"], "document": TERMS, "version": "0.1",
                    "language": "ru", **values,
                }
            )
        )
        with pytest.raises(IntegrityError, match="ck_legal_consents"):
            await db_session.flush()
        await db_session.rollback()
    count = await fresh_execute(
        select(func.count()).select_from(LegalConsent).where(
            LegalConsent.user_id == anna["id"]
        )
    )
    assert count.scalar_one() == 0
