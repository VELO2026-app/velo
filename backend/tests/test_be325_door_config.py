# =============================================================================
# VELO Backend -- Tests: BE-325 -- the AI clients' door is comms', its config
# =============================================================================
#
# No person is made here: no telegram_id band. (BE-325's band 80180-80219:
# 80210-80219 stays unused.)
#
# The door moved to comms 4.6 (comms-auth on auth.<domain>); velo is the
# resource server. What has to agree across the files, held here:
#   - primer.yaml: `oauth` is a required option; its domain, its route to
#     comms-auth and the passport's DOMAIN_AUTH under it; the two seams
#     comms requires -- and the addresses the machine makes of them are the
#     ones the app checks a token against and names in its metadata;
#   - /mcp's protected resource metadata (RFC 9728), served: the resource,
#     comms-auth as its one authorization server, velo's rights;
#   - comms-profile/types.yaml section `oauth`: the rights are /mcp's, each
#     role's are among them and its roles are velo's;
#   - velo's own OAuth server is gone: each of its paths is the app's plain
#     404, while /mcp and its metadata answer.
# tests/test_primer_env.py holds `provides` equal to /health's and each to
# its domain's option; tests/test_config.py holds DOMAIN_AUTH required and
# a host.
# =============================================================================

import re
from pathlib import Path

import pytest
import yaml
from httpx import AsyncClient

from app.core.config import OPTIONS, settings
from app.modules.mcp.models import McpScope
from app.modules.mcp.server import MCP_PATH, PRM_PATH
from app.modules.users.models import User

ROOT = Path(__file__).resolve().parents[2]
PRIMER = ROOT / "primer.yaml"
PROFILE = ROOT / "comms-profile" / "types.yaml"

_SCOPES = [s.value for s in McpScope]


def _primer() -> dict:
    return yaml.safe_load(PRIMER.read_text(encoding="utf-8"))


def _domains(primer: dict) -> dict[str, str | None]:
    """Each domain of host.domains with its option -- None: always."""
    return {
        (d if isinstance(d, str) else d["name"]): (
            None if isinstance(d, str) else d["when"]
        )
        for d in primer["host"]["domains"]
    }


# ---------------------------------------------------------------------------
# primer.yaml
# ---------------------------------------------------------------------------


def test_oauth_is_a_required_option_and_mcp_is_none() -> None:
    primer = _primer()
    assert "oauth" in primer["options"] and "oauth" in primer["options_required"]
    assert "mcp" not in primer["options"]
    assert "oauth" in OPTIONS and "mcp" not in OPTIONS
    env = primer["env"]
    assert env["OPTION_OAUTH"] == {"source": "passport", "key": "options.oauth"}
    assert "OPTION_MCP" not in env


def test_the_domain_auth_goes_to_comms_auth_and_to_the_app() -> None:
    primer = _primer()
    assert _domains(primer)["auth"] == "oauth"
    assert primer["host"]["routes"]["auth"] == {"to": "comms/comms-auth:8001"}
    assert primer["env"]["DOMAIN_AUTH"] == {
        "source": "passport",
        "key": "domains.auth",
        "when": "oauth",
    }


def test_the_seams_comms_requires_are_the_addresses_the_app_checks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The machine makes a seam `https://{host}{path}` of the domain named
    by `from` (v0.1.22). comms signs with OAUTH_ISSUER less its trailing
    `/` and names OAUTH_RESOURCE_URL as the audience: the app's issuer, its
    resource and the metadata's authorization server have to be the same
    strings, or no token passes."""
    monkeypatch.setattr(settings, "domain_api", "api.velo.test")
    monkeypatch.setattr(settings, "domain_auth", "auth.velo.test")
    hosts = {"api": settings.domain_api, "auth": settings.domain_auth}
    provides = _primer()["provides"]
    assert provides["OAUTH_ISSUER"] == {"from": "auth", "path": "/"}
    assert provides["OAUTH_RESOURCE_URL"] == {"from": "api", "path": MCP_PATH}

    def seam(name: str) -> str:
        offer = provides[name]
        return f"https://{hosts[offer['from']]}{offer['path']}"

    assert seam("OAUTH_ISSUER") == settings.auth_server_url == "https://auth.velo.test/"
    assert settings.auth_issuer == seam("OAUTH_ISSUER").rstrip("/")
    assert seam("OAUTH_RESOURCE_URL") == settings.mcp_resource_url
    assert settings.mcp_resource_url == "https://api.velo.test/mcp"


# ---------------------------------------------------------------------------
# The metadata, served
# ---------------------------------------------------------------------------


async def test_the_metadata_names_comms_auth_and_velos_rights(
    client: AsyncClient,
) -> None:
    resp = await client.get(PRM_PATH)
    assert resp.status_code == 200
    body = resp.json()
    assert body["resource"] == settings.mcp_resource_url
    assert body["authorization_servers"] == [settings.auth_server_url]
    assert body["authorization_servers"][0].rstrip("/") == settings.auth_issuer
    assert body["scopes_supported"] == _SCOPES
    # /mcp's 401 points at this very address.
    challenge = (await client.post(MCP_PATH, json={})).headers["www-authenticate"]
    assert f'resource_metadata="{settings.api_origin}{PRM_PATH}"' in challenge


# ---------------------------------------------------------------------------
# comms' profile
# ---------------------------------------------------------------------------


def _velo_roles() -> set[str]:
    """The roles a snapshot carries: users.comms_roles' check names them."""
    [check] = [
        c for c in User.__table__.constraints if c.name == "ck_users_comms_roles"
    ]
    arrays = re.findall(r"ARRAY\[([^\]]*)\]", str(check.sqltext))
    return {name.strip(" '") for name in arrays[-1].split(",")}


def test_the_profiles_rights_are_mcps_and_each_role_gives_some_of_them() -> None:
    section = yaml.safe_load(PROFILE.read_text(encoding="utf-8"))["oauth"]
    assert section["scopes"] == _SCOPES
    roles = section["roles"]
    assert roles, "a role with rights"
    assert set(roles) <= _velo_roles() == {"admin", "master", "user"}
    for role, rights in roles.items():
        assert rights and set(rights) <= set(_SCOPES), role
    # Every tool of /mcp is the student's, and every person has `user`.
    assert roles["user"] == _SCOPES


# ---------------------------------------------------------------------------
# velo's own server is gone
# ---------------------------------------------------------------------------

# Every path of velo's OAuth server until BE-325 (mcp/oauth.py OAUTH_PATHS),
# but the metadata, which stays velo's and names comms-auth now.
_GONE = [
    "/.well-known/oauth-authorization-server",
    "/authorize",
    "/token",
    "/register",
    "/oauth/telegram/callback",
    "/oauth/consent",
    "/oauth/sign-in",
    "/oauth/password",
]


@pytest.mark.parametrize("method", ["GET", "POST"])
async def test_each_path_of_the_old_server_is_404_and_the_door_answers(
    client: AsyncClient, method: str
) -> None:
    for path in _GONE:
        resp = await client.request(method, path)
        assert resp.status_code == 404, (method, path)
    # The pair: what stays velo's does answer.
    assert (await client.get(PRM_PATH)).status_code == 200
    assert (await client.post(MCP_PATH, json={})).status_code == 401
