"""Who is allowed to call the engine.

A desktop sidecar is loopback-only and open: the trust model is the QGIS
console on your own machine. A hosted engine is on the internet, so it has two
ways in:

* the operator's shared token (``ENGINE_API_TOKEN``) — the CLI, the worker, and
  a human driving ``curl``;
* a signed-in user's Supabase access token, verified here — the web app, where
  every visitor already has a session and none of them should ever be handed
  the operator's secret.

The difference matters. The shared token is a perimeter, not an identity: it
says only "somebody told you the password", it cannot be revoked for one user,
and a browser must keep it forever. A Supabase token names the person asking,
expires within the hour, and is the thing a browser is safe to hold.

Which signature has to be checked is the project's decision, not ours, so both
are supported:

* **ES256 against the project's JWKS** — ``SUPABASE_URL`` points at the
  project, and its public keys are published at
  ``/auth/v1/.well-known/jwks.json``. This is what a current project issues:
  user tokens are signed with an asymmetric key, the private half never leaves
  Supabase, and rotation is a new ``kid`` rather than a redeploy.
* **HS256 against ``SUPABASE_JWT_SECRET``** — older projects, where the same
  secret signs the anon key and the user tokens.

A project's *anon key* is not evidence of which one applies: it stays an HS256
token even after the project moves to asymmetric signing, so inferring the
algorithm from it is how the first version of this file went wrong. Both paths
pin the algorithm they accept and refuse anything else.

Environment:

* ``SUPABASE_URL`` — the project URL. Required for ES256 (it locates the JWKS)
  and used to pin the ``iss`` claim on every token.
* ``SUPABASE_JWT_SECRET`` — only for HS256 projects. Unset it on an ES256
  project; it is not a knob, it is a different signing scheme.
"""

from __future__ import annotations

import base64
import json
import os
import threading
import time
from typing import Any

import jwt as pyjwt
from jwt import PyJWKClient

#: Tolerated clock skew between the token issuer and this host.
LEEWAY_SECONDS = 30

#: The audience Supabase puts on a signed-in user's access token. The anon and
#: service_role keys carry a different one, and neither belongs in a browser
#: call to this engine.
USER_AUDIENCE = "authenticated"

#: Signature algorithms a user token may arrive with, and the only ones served.
ASYMMETRIC_ALGORITHMS = frozenset({"ES256", "RS256"})
SYMMETRIC_ALGORITHM = "HS256"

#: How long fetched public keys are trusted before the next lookup refetches.
JWKS_LIFESPAN_SECONDS = 600

_jwks_clients: dict[str, PyJWKClient] = {}
_jwks_lock = threading.Lock()


def _supabase_url() -> str:
    return os.getenv("SUPABASE_URL", "").strip().rstrip("/")


def _jwt_secret() -> str:
    return os.getenv("SUPABASE_JWT_SECRET", "").strip()


def secret_configured() -> bool:
    """Whether a symmetric secret is configured (an HS256-era project)."""
    return bool(_jwt_secret())


def user_tokens_possible() -> bool:
    """Whether a user token could be checked at all on this deployment."""
    return bool(_supabase_url()) or secret_configured()


def _jwks_url() -> str | None:
    base = _supabase_url()
    return f"{base}/auth/v1/.well-known/jwks.json" if base else None


def _jwk_client(url: str) -> PyJWKClient:
    """One client per project, so its cache survives across requests."""
    with _jwks_lock:
        client = _jwks_clients.get(url)
        if client is None:
            client = PyJWKClient(url, cache_keys=True, lifespan=JWKS_LIFESPAN_SECONDS, timeout=5)
            _jwks_clients[url] = client
        return client


def _b64url(segment: str) -> bytes:
    return base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4))


def _header(token: str) -> dict[str, Any] | None:
    try:
        header = json.loads(_b64url(token.split(".")[0]))
    except Exception:
        return None
    return header if isinstance(header, dict) else None


def _claims_accepted(claims: dict[str, Any]) -> bool:
    """The checks a signature alone does not make."""
    now = time.time()
    expires = claims.get("exp")
    if not isinstance(expires, (int, float)) or expires < now - LEEWAY_SECONDS:
        return False
    not_before = claims.get("nbf")
    if isinstance(not_before, (int, float)) and not_before > now + LEEWAY_SECONDS:
        return False
    if claims.get("aud") != USER_AUDIENCE:
        return False
    role = claims.get("role")
    if role is not None and role != USER_AUDIENCE:
        return False
    issuer = _supabase_url()
    if issuer and claims.get("iss") != f"{issuer}/auth/v1":
        return False
    return True


def verify(token: str) -> dict[str, Any] | None:
    """The claims of a valid Supabase access token, or None.

    Returns None for every failure — wrong shape, unknown key, bad signature,
    expired, wrong audience — because the caller's only decision is allow or
    refuse.
    """
    if not token or token.count(".") != 2:
        return None

    header = _header(token)
    algorithm = header.get("alg") if header else None

    try:
        if algorithm in ASYMMETRIC_ALGORITHMS:
            jwks = _jwks_url()
            if not jwks:
                # Without the project URL there is nothing to check ES256
                # against; a symmetric secret cannot stand in for it.
                return None
            key = _jwk_client(jwks).get_signing_key_from_jwt(token).key
            claims = pyjwt.decode(
                token,
                key,
                algorithms=[algorithm],
                audience=USER_AUDIENCE,
                leeway=LEEWAY_SECONDS,
                options={"require": ["exp"], "verify_aud": True},
            )
        elif algorithm == SYMMETRIC_ALGORITHM:
            secret = _jwt_secret()
            if not secret:
                return None
            claims = pyjwt.decode(
                token,
                secret,
                algorithms=[SYMMETRIC_ALGORITHM],
                audience=USER_AUDIENCE,
                leeway=LEEWAY_SECONDS,
                options={"require": ["exp"], "verify_aud": True},
            )
        else:
            # "none", or an algorithm this deployment does not speak.
            return None
    except pyjwt.InvalidTokenError:
        return None
    except Exception:
        # An unreachable JWKS endpoint refuses rather than waves a token in.
        return None

    if not isinstance(claims, dict) or not _claims_accepted(claims):
        return None
    return claims
