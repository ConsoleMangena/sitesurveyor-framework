"""Who gets in: the shared operator token, a signed-in user, or nobody.

The unit tests drive `src.api.auth` directly; the client tests go through the
app's dependency so the wiring (health open, both credentials accepted) is
covered too.
"""

import base64
import hashlib
import hmac
import json
import time

import pytest
from fastapi.testclient import TestClient

import src.api.auth as engine_auth
import src.config as cfg
from src.api.app import create_app

SECRET = "test-supabase-jwt-secret"


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def mint(
    secret: str = SECRET,
    *,
    alg: str = "HS256",
    expires_in: int = 3600,
    audience: str = "authenticated",
    issuer: str | None = None,
    subject: str = "user-1",
    **claims,
) -> str:
    """A token shaped like a Supabase access token."""
    header = {"alg": alg, "typ": "JWT"}
    payload = {
        "sub": subject,
        "aud": audience,
        "role": "authenticated",
        "exp": int(time.time()) + expires_in,
        "iat": int(time.time()),
        **claims,
    }
    if issuer:
        payload["iss"] = issuer
    signing_input = f"{_b64(json.dumps(header).encode())}.{_b64(json.dumps(payload).encode())}"
    signature = hmac.new(secret.encode(), signing_input.encode("ascii"), hashlib.sha256).digest()
    return f"{signing_input}.{_b64(signature)}"


@pytest.fixture
def secret(monkeypatch):
    monkeypatch.setenv("SUPABASE_JWT_SECRET", SECRET)
    monkeypatch.delenv("ENGINE_API_TOKEN", raising=False)
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    return SECRET


@pytest.fixture
def client(tmp_path, monkeypatch):
    raw, external, out = tmp_path / "raw", tmp_path / "external", tmp_path / "outputs"
    for directory in (raw, external, out):
        directory.mkdir(parents=True)
    monkeypatch.setattr(cfg, "RAW", raw)
    monkeypatch.setattr(cfg, "EXTERNAL", external)
    monkeypatch.setattr(cfg, "OUT", out)
    with TestClient(create_app()) as test_client:
        yield test_client


def test_user_token_is_accepted(secret):
    claims = engine_auth.verify(mint(secret))
    assert claims is not None
    assert claims["sub"] == "user-1"


def test_no_secret_configured_means_no_user_tokens(monkeypatch):
    monkeypatch.delenv("SUPABASE_JWT_SECRET", raising=False)
    assert engine_auth.configured() is False
    assert engine_auth.verify(mint()) is None


def test_expired_token_is_refused(secret):
    assert engine_auth.verify(mint(secret, expires_in=-120)) is None


def test_token_is_accepted_inside_the_clock_skew(secret):
    # A browser's clock can be a few seconds behind the issuer's.
    assert engine_auth.verify(mint(secret, expires_in=-5)) is not None


def test_another_secret_is_refused(secret):
    assert engine_auth.verify(mint("not-the-secret")) is None


def test_unsigned_algorithm_is_refused(secret):
    # `alg: none` is the whole point of pinning the algorithm.
    assert engine_auth.verify(mint(secret, alg="none")) is None


def test_signature_is_not_accepted_when_body_is_swapped(secret):
    token = mint(secret)
    header, _, signature = token.split(".")
    forged = _b64(json.dumps({"sub": "admin", "aud": "authenticated", "exp": int(time.time()) + 60}).encode())
    assert engine_auth.verify(f"{header}.{forged}.{signature}") is None


def test_service_role_audience_is_refused(secret):
    # The service_role key is not something a browser may hold.
    assert engine_auth.verify(mint(secret, audience="service_role")) is None


def test_issuer_is_enforced_when_configured(monkeypatch, secret):
    monkeypatch.setenv("SUPABASE_URL", "https://abc.supabase.co")
    assert engine_auth.verify(mint(secret, issuer="https://other.supabase.co/auth/v1")) is None
    assert engine_auth.verify(mint(secret, issuer="https://abc.supabase.co/auth/v1")) is not None


def test_malformed_tokens_are_refused(secret):
    for candidate in ("", "not-a-jwt", "a.b", "a.b.c", "....", "a.b.c.d"):
        assert engine_auth.verify(candidate) is None


# ------------------------------------------------------------- through the app


def test_signed_in_user_reaches_the_engine(client, secret):
    token = mint(secret)
    assert client.get("/health").status_code == 200
    assert client.get("/layers").status_code == 401
    assert client.get("/layers", headers={"Authorization": f"Bearer {token}"}).status_code == 200
    # EventSource cannot set a header, so `?token=` has to work too.
    assert client.get("/layers", params={"token": token}).status_code == 200


def test_operator_token_still_works_alongside_users(client, secret, monkeypatch):
    monkeypatch.setenv("ENGINE_API_TOKEN", "operator-secret")
    user = mint(secret)
    assert client.get("/layers", headers={"Authorization": "Bearer operator-secret"}).status_code == 200
    assert client.get("/layers", headers={"Authorization": f"Bearer {user}"}).status_code == 200
    assert client.get("/layers", headers={"Authorization": "Bearer nonsense"}).status_code == 401


def test_engine_with_only_a_user_secret_is_not_open(client, secret):
    """A hosted deployment may carry no shared token at all."""
    body = client.get("/health").json()
    assert body["auth_required"] is True
    assert body["exec_allowed"] is False
    assert client.get("/status").status_code == 401


def test_desktop_default_stays_open(client, monkeypatch):
    monkeypatch.delenv("ENGINE_API_TOKEN", raising=False)
    monkeypatch.delenv("SUPABASE_JWT_SECRET", raising=False)
    assert client.get("/layers").status_code == 200
    assert client.get("/health").json()["auth_required"] is False
