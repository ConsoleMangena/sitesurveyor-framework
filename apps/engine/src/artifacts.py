"""Where fetched data actually lives.

The engine's disk used to be the archive as well as the cache. A desktop
sidecar can get away with that; a hosted container cannot. It is wiped on every
deploy, it is not backed up, and the next AOI that needs the same box pays for
the download again. An analyst who fetched a 40 km box yesterday should not lose
it because Railway rolled a release overnight.

So Storage is the archive and the disk is a cache in front of it:

    workspace-artifacts/<workspace_id>/<kind>/<site_slug>/<cache_key>/<file>

`kind` separates raw inputs from survey outputs, and the workspace id comes
first because the bucket's row-level policy reads it as the path's first
segment -- the database, not this module, decides who may read it.

Everything here is best-effort by design. A survey that cannot reach Storage
still runs; it just does not survive the container. The one thing that must
never happen is a survey failing because an archive was slow, so every call
swallows its errors and logs them.
"""

from __future__ import annotations

import os
import threading
import time
from pathlib import Path
from typing import Any, Iterable

import requests

from src.api import tenancy

#: Same bucket the migration creates, with one policy: a member of the
#: workspace named by the path's first segment may read.
BUCKET = "workspace-artifacts"

#: Files this small are cheaper to re-fetch than to round trip through Storage.
MIN_BYTES = 1024

#: Provenance sidecars travel with their raster or the pair is meaningless.
SIDECAR_SUFFIX = ".src"

_TIMEOUT = 120


def _platform() -> tuple[str, str] | None:
    url = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
    key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    return (url, key) if url and key else None


def enabled() -> bool:
    """Whether there is somewhere to archive to, in a workspace worth archiving.

    A sidecar resolves to `local` and has no platform: its disk *is* the
    archive, so it keeps writing there and nothing changes for it.
    """
    return _platform() is not None and tenancy.current() != tenancy.LOCAL_WORKSPACE


def _session(platform: tuple[str, str]) -> tuple[requests.Session, str, str]:
    url, key = platform
    session = requests.Session()
    session.headers.update({"apikey": key, "Authorization": f"Bearer {key}"})
    return session, f"{url}/rest/v1", f"{url}/storage/v1/object/{BUCKET}"


def current_site() -> tuple[str, str]:
    """The AOI the engine is pointed at: its slug and its cache key."""
    import src.config as cfg

    site = cfg.SiteContext.current()
    return site.slug, site.cache_key


def object_path(kind: str, site_slug: str, cache_key: str, name: str) -> str:
    return f"{tenancy.current()}/{kind}/{site_slug}/{cache_key}/{name}"


def _content_type(name: str) -> str:
    lowered = name.lower()
    if lowered.endswith((".tif", ".tiff")):
        return "image/tiff"
    if lowered.endswith(".json"):
        return "application/json"
    if lowered.endswith(".csv"):
        return "text/csv"
    if lowered.endswith(".png"):
        return "image/png"
    if lowered.endswith((".txt", ".src")):
        return "text/plain"
    return "application/octet-stream"


def _record(session: requests.Session, rest: str, row: dict[str, Any]) -> None:
    response = session.post(
        f"{rest}/workspace_artifacts",
        json=row,
        headers={"Prefer": "resolution=merge-duplicates,return=minimal"},
        timeout=_TIMEOUT,
    )
    if not response.ok:
        raise RuntimeError(f"artifact row: {response.status_code} {response.text[:200]}")


def _upload(session: requests.Session, storage: str, path: str, body: bytes,
            content_type: str) -> None:
    response = session.post(
        f"{storage}/{path}",
        data=body,
        headers={"Content-Type": content_type, "x-upsert": "true"},
        timeout=_TIMEOUT,
    )
    if not response.ok:
        raise RuntimeError(f"upload {path}: {response.status_code} {response.text[:200]}")


def _provenance(directory: Path, name: str) -> str | None:
    """The coverageid recorded beside a raster, if it has one."""
    sidecar = directory / f"{Path(name).stem}{SIDECAR_SUFFIX}"
    try:
        return sidecar.read_text(encoding="utf-8").strip() or None
    except OSError:
        return None


def mirror(directory: Path, kind: str, names: Iterable[str] | None = None,
           site_slug: str | None = None, cache_key: str | None = None) -> int:
    """Archive the named files (default: everything) from `directory`.

    Called at the end of a fetch and of a survey run, so the next container --
    or the next account to ask for the same box -- does not start from nothing.
    Returns how many objects were written.
    """
    if not enabled():
        return 0
    platform = _platform()
    if platform is None:  # pragma: no cover - enabled() already checked
        return 0
    if site_slug is None or cache_key is None:
        site_slug, cache_key = current_site()

    wanted = [directory / name for name in names] if names is not None else sorted(directory.glob("*"))
    uploaded = 0
    try:
        session, rest, storage = _session(platform)
    except Exception as exc:  # noqa: BLE001 - never fail a survey over an archive
        print(f"[archive] unavailable: {type(exc).__name__}: {exc}")
        return 0

    for path in wanted:
        try:
            if not path.is_file() or path.stat().st_size < MIN_BYTES:
                continue
            if path.suffix == SIDECAR_SUFFIX:
                continue  # uploaded with its raster, below
            body = path.read_bytes()
            path_in_bucket = object_path(kind, site_slug, cache_key, path.name)
            _upload(session, storage, path_in_bucket, body, _content_type(path.name))
            _record(
                session, rest,
                {
                    "workspace_id": tenancy.current(),
                    "bucket": BUCKET,
                    "path": path_in_bucket,
                    "kind": kind,
                    "site_slug": site_slug,
                    "cache_key": cache_key,
                    "bytes": len(body),
                    "content_type": _content_type(path.name),
                    "coverage": _provenance(directory, path.name),
                },
            )
            uploaded += 1
            sidecar = directory / f"{path.stem}{SIDECAR_SUFFIX}"
            if sidecar.is_file():
                sidecar_path = object_path(kind, site_slug, cache_key, sidecar.name)
                _upload(session, storage, sidecar_path, sidecar.read_bytes(), "text/plain")
                _record(
                    session, rest,
                    {
                        "workspace_id": tenancy.current(),
                        "bucket": BUCKET,
                        "path": sidecar_path,
                        "kind": kind,
                        "site_slug": site_slug,
                        "cache_key": cache_key,
                        "bytes": sidecar.stat().st_size,
                        "content_type": "text/plain",
                        "coverage": _provenance(directory, path.name),
                    },
                )
        except Exception as exc:  # noqa: BLE001 - one bad object must not stop the rest
            print(f"[archive] {path.name}: {type(exc).__name__}: {exc}")
    if uploaded:
        print(f"[archive] {uploaded} file(s) kept in {BUCKET}/{kind}/{site_slug}/{cache_key}")
    return uploaded


def restore(directory: Path, kind: str, names: Iterable[str] | None = None,
            site_slug: str | None = None, cache_key: str | None = None) -> list[str]:
    """Pull archived files back into `directory` where the cache lacks them.

    This is what makes a fresh container behave like a warm one: the fetch loop
    finds the raster already in place and never calls DE Africa.
    """
    if not enabled():
        return []
    platform = _platform()
    if platform is None:  # pragma: no cover - enabled() already checked
        return []
    if site_slug is None or cache_key is None:
        site_slug, cache_key = current_site()

    wanted = list(names) if names is not None else []
    try:
        session, rest, storage = _session(platform)
        params = {
            "select": "path",
            "bucket": f"eq.{BUCKET}",
            "workspace_id": f"eq.{tenancy.current()}",
            "kind": f"eq.{kind}",
            "site_slug": f"eq.{site_slug}",
            "cache_key": f"eq.{cache_key}",
            "limit": "500",
        }
        response = session.get(f"{rest}/workspace_artifacts", params=params, timeout=_TIMEOUT)
        if not response.ok:
            return []
        rows = response.json() or []
    except Exception as exc:  # noqa: BLE001 - a cold cache is not an error
        print(f"[archive] could not read the index: {type(exc).__name__}: {exc}")
        return []

    wanted_set = set(wanted)
    restored: list[str] = []
    directory.mkdir(parents=True, exist_ok=True)
    for row in rows:
        try:
            path_in_bucket = str(row.get("path") or "")
            name = path_in_bucket.rsplit("/", 1)[-1]
            if not name:
                continue
            if wanted_set and name not in wanted_set and not name.endswith(SIDECAR_SUFFIX):
                continue
            destination = directory / name
            if destination.exists() and destination.stat().st_size > 0:
                continue
            body = session.get(f"{storage}/{path_in_bucket}", timeout=_TIMEOUT)
            if not body.ok or not body.content:
                continue
            destination.write_bytes(body.content)
            restored.append(name)
        except Exception as exc:  # noqa: BLE001 - skip this object, keep the rest
            print(f"[archive] restore {row.get('path')}: {type(exc).__name__}: {exc}")
    if restored:
        print(f"[archive] {len(restored)} file(s) restored from {BUCKET}/{kind}/{site_slug}/{cache_key}")
    return restored


def listing(kind: str | None = None, site_slug: str | None = None,
            limit: int = 200) -> list[dict[str, Any]]:
    """The archive's index for this workspace, newest first.

    The Files panel shows what is *here*; this shows what is here only in
    Storage, so a file is findable after the container that made it is gone.
    """
    if not enabled():
        return []
    platform = _platform()
    if platform is None:  # pragma: no cover - enabled() already checked
        return []
    try:
        session, rest, _storage = _session(platform)
        params = {
            "select": "path,kind,site_slug,cache_key,bytes,content_type,coverage,created_at",
            "workspace_id": f"eq.{tenancy.current()}",
            "order": "created_at.desc",
            "limit": str(max(1, min(limit, 500))),
        }
        if kind:
            params["kind"] = f"eq.{kind}"
        if site_slug:
            params["site_slug"] = f"eq.{site_slug}"
        response = session.get(f"{rest}/workspace_artifacts", params=params, timeout=_TIMEOUT)
        if not response.ok:
            return []
        rows = response.json() or []
    except Exception as exc:  # noqa: BLE001 - the panel shows an empty archive instead
        print(f"[archive] could not read the index: {type(exc).__name__}: {exc}")
        return []

    return [
        {
            "path": row.get("path"),
            "name": str(row.get("path") or "").rsplit("/", 1)[-1],
            "kind": row.get("kind"),
            "site_slug": row.get("site_slug"),
            "cache_key": row.get("cache_key"),
            "bytes": int(row.get("bytes") or 0),
            "content_type": row.get("content_type"),
            "coverage": row.get("coverage"),
            "created_at": row.get("created_at"),
        }
        for row in rows
        if row.get("path")
    ]


def object_bytes(path_in_bucket: str) -> bytes | None:
    """One archived object, as bytes, or None if it is not this workspace's."""
    if not enabled():
        return None
    platform = _platform()
    if platform is None:  # pragma: no cover
        return None
    if not path_in_bucket.startswith(f"{tenancy.current()}/"):
        # The bucket policy would refuse this too; refusing here keeps the
        # engine from being the place that forgot to ask.
        return None
    try:
        session, _rest, storage = _session(platform)
        response = session.get(f"{storage}/{path_in_bucket}", timeout=_TIMEOUT)
        if not response.ok or not response.content:
            return None
        return response.content
    except Exception as exc:  # noqa: BLE001
        print(f"[archive] read {path_in_bucket}: {type(exc).__name__}: {exc}")
        return None


def restore_object(path_in_bucket: str) -> Path | None:
    """Put one archived file back where the engine looks for it.

    What the panel's "restore" button does: after this, the console expression
    `cfg.RAW / "dem.tif"` refers to a file that exists. The destination is the
    folder the engine is *currently* pointed at, not the one the archive row was
    written from, so a restored coverage lands where the next fetch looks.
    """
    import src.config as cfg

    body = object_bytes(path_in_bucket)
    if body is None:
        return None
    kind = path_in_bucket.split("/")[1] if path_in_bucket.count("/") >= 2 else "raw"
    directory = Path(cfg.RAW) if kind == "raw" else Path(cfg.OUT)
    directory.mkdir(parents=True, exist_ok=True)
    destination = directory / path_in_bucket.rsplit("/", 1)[-1]
    destination.write_bytes(body)
    return destination


#: Raw coverages expire; deliverables do not. A raster a survey already read
#: can be fetched again, a signed dossier cannot be reproduced from nothing.
RAW_TTL_DAYS = 30


def prune(keep_days: int = RAW_TTL_DAYS) -> int:
    """Delete raw coverages older than `keep_days`, in every workspace.

    Without this the archive only grows: every AOI anyone ever tried keeps its
    rasters forever. Only `raw` rows expire -- outputs and deliverables are the
    survey's evidence and stay until somebody asks for them to go.
    """
    if _platform() is None:
        return 0
    platform = _platform()
    if platform is None:  # pragma: no cover
        return 0
    cutoff = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - keep_days * 86400))
    try:
        session, rest, storage = _session(platform)
        response = session.get(
            f"{rest}/workspace_artifacts",
            params={
                "select": "path",
                "kind": "eq.raw",
                "created_at": f"lt.{cutoff}",
                "limit": "500",
            },
            timeout=_TIMEOUT,
        )
        if not response.ok:
            return 0
        rows = response.json() or []
    except Exception as exc:  # noqa: BLE001
        print(f"[archive] prune could not read the index: {type(exc).__name__}: {exc}")
        return 0

    removed = 0
    for row in rows:
        path_in_bucket = str(row.get("path") or "")
        if not path_in_bucket:
            continue
        try:
            session.delete(f"{storage}/{path_in_bucket}", timeout=_TIMEOUT)
            session.delete(
                f"{rest}/workspace_artifacts",
                params={"path": f"eq.{path_in_bucket}"},
                timeout=_TIMEOUT,
            )
            removed += 1
        except Exception as exc:  # noqa: BLE001
            print(f"[archive] prune {path_in_bucket}: {type(exc).__name__}: {exc}")
    if removed:
        print(f"[archive] pruned {removed} raw file(s) older than {keep_days} days")
    return removed


def prune_in_background() -> None:
    """Start a prune, off the request path.

    Called once as the API comes up: a container that has just started is the
    one moment nobody is waiting on a survey.
    """

    def _run() -> None:
        try:
            prune()
        except Exception as exc:  # noqa: BLE001 - housekeeping never crashes the API
            print(f"[archive] prune failed: {type(exc).__name__}: {exc}")

    if _platform() is None:
        return
    threading.Thread(target=_run, name="artifact-prune", daemon=True).start()
