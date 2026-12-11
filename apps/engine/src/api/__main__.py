"""
Run the workbench API sidecar:

    ENGINE_API_PORT=8642 python -m src.api

Binds 127.0.0.1 only — this is the analyst's own engine, not a service. The
desktop shell spawns it, waits for `ENGINE_API_READY port=...` on stdout and
kills it on exit.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

# Make `src` importable exactly as main.py does, whatever the cwd.
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

import uvicorn

from src.api.app import create_app

HOST = "127.0.0.1"
PORT = int(os.environ.get("ENGINE_API_PORT", "8642"))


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
