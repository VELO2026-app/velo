"""A valid instance configuration for tests that build Settings themselves
(BE-192).

Every instance value is passed EXPLICITLY (init kwargs beat the process
environment), so the environment the suite runs in -- CI's invented values,
or velo-test's real ones on the deploy machine -- cannot leak into a case.
A case that needs a key ABSENT passes MISSING for it: build_settings then
leaves it out of the kwargs and removes it from the environment too.
"""

import pytest

from app.core.config import Settings

MISSING = object()

INSTANCE: dict[str, object] = {
    "server_role": "prod",
    "edition": "ai",
    # BE-182: every option on but payments, which a prod instance may not
    # turn on (core/config.py).
    "option_payments": False,
    "option_schools": True,
    "option_mcp": True,
    "option_zoom": True,
    "option_telegram": True,
    "option_llm": True,
    "option_login_email": True,
    "option_email": True,
    "option_email_open": True,
    "domain_frontend": "app.example.com",
    "domain_api": "api.example.com",
    # BE-196: the passport's languages, as the machine passes them, and the
    # instance's default and support language among them.
    "languages": "en,ru,uk",
    "default_language": "en",
    "support_language": "en",
    # BE-295: the instance's currency, a param of the passport.
    "currency": "uah",
    # BE-245: the deadline of a late cancel, a param of the passport.
    "cancellation_deadline_hours": 24,
    # BE-246: the instance's time zone, a param of the passport.
    "timezone": "Europe/Kyiv",
    "database_url": "postgresql+asyncpg://u:p@h/db",
    "telegram_bot_token": "123456:bot-token",
    "zoom_account_id": "zoom-account",
    "zoom_client_id": "zoom-client",
    "zoom_client_secret": "zoom-secret",
    "zoom_sdk_client_id": "zoom-sdk-client",
    "zoom_sdk_client_secret": "zoom-sdk-secret",
    "telegram_login_client_id": "123456",
    "telegram_login_client_secret": "login-secret",
    # BE-193: the storage's point as compose puts its URL together, and the
    # backend's minted secret.
    "storage_endpoint": "http://velo-storage-velo-storage:9000",
    "storage_secret_key": "minted-storage-secret",
    "comms_api_url": "",
    "comms_service_token": "",
    "comms_redis_url": "",
    # BE-310: velpay's seams, as the machine gives them with payments on.
    # This instance has payments off, so they are not checked here; a case
    # turns the option on with PAYMENTS_ON.
    "velpay_url": "http://velpay-app:8000",
    "velpay_invoice_key": "minted-velpay-invoice-key",
    "velpay_api_key": "minted-velpay-api-key",
}

PAYMENTS_ON: dict[str, object] = {"option_payments": "true", "server_role": "test"}
"""What turns the option payments on: a role that is not prod -- prod refuses
payments (BE-182, core/config.py)."""


def build_settings(monkeypatch: pytest.MonkeyPatch, **overrides: object) -> Settings:
    """Settings from INSTANCE with `overrides` on top."""
    values = {**INSTANCE, **overrides}
    for name, value in values.items():
        if value is MISSING:
            monkeypatch.delenv(name.upper(), raising=False)
    return Settings(**{k: v for k, v in values.items() if v is not MISSING})
