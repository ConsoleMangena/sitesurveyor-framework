"""
Run the workbench API:

    ENGINE_API_PORT=8642 python -m src.api      # desktop sidecar, loopback
    PORT=8080 ENGINE_API_TOKEN=... python -m src.api   # hosted, all interfaces

As a sidecar it binds 127.0.0.1: this is the analyst's own engine, not a
service. The desktop shell spawns it, waits for `ENGINE_API_READY port=...` on
stdout and kills it on exit. On a container platform `$PORT` is in the
environment, which means "listen on everything" -- see `src/api/bind.py`. The
hosted instance is guarded by `ENGINE_API_TOKEN`.
"""

from __future__ import annotations

import sys
from pathlib import Path

# Make `src` importable exactly as main.py does, whatever the cwd.
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

# Boot telemetry, before any engine import: the desktop shell tees this
# stream into the dev log, so a sidecar that never reaches READY can be
# diagnosed from where it stopped.
print("ENGINE_API_BOOT", flush=True)

import faulthandler

faulthandler.enable()
# Startup watchdog: if boot wedges before uvicorn binds, dump every thread's
# stack after 20 s. The lifespan cancels it the moment the server is up — a
# healthy sidecar runs forever, a wedged one leaves a stack trace behind.
faulthandler.dump_traceback_later(20, exit=True)

import uvicorn

from src.api.app import create_app
from src.api.bind import bind_host, bind_port

HOST = bind_host()
PORT = bind_port()


def main() -> None:
    uvicorn.run(
        create_app(),
        host=HOST,
        port=PORT,
        log_level="warning",
        access_log=False,
    )


if __name__ == "__main__":
    main()
