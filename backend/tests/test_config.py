"""The startup contract of Settings on the deploy machine (BE-192).

Values come from the instance's passport and the machine only (protocol
5.1): a role, two hosts, the channels in transition. What the process cannot
run with is refused at start -- here, by Settings itself, before any request
and before Alembic, which imports the same settings.

Each case builds its own Settings (tests/settings_instance.py) instead of
touching the suite's singleton: the contract is what a fresh process does.
"""

import pytest
from pydantic import ValidationError

from app.core.config import (
    _OPTION_VARS,
    _REQUIRED_NON_EMPTY,
    OPTIONS,
    Settings,
    settings,
)
from app.core.instance_settings import InstanceSettings
from tests.settings_instance import INSTANCE, MISSING, build_settings

# BE-182: the variables of the options (checked while the option is on --
# INSTANCE has every option on) and the option flags.
_OPTION_VAR_NAMES = tuple(n for names in _OPTION_VARS.values() for n in names)
_FLAGS = tuple(f"option_{o}" for o in OPTIONS)


def test_a_valid_instance_starts_and_builds_its_origins(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    s = build_settings(
        monkeypatch, domain_frontend="App.Example.COM", domain_api="api.example.com"
    )
    assert s.frontend_origin == "https://app.example.com"
    assert s.api_origin == "https://api.example.com"
    assert s.server_role == "prod"


@pytest.mark.parametrize("name", [*_REQUIRED_NON_EMPTY, *_OPTION_VAR_NAMES])
@pytest.mark.parametrize("empty", ["", "   "])
def test_an_empty_instance_value_is_refused_by_name(
    monkeypatch: pytest.MonkeyPatch, name: str, empty: str
) -> None:
    """An option's variable is checked while the option is on, and INSTANCE
    has every option on. From BE-310 to BE-312 payments was off in INSTANCE
    (prod refused it) and its variables were checked with it turned on by
    hand; BE-312 removed the refusal and INSTANCE turned payments on."""
    with pytest.raises(ValidationError, match=f"empty: {name.upper()}"):
        build_settings(monkeypatch, **{name: empty})


def test_every_empty_instance_value_is_named_at_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The operator fixes the passport in one pass, not one key per start.

    BE-284: the second key was the Telegram sign-in's client secret, gone
    from velo's passport with the sign-in (comms' login module asks for it
    now); the same claim, with a key of the storage instead -- a required
    key and an option's key, named at once in the order of the fields."""
    with pytest.raises(ValidationError) as refused:
        build_settings(monkeypatch, zoom_sdk_client_id="", storage_secret_key="")
    assert "empty: STORAGE_SECRET_KEY, ZOOM_SDK_CLIENT_ID" in str(refused.value)


@pytest.mark.parametrize(
    "name", [*_REQUIRED_NON_EMPTY, *_OPTION_VAR_NAMES, "server_role", *_FLAGS]
)
def test_an_absent_instance_value_is_refused_by_name(
    monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    with pytest.raises(ValidationError) as refused:
        build_settings(monkeypatch, **{name: MISSING})
    errors = refused.value.errors()
    assert [e["type"] for e in errors] == ["missing"]
    assert errors[0]["loc"] == (name,)


def test_the_required_values_are_exactly_the_fields_without_a_default() -> None:
    """The fields with no default are one list with the emptiness checks:
    a required field left out of them would start on ''. BE-182: the
    variables of an option are checked while it is on (_OPTION_VARS), and
    the option flags and the role are checked by their own form -- so is the
    currency (BE-295), by its closed list, which refuses '' too -- the
    time zone (BE-246), by the names core/timezones.py stores, which refuse
    '' too. Before BE-246 the set held no time zone: the instance had none.
    From BE-302 to BE-360 it held the platform's share, and from BE-245 to
    BE-360 the deadline of a late cancel: BE-360 moved both, and the support
    language, to the instance's settings (test_the_instance_settings_are_no
    _field)."""
    no_default = {
        name for name, f in Settings.model_fields.items() if f.is_required()
    }
    assert no_default == {
        *_REQUIRED_NON_EMPTY,
        *_OPTION_VAR_NAMES,
        "server_role",
        "currency",
        "timezone",
        *_FLAGS,
    }


@pytest.mark.parametrize(
    "role", ["development", "production", "staging", "TEST", ""]
)
def test_a_role_outside_the_passport_is_refused(
    monkeypatch: pytest.MonkeyPatch, role: str
) -> None:
    with pytest.raises(ValidationError, match="server_role"):
        build_settings(monkeypatch, server_role=role)


# BE-325: the domain of comms-auth too -- the issuer and the metadata's
# authorization server are built from it.
@pytest.mark.parametrize("name", ["domain_frontend", "domain_api", "domain_auth"])
@pytest.mark.parametrize(
    "value",
    [
        "https://app.example.com",
        "app.example.com:443",
        "app.example.com/",
        "app.example.com/path",
        "user@app.example.com",
        " app.example.com",
        "app..example.com",
        "-app.example.com",
        "app_example.com",
        "*.example.com",
    ],
)
def test_a_domain_that_is_not_a_host_is_refused(
    monkeypatch: pytest.MonkeyPatch, name: str, value: str
) -> None:
    with pytest.raises(ValidationError, match=f"{name.upper()}=.* is not a host"):
        build_settings(monkeypatch, **{name: value})


@pytest.mark.parametrize("role", ["test", "preview", "prod"])
def test_no_role_runs_the_zoom_stub(
    monkeypatch: pytest.MonkeyPatch, role: str
) -> None:
    """Owner ruling (BE-192): real Zoom on every instance. No environment
    variable reaches the stub -- the suite's own switch is a private
    attribute (conftest.py)."""
    for name in ("ZOOM_STUB", "_ZOOM_STUB", "ALLOW_ZOOM_STUB"):
        monkeypatch.setenv(name, "true")
    s = build_settings(monkeypatch, server_role=role)
    assert s.is_zoom_stub is False
    assert s.is_zoom_sdk_configured is True
    # Pair: the suite's singleton has the stub on, so the attribute is live.
    assert settings.is_zoom_stub is True


@pytest.mark.parametrize("role", ["test", "preview", "prod"])
def test_debug_logging_is_refused_on_every_role(
    monkeypatch: pytest.MonkeyPatch, role: str
) -> None:
    with pytest.raises(ValidationError, match="DEBUG is not allowed"):
        build_settings(monkeypatch, server_role=role, log_level="DEBUG")


@pytest.mark.parametrize(
    "removed",
    [
        "app_env",
        "secret_key",
        "allow_stripe_stub",
        "allow_zoom_stub",
        "cors_origins",
        "public_link_base",
        "mcp_oauth_issuer_url",
        "transcription_daily_limit",
        "support_spam_retention_days",
        "telegram_link_domain",
        "mcp_oauth_cimd_allowed_hosts",
        # BE-325: velo's OAuth server and the option mcp went.
        "option_mcp",
        "mcp_oauth_access_ttl_seconds",
        "mcp_oauth_code_ttl_seconds",
        "mcp_oauth_request_ttl_seconds",
        "mcp_oauth_register_per_source",
        "mcp_oauth_register_window_seconds",
        "mcp_oauth_cimd_cache_seconds",
        "mcp_oauth_cimd_max_bytes",
        "mcp_oauth_cimd_timeout_seconds",
        "postgres_db",
        "postgres_user",
        "postgres_password",
        # BE-184: voice goes through comms, the provider's key left with it.
        "openrouter_api_key",
        "openrouter_transcribe_model",
        "openrouter_http_timeout_seconds",
        # BE-296: Stripe and the top-up stub left velo whole; top-up limits
        # come from velpay per payment channel.
        "stripe_secret_key",
        "stripe_webhook_secret",
        "stripe_success_url",
        "stripe_cancel_url",
        "min_topup_cents",
        "max_topup_cents",
    ],
)
def test_a_removed_key_is_no_field(removed: str) -> None:
    """Removed whole (BE-192, BE-184, BE-296), not left as a fallback.
    Pair: the field list is the real one -- it has the fields BE-192 added."""
    assert removed not in Settings.model_fields
    assert {"server_role", "domain_frontend", "domain_api"} <= set(
        Settings.model_fields
    )


def test_the_instance_settings_are_no_field() -> None:
    """BE-360: every value of the instance's settings left this class whole
    -- the three params of the passport (platform_share_percent,
    cancellation_deadline_hours, support_language) and the code's knobs --
    with no fallback here. Pair: the store has them, 39 columns besides its
    id and its time of change.

    BE-360 left 27 there, and 27 was right then; BE-307 added
    package_max_sessions (migration be307a1b2c3d, an admin's value too,
    ruling 35), so the row held 28; BE-397 added master_sees_client_email
    (migration be397a1b2c3d, ruling 76), so it held 29, and 29 was right
    until BE-314 and BE-393 added master_topics_enabled and
    master_gender_enabled (migration be314a1b2c3d, rulings 77, 78): 31,
    and 31 was right until BE-390 added master_sees_client_request
    (migration be390a1b2c3d, ruling 77): 32, and 32 was right until BE-409
    added support_translation_daily_limit and bio_translation_daily_versions
    (migration be409a1b2c3d): 34, and 34 was right until BE-338
    added education_document_required and education_documents_public
    (migration be137a1b2c3d, ruling 92): 36, and 36 was right until BE-372
    added meeting_platform_start (migration be372a1b2c3d): 37, and 37 was right
    until BE-319 and BE-374 added late_master_change_requires_reason and
    closed_practice_reveals_master (migration be319a1b2c3d, rulings 92, 98):
    39 -- none of them a field of Settings."""
    stored = set(InstanceSettings.__table__.columns.keys()) - {"id", "updated_at"}
    assert len(stored) == 39
    assert stored.isdisjoint(Settings.model_fields)


@pytest.mark.parametrize("value", ["", "primer-switched-off"])
def test_velpays_seams_are_not_checked_with_payments_off(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    """BE-310: with payments off velpay is not installed and the machine
    passes its literal for its seams -- empty or the literal, velo starts.
    The pair: on, an empty one is refused by name
    (test_an_empty_instance_value_is_refused_by_name), and all three set,
    velo starts."""
    s = build_settings(
        monkeypatch,
        option_payments="false",
        velpay_url=value,
        velpay_invoice_key=value,
        velpay_api_key=value,
    )
    assert not s.option_on("payments")
    assert build_settings(monkeypatch).option_on("payments")


def test_instance_fixture_is_complete() -> None:
    """INSTANCE names every required field, so a case that drops one key
    tests that key alone."""
    required = {n for n, f in Settings.model_fields.items() if f.is_required()}
    assert required <= set(INSTANCE)


# ---------------------------------------------------------------------------
# BE-44: the application's Redis client carries socket timeouts
# ---------------------------------------------------------------------------


async def test_app_redis_client_carries_socket_timeouts() -> None:
    """Asserted on the client init_redis() really builds, down to the
    connection object its pool makes -- not on the kwargs passed to a
    factory. Without the timeouts a hung Redis held every authenticated
    request for ever. Pair: the values are set (not None) and are the
    settings, so a default of "no timeout" cannot pass."""
    from app.core import redis as core_redis

    previous = core_redis._redis_client
    try:
        await core_redis.init_redis()
        client = core_redis.get_redis()
        assert client is not previous
        conn = client.connection_pool.make_connection()
        assert conn.socket_connect_timeout is not None
        assert conn.socket_timeout is not None
        assert conn.socket_connect_timeout == (
            settings.redis_socket_connect_timeout_seconds
        )
        assert conn.socket_timeout == settings.redis_socket_timeout_seconds
    finally:
        # Close the probe client and put the suite's own client back. Not
        # monkeypatch: it would restore, at teardown, the value seen at the
        # time of setattr -- None, after close_redis -- and leave the rest
        # of the session without Redis.
        await core_redis.close_redis()
        core_redis._redis_client = previous


# -- BE-193: the storage's URL -------------------------------------------------


@pytest.mark.parametrize(
    "endpoint",
    ["http://velo-storage-velo-storage:9000", "https://store.example.com:443"],
)
def test_the_storage_endpoint_is_a_url_of_host_and_port(
    endpoint: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = build_settings(monkeypatch, storage_endpoint=endpoint)
    assert s.storage_endpoint == endpoint


@pytest.mark.parametrize(
    "endpoint",
    [
        "velo-storage-velo-storage:9000",  # compose without its scheme
        "ftp://h:21",
        "http://h",  # no port
        "http://:9000",
        "http://h:9000/",
        "http://h:9000/x",
        "http://h:9000?q",
        "http://h:9000?",
        "http://h:9000#f",
        "http://u:p@h:9000",
        "http://h:99999",
        "http://h:port",
    ],
)
def test_a_storage_endpoint_of_another_form_is_refused(
    endpoint: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    with pytest.raises(ValidationError, match="STORAGE_ENDPOINT"):
        build_settings(monkeypatch, storage_endpoint=endpoint)
