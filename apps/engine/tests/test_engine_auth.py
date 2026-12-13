"""Who gets in: the shared operator token, a signed-in user, or nobody.

Two signing schemes, because projects differ: ES256 against the project's
published JWKS (what a current project issues) and HS256 against a shared
secret (older ones). Both are exercised here, including the mistakes that
should stay refused: an unsigned token, a token signed by some other key, a
service_role audience, a stale expiry, and a foreign issuer.

The JWKS lookup is replaced with a locally generated P-256 keypair, so these
tests verify the real verification path without a network round trip.
"""

import base64
import hashlib
import hmac
import json
import time

import jwt as pyjwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient

import src.api.auth as engine_auth
import src.config as cfg
from src.api.app import create_app

SECRET = "test-supabase-jwt-secret-0123456789abcdef"
PROJECT_URL = "https://test.supabase.co"
JWKS_URL = f"{PROJECT_URL}/auth/v1/.well-known/jwks.json"


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _claims(**overrides):
    claims = {
        "sub": "user-1",
        "aud": "authenticated",
        "role": "authenticated",
        "iss": f"{PROJECT_URL}/auth/v1",
        "exp": int(time.time()) + 3600,
        "iat": int(time.time()),
    }
    claims.update(overrides)
    return claims


def mint_hs256(secret: str = SECRET, **overrides) -> str:
    expires_in = overrides.pop("expires_in", 3600)
    return pyjwt.encode(
        _claims(exp=int(time.time()) + expires_in, **overrides),
        secret,
        algorithm="HS256",
    )


class _FakeJwkClient:
    """Stands in for PyJWKClient: serves one public key, no HTTP."""

    def __init__(self, public_key):
        self._public_key = public_key
        self.lookups = 0

    def get_signing_key_from_jwt(self, _token):
        self.lookups += 1

        class _Jwk:
            key = self._public_key

        return _Jwk()


@pytest.fixture
def es256_keypair():
    private_key = ec.generate_private_key(ec.SECP256R1())
    return private_key, private_key.public_key()


@pytest.fixture
def jwks(monkeypatch, es256_keypair):
    """Point the verifier at a local keypair instead of the network."""
    _, public_key = es256_keypair
    client = _FakeJwkClient(public_key)
    monkeypatch.setattr(engine_auth, "_jwk_client", lambda _url: client)
    monkeypatch.setattr(engine_auth, "_jwks_url", lambda: JWKS_URL)
    monkeypatch.setenv("SUPABASE_URL", PROJECT_URL)
    monkeypatch.delenv("SUPABASE_JWT_SECRET", raising=False)
    return client


def mint_es256(private_key, **overrides) -> str:
    expires_in = overrides.pop("expires_in", 3600)
    return pyjwt.encode(
        _claims(exp=int(time.time()) + expires_in, **overrides),
        private_key,
        algorithm="ES256",
        headers={"kid": "test-key"},
    )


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


# ------------------------------------------------------------------- ES256


def test_es256_token_is_accepted(jwks, es256_keypair):
    private_key, _ = es256_keypair
    claims = engine_auth.verify(mint_es256(private_key))
    assert claims is not None
    assert claims["sub"] == "user-1"
    assert jwks.lookups == 1


def test_es256_token_signed_by_another_key_is_refused(jwks):
    other = ec.generate_private_key(ec.SECP256R1())
    assert engine_auth.verify(mint_es256(other)) is None


def test_es256_token_without_a_project_url_is_refused(monkeypatch, es256_keypair):
    """A symmetric secret cannot stand in for a public key."""
    private_key, _ = es256_keypair
    monkeypatch.setattr(engine_auth, "_jwks_url", lambda: None)
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.setenv("SUPABASE_JWT_SECRET", SECRET)
    assert engine_auth.verify(mint_es256(private_key)) is None


def test_es256_expired_token_is_refused(jwks, es256_keypair):
    private_key, _ = es256_keypair
    assert engine_auth.verify(mint_es256(private_key, expires_in=-120)) is None


def test_es256_refuses_another_issuer(jwks, es256_keypair):
    private_key, _ = es256_keypair
    assert engine_auth.verify(
        mint_es256(private_key, iss="https://somebody-else.supabase.co/auth/v1")
    ) is None


def test_es256_refuses_the_service_role_audience(jwks, es256_keypair):
    private_key, _ = es256_keypair
    assert engine_auth.verify(
        mint_es256(private_key, aud="service_role", role="service_role")
    ) is None


def test_es256_refuses_a_tampered_body(jwks, es256_keypair):
    private_key, _ = es256_keypair
    header, _, signature = mint_es256(private_key).split(".")
    forged = _b64(json.dumps(_claims(sub="admin")).encode())
    assert engine_auth.verify(f"{header}.{forged}.{signature}") is None


# ------------------------------------------------------------------- HS256


def test_hs256_token_is_accepted(monkeypatch):
    monkeypatch.setenv("SUPABASE_JWT_SECRET", SECRET)
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    assert engine_auth.verify(mint_hs256())["sub"] == "user-1"


def test_hs256_token_with_another_secret_is_refused(monkeypatch):
    monkeypatch.setenv("SUPABASE_JWT_SECRET", SECRET)
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    assert engine_auth.verify(mint_hs256("not-the-secret-either-0123456789abcd")) is None


def test_unsigned_algorithm_is_refused(jwks, es256_keypair):
    # `alg: none` is the whole point of pinning the algorithm.
    private_key, _ = es256_keypair
    header = _b64(json.dumps({"alg": "none", "typ": "JWT"}).encode())
    payload = _b64(json.dumps(_claims()).encode())
    assert engine_auth.verify(f"{header}.{payload}.") is None


def test_malformed_tokens_are_refused(monkeypatch):
    monkeypatch.setenv("SUPABASE_JWT_SECRET", SECRET)
    for candidate in ("", "not-a-jwt", "a.b", "a.b.c", "....", "a.b.c.d"):
        assert engine_auth.verify(candidate) is None


# ------------------------------------------------------------- through the app


def test_signed_in_user_reaches_the_engine(client, jwks, es256_keypair, monkeypatch):
    monkeypatch.setenv("ENGINE_API_TOKEN", "operator-secret")
    private_key, _ = es256_keypair
    token = mint_es256(private_key)

    assert client.get("/health").status_code == 200
    assert client.get("/layers").status_code == 401
    assert client.get("/layers", headers={"Authorization": f"Bearer {token}"}).status_code == 200
    # EventSource cannot set a header, so `?token=` has to work too.
    assert client.get("/layers", params={"token": token}).status_code == 200


def test_operator_token_still_works_alongside_users(client, jwks, monkeypatch):
    monkeypatch.setenv("ENGINE_API_TOKEN", "operator-secret")
    assert client.get("/layers", headers={"Authorization": "Bearer operator-secret"}).status_code == 200
    assert client.get("/layers", headers={"Authorization": "Bearer nonsense"}).status_code == 401


def test_a_local_sidecar_that_knows_the_project_stays_open(client, monkeypatch):
    """SUPABASE_URL alone must not turn a desktop sidecar into a guarded one."""
    monkeypatch.setenv("SUPABASE_URL", PROJECT_URL)
    monkeypatch.delenv("ENGINE_API_TOKEN", raising=False)
    monkeypatch.delenv("SUPABASE_JWT_SECRET", raising=False)
    assert client.get("/layers").status_code == 200
    assert client.get("/health").json()["auth_required"] is False
    assert client.get("/health").json()["exec_allowed"] is True


def test_engine_with_a_secret_and_no_operator_token_still_guards(client, monkeypatch):
    monkeypatch.setenv("SUPABASE_JWT_SECRET", SECRET)
    monkeypatch.delenv("ENGINE_API_TOKEN", raising=False)
    body = client.get("/health").json()
    assert body["auth_required"] is True
    assert body["exec_allowed"] is False
    assert client.get("/status").status_code == 401
