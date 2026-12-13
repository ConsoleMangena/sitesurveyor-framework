"""Secrets the engine's data sources need, set from the app rather than a shell.

Two geodetic sources are credential-gated and had no way in: ICESat-2 laser
altimetry wants a (free) SlideRule API key, and SWOT water-surface points want a
NASA Earthdata token. Until now the only route was editing the environment and
restarting -- which a desktop user cannot do from the UI at all.

The keys set here are written to ``STATE_DIR/secrets.json`` (mode 0600) and
applied to ``os.environ``, which is where the providers already look them up at
call time, so a saved key takes effect on the next run without a restart and
survives one. A key already present in the environment wins: an operator who
provisioned it on the server is not overridden by a stale file.

Nothing in this module ever returns a secret value: ``status()`` reports
configured-or-not and where it came from.
"""
from __future__ import annotations

import json
import os
import stat
from pathlib import Path
from typing import Any

#: The secrets the engine can hold, and the variable each provider reads.
SECRET_ENV: dict[str, str] = {
    "sliderule_api_key": "SITESURVEYOR_SLIDERULE_API_KEY",
    "earthdata_token": "EARTHDATA_TOKEN",
}

#: Where the values are expected from, quoted in errors so a run says it once.
SECRET_HELP: dict[str, str] = {
    "sliderule_api_key": "free key from slideruleearth.io (Settings → Secrets)",
    "earthdata_token": "NASA Earthdata token from urs.earthdata.nasa.gov (Settings → Secrets)",
}

#: Long enough for an Earthdata JWT, short enough to refuse a pasted file.
MAX_SECRET_CHARS = 4096


def _store_path() -> Path:
    from src import config as cfg

    return Path(cfg.STATE_DIR) / "secrets.json"


def _read_file() -> dict[str, str]:
    try:
        data = json.loads(_store_path().read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    if not isinstance(data, dict):
        return {}
    return {name: value for name, value in data.items() if name in SECRET_ENV and isinstance(value, str)}


def _write_file(values: dict[str, str]) -> None:
    path = _store_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    staging = path.with_name(path.name + ".tmp")
    staging.write_text(json.dumps(values, indent=2), encoding="utf-8")
    try:
        # The one file in the workspace that is nobody else's business.
        os.chmod(staging, stat.S_IRUSR | stat.S_IWUSR)
    except OSError:
        pass  # a filesystem without POSIX modes still gets the file
    staging.replace(path)


def load() -> dict[str, str]:
    """Apply saved secrets to the environment, unless the environment has one.

    Called once when the API is created: the workers and the console subprocesses
    inherit ``os.environ``, so this is the only place the file is read.
    """
    saved = _read_file()
    applied: dict[str, str] = {}
    for name, variable in SECRET_ENV.items():
        if os.getenv(variable, "").strip():
            continue
        value = saved.get(name, "").strip()
        if value:
            os.environ[variable] = value
            applied[name] = value
    return applied


def status() -> dict[str, dict[str, Any]]:
    """Configured-or-not per secret, plus where the value came from."""
    saved = _read_file()
    report: dict[str, dict[str, Any]] = {}
    for name, variable in SECRET_ENV.items():
        live = os.getenv(variable, "").strip()
        if not live:
            report[name] = {"configured": False, "source": "none"}
            continue
        # The environment always wins at load time, so a live value that matches
        # the file came from the file.
        report[name] = {
            "configured": True,
            "source": "saved" if saved.get(name, "").strip() == live else "environment",
        }
    return report


def set_secret(name: str, value: str | None) -> dict[str, dict[str, Any]]:
    """Save (`value`) or clear (`""`/None) one secret, and apply it right away."""
    if name not in SECRET_ENV:
        raise ValueError(f"unknown secret '{name}'; choose from {', '.join(sorted(SECRET_ENV))}")
    cleaned = (value or "").strip()
    if len(cleaned) > MAX_SECRET_CHARS:
        raise ValueError(f"that {name} is longer than {MAX_SECRET_CHARS} characters — paste the key alone")
    if any(character.isspace() for character in cleaned):
        raise ValueError(f"that {name} contains whitespace — paste the key alone, with no line breaks")

    saved = _read_file()
    variable = SECRET_ENV[name]
    if cleaned:
        saved[name] = cleaned
        os.environ[variable] = cleaned
    else:
        saved.pop(name, None)
        os.environ.pop(variable, None)
    _write_file(saved)
    return status()


def describe(name: str) -> str:
    """The one-line 'where do I get this' a runtime error quotes."""
    return SECRET_HELP.get(name, name)
