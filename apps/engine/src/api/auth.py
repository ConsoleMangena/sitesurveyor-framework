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

Verification is HS256 against ``SUPABASE_JWT_SECRET`` — the symmetric secret
Supabase signs access tokens with. No dependency is pulled in for it: this is
one HMAC and four claim checks, and a JWT library would still have to be told
not to trust the token's own ``alg``.

Environment:

* ``SUPABASE_JWT_SECRET`` — the project's JWT secret. Unset, user tokens are
  refused and only the operator token gets in.
* ``SUPABASE_URL`` — optional; when set, the ``iss`` claim must name this
  project, which stops a token signed with the same secret for anything else
  from being replayed here.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import os
import time
from typing import Any

#: Tolerated clock skew between the token issuer and this host.
LEEWAY_SECONDS = 30

#: The audience Supabase puts on a signed-in user's access token. The anon and
#: service_role keys carry a different one, and neither belongs in a browser
#: call to this engine.
USER_AUDIENCE = "authenticated"


def configured() -> bool:
    """Whether user tokens can be verified at all on this deployment."""
    return bool(os.getenv("SUPABASE_JWT_SECRET", "").strip())


def _b64url(segment: str) -> bytes:
    """Decode one base64url segment; JWT segments omit their padding."""
    padding = "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + padding)


def _json_segment(segment: str) -> dict[str, Any]:
    claims = json.loads(_b64url(segment))
    if not isinstance(claims, dict):
        raise ValueError("segment is not an object")
    return claims


def verify(token: str) -> dict[str, Any] | None:
    """The claims of a valid Supabase access token, or None.

    Returns None for every failure — wrong shape, wrong signature, expired,
    wrong audience — because the caller's only decision is allow or refuse.
    """
    secret = os.getenv("SUPABASE_JWT_SECRET", "").strip()
    if not secret or not token or token.count(".") != 2:
        return None

    header_segment, payload_segment, signature_segment = token.split(".")

    try:
        header = _json_segment(header_segment)
        # Pin the algorithm. Trusting the header's own `alg` is how "none" and
        # algorithm-confusion attacks get in.
        if header.get("alg") != "HS256":
            return None
        expected = hmac.new(
            secret.encode("utf-8"),
            f"{header_segment}.{payload_segment}".encode("ascii"),
            hashlib.sha256,
        ).digest()
        if not hmac.compare_digest(expected, _b64url(signature_segment)):
            return None
        claims = _json_segment(payload_segment)
    except (ValueError, binascii.Error, UnicodeError):
        return None

    now = time.time()
    expires = claims.get("exp")
    if not isinstance(expires, (int, float)) or expires < now - LEEWAY_SECONDS:
        return None
    not_before = claims.get("nbf")
    if isinstance(not_before, (int, float)) and not_before > now + LEEWAY_SECONDS:
        return None

    if claims.get("aud") != USER_AUDIENCE:
        return None
    role = claims.get("role")
    if role is not None and role != USER_AUDIENCE:
        return None

    issuer = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
    if issuer and claims.get("iss") != f"{issuer}/auth/v1":
        return None

    return claims
