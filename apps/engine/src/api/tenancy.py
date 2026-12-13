"""Which workspace a request belongs to.

The engine used to have exactly one answer — "this disk" — because it was a
sidecar on one machine for one person. The moment the hosted engine took a
signed-in user's token, that stopped being true: every caller shared one
working directory, and `/ws` listed it to whoever asked.

So a request carries a workspace, and the workspace carries the folders:

    <state>/workspaces/<workspace_id>/data/raw/<site>_<key>/
    <state>/workspaces/<workspace_id>/outputs/<site>_<key>/

A desktop sidecar keeps `local` — no Supabase, no membership, no change to the
place its data already lives.

Membership is decided by the database, never by the client: the app may say
which workspace it is showing (`X-Workspace-Id`), but the engine checks that
row in `workspace_members` before believing it. A user who names a workspace
they do not belong to is refused rather than silently given their own.
"""

from __future__ import annotations

import os
import threading
import time
from contextvars import ContextVar
from typing import Any

import requests

#: The workspace a desktop sidecar works in: no tenants, no network.
LOCAL_WORKSPACE = "local"

_WORKSPACE_VAR: ContextVar[str] = ContextVar("sitesurveyor_workspace", default=LOCAL_WORKSPACE)

#: How long a membership answer is trusted before it is asked again.
MEMBERSHIP_TTL_SECONDS = 60

_cache: dict[tuple[str, str], float] = {}
_cache_lock = threading.Lock()


class WorkspaceRefused(Exception):
    """The caller named a workspace that is not theirs, or belongs to none."""

    def __init__(self, status: int, detail: str) -> None:
        super().__init__(detail)
        self.status = status
        self.detail = detail


def current() -> str:
    return _WORKSPACE_VAR.get()


def bind(workspace_id: str | None) -> Any:
    """Work in `workspace_id` for the rest of this context; returns a token."""
    return _WORKSPACE_VAR.set((workspace_id or "").strip() or LOCAL_WORKSPACE)


def restore(token: Any) -> None:
    """Undo a `bind`."""
    try:
        _WORKSPACE_VAR.reset(token)
    except (ValueError, RuntimeError):  # bound in another context already gone
        pass


def requested(request: Any) -> str:
    """The workspace the caller says it is showing, if it said anything."""
    return (request.headers.get("x-workspace-id") or "").strip()


def _platform() -> tuple[str, str] | None:
    """Supabase URL and service key, when this deployment has them."""
    url = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
    key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    return (url, key) if url and key else None


def _remember(key: tuple[str, str]) -> bool:
    """True while the cached answer is still fresh."""
    with _cache_lock:
        seen = _cache.get(key)
    return seen is not None and seen > time.time()


def _memberships(platform: tuple[str, str], user_id: str) -> list[str]:
    """The workspaces this user may see, active ones only, newest first."""
    url, key = platform
    try:
        response = requests.get(
            f"{url}/rest/v1/workspace_members",
            params={
                "select": "workspace_id,created_at",
                "user_id": f"eq.{user_id}",
                "status": "eq.active",
                "order": "created_at.asc",
                "limit": "20",
            },
            headers={"apikey": key, "Authorization": f"Bearer {key}"},
            timeout=5,
        )
    except requests.RequestException:
        # Refuse rather than guess: falling back to another workspace would
        # hand this caller somebody else's files.
        raise WorkspaceRefused(503, "could not check workspace membership")
    if response.status_code >= 400:
        raise WorkspaceRefused(503, "could not check workspace membership")
    try:
        rows = response.json()
    except ValueError:
        raise WorkspaceRefused(503, "workspace membership answer was not JSON")
    return [row["workspace_id"] for row in rows if isinstance(row, dict) and row.get("workspace_id")]


def choose(claims: dict[str, Any], requested_id: str = "") -> str:
    """The workspace this request works in, without binding it.

    `local` on a sidecar with no Supabase. On a hosted engine the workspace is
    always one the caller demonstrably belongs to: the named one if they named
    it, otherwise their first active membership -- which is the whole story for
    every account that has exactly one.
    """
    platform = _platform()
    if platform is None:
        return LOCAL_WORKSPACE

    user_id = str(claims.get("sub") or "").strip()
    if not user_id:
        raise WorkspaceRefused(403, "this token names no user")

    if requested_id and _remember((user_id, requested_id)):
        return requested_id

    allowed = _memberships(platform, user_id)
    if requested_id:
        if requested_id not in allowed:
            raise WorkspaceRefused(403, "not a member of that workspace")
        chosen = requested_id
    elif allowed:
        chosen = allowed[0]
    else:
        raise WorkspaceRefused(403, "this account belongs to no workspace yet")

    with _cache_lock:
        _cache[(user_id, chosen)] = time.time() + MEMBERSHIP_TTL_SECONDS
    return chosen


def resolve(claims: dict[str, Any], requested_id: str = "") -> str:
    """Choose the workspace and make it current."""
    chosen = choose(claims, requested_id)
    bind(chosen)
    return chosen


def forget() -> None:
    """Drop cached memberships (tests, and after a membership change)."""
    with _cache_lock:
        _cache.clear()
