"""Where the workbench API listens.

Two hosts, one entrypoint. The desktop shell spawns the API as a sidecar on
loopback and talks to it on a port it reads from the READY line; a container
platform (Railway, Render, Fly) hands the process `$PORT` and expects it on
every interface. Deciding that here, rather than in the entrypoint, keeps the
sidecar's promise -- an analyst's engine is never reachable from the network
just because a variable was set somewhere else -- while letting the same image
serve the hosted Sandbox.
"""

from __future__ import annotations

import os
from typing import Mapping

DEFAULT_PORT = 8642


def bind_host(env: Mapping[str, str] | None = None) -> str:
    """The interface to bind.

    `ENGINE_API_HOST` wins when set. Otherwise a `$PORT` in the environment
    means a platform is running us, so listen on all interfaces; without one we
    are a desktop sidecar and stay on loopback.
    """
    source = os.environ if env is None else env
    explicit = source.get("ENGINE_API_HOST", "").strip()
    if explicit:
        return explicit
    if source.get("PORT", "").strip():
        return "0.0.0.0"
    return "127.0.0.1"


def bind_port(env: Mapping[str, str] | None = None) -> int:
    """The port to bind: `ENGINE_API_PORT`, then the platform's `$PORT`."""
    source = os.environ if env is None else env
    for key in ("ENGINE_API_PORT", "PORT"):
        raw = source.get(key, "").strip()
        if not raw:
            continue
        try:
            return int(raw)
        except ValueError as error:
            raise SystemExit(f"{key}={raw!r} is not a port number") from error
    return DEFAULT_PORT
