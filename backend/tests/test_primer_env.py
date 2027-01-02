"""What the deploy machine passes to the backend == what the backend reads
(BE-192).

pydantic-settings looks up each field of Settings in the environment and
ignores every other variable -- extra='forbid' guards only a .env file,
which no longer exists. So a key compose passes that Settings does not read
(a typo, a key renamed on one side only) would be dropped without a word,
and a field nobody passes would refuse the start only on a server. The
three statements below catch both in CI, from the two files the machine
reads: compose's `app.environment` and primer.yaml's `env`.

BE-190 fix: CI builds Settings too, from backend/ci.env -- invented values
for every required key except the connection addresses. Three more
statements keep that file whole and keep both CI places reading it, so a
required key cannot be added to Settings and forgotten in CI again.

BE-193: one more statement holds the storage stack's root login as a
constant of docker-compose.storage.yml, not a value of primer.yaml's env.
BE-194 part 2: one more holds the frontend's instance values -- the
languages and the flag of every option -- against primer.yaml.
BE-193 part 2a: the point of velo-storage reaches the app, what velo
provides is what /health names, and each CI place passes its own.
BE-193 part 2b: velo-storage-init is the stack's job, and the storage's
secrets are of one minted form, in CI too.
BE-207: the slot `texts` against the frontend that reads it.
BE-194: comms' profile, data of the machine, against the tree and ci.env.
BE-218: the skin's slot against the generation the frontend reads.
BE-194 part 6: the lock on comms v4.0.0 and the bot's token by its seam.
BE-194 (v0.1.0): the frontend's types by the product's commands.
BE-194 part 10: the machine's test run -- its Redis, the environment it builds
Settings from, and CI that must have its storage.
BE-194 part 11: the skin's build place is where the frontend's build reads it.

The files are read from the repository root -- in the test image they are
at /, where Path(__file__).resolve().parents[2] lands from /app/tests
(backend/Dockerfile, stage `test`).
"""

import json
import os
import re
import subprocess
import sys
from pathlib import Path, PurePosixPath
from urllib.parse import urlsplit

import pytest
import yaml

import tests as tests_package
from app.core import report
from app.core.config import Settings
from app.core.i18n import SUPPORTED_LANGUAGES
from app.modules.stream.connections import CONNECTIONS_FILE, _spec, connector_names

ROOT = Path(__file__).resolve().parents[2]
COMPOSE = ROOT / "docker-compose.yml"
STORAGE_COMPOSE = ROOT / "docker-compose.storage.yml"
PRIMER = ROOT / "primer.yaml"
CI_ENV = ROOT / "backend" / "ci.env"
CI_YML = ROOT / ".github" / "workflows" / "ci.yml"
BACKEND_TESTS_YML = ROOT / ".github" / "workflows" / "backend-tests.yml"

# Each CI place has its own -- they are not in ci.env: the addresses of its
# services, and (BE-193) the storage secret -- the job that runs a live
# storage sets the backend's key to its own secret, and the suite must hold
# that very one.
CONNECTION_ADDRESSES = frozenset({"DATABASE_URL", "REDIS_URL", "STORAGE_ENDPOINT"})
PLACE_SECRETS = frozenset({"STORAGE_SECRET_KEY"})
PLACE_OWN = CONNECTION_ADDRESSES | PLACE_SECRETS


def _app_environment() -> dict[str, str]:
    compose = yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))
    env = compose["services"]["app"]["environment"]
    assert isinstance(env, dict) and env, "app.environment: a non-empty mapping"
    return {str(k): str(v) for k, v in env.items()}


def _primer_env() -> set[str]:
    primer = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))
    env = primer["env"]
    assert isinstance(env, dict) and env, "primer.yaml env: a non-empty mapping"
    return set(env)


def _fields() -> set[str]:
    return {name.upper() for name in Settings.model_fields}


def test_every_key_of_app_environment_is_a_field() -> None:
    """Statement 1: nothing compose passes is dropped unread."""
    keys = set(_app_environment())
    unread = keys - _fields()
    assert not unread, f"app.environment keys Settings does not read: {unread}"
    # Pair: the compared sets are the real ones.
    assert {"SERVER_ROLE", "EDITION", "DOMAIN_FRONTEND", "DOMAIN_API"} <= (
        keys & _fields()
    )


def test_every_field_without_a_default_is_passed() -> None:
    """Statement 2: a required field nobody passes would refuse the start on
    a server only."""
    required = {
        name.upper() for name, f in Settings.model_fields.items() if f.is_required()
    }
    assert required, "Settings has required fields"
    missing = required - set(_app_environment())
    assert not missing, f"required fields not in app.environment: {missing}"


def test_every_variable_of_app_environment_is_declared() -> None:
    """Statement 3: compose takes nothing primer.yaml does not declare."""
    referenced = {
        name
        for value in _app_environment().values()
        for name in re.findall(r"\$\{([A-Z0-9_]+)", value)
    }
    assert referenced, "app.environment references the machine's values"
    undeclared = referenced - _primer_env()
    assert not undeclared, f"not declared in primer.yaml env: {undeclared}"


@pytest.mark.parametrize(
    "removed",
    [
        "SECRET_KEY",
        "APP_ENV",
        "ALLOW_STRIPE_STUB",
        "OPTION_MEET",
        "MEET_API_KEY",
        "CORS_ORIGINS",
        "PUBLIC_LINK_BASE",
        "MCP_OAUTH_ISSUER_URL",
        # BE-325: the option mcp went -- /mcp is on everywhere.
        "OPTION_MCP",
    ],
)
def test_a_removed_key_is_neither_passed_nor_declared(removed: str) -> None:
    assert removed not in _app_environment()
    assert removed not in _primer_env()


def test_egress_is_what_the_connectors_call() -> None:
    """egress holds the hosts of the stream services, under the option
    `stream`, nothing else -- and every host a connector names by itself is
    among them (BE-422). The channels in transition were here, and before
    BE-325 the CIMD hosts of velo's OAuth server; "in transition" was right
    until the services became the instance's to choose: a line stays while a
    connector may call its host. The address of a connection -- a setting -- is
    held to these lines by the check of the secret (test_be422_connections.py)."""
    entries = _primer()["egress"]
    when = {e["host"]: tuple(e["when"]) for e in entries}
    assert len(entries) == len(when)
    assert when and set(when.values()) == {("stream",)}
    own = set()
    for name in connector_names():
        spec = _spec(name)
        api = "https://a-host-of-the-passport.invalid"
        given = {s: api if s.endswith("_url") else "x.invalid" for s in spec.SETTINGS}
        own |= set(spec.hosts(given)) - {"a-host-of-the-passport.invalid"}
    assert own and own <= set(when)
    # What the machine's list has for velo, line for line (DM-349).
    assert len(when) == len(own) + 1


def test_the_stream_services_are_a_file_and_the_calls_a_param() -> None:
    """BE-422. The connections are a secret the machine puts into the app as a
    file at the path the backend reads, with the backend's own check; no
    variable carries them. Their calls' domains are a param, the frontend's
    alone: the secret never reaches it."""
    env = _primer()["env"]
    secret = env["STREAM_CONNECTIONS"]
    assert (secret["source"], secret["when"]) == ("asked", "stream")
    assert secret["file"] == {
        "path": str(CONNECTIONS_FILE),
        "check": "python -m app.cli check-stream-connections",
    }
    assert env["STREAM_CALLS_DOMAINS"] == {"source": "param", "when": "stream"}
    services = yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))["services"]
    for name, body in services.items():
        assert "STREAM_CONNECTIONS" not in str(body), name
        assert ("STREAM_CALLS_DOMAINS" in str(body)) is (name == "frontend"), name


# -- languages (BE-196, protocol 5.2.2) ----------------------------------------


def test_primer_yaml_declares_exactly_the_product_languages() -> None:
    """primer.yaml `languages` is the product's set, core/i18n.py
    SUPPORTED_LANGUAGES: the machine checks a passport against the first,
    the backend against the second -- a language in one only would pass the
    machine and refuse the start, or the other way round."""
    declared = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))["languages"]
    assert isinstance(declared, list) and declared, "languages: a non-empty list"
    assert len(declared) == len(set(declared)), "languages: each code once"
    assert set(declared) == SUPPORTED_LANGUAGES


def test_the_instance_languages_come_from_the_passport() -> None:
    """LANGUAGES and DEFAULT_LANGUAGE are the passport's `languages` and
    `default_language` (protocol 5.2.2), and compose passes both."""
    env = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))["env"]
    assert env["LANGUAGES"] == {"source": "passport", "key": "languages"}
    assert env["DEFAULT_LANGUAGE"] == {
        "source": "passport",
        "key": "default_language",
    }
    passed = _app_environment()
    assert passed["LANGUAGES"] == "${LANGUAGES:?}"
    assert passed["DEFAULT_LANGUAGE"] == "${DEFAULT_LANGUAGE:?}"


def test_the_frontend_gets_the_languages_and_every_option() -> None:
    """BE-194 part 2. The frontend takes its instance values at the start of
    the container, not at the build (protocol 5.2.2, 5.2.3): LANGUAGES,
    DEFAULT_LANGUAGE and the flag OPTION_<O> of every option the product
    declares. The flags are derived from primer.yaml's `options`, so a new
    option cannot reach the backend and be forgotten here. Each is passed as
    exactly ${K:?} and is the passport key of primer.yaml's env."""
    primer = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))
    options = primer["options"]
    assert isinstance(options, list) and options, "primer.yaml declares options"
    compose = yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))
    passed = compose["services"]["frontend"]["environment"]
    assert isinstance(passed, dict) and passed, "frontend.environment: not empty"
    wanted = {"LANGUAGES": "languages", "DEFAULT_LANGUAGE": "default_language"}
    wanted |= {f"OPTION_{option.upper()}": f"options.{option}" for option in options}
    for key, passport_key in wanted.items():
        value = passed.get(key)
        assert value == f"${{{key}:?}}", f"frontend: {key} is {value!r}"
        source = primer["env"].get(key)
        assert source == {"source": "passport", "key": passport_key}, (key, source)


def test_the_currency_is_a_param_and_reaches_both_services() -> None:
    """BE-295: the instance's currency is a param of the passport
    (params.velo.CURRENCY), with no default, and both the backend and the
    frontend (/config.json) take it as exactly ${CURRENCY:?}; the frontend's
    template renders it, and its envsubst filter lets it through."""
    primer = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))
    assert primer["env"]["CURRENCY"] == {"source": "param"}
    compose = yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))
    for service in ("app", "frontend"):
        passed = compose["services"][service]["environment"]
        assert passed.get("CURRENCY") == "${CURRENCY:?}", service
    frontend = ROOT / "frontend"
    template = (frontend / "nginx" / "config.json.template").read_text(encoding="utf-8")
    assert '"currency": "${CURRENCY}"' in template
    dockerfile = (frontend / "Dockerfile").read_text(encoding="utf-8")
    filters = re.findall(r"NGINX_ENVSUBST_FILTER='\^\(([^)]*)\)\$'", dockerfile)
    assert len(filters) == 1 and "CURRENCY" in filters[0].split("|")


def test_the_timezone_is_a_param_and_reaches_the_backend_alone() -> None:
    """BE-246: the instance's time zone is a param of the passport
    (params.velo.TIMEZONE), with no default; the backend takes it as
    exactly ${TIMEZONE:?}. The frontend does not: no screen of it reads the
    instance's day yet, and a variable it does not render is not passed."""
    primer = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))
    assert primer["env"]["TIMEZONE"] == {"source": "param"}
    compose = yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))
    assert compose["services"]["app"]["environment"].get("TIMEZONE") == "${TIMEZONE:?}"
    assert "TIMEZONE" not in compose["services"]["frontend"]["environment"]
    assert Settings.model_fields["timezone"].is_required()


# -- backend/ci.env: the one settings environment of CI (BE-190 fix) ----------


def _required() -> set[str]:
    return {
        name.upper() for name, f in Settings.model_fields.items() if f.is_required()
    }


def _ci_env() -> dict[str, str]:
    """KEY=value lines; comments and blank lines skipped. A quote or a space
    in a value is refused: docker's --env-file would keep it literally and
    the shell would not -- the two readers would disagree."""
    env: dict[str, str] = {}
    for n, raw in enumerate(CI_ENV.read_text(encoding="utf-8").splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        key, sep, value = line.partition("=")
        assert sep and re.fullmatch(r"[A-Z][A-Z0-9_]*", key), f"ci.env:{n}: {raw!r}"
        assert not re.search(r"""[\s'"]""", value), f"ci.env:{n}: {raw!r}"
        assert key not in env, f"ci.env:{n}: {key} twice"
        env[key] = value
    return env


def test_ci_env_holds_every_required_field_but_each_places_own() -> None:
    """Every required field but what each CI place has of its own. BE-193:
    the storage secret joined the addresses here when it became required --
    before, it had a default and was never asked of ci.env; it stays out of
    ci.env because the place that runs the storage chooses it."""
    env = _ci_env()
    wanted = _required() - PLACE_OWN
    assert wanted, "Settings has required fields"
    missing = sorted(wanted - set(env))
    assert not missing, f"backend/ci.env lacks {missing}"
    empty = sorted(k for k in wanted if not env[k])
    assert not empty, f"backend/ci.env has empty {empty}"
    assert not (set(env) & PLACE_OWN), "each place's own: not in ci.env"
    assert set(env) <= _fields(), f"not fields: {sorted(set(env) - _fields())}"


def _steps(path: Path) -> list[dict]:
    workflow = yaml.safe_load(path.read_text(encoding="utf-8"))
    return [
        step
        for job in workflow["jobs"].values()
        for step in job.get("steps", [])
        if isinstance(step.get("run"), str)
    ]


def test_drift_check_reads_ci_env() -> None:
    """ci.yml: the step that imports app.main sources ci.env before it, and
    names none of its keys itself (one value, one place)."""
    steps = [s for s in _steps(CI_YML) if "from app.main import app" in s["run"]]
    assert len(steps) == 1, "ci.yml: one step imports app.main"
    [step] = steps
    lines = [line.strip() for line in step["run"].splitlines() if line.strip()]
    assert lines[0] == "set -a; . ./ci.env; set +a"
    assert step.get("working-directory") == "backend"
    assert not set(step.get("env") or {}) & set(_ci_env())


def test_the_suite_reads_ci_env() -> None:
    """backend-tests.yml: the docker run of the suite takes ci.env as its
    env file and passes none of its keys again with -e."""
    steps = [s for s in _steps(BACKEND_TESTS_YML) if "python -m pytest" in s["run"]]
    assert len(steps) == 1, "backend-tests.yml: one step runs the suite"
    run = steps[0]["run"]
    assert "--env-file backend/ci.env" in run
    passed = set(re.findall(r"-e ([A-Z][A-Z0-9_]*)", run))
    assert passed, "the suite still passes its own addresses"
    assert not passed & set(_ci_env())


def test_the_storage_root_login_is_a_constant_not_a_value() -> None:
    """BE-193, owner ruling 4.11. The service keys of the storage belong to
    the root user that made them; a root user with another login does not
    see them, and the backend gets AccessDenied with a key that exists. So
    the root LOGIN is one constant of docker-compose.storage.yml, the same in
    both of its services, and never a key of primer.yaml's env (a minted
    login would be new after a reinstall over a kept volume). The init
    writes it into the URL of RC_HOST_local, hence its form. The root SECRET
    stays a value: ${RUSTFS_SECRET_KEY:?} in both services, minted."""
    compose = yaml.safe_load(STORAGE_COMPOSE.read_text(encoding="utf-8"))
    environments = {
        name: compose["services"][name]["environment"]
        for name in ("velo-storage", "velo-storage-init")
    }
    logins = {name: env.get("RUSTFS_ACCESS_KEY") for name, env in environments.items()}
    assert len(set(logins.values())) == 1, f"one root login for both: {logins}"
    [login] = set(logins.values())
    assert isinstance(login, str) and re.fullmatch(r"[a-z][a-z0-9-]{2,}", login), (
        f"the root login: a literal of a-z, 0-9 and hyphens, not {login!r}"
    )
    primer = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))["env"]
    assert "RUSTFS_ACCESS_KEY" not in primer, "the root login is not in primer.yaml"
    for name, env in environments.items():
        secret = env.get("RUSTFS_SECRET_KEY")
        assert secret == "${RUSTFS_SECRET_KEY:?}", f"{name}: {secret!r}"
    assert primer["RUSTFS_SECRET_KEY"]["source"] == "minted"


# -- BE-193 part 2a: the point of velo-storage ---------------------------------


def test_the_point_of_the_storage_reaches_the_app() -> None:
    """The stack velo-storage exposes `files`; the app takes its address
    (<alias>:<port>) and compose puts the URL together. The reference
    ${STORAGE_ADDRESS:?} inside that value is what the machine reads to put
    the app on the point's network: a literal URL here would leave the app
    off it (contract 3 rule 22, DM-62)."""
    primer = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))
    point = primer["stacks"]["velo-storage"]["expose"]["files"]
    assert point == {"service": "velo-storage", "port": 9000, "scheme": "http"}
    assert primer["env"]["STORAGE_ADDRESS"] == {
        "source": "address",
        "stack": "velo-storage",
        "endpoint": "files",
    }
    passed = _app_environment()
    assert passed.get("STORAGE_ENDPOINT") == "http://${STORAGE_ADDRESS:?}"
    assert passed.get("STORAGE_SECRET_KEY") == "${STORAGE_SECRET_KEY:?}"


def test_what_velo_provides_is_what_health_names() -> None:
    """primer.yaml's `provides` and /health's `seams.provides`
    (core/report.py PROVIDES) are one list: the machine holds a seam a
    service requires to the live /health after `up`. The name is the one
    the service's own seam carries -- comms v4 takes the storage's point as
    PRODUCT_STORAGE_ADDRESS (BE-194 part 3); a seam matches by name, so the
    app's own STORAGE_ADDRESS was the wrong name for it."""
    provides = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))["provides"]
    assert isinstance(provides, dict) and provides, "primer.yaml provides"
    assert report.PROVIDES, "report.PROVIDES is not empty"
    assert len(set(report.PROVIDES)) == len(report.PROVIDES), "each name once"
    assert set(provides) == set(report.PROVIDES)
    point = {"stack": "velo-storage", "endpoint": "files"}
    assert provides["PRODUCT_STORAGE_ADDRESS"] == point


def test_each_place_passes_its_own() -> None:
    """What ci.env does not hold, each CI place that builds Settings passes
    itself: the suite with -e, the drift check in its step's env. Without
    one the app does not start there (BE-190 FIX 2, BE-193)."""
    own = _required() & PLACE_OWN
    assert own >= {"DATABASE_URL", "STORAGE_ENDPOINT", "STORAGE_SECRET_KEY"}
    [suite] = [s for s in _steps(BACKEND_TESTS_YML) if "python -m pytest" in s["run"]]
    passed = set(re.findall(r"-e ([A-Z][A-Z0-9_]*)", suite["run"]))
    assert own <= passed, f"the suite lacks {sorted(own - passed)}"
    [drift] = [s for s in _steps(CI_YML) if "from app.main import app" in s["run"]]
    given = {k for k, v in (drift.get("env") or {}).items() if str(v).strip()}
    assert own <= given, f"the drift check lacks {sorted(own - given)}"


# -- BE-193 part 2b: the job of velo-storage, the secrets of the storage -------

STORAGE_SECRETS = ("STORAGE_SECRET_KEY", "RUSTFS_SECRET_KEY")
MINTED_ALPHABET = re.compile(r"[A-Za-z0-9_-]+")


def _services(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))["services"]


def test_velo_storage_init_is_the_job_of_its_stack() -> None:
    """Contract 3 rule 24 (DM-22). The machine runs the job after what it
    depends on is healthy and before the rest -- it learns that order from
    the job's own depends_on (needed_by), so velo-storage stays there; it
    checks neither that nor the job's healthcheck, this does."""
    stack = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))["stacks"]["velo-storage"]
    assert stack.get("jobs") == {"storage-init": {"service": "velo-storage-init"}}
    job = _services(STORAGE_COMPOSE)["velo-storage-init"]
    assert job.get("restart", "no") == "no", job.get("restart")
    assert "healthcheck" not in job
    assert set(job.get("depends_on") or {}) == {"velo-storage"}


def test_nothing_depends_on_the_job_and_every_other_service_is_checked() -> None:
    """No service of either compose depends on the job -- compose would run
    it again as a dependency -- and every service but the job declares a
    healthcheck (protocol 3.4)."""
    every = {**_services(COMPOSE), **_services(STORAGE_COMPOSE)}
    assert len(every) == len(_services(COMPOSE)) + len(_services(STORAGE_COMPOSE))
    for name, body in every.items():
        assert "velo-storage-init" not in (body.get("depends_on") or {}), name
        if name != "velo-storage-init":
            assert body.get("healthcheck"), f"{name}: no healthcheck"


def test_the_storage_secrets_are_minted_at_40_in_ci_too() -> None:
    """RustFS takes the secret of a service key of 8..40; the machine mints
    a value once, of exactly `length`. CI makes the storage with values of
    that very form, so its live run is the edge the machine gives."""
    env = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))["env"]
    job = yaml.safe_load(BACKEND_TESTS_YML.read_text(encoding="utf-8"))["jobs"]
    ci = {k: v for j in job.values() for k, v in (j.get("env") or {}).items()}
    for name in STORAGE_SECRETS:
        assert env[name] == {"source": "minted", "length": 40}, name
        value = ci.get(name)
        assert isinstance(value, str) and len(value) == 40, (name, value)
        assert MINTED_ALPHABET.fullmatch(value), name


# -- BE-207: the slot `texts` --------------------------------------------------

FRONTEND = ROOT / "frontend"


def _texts_slot() -> dict:
    slot = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))["packages"]["texts"]
    assert isinstance(slot, dict) and slot, "primer.yaml declares packages.texts"
    return slot


def test_the_texts_package_is_mounted_whole_where_nginx_serves_its_ui() -> None:
    """The machine runs `validate` with <dir> = the path of the mount
    (steps/packages.py, 24b4ea8), and validate-texts reads a package's ROOT
    (primer-package.yaml, ui/<lang>.json). So the package is mounted whole,
    with no `from`, and nginx's alias is its ui/ below that path."""
    slot = _texts_slot()
    assert slot["apply"] == "runtime"
    mounts = slot["mount"]
    assert mounts, "the slot mounts"
    front = [m for m in mounts if m.get("service") == "frontend"]
    assert len(front) == 1, mounts
    assert set(front[0]) == {"service", "path"}, front[0]
    conf = (FRONTEND / "nginx.conf").read_text(encoding="utf-8")
    aliases = re.findall(r"location /texts/ui/ \{\s*alias ([^;]+);", conf)
    assert aliases == [front[0]["path"] + "/ui/"], aliases
    # BE-225: the legal documents, the same mount's legal/.
    legal = re.findall(r"location /texts/legal/ \{\s*alias ([^;]+);", conf)
    assert legal == [front[0]["path"] + "/legal/"], legal


def test_the_texts_validate_is_a_command_of_the_frontend_image() -> None:
    """`validate` is validate-texts with the machine's <dir>, and the
    frontend's image makes that command; the slot's contract is what the
    check reads: its major, every minor up to its own (TEXTS_CONTRACT).
    The test held the major alone (`>=1,<2`) -- right while every 1.x
    carried the same files; BE-310's 1.1 added payments/, and a newer minor
    may carry a section this check refuses, so the machine must refuse it
    first, as the skin slot (BE-286, the next tests)."""
    slot = _texts_slot()
    assert slot["validate"] == "validate-texts <dir>"
    dockerfile = (FRONTEND / "Dockerfile").read_text(encoding="utf-8")
    made = r"^RUN ln -s \S+ /usr/local/bin/validate-texts$"
    assert re.search(made, dockerfile, re.M), "the image makes validate-texts"
    lib = FRONTEND / "scripts" / "lib" / "texts-package.mjs"
    points = re.findall(
        r"^const TEXTS_CONTRACT = '(\d+)\.(\d+)'$", lib.read_text(), re.M
    )
    assert len(points) == 1, points
    major, minor = (int(part) for part in points[0])
    contract = slot["contract"]
    assert contract == f">={major},<{major}.{minor + 1}", contract
    assert _in_range(f"{major}.0", contract)
    assert _in_range(f"{major}.{minor}", contract)
    assert not _in_range(f"{major}.{minor + 1}", contract)
    assert not _in_range(f"{major + 1}.0", contract)


# -- BE-194: comms' profile as data of the machine ------------------------------


def test_comms_takes_its_profile_from_this_tree() -> None:
    """comms v4 takes its profile as data of the machine (form D, protocol
    4.5): the machine copies `data.profile` of this repository and runs
    `comms validate --profile` before the rollout. The machine checks only
    the form of the path; that it is a profile here is this test's -- a
    directory with types.yaml and, since comms v4.4 (BE-268, part D),
    WITHOUT templates/: the templates are the comms/ directory of the
    instance's texts package, and comms refuses a profile that has
    templates/ beside them. The test used to want templates/<default>.yaml
    here; the texts slot carries them now (the next test)."""
    comms = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))["dependencies"]["comms"]
    assert comms.get("data") == {"profile": "comms-profile"}, comms
    profile = ROOT / comms["data"]["profile"]
    assert (profile / "types.yaml").is_file(), profile
    assert not (profile / "templates").exists(), profile


def test_the_texts_and_the_config_of_velpay_are_not_optional() -> None:
    """BE-326: every instance has its own texts package (owner, 09.12: the
    bare VELO too carries the VELO brand), and an instance with payments
    the package of velpay's configuration. Neither slot is optional, so the
    machine (v0.1.22, seams_check:package-missing {slot, dependency})
    refuses a passport without the package before anything is built: texts
    always -- it mounts into comms, which every instance installs; the
    config with payments on, when velpay is installed. The pair: the slots
    are there, each mounting into the dependency the rule names."""
    packages = _primer()["packages"]
    for slot, dependency in (("texts", "comms"), ("velpay-config", "velpay")):
        declared = packages[slot]
        assert "optional" not in declared, slot
        assert declared["apply"] == "runtime", slot
        assert any(m.get("dependency") == dependency for m in declared["mount"]), slot
    assert _primer()["dependencies"]["comms"].get("when") is None


def test_the_texts_slot_gives_comms_its_templates() -> None:
    """BE-268 (comms v4.4, part D): the texts package's comms/ directory is
    mounted into comms under the variable comms' own primer.yaml names for
    it (accepts.texts.env) -- the machine's rule 10 wants the env on a
    dependency's mount -- beside the frontend's mount of the whole
    package; and comms is locked at a version that reads it. The slot had
    these two mounts alone; BE-310 added velpay's (its payments/), so the
    count is three and the third is held by name here."""
    primer = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))
    mounts = primer["packages"]["texts"]["mount"]
    assert {"service": "frontend", "path": "/srv/texts"} in mounts
    assert {
        "dependency": "comms", "from": "comms", "env": "TEMPLATES_TEXTS_DIR",
    } in mounts
    assert {
        "dependency": "velpay", "from": "payments", "env": "VELPAY_PAYMENTS_DIR",
    } in mounts
    assert len(mounts) == 3
    # BE-290: v4.5 -- the frame of a letter and `validate --languages`.
    # BE-324: v4.6 -- the roles in the snapshot (users.comms_roles) and the
    # contract files the suite is checked against; 4.5 has neither.
    assert primer["dependencies"]["comms"]["version"] == ">=4.6,<5"


# -- BE-218: the skin's slot ----------------------------------------------------


def test_the_skin_slot_is_what_the_frontend_builds() -> None:
    """The frontend builds one generation of the skin package
    (skin-package.mjs, SKIN_CONTRACT_MAJOR) up to its own minor
    (SKIN_CONTRACT); the slot of primer.yaml is exactly that, else the
    machine gives a package the build refuses. BE-286: the test held the
    generation alone (`>=2,<3`), and goodo-brand 2.6 passed the machine
    and fell in the build of a frontend that read 2.4 -- the upper bound is
    the frontend's minor now, so the frontend's line raising SKIN_CONTRACT
    without primer.yaml is red here. As the texts slot (BE-207). And the
    slot is optional (contract 3 rule 71, machine v0.1.0): a passport with no
    skin builds the golden VELO."""
    skin = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))["packages"]["skin"]
    lib = (FRONTEND / "scripts" / "lib" / "skin-package.mjs").read_text()
    majors = re.findall(r"^export const SKIN_CONTRACT_MAJOR = (\d+)$", lib, re.M)
    points = re.findall(r"^export const SKIN_CONTRACT = '(\d+)\.(\d+)'$", lib, re.M)
    assert len(majors) == 1 and len(points) == 1, (majors, points)
    major, (point_major, minor) = int(majors[0]), points[0]
    assert int(point_major) == major, (major, points)
    assert skin["contract"] == f">={major},<{major}.{int(minor) + 1}", skin
    # What the range lets through, as the machine compares (a point X.Y):
    # every minor of the generation up to the frontend's, nothing newer,
    # nothing of another generation.
    contract = skin["contract"]
    assert _in_range(f"{major}.0", contract)
    assert _in_range(f"{major}.{minor}", contract)
    assert not _in_range(f"{major}.{int(minor) + 1}", contract)
    assert not _in_range(f"{major - 1}.9", contract)
    assert not _in_range(f"{major + 1}.0", contract)
    assert skin.get("optional") is True, skin


# -- BE-194 part 6: the lock on comms, the bot's token by a seam ----------------

LOCK = ROOT / "primer.lock"
FULL_COMMIT = re.compile(r"[0-9a-f]{40}")


def _version(text: str) -> tuple[int, ...]:
    return tuple(int(part) for part in text.split("."))


def _in_range(version: str, spec: str) -> bool:
    """`>=4,<5`-style ranges of primer.yaml: each bound a comparison."""
    have = _version(version)
    checks = {
        ">=": lambda b: have >= b,
        "<=": lambda b: have <= b,
        ">": lambda b: have > b,
        "<": lambda b: have < b,
        "==": lambda b: have == b,
    }
    for bound in spec.split(","):
        bound = bound.strip()
        op = next(o for o in (">=", "<=", "==", ">", "<") if bound.startswith(o))
        limit = _version(bound[len(op) :])
        if not checks[op](limit + (0,) * (len(have) - len(limit))):
            return False
    return True


@pytest.mark.parametrize("name", ["comms", "velpay"])
def test_the_lock_names_a_real_release_of(name: str) -> None:
    """The lock pins each dependency to its tag and the tag's full commit.
    The machine's check reads the form (7..40 hex: the placeholder 0000000
    passed it) and, since v0.1.15, the tag against its repository over the
    network; this holds the rest without one: a full commit that is no
    placeholder, the tag of the version, the version inside the range
    primer.yaml asks for, no placeholder comment. It was comms' alone;
    BE-310 locked velpay too, by the same rule -- and the lock pins exactly
    the dependencies of primer.yaml (the last test)."""
    text = LOCK.read_text(encoding="utf-8")
    assert "PLACEHOLDER" not in text
    locked = yaml.safe_load(text)["dependencies"].get(name)
    assert locked and locked.get("commit"), f"the lock pins {name}"
    commit = locked["commit"]
    assert FULL_COMMIT.fullmatch(commit) and set(commit) != {"0"}, commit
    assert locked["tag"] == f"v{locked['version']}", locked
    wanted = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))["dependencies"][name]
    assert _in_range(locked["version"], wanted["version"]), (locked, wanted["version"])


def test_the_lock_pins_exactly_the_dependencies() -> None:
    """Rule 3 of the machine, read without it: a dependency of primer.yaml
    the lock lacks, or a lock entry of none, is the pair of the test above."""
    locked = yaml.safe_load(LOCK.read_text(encoding="utf-8"))["dependencies"]
    declared = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))["dependencies"]
    assert set(locked) == set(declared) == {"comms", "velpay"}


def test_the_bot_token_is_comms_seam() -> None:
    """One copy of the bot's token, comms' (it provides it from v4.0.0): a
    seam, under the option telegram as before; velo asks no token."""
    env = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))["env"]
    assert env["TELEGRAM_BOT_TOKEN"] == {
        "source": "seam",
        "from": "comms",
        "when": "telegram",
    }


# -- BE-194 (machine v0.1.0): the frontend's types ------------------------------

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"


def test_the_types_are_made_by_the_products_scripts_into_what_ci_checks() -> None:
    """Contract 3 rule 23 (machine v0.1.0): `openapi` prints the document,
    `generate` turns <openapi> into <out> -- in that order, the order of
    generate_ts_types.py's argv -- both in the app's image (scripts/ of this
    tree). `out` is the very file CI's drift-check holds to the schema
    (ci.yml), so the box and CI judge one file. On one entry, velo's."""
    stacks = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))["stacks"]
    declared = {name for name, entry in stacks.items() if entry.get("types")}
    assert declared == {"velo"}, declared
    types = stacks["velo"]["types"]
    assert set(types) == {"openapi", "generate", "out", "commit_as"}, types
    for command in (types["openapi"], types["generate"]):
        words = command.split()
        assert words[0] == "python" and words[1].startswith("scripts/"), command
        assert (SCRIPTS / words[1].removeprefix("scripts/")).is_file(), command
    generate = types["generate"].split()
    assert generate[2:] == ["<openapi>", "<out>"], types["generate"]
    drift = re.findall(r"git diff --exit-code -- (\S+)", CI_YML.read_text())
    assert drift == [types["out"]], drift
    assert types["commit_as"], "the types commit names its author"


# -- BE-194 part 10: the deploy machine's test run -------------------------------


def test_the_machine_runs_the_tests_with_a_redis_of_their_own() -> None:
    """The machine brings up the database and test.services for the tests
    and gives their container nothing but DATABASE_URL (pridem
    steps/tests.py). So the Redis they reach is a compose service with no
    password and no data -- redis-test -- and the suite's default address is
    that service; the app's Redis keeps its password."""
    from tests.ci_environment import MACHINE_REDIS_URL

    test = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))["stacks"]["velo"]["test"]
    services = yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))["services"]
    assert test["services"] == ["postgres", "redis-test"], test
    assert all(name in services for name in test["services"]), test["services"]
    redis_test = services["redis-test"]
    assert "requirepass" not in " ".join(redis_test["command"]), redis_test
    assert not redis_test.get("volumes") and not redis_test.get("environment")
    assert redis_test.get("healthcheck"), "every service but a job is checked"
    assert "requirepass" in " ".join(services["redis"]["command"]), "the app's keeps it"
    url = urlsplit(MACHINE_REDIS_URL)
    assert (url.hostname, url.port) == ("redis-test", 6379), MACHINE_REDIS_URL


def test_a_run_with_only_database_url_builds_settings_from_ci_env() -> None:
    """The machine's test container is a place that builds Settings (par0
    section 14): from DATABASE_URL alone, the rest out of backend/ci.env --
    tests/__init__.py fills it before app is imported. What the run gives
    stays: a key it brings is not overridden."""
    from tests.ci_environment import MACHINE_REDIS_URL, NO_STORAGE_ENDPOINT

    env = {
        "PATH": os.environ["PATH"],
        "DATABASE_URL": os.environ["DATABASE_URL"],
        "PRIMER_RELEASE": os.environ.get("PRIMER_RELEASE", "ci"),
        "PRIMER_COMMIT": os.environ.get("PRIMER_COMMIT", "local"),
        "TELEGRAM_BOT_TOKEN": "given-by-the-run",
    }
    code = (
        "import tests, json; from app.core.config import Settings; s = Settings(); "
        "print(json.dumps([s.redis_url, s.storage_endpoint, s.telegram_bot_token]))"
    )
    run = subprocess.run(
        [sys.executable, "-c", code],
        cwd=Path(tests_package.__file__).resolve().parents[1],
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert run.returncode == 0, run.stderr[-2000:]
    printed = run.stdout.strip().splitlines()[-1]
    redis_url, storage_endpoint, token = json.loads(printed)
    assert (redis_url, storage_endpoint) == (MACHINE_REDIS_URL, NO_STORAGE_ENDPOINT)
    assert token == "given-by-the-run", "the run's own value stays"
    assert _ci_env().get("TELEGRAM_BOT_TOKEN") not in (None, token), "ci.env differs"


def test_no_ci_env_ends_the_run_with_its_path(tmp_path: Path) -> None:
    from tests.ci_environment import apply_ci_env

    missing = tmp_path / "ci.env"
    with pytest.raises(pytest.exit.Exception, match=str(missing)):
        apply_ci_env({}, missing)


def test_ci_must_have_its_storage() -> None:
    """CI runs the storage tests against a live storage; a storage that does
    not answer there ends the run instead of skipping them quietly."""
    [suite] = [s for s in _steps(BACKEND_TESTS_YML) if "python -m pytest" in s["run"]]
    assert "-e VELO_TESTS_STORAGE=required" in suite["run"]


# -- BE-194 part 11: the skin's build place -------------------------------------


def _one(pattern: str, path: Path) -> str | tuple[str, ...]:
    """The one match of `pattern` in `path` -- a link of the chain the build
    reads the skin through; none or two is red, naming the file. Of a pattern
    with several groups, all of them."""
    found = re.findall(pattern, path.read_text(encoding="utf-8"), re.M)
    assert len(found) == 1, f"{path}: {pattern!r} matched {found}"
    return found[0]


def test_the_skin_lands_where_the_frontends_build_reads_it() -> None:
    """The machine puts the skin package at `path` of the slot's build place,
    from the build context of the service (contract 3 rule 10). The frontend
    reads it through three bodies: its Dockerfile copies a directory of the
    context into the same place and builds there (`pnpm -C <dir> exec vite
    build`); vite takes `public` under that directory (vite.config.ts) and the
    skin under it (src/platform/skin.ts). A package anywhere else builds a
    green frontend with no skin -- the machine cannot see that, this does.

    The directory was read from `pnpm -C <dir> run build` until BE-467: one
    command, which checked the skin, the types and built. The image builds
    without the types now, so the step is two commands, and each says its
    directory: the skin's check looks for the package where it RUNS and
    passes when there is none, so beside vite's directory it would be green
    over a package it never saw."""
    slot = yaml.safe_load(PRIMER.read_text(encoding="utf-8"))["packages"]["skin"]
    places = [b for b in slot["build"] if b.get("service") == "frontend"]
    assert len(places) == 1, slot["build"]
    build = yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))["services"]["frontend"][
        "build"
    ]
    context = Path(build["context"])
    place = PurePosixPath(os.path.normpath(context / places[0]["path"]))

    dockerfile = ROOT / context / build["dockerfile"]
    checked_in, directory = _one(
        r"^RUN pnpm -C (\S+) exec node scripts/validate-skin\.mjs --build \\\n"
        r"    && pnpm -C (\S+) exec vite build \\$",
        dockerfile,
    )
    assert checked_in == directory
    _one(rf"^COPY ({re.escape(directory)} {re.escape(directory)})$", dockerfile)
    vite = FRONTEND / "vite.config.ts"
    public = _one(r"const publicDir = join\(frontendDir, '([^']+)'\)", vite)
    _one(r"(readSkin\(publicDir\))", vite)
    skin_ts = FRONTEND / "src" / "platform" / "skin.ts"
    skin = _one(r"loadSkinPackage\(join\(publicDir, '([^']+)'\)", skin_ts)

    read_at = PurePosixPath(directory, public, skin)
    assert place == read_at, (place, read_at)


# -- BE-310: velpay, the payment service ----------------------------------------

VELPAY_SEAMS = ("VELPAY_URL", "VELPAY_INVOICE_KEY", "VELPAY_API_KEY")


def _primer() -> dict:
    return yaml.safe_load(PRIMER.read_text(encoding="utf-8"))


def _domain_when(primer: dict) -> dict[str, str | None]:
    """Each domain of host.domains with its option -- None: always."""
    whens: dict[str, str | None] = {}
    for domain in primer["host"]["domains"]:
        if isinstance(domain, str):
            whens[domain] = None
        else:
            whens[domain["name"]] = domain["when"]
    return whens


def test_velpay_is_chosen_by_the_option_payments_alone() -> None:
    """velpay is installed only with payments on (contract for products 1.1,
    1.7): its `when`, and no edition lists it -- the machine refuses a
    service chosen by both (rule 41), and with an edition alone velpay would
    be installed with payments off. The range stops at velpay 1 (contract
    9.3: a breaking change is a new major)."""
    primer = _primer()
    velpay = primer["dependencies"]["velpay"]
    assert velpay == {
        "repo": "git@github.com:VELO2026-app/velpay.git",
        "version": ">=0.3,<1",
        "when": "payments",
    }
    assert "payments" in primer["options"]
    assert "payments" not in primer["options_required"]
    for edition in primer["editions"].values():
        assert "velpay" not in edition["services"], edition


def test_velpays_seams_are_settings_of_the_option_payments() -> None:
    """The three seams from velpay (contract 1.2): each a seam of velpay
    under payments in primer.yaml, a key of the app's compose, a field of
    Settings among the variables of payments (_OPTION_VARS) -- checked while
    it is on, its literal unread while it is off. The pair: no other
    variable of primer.yaml comes from velpay, and payments has no other
    variable but the host of velpay's page, DOMAIN_PAY (BE-312: velo
    builds the page's address from the passport's domains.pay; the seams
    were payments' all its variables until then)."""
    from app.core.config import _OPTION_VARS

    env = _primer()["env"]
    for name in VELPAY_SEAMS:
        assert env[name] == {"source": "seam", "from": "velpay", "when": "payments"}
    from_velpay = {k for k, v in env.items() if v.get("from") == "velpay"}
    assert from_velpay == set(VELPAY_SEAMS)
    app = _app_environment()
    for name in VELPAY_SEAMS:
        assert app[name] == f"${{{name}:?}}", app.get(name)
    assert _OPTION_VARS["payments"] == (
        *(n.lower() for n in VELPAY_SEAMS),
        "domain_pay",
    )


def test_the_domain_pay_and_its_route_go_into_velpays_app() -> None:
    """The page of velpay is on a domain of its own (contract 1.6, DM-264):
    pay, under payments -- the option of the dependency the route goes
    into (R38.route-when); the route goes into velpay's `app` on 8000, its
    stacks.velpay.app at v0.11.0 (service and port of its compose), with a
    body limit of its own. The frontend and the API stay always on.

    Until BE-327 the route was exactly `{"to": "velpay/app:8000"}` -- the
    whole of velpay on the domain, all machine 0.1.21 could say. BE-327
    opens the public paths alone (`only` and `paths`, held by the next
    test); the target stays as it was.

    Until BE-423 the keys were exactly `to`, `only` and `paths`: the route
    had no body limit of its own, and nginx's default (1 MiB) held. A body
    between velpay's own bound (65 536 bytes) and that default reached
    velpay, and some clients got a 502. BE-423 sets the bound on the route.
    The API's limit is held beside it: the two are separate."""
    primer = _primer()
    assert _domain_when(primer) == {
        "frontend": None,
        "api": None,
        "pay": "payments",
        "auth": "oauth",  # BE-325, tests/test_be325_*
    }
    routes = primer["host"]["routes"]
    assert routes["pay"]["to"] == "velpay/app:8000"
    assert set(routes["pay"]) == {"to", "max_body", "only", "paths"}
    assert routes["pay"]["max_body"] == "64k"
    assert routes["api"]["max_body"] == "11M"
    dependency, _, _ = routes["pay"]["to"].partition("/")
    assert primer["dependencies"][dependency]["when"] == _domain_when(primer)["pay"]


# Contract for products v0.13, 1.6: the public paths of velpay on the domain
# pay -- its payment page and the callbacks of the agents.
VELPAY_PUBLIC_PATHS = frozenset(
    {"/", "/page.css", "/logic.js", "/page.js", "/brand/", "/v1/page/", "/v1/callback/"}
)
# Contract 4.1: the feed and the profile, never reached from outside.
VELPAY_FEED_PATHS = ("/v1/facts", "/v1/facts/ack", "/v1/profile")
# velpay v0.11.0 (the lock): the routes its page and the agents call, one
# address for the callback's `{connection}`.
VELPAY_PAGE_REQUESTS = (
    "/",
    "/page.css",
    "/logic.js",
    "/page.js",
    "/brand/skin.css",
    "/brand/logo.svg",
    "/v1/page/texts",
    "/v1/page/invoice",
    "/v1/page/payment",
    "/v1/page/attempt",
    "/v1/page/embedded.js",
    "/v1/page/embedded/card",
    "/v1/callback/some-connection",
)


def _reaches_velpay(paths: frozenset[str], request: str) -> bool:
    """Whether a request path gets through a route of `only: true` with
    these `paths` -- the locations machine v0.1.22 writes for it
    (stacks/routes.py `_paths`, `_walls`, `_server`): a path ending in "/"
    other than "/" is a prefix (`location /p/`), any other path an exact
    one (`location = /p`); `/p` of an undeclared twin and everything else
    (`location /`) answer 404 at the entry."""
    for path in paths:
        if path != "/" and path.endswith("/"):
            if request.startswith(path):
                return True
        elif request == path:
            return True
    return False


def test_the_domain_pay_opens_the_public_paths_of_velpay_alone() -> None:
    """BE-327 (contract v0.13, 1.6 and 4.1; machine v0.1.22, DM-271): the
    route of pay is `only: true`, its paths are exactly the contract's list
    and none has a knob. Every route of velpay's page and callbacks gets
    through; the pair -- the feed and the profile, also with a trailing
    slash or deeper -- does not, nor do the prefixes without their slash or
    velpay's /health and /ready."""
    route = _primer()["host"]["routes"]["pay"]
    assert route["only"] is True
    paths = frozenset(route["paths"])
    assert paths == VELPAY_PUBLIC_PATHS
    for path, knobs in route["paths"].items():
        assert knobs == {}, path
    for request in VELPAY_PAGE_REQUESTS:
        assert _reaches_velpay(paths, request), request
    for feed in VELPAY_FEED_PATHS:
        for request in (feed, f"{feed}/", f"{feed}/x"):
            assert not _reaches_velpay(paths, request), request
    for request in ("/brand", "/v1/page", "/v1/callback", "/v1/", "/health", "/ready"):
        assert not _reaches_velpay(paths, request), request


def test_velo_gives_velpay_the_pages_address_and_the_frontends_origin() -> None:
    """The two seams velpay requires (contract 1.2): URLs the machine makes
    from the passport's domains -- the root of pay and of the frontend.
    /health names each while it is provided (seams_verify of the machine
    holds velpay's requires to it): report.PROVIDES gives each URL the
    option of its domain, the storage's point none."""
    primer = _primer()
    provides = primer["provides"]
    assert provides["VELPAY_PUBLIC_URL"] == {"from": "pay", "path": "/"}
    assert provides["VELPAY_PRODUCT_ORIGIN"] == {"from": "frontend", "path": "/"}
    whens = _domain_when(primer)
    for name, offer in provides.items():
        option = whens[offer["from"]] if "from" in offer else None
        assert report.PROVIDES[name] == option, name


def test_the_config_of_velpay_is_mounted_whole_into_it() -> None:
    """The slot velpay-config (contract 1.3): the whole package, no `from`,
    into velpay under the variable its accepts.velpay-config names; the
    range is what velpay reads (1.x); no mount into velo's own. No
    `validate`: velpay checks the package by its accepts, and the machine
    refuses a validate on a slot mounted into dependencies alone (v0.1.22,
    R10.apply). Not optional: a passport that installs velpay and names no
    package is refused before the build (seams_check:package-missing).
    From BE-310 to BE-326 the slot carried `validate: "true"` under a KNOWN
    CEILING -- v0.1.21 asked for the field and never ran it; v0.1.22
    refuses it, and the field and its marker went whole."""
    slot = _primer()["packages"]["velpay-config"]
    assert slot == {
        "contract": ">=1.0,<2",
        "apply": "runtime",
        "mount": [{"dependency": "velpay", "env": "VELPAY_CONFIG_DIR"}],
    }
    assert "KNOWN CEILING" not in PRIMER.read_text(encoding="utf-8")
