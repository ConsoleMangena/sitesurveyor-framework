"""
FastAPI application: the workbench's view of the engine.

Every route wraps engine code. Nothing here computes geoscience — it lists,
runs, styles and ships what `src/fetch_data`, `src/engines/*`, `src/report`
and `src/config` already do.

Site isolation: the app holds one stored `SiteContext`. Sync endpoints run
on a threadpool, so each handler applies the stored context to its own
thread before touching `src.config`, and each job captures the context at
submit time and re-activates it on the job worker thread. That is what
makes per-AOI raw/output directories (and concurrent *reads*) safe.
"""

from __future__ import annotations

import csv
import faulthandler
import hashlib
import importlib
import os
import re
import secrets
from contextlib import asynccontextmanager
from dataclasses import replace
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

import src.artifacts as artifacts
import src.config as cfg
import src.console_env as console_env
import src.geodetic as geodetic
import src.secrets_store as secrets_store
from main import CATEGORY_REQUIRED_FILES, check_data_present
from src.api import auth as engine_auth
from src.api import inventory, tenancy, tiles, workspace
from src.api.jobs import JobBusy, JobManager
from src.api.kernel import ConsoleKernel
from src.fetch_data import ensure_raw, fetch_all

SURVEY_CATEGORIES = ("water", "minerals", "soil", "hazard")

ENGINE_MODULES = {
    "water": ("src.engines.water", "run_water_survey"),
    "minerals": ("src.engines.minerals", "run_minerals_survey"),
    "soil": ("src.engines.soil", "run_soil_survey"),
    "hazard": ("src.engines.hazard", "run_hazard_survey"),
}

WEIGHT_ATTRS = {
    "water": "WATER_WEIGHTS",
    "minerals": "MINERAL_WEIGHTS",
    "soil": "SOIL_WEIGHTS",
    "hazard": "HAZARD_WEIGHTS",
}


def _hosted_engine() -> bool:
    """Whether this process is reachable from the internet.

    Two things make it hosted: the operator's shared token, or the Supabase
    secret that lets a signed-in user's token be verified. Either one means the
    open-by-default desktop posture no longer applies.
    """
    return bool(os.getenv("ENGINE_API_TOKEN", "").strip()) or engine_auth.secret_configured()


def _credential(request: Request) -> str:
    """The bearer the caller presented, however it could present it.

    `?token=` exists for EventSource, which cannot set a header. What travels
    there is a short-lived user token or the operator's secret -- never
    something whose loss lasts longer than an hour.
    """
    provided = request.query_params.get("token") or ""
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        provided = auth[7:].strip()
    return provided or request.headers.get("x-engine-token", "")


_NO_CLAIMS = object()


def _authenticate(request: Request) -> dict[str, Any] | None:
    """Verified claims for this request, or None for the operator / a sidecar.

    Unset credential (the desktop default) means the sidecar is loopback-only
    and open, as before. Hosted, two credentials open it: the operator's shared
    token, or a signed-in user's Supabase access token -- the web app sends the
    second, so no visitor is ever asked to paste the first. Every route but
    /health needs one of them; `/health` stays open so a load balancer and the
    workbench can tell liveness from permission. Localhost binding is still the
    deployment's job -- a token is not a network perimeter.

    Returns None for the two credential-less cases (sidecar, operator token):
    neither names a user, so neither scopes to a workspace.
    """
    operator = os.getenv("ENGINE_API_TOKEN", "").strip()
    # Whether a credential is *required* is deliberately independent of whether
    # one could be checked: a local sidecar that happens to know SUPABASE_URL
    # must not start demanding tokens.
    if not operator and not engine_auth.secret_configured():
        return None

    provided = _credential(request)
    if provided and operator and secrets.compare_digest(provided, operator):
        return None
    claims = engine_auth.verify(provided) if provided else None
    if claims:
        # Recorded so a future audit log has somebody to name.
        request.state.user_id = claims.get("sub")
        request.state.user_email = claims.get("email")
        return claims
    raise HTTPException(
        status_code=401, detail="engine token or signed-in user required"
    )


def _claims(request: Request) -> dict[str, Any] | None:
    """This request's claims, verified once.

    The workspace middleware needs them before routing and the handler
    dependency needs them again; verifying a Supabase token twice per request
    would be two JWKS round trips on a cold cache.
    """
    cached = getattr(request.state, "engine_claims", _NO_CLAIMS)
    if cached is not _NO_CLAIMS:
        return cached
    claims = _authenticate(request)
    request.state.engine_claims = claims
    return claims


def _require_engine_token(request: Request) -> None:
    """Optional bearer auth for hosted deployments.

    `/health` stays open so a load balancer and the workbench can tell liveness
    from permission. Everything else is checked once, by the workspace
    middleware, and this dependency only refuses when nothing opened the door.
    """
    if request.url.path.rstrip("/") in ("/health", ""):
        return
    _claims(request)


class WorkspaceMiddleware:
    """Give every request the working directories of its own workspace.

    A hosted engine serves many tenants from one container, so "the disk" is
    not an answer: each request resolves its workspace -- from the membership
    rows, never from the header alone -- and `src.config` reads that answer
    through `state_dirs()`. A desktop sidecar resolves to `local` and keeps its
    historical directories, so nothing moves under an existing install.
    """

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict, receive: Any, send: Any) -> None:
        if scope.get("type") not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return

        request = Request(scope, receive)
        if scope["type"] == "http" and request.url.path.rstrip("/") in ("/health", ""):
            await self.app(scope, receive, send)
            return

        try:
            claims = _claims(request)
        except HTTPException as refused:
            await JSONResponse(
                {"detail": refused.detail}, status_code=refused.status_code
            )(scope, receive, send)
            return

        token = None
        if claims is not None:
            try:
                workspace_id = tenancy.choose(claims, tenancy.requested(request))
            except tenancy.WorkspaceRefused as refused:
                await JSONResponse(
                    {"detail": refused.detail}, status_code=refused.status
                )(scope, receive, send)
                return
            token = tenancy.bind(workspace_id)
            # Handlers and /ws report it, and the files they touch follow it.
            scope.setdefault("state", {})["workspace_id"] = workspace_id
        try:
            await self.app(scope, receive, send)
        finally:
            if token is not None:
                tenancy.restore(token)


# ---------------------------------------------------------------- models


class TargetPayload(BaseModel):
    lat: float = Field(ge=-84.0, le=84.0)
    lon: float = Field(ge=-180.0, le=180.0)
    half_deg: float = Field(default=0.12, ge=0.02, le=0.5)
    client: str | None = None
    address: str | None = None
    polygon: list[list[float]] | None = None


class FetchPayload(BaseModel):
    mode: str = "missing"  # "missing" | "all"
    force: bool = False
    sources: dict[str, str] | None = None
    composite: dict | None = None


class RunPayload(BaseModel):
    categories: list[str]
    weights: dict[str, dict[str, float]] = Field(default_factory=dict)
    preset: str | None = None
    sources: dict[str, str] | None = None
    composite: dict | None = None
    constraints: dict[str, list[str]] | None = None


class NewFolderPayload(BaseModel):
    """Where the file manager should create a folder, relative to the workspace."""

    path: str = Field(min_length=1)


class RenamePayload(BaseModel):
    """An entry to rename, and the single new name it takes."""

    path: str = Field(min_length=1)
    name: str = Field(min_length=1)


class TransferPayload(BaseModel):
    """An entry to move or copy, and the workspace folder it lands in."""

    path: str = Field(min_length=1)
    to: str = Field(min_length=1)


class TextPayload(BaseModel):
    """Text going into the workspace: a new file, or a saved one."""

    path: str = Field(min_length=1)
    text: str


class WeightsPayload(BaseModel):
    weights: dict[str, dict[str, float]]


class CacheClearPayload(BaseModel):
    target: str = "raw"  # "raw" | "outputs"


class OutcomePayload(BaseModel):
    category: str
    latitude: float = Field(ge=-90.0, le=90.0)
    longitude: float = Field(ge=-180.0, le=180.0)
    observed: Any
    kind: str = "field_outcome"
    predicted_positive: bool | None = None
    source: str = "field"
    survey_run_id: str | None = None
    job_id: str | None = None
    notes: str | None = None


class TimeseriesPayload(BaseModel):
    years: list[int] | None = None


class TokenPayload(BaseModel):
    token: str


class SecretsPayload(BaseModel):
    """Keys the geodetic sources need, as the Settings page sends them.

    Both are optional so one field can be saved without the other, and an empty
    string clears a key that was set before.
    """

    sliderule_api_key: str | None = None
    earthdata_token: str | None = None


class ScriptPayload(BaseModel):
    """A console snippet saved as a .py file in the workspace.

    Not a run: saving a script never executes it. The size cap is the same
    order as the console timeout's patience -- a script big enough to matter
    is a file the analyst should write with an editor instead.
    """

    code: str = Field(max_length=2_000_000)


class ArtifactPayload(BaseModel):
    """One row of the archive index, as the panel sends it back."""

    path: str = Field(min_length=1, max_length=1024)


class ExecPayload(BaseModel):
    """Python source for the console. Runs in a subprocess, not in the sidecar:
    the engines mutate module state, and user code must never corrupt a
    survey mid-flight. Same trust model as the QGIS console — the analyst's
    own machine, their own files, no artificial restrictions."""

    code: str
    timeout_seconds: int = Field(default=300, ge=1, le=3600)
    stateful: bool = False
    # The AOI on the map, carried with the run: the console binds it to `aoi`
    # (and `geometry`) before the first line executes, so a snippet processes
    # the drawn area instead of a default it never named.
    site: TargetPayload | None = None


def _exec_allowed() -> bool:
    """Console execution gate.

    Loopback desktop default (no token configured): allowed, same trust
    model as the QGIS console on your own machine. Hosted (token set):
    blocked unless the operator explicitly opts in with
    ENGINE_API_ALLOW_EXEC=1 -- a shared engine token must never silently
    equal remote code execution on the server.
    """
    if os.getenv("ENGINE_API_ALLOW_EXEC", "").strip().lower() in ("1", "true", "yes"):
        return True
    return not _hosted_engine()


_CONSOLE_RUNNER = """import sys

from src.console_env import prepare

_code_path = sys.argv[1]
_site_path = sys.argv[2] if len(sys.argv) > 2 else None
namespace = prepare(_site_path)
with open(_code_path, encoding="utf-8", errors="replace") as _handle:
    _source = _handle.read()
exec(compile(_source, "<console>", "exec"), namespace)
"""


def _write_site_payload(site) -> str | None:
    """Serialise the run's site for the console process; None when it sent none."""
    if site is None:
        return None
    import json
    import tempfile

    payload = site.model_dump() if hasattr(site, "model_dump") else dict(site)
    handle, path = tempfile.mkstemp(prefix="sitesurveyor-console-site-", suffix=".json")
    with os.fdopen(handle, "w", encoding="utf-8") as stream:
        json.dump(payload, stream)
    return path


def _run_console_code(code: str, timeout_seconds: int, site_path: str | None = None) -> None:
    """Execute console code in a fresh interpreter and stream its output.

    The snippet runs as `__main__` inside the namespace `src.console_env.prepare()`
    builds, so `aoi`, `geometry` and `site` are bound before its first line.
    """
    import shutil
    import subprocess
    import sys
    import tempfile
    import threading

    workdir = Path(tempfile.mkdtemp(prefix="sitesurveyor-console-"))
    code_path = workdir / "snippet.py"
    runner_path = workdir / "run_console.py"
    code_path.write_text(code, encoding="utf-8")
    runner_path.write_text(_CONSOLE_RUNNER, encoding="utf-8")
    env = os.environ.copy()
    env["PYTHONPATH"] = os.pathsep.join(
        part for part in (str(cfg.ROOT), env.get("PYTHONPATH", "")) if part
    )
    # A snippet may print anything at all; say so in UTF-8 rather than dying on
    # a UnicodeEncodeError in a Windows console code page.
    env["PYTHONIOENCODING"] = "utf-8"
    args = [sys.executable, "-u", str(runner_path), str(code_path)]
    if site_path:
        args.append(str(site_path))
    killed = threading.Event()
    try:
        process = subprocess.Popen(
            args,
            cwd=str(cfg.ROOT),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
        )

        def _kill() -> None:
            killed.set()
            process.kill()

        watchdog = threading.Timer(timeout_seconds, _kill)
        watchdog.daemon = True
        watchdog.start()
        try:
            assert process.stdout is not None
            for line in process.stdout:
                print(line, end="")
        finally:
            watchdog.cancel()
        exit_code = process.wait()
        if exit_code != 0:
            if killed.is_set():
                raise RuntimeError(f"console code killed after exceeding {timeout_seconds}s")
            raise RuntimeError(f"console code exited with code {exit_code}")
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def _dir_bytes(path: Path) -> tuple[int, int]:
    if not path.exists():
        return 0, 0
    total, count = 0, 0
    for entry in path.iterdir():
        if entry.is_file():
            total += entry.stat().st_size
            count += 1
    return total, count


def create_app() -> FastAPI:
    # Before the first request: providers read these from os.environ at call
    # time, so a saved key works without a restart and survives one.
    secrets_store.load()
    manager = JobManager()
    kernel = ConsoleKernel()

    def _own_job(job_id: str) -> Any:
        """A job, if it is this workspace's. Unknown and foreign look alike.

        Answering 403 for somebody else's id would confirm that it exists; the
        log of another tenant's survey is not a thing to acknowledge.
        """
        job = manager.get(job_id)
        if job is None or not manager.owns(job):
            raise HTTPException(status_code=404, detail="unknown job")
        return job
    # The app's stored context: captured at creation (so fixture/test patched
    # dirs are honoured), replaced wholesale by /target and by option-bearing
    # /fetch and /run calls, and applied per-thread by every handler.
    stored: dict[str, cfg.SiteContext] = {"ctx": cfg.SiteContext.current()}

    def _apply() -> cfg.SiteContext:
        ctx = stored["ctx"]
        ctx.apply()
        return ctx

    def _capture() -> cfg.SiteContext:
        _apply()
        return cfg.SiteContext.current()

    def _with_options(*, sources=None, composite=None, weights=None,
                      constraints=None, preset=None) -> cfg.SiteContext:
        """Stored context with run options validated and merged (400-ready)."""
        base = _capture()
        resolved_sources = cfg.check_data_sources(sources) if sources else dict(base.sources)
        resolved_composite = (
            cfg.check_composite(composite, resolved_sources) if composite else dict(base.composite)
        )
        merged_weights = {k: dict(v) for k, v in base.weights.items()}
        if preset:
            merged_weights.update(cfg.resolved_preset(preset))
        if weights:
            merged_weights.update(cfg.check_weights(weights))
        resolved_constraints = (
            cfg.check_constraints(constraints) if constraints is not None else dict(base.constraints)
        )
        return replace(
            base,
            sources=resolved_sources,
            composite=resolved_composite,
            weights=merged_weights,
            constraints=resolved_constraints,
        )

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        manager.start()
        # Housekeeping belongs at startup: the container is awake, no survey is
        # waiting on it, and a running one is the wrong time to delete rasters.
        artifacts.prune_in_background()
        faulthandler.cancel_dump_traceback_later()
        print(f"ENGINE_API_READY port={os.environ.get('ENGINE_API_PORT', '')}", flush=True)
        yield

    app = FastAPI(
        title="SiteSurveyor EO Engine", version="1.1.0", lifespan=lifespan,
        dependencies=[Depends(_require_engine_token)],
    )

    cors_origins = [
        origin.strip()
        for origin in os.getenv("ENGINE_CORS_ORIGINS", "*").split(",")
        if origin.strip()
    ] or ["*"]
    # Added first, so CORS ends up outermost and a refusal from the workspace
    # middleware still carries the headers the browser needs to read it.
    app.add_middleware(WorkspaceMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # ------------------------------------------------------------ state

    def _aoi() -> dict[str, Any]:
        # The console binds this same object as `aoi`, so the workbench can show
        # the numbers a snippet will see -- area included -- without recomputing
        # them a second way.
        shape = console_env.from_context(cfg.SiteContext.current())
        return {
            "lat": cfg.TARGET_LAT,
            "lon": cfg.TARGET_LON,
            "half_deg": cfg.HALF_DEG,
            "bbox_wgs84": list(cfg.BBOX_WGS84),
            "slug": cfg.AOI_SLUG,
            # Written here so a client can name an archive object the same way
            # the engine does: <workspace>/<kind>/<slug>/<cache_key>/<file>.
            "cache_key": cfg.SiteContext.current().cache_key,
            "utm_zone": cfg.UTM_ZONE,
            "epsg": cfg.EPSG,
            "cell_m": cfg.CELL,
            "polygon": [list(p) for p in cfg.POLYGON] if getattr(cfg, "POLYGON", None) else None,
            "drawn": shape.is_ring,
            "vertices": len(shape.vertices),
            "area_km2": round(shape.area_km2, 1),
        }

    @app.get("/health")
    def health() -> dict[str, Any]:
        _apply()
        from src.providers.stac import check_coverage

        raw_bytes, raw_count = _dir_bytes(Path(cfg.RAW))
        out_bytes, out_count = _dir_bytes(Path(cfg.OUT))
        return {
            "status": "ok",
            "python": __import__("sys").version.split()[0],
            "aoi": _aoi(),
            "client": cfg.CLIENT,
            "has_api_key": bool(cfg.API_KEY),
            "dirs": {
                "raw": str(cfg.RAW),
                "external": str(cfg.EXTERNAL),
                "out": str(cfg.OUT),
            },
            "cache": {
                "raw_bytes": raw_bytes, "raw_files": raw_count,
                "out_bytes": out_bytes, "out_files": out_count,
            },
            "sources": dict(cfg.ACTIVE_SOURCES),
            "composite": dict(cfg.ACTIVE_COMPOSITE),
            "coverage": check_coverage(cfg.TARGET_LAT, cfg.TARGET_LON, cfg.HALF_DEG),
            "auth_required": _hosted_engine(),
            "exec_allowed": _exec_allowed(),
        }

    @app.get("/settings/token")
    def get_token_status() -> dict[str, Any]:
        # Never return the token itself -- configured/source only.
        return {"configured": bool(cfg.API_KEY), "source": cfg.token_source()}

    @app.get("/settings/secrets")
    def get_secrets() -> dict[str, Any]:
        # Configured/source only: a secret that can be read back is not a secret.
        return {"secrets": secrets_store.status()}

    @app.post("/settings/secrets")
    def set_secrets(payload: SecretsPayload) -> dict[str, Any]:
        changed = {
            name: value for name, value in payload.model_dump().items() if value is not None
        }
        if not changed:
            raise HTTPException(status_code=400, detail="no secrets to set")
        try:
            for name, value in changed.items():
                secrets_store.set_secret(name, value)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"secrets": secrets_store.status()}

    @app.post("/settings/token")
    def set_token(payload: TokenPayload) -> dict[str, Any]:
        token = payload.token.strip()
        if len(token) > 512:
            raise HTTPException(status_code=400, detail="token is too long")
        source = cfg.set_api_token(token or None)
        return {"configured": bool(cfg.API_KEY), "source": source}

    @app.post("/target")
    def set_target(payload: TargetPayload) -> dict[str, Any]:
        base = _capture()
        try:
            ctx = replace(
                base,
                latitude=payload.lat, longitude=payload.lon, half_deg=payload.half_deg,
                polygon=tuple((float(lon), float(lat)) for lon, lat in payload.polygon)
                if payload.polygon else None,
                client=payload.client, address=payload.address,
                raw_dir=None, out_dir=None, isolate_outputs=True,
            )
            # Validate by deriving once here, on this thread.
            ctx.apply()
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        stored["ctx"] = cfg.SiteContext.current()
        return {"status": "ok", "aoi": _aoi()}

    @app.get("/sources")
    def sources() -> dict[str, Any]:
        _apply()
        optical = {}
        for cid, spec in cfg.OPTICAL_PRODUCTS.items():
            lo, hi = spec["years"]
            optical[cid] = {
                **spec,
                "years": list(range(lo, hi + 1)),
                "years_range": [lo, hi],
            }
        return {
            "data_sources": cfg.DATA_SOURCES,
            "optical_products": optical,
            "composite_windows": cfg.COMPOSITE_WINDOWS,
            "active": {"sources": dict(cfg.ACTIVE_SOURCES), "composite": dict(cfg.ACTIVE_COMPOSITE)},
            "fixed": cfg.FIXED_SOURCES,
        }

    @app.get("/coverage")
    def coverage(lat: float, lon: float, half_deg: float = 0.12) -> dict[str, Any]:
        from src.providers.stac import check_coverage

        return check_coverage(lat, lon, half_deg)

    @app.get("/presets")
    def presets() -> list[dict[str, Any]]:
        return [
            {
                "name": name,
                "label": spec["label"],
                "description": spec["description"],
                "weights": cfg.resolved_preset(name),
            }
            for name, spec in cfg.WEIGHT_PRESETS.items()
        ]

    @app.get("/constraints")
    def constraints() -> dict[str, Any]:
        _apply()
        return {
            "options": cfg.CONSTRAINT_OPTIONS,
            "active": {k: list(v) for k, v in (cfg.ACTIVE_CONSTRAINTS or {}).items()},
        }

    # ------------------------------------------------------------ layers

    @app.get("/layers")
    def layers() -> list[dict[str, Any]]:
        _apply()
        return inventory.discover()

    @app.get("/layers/{layer_id}/stats")
    def layer_stats(layer_id: str, clip: str = "2,98", band: str = "1") -> dict[str, Any]:
        _apply()
        layer = inventory.find(layer_id)
        if layer is None:
            raise HTTPException(status_code=404, detail=f"unknown layer: {layer_id}")
        lo, hi = _clip(clip)
        band_value: Any = int(band) if band.isdigit() else band
        try:
            vmin, vmax = tiles.percentile_bounds(Path(layer["path"]), (lo, hi), band=band_value)
            stats = tiles.layer_stats(Path(layer["path"]), band=band_value)
        except LookupError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {
            "id": layer_id,
            "vmin": vmin,
            "vmax": vmax,
            "suggested_cmap": layer["suggested_cmap"],
            **stats,
        }

    def _tile_response(request: Request, png: bytes | None) -> Response:
        if png is None:
            return Response(content=tiles.empty_tile(), media_type="image/png",
                            headers={"Cache-Control": "private, max-age=300"})
        etag = f'"{hashlib.sha1(png).hexdigest()}"'
        if request.headers.get("if-none-match") == etag:
            return Response(status_code=304, headers={"ETag": etag, "Cache-Control": "private, max-age=300"})
        return Response(content=png, media_type="image/png",
                        headers={"ETag": etag, "Cache-Control": "private, max-age=300"})

    @app.get("/tiles/{layer_id}/{z}/{x}/{y}.png")
    def tile(request: Request, layer_id: str, z: int, x: int, y: int,
             cmap: str = "", clip: str = "2,98", band: str = "1",
             vmin: float | None = None, vmax: float | None = None) -> Response:
        _apply()
        layer = inventory.find(layer_id)
        if layer is None:
            raise HTTPException(status_code=404, detail=f"unknown layer: {layer_id}")
        if not (0 <= z <= 22):
            raise HTTPException(status_code=400, detail="zoom out of range")
        if vmin is not None and vmax is not None and not vmin < vmax:
            raise HTTPException(status_code=400, detail="vmin must be less than vmax")
        band_value: Any = int(band) if band.isdigit() else band
        try:
            png = tiles.render_tile(
                Path(layer["path"]), z, x, y,
                cmap_name=cmap or layer["suggested_cmap"], clip=_clip(clip),
                band=band_value, vmin=vmin, vmax=vmax,
            )
        except LookupError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return _tile_response(request, png)

    @app.get("/tiles-rgb/{layer_id}/{z}/{x}/{y}.png")
    def tile_rgb(request: Request, layer_id: str, z: int, x: int, y: int,
                 bands: str = "red,green,blue", clip: str = "2,98") -> Response:
        _apply()
        layer = inventory.find(layer_id)
        if layer is None:
            raise HTTPException(status_code=404, detail=f"unknown layer: {layer_id}")
        if not (0 <= z <= 22):
            raise HTTPException(status_code=400, detail="zoom out of range")
        band_names = tuple(part.strip() for part in bands.split(",") if part.strip())
        try:
            png = tiles.render_rgb_tile(
                Path(layer["path"]), z, x, y, bands=band_names, clip=_clip(clip),
            )
        except (LookupError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return _tile_response(request, png)

    @app.get("/identify")
    def identify(layers: str, lat: float, lon: float) -> list[dict[str, Any]]:
        _apply()
        results: list[dict[str, Any]] = []
        for layer_id in [part for part in layers.split(",") if part]:
            layer = inventory.find(layer_id)
            if layer is None:
                continue
            value = _sample(Path(layer["path"]), lat, lon)
            if value is None:
                continue
            results.append({"id": layer_id, "name": layer["name"], "value": value})
        return results

    # ------------------------------------------------------------ status

    @app.get("/status")
    def status() -> dict[str, Any]:
        _apply()
        categories = []
        for category, required in CATEGORY_REQUIRED_FILES.items():
            if category in ("all", "none"):
                continue
            missing = [f for f in required if not (cfg.RAW / f).exists()]
            categories.append(
                {
                    "category": category,
                    "required": len(required),
                    "missing": missing,
                    "ready": not missing,
                }
            )
        return {
            "categories": categories,
            "has_api_key": bool(cfg.API_KEY),
            "outputs": sorted(p.name for p in Path(cfg.OUT).glob("*")) if Path(cfg.OUT).exists() else [],
            # Which working directory answered, so a hosted deployment can be
            # audited from outside: two accounts must never show the same one.
            "workspace": tenancy.current(),
        }

    @app.get("/weights")
    def weights() -> dict[str, dict[str, float]]:
        _apply()
        return {cat: dict(getattr(cfg, attr)) for cat, attr in WEIGHT_ATTRS.items()}

    @app.post("/weights")
    def set_weights(payload: WeightsPayload) -> dict[str, dict[str, float]]:
        _apply()
        try:
            cfg.set_weights(payload.weights)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        stored["ctx"] = cfg.SiteContext.current()
        return {cat: dict(getattr(cfg, attr)) for cat, attr in WEIGHT_ATTRS.items()}

    # ------------------------------------------------------------ cache

    @app.post("/cache/clear")
    def cache_clear(payload: CacheClearPayload) -> dict[str, Any]:
        _apply()
        if payload.target == "outputs":
            root = Path(cfg.OUT)
        elif payload.target == "raw":
            root = Path(cfg.RAW)
        else:
            raise HTTPException(status_code=400, detail="target must be 'raw' or 'outputs'")
        state_root = Path(getattr(cfg, "STATE_DIR", cfg.ROOT)).resolve()
        resolved = root.resolve()
        if resolved == state_root or resolved.parent == state_root and not resolved.name:
            raise HTTPException(status_code=400, detail="refusing to clear the state root")
        keep_suffixes = {".tif", ".tiff", ".part", ".src", ".scenes", ".png", ".json",
                         ".csv", ".geojson", ".kml", ".kmz", ".pmtiles", ".txt", ".html"}
        removed, freed = 0, 0
        if resolved.exists():
            for entry in list(resolved.iterdir()):
                if not entry.is_file():
                    continue
                suffixes = {s.lower() for s in entry.suffixes}
                if not suffixes & keep_suffixes and entry.suffix.lower() not in keep_suffixes:
                    continue
                freed += entry.stat().st_size
                entry.unlink()
                removed += 1
        return {"target": payload.target, "files_removed": removed, "bytes_freed": freed}

    # ------------------------------------------------------------ outcomes

    @app.post("/outcomes")
    def post_outcome(payload: OutcomePayload) -> dict[str, Any]:
        from src.utils.ledger import record_outcome

        try:
            record = record_outcome(
                payload.category, payload.latitude, payload.longitude, payload.observed,
                kind=payload.kind, predicted=payload.predicted_positive,
                source=payload.source, survey_run_id=payload.survey_run_id,
                job_id=payload.job_id, notes=payload.notes,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"status": "recorded", **record}

    @app.get("/outcomes")
    def get_outcomes(category: str | None = None) -> dict[str, Any]:
        from src.utils.ledger import read_outcomes, validation_summary

        records, skipped = read_outcomes(category)
        return {"records": records, "skipped_corrupt_lines": skipped,
                "summary": validation_summary(category)}

    # ------------------------------------------------------------ jobs

    def _submit(kind: str, title: str, fn) -> dict[str, Any]:
        ctx = _capture()

        def _run_with_context() -> None:
            with ctx.activate():
                fn()
                # The outputs of a run are the thing worth keeping; the raw
                # archive already happened at fetch time. A failed run archives
                # nothing -- half a dossier is worse than none.
                artifacts.mirror(cfg.OUT, "output")

        try:
            job = manager.submit(kind, title, _run_with_context)
        except JobBusy as busy:
            raise HTTPException(
                status_code=409,
                detail=f"a job is already running ({busy.active_id}); wait for it to finish or cancel it",
            ) from busy
        return {"job_id": job.id, **job.to_dict()}

    @app.post("/fetch")
    def fetch(payload: FetchPayload) -> dict[str, Any]:
        try:
            stored["ctx"] = _with_options(sources=payload.sources, composite=payload.composite)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if payload.mode == "all":
            title = "Fetch all layers"
            fn = lambda: fetch_all(force=payload.force)  # noqa: E731
        else:
            title = "Fetch missing layers"
            fn = lambda: ensure_raw(CATEGORY_REQUIRED_FILES["all"])  # noqa: E731
        return _submit("fetch", title, fn)

    @app.post("/run")
    def run(payload: RunPayload) -> dict[str, Any]:
        bad = [c for c in payload.categories if c not in SURVEY_CATEGORIES]
        if bad:
            raise HTTPException(status_code=400, detail=f"unknown categories: {bad}")
        if not payload.categories:
            raise HTTPException(status_code=400, detail="no categories selected")
        try:
            stored["ctx"] = _with_options(
                sources=payload.sources, composite=payload.composite,
                weights=payload.weights or None, constraints=payload.constraints,
                preset=payload.preset,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        def fn() -> None:
            for category in payload.categories:
                if not check_data_present(category):
                    print(f"!! {category}: missing required layers — fetch first, skipping")
                    continue
                module_name, func = ENGINE_MODULES[category]
                print(f"\n==== running {category} survey ====")
                getattr(importlib.import_module(module_name), func)()

        return _submit("run", f"Run {', '.join(payload.categories)}", fn)

    @app.post("/timeseries")
    def timeseries(payload: TimeseriesPayload) -> dict[str, Any]:
        if payload.years is not None and len(set(payload.years)) < 3:
            raise HTTPException(status_code=400, detail="timeseries needs at least 3 distinct years")

        def fn() -> None:
            from src.utils.timeseries import run_ndvi_timeseries

            run_ndvi_timeseries(payload.years)

        return _submit("timeseries", "NDVI time-series trend", fn)

    @app.post("/dossier")
    def dossier() -> dict[str, Any]:
        from src.report import generate_site_dossier

        return _submit("dossier", "Generate site dossier", generate_site_dossier)

    def _require_exec_allowed() -> None:
        if not _exec_allowed():
            raise HTTPException(
                status_code=403,
                detail="console execution is disabled on this (hosted) engine: "
                "set ENGINE_API_ALLOW_EXEC=1 on the server to enable it",
            )

    @app.post("/exec")
    def exec_code(payload: ExecPayload) -> dict[str, Any]:
        _require_exec_allowed()
        if not payload.code.strip():
            raise HTTPException(status_code=400, detail="no code to run")
        site_path = _write_site_payload(payload.site)
        title = f"Console ({len(payload.code.splitlines())} lines)" + (" [stateful]" if payload.stateful else "")

        def _run() -> None:
            try:
                if payload.stateful:
                    kernel.run(payload.code, payload.timeout_seconds, emit=print, site_path=site_path)
                else:
                    _run_console_code(payload.code, payload.timeout_seconds, site_path)
            finally:
                if site_path:
                    Path(site_path).unlink(missing_ok=True)

        try:
            return _submit("exec", title, _run)
        except Exception:
            # A refused submission (another job is running) must not leave the
            # run's payload behind: nothing will read it now.
            if site_path:
                Path(site_path).unlink(missing_ok=True)
            raise

    @app.post("/console/restart")
    def console_restart() -> dict[str, Any]:
        _require_exec_allowed()
        kernel.restart()
        return {"status": "restarted"}

    # ------------------------------------------------------------ layer files

    @app.post("/layers/upload")
    async def upload_layer(file: UploadFile = File(...)) -> dict[str, Any]:
        """Import a user raster (GeoTIFF) into the AOI external layer group."""
        _apply()
        # "__" is the layer-id separator: keep filenames inside it unambiguous.
        filename = Path(file.filename or "").name.replace("__", "_")
        if Path(filename).suffix.lower() not in {".tif", ".tiff", ".geotiff"}:
            raise HTTPException(status_code=400, detail="only GeoTIFF rasters (.tif/.tiff) can be imported")
        try:
            max_mb = int(os.getenv("ENGINE_UPLOAD_MAX_MB", "200"))
        except ValueError:
            max_mb = 200
        max_bytes = max(1, max_mb) * 1024 * 1024
        external = Path(cfg.EXTERNAL)
        external.mkdir(parents=True, exist_ok=True)
        dest = external / filename
        counter = 1
        while dest.exists():
            dest = external / f"{Path(filename).stem}_{counter}{Path(filename).suffix}"
            counter += 1
        written = 0
        try:
            with dest.open("wb") as fh:
                while True:
                    chunk = await file.read(1024 * 1024)
                    if not chunk:
                        break
                    written += len(chunk)
                    if written > max_bytes:
                        fh.close()
                        dest.unlink(missing_ok=True)
                        raise HTTPException(status_code=413, detail=f"raster exceeds the {max_mb} MB import limit")
                    fh.write(chunk)
            import rasterio

            try:
                with rasterio.open(dest) as src:
                    if src.width <= 0 or src.height <= 0 or src.count < 1:
                        raise ValueError("raster has no bands")
            except Exception as exc:
                dest.unlink(missing_ok=True)
                raise HTTPException(status_code=400, detail=f"not a readable raster: {exc}") from exc
        finally:
            await file.close()
        dest.with_suffix(".src").write_text(f"user_upload {filename}", encoding="utf-8")
        layer = inventory.find(f"external__{dest.name}")
        return {"status": "imported", "layer": layer, "size_bytes": written}

    @app.delete("/layers/{layer_id}")
    def delete_layer(layer_id: str) -> dict[str, Any]:
        _apply()
        layer = inventory.find(layer_id)
        if layer is None:
            raise HTTPException(status_code=404, detail=f"unknown layer: {layer_id}")
        path = Path(layer["path"])
        allowed_roots = {Path(cfg.RAW).resolve(), Path(cfg.EXTERNAL).resolve(), Path(cfg.OUT).resolve()}
        if path.resolve().parent not in allowed_roots:
            raise HTTPException(status_code=400, detail="refusing to delete a file outside the engine layer/output dirs")
        path.unlink(missing_ok=True)
        for sidecar in (path.with_suffix(".src"), path.with_suffix(".scenes")):
            sidecar.unlink(missing_ok=True)
        return {"status": "deleted", "id": layer_id}

    @app.get("/jobs")
    def jobs() -> list[dict[str, Any]]:
        return manager.list()

    @app.get("/jobs/{job_id}")
    def job_detail(job_id: str) -> dict[str, Any]:
        job = _own_job(job_id)
        return job.to_dict()

    @app.get("/jobs/{job_id}/events")
    def job_events(job_id: str, frm: int = Query(default=0, alias="from")) -> StreamingResponse:
        job = _own_job(job_id)
        return StreamingResponse(
            manager.sse(job, start_at=max(0, frm)),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    # ------------------------------------------------------------ data out

    @app.get("/sites")
    def sites() -> list[dict[str, Any]]:
        _apply()
        tables = []
        if not Path(cfg.OUT).exists():
            return tables
        for path in sorted(Path(cfg.OUT).glob("*.csv")):
            with path.open(newline="", encoding="utf-8") as handle:
                reader = csv.DictReader(handle)
                rows = [dict(row) for row in reader]
            if not rows:
                continue
            tables.append(
                {
                    "name": path.name,
                    "columns": list(rows[0].keys()),
                    "rows": rows,
                    "count": len(rows),
                }
            )
        return tables

    #: The three engine folders a file can live in, and what the panel calls
    #: them. `raw` is what a fetch downloaded, which is the folder an analyst
    #: wants next to the outputs rather than one File-manager click away.
    FILE_DIRS = {"out": "OUT", "raw": "RAW", "external": "EXTERNAL"}

    def _file_dir(directory: str) -> Path:
        key = (directory or "out").strip().lower()
        if key not in FILE_DIRS:
            raise HTTPException(status_code=400, detail=f"unknown folder: {directory}")
        # Read the attribute each time: these follow the active workspace, so a
        # dict built once at startup would pin the wrong disk.
        return Path(getattr(cfg, FILE_DIRS[key]))

    @app.get("/files")
    def files(directory: str = Query(default="out", alias="dir")) -> list[dict[str, Any]]:
        _apply()
        out: list[dict[str, Any]] = []
        folder = _file_dir(directory)
        if not folder.exists():
            return out
        for path in sorted(folder.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
            if not path.is_file():
                continue
            # Provenance sidecars are what the engine reads to know which
            # coverage a raster came from; they are not files an analyst works
            # with, and listing them buries the rasters they describe.
            if path.suffix in (".src", ".scenes"):
                continue
            out.append(
                {
                    "name": path.name,
                    "kind": _file_kind(path),
                    "size_bytes": path.stat().st_size,
                    "mtime": path.stat().st_mtime,
                }
            )
        return out

    @app.get("/files/{name}")
    def file_download(name: str, directory: str = Query(default="out", alias="dir")) -> FileResponse:
        _apply()
        folder = _file_dir(directory)
        target = folder / name
        if target.resolve().parent != folder.resolve() or not target.is_file():
            raise HTTPException(status_code=404, detail="unknown file")
        return FileResponse(target, filename=name)

    # ------------------------------------------------------- workspace files
    #
    # `/files` is the flat artifact list the console and the exports use. The
    # `/ws` group is the folder tree behind the file manager: the same folders,
    # entered and edited rather than listed. Every path is relative to the
    # workspace and resolved by src.api.workspace, which refuses escapes.

    def _workspace_call(action, *args, **kwargs):  # type: ignore[no-untyped-def]
        try:
            return action(*args, **kwargs)
        except workspace.WorkspaceError as refusal:
            raise HTTPException(status_code=refusal.status, detail=refusal.detail) from refusal

    @app.get("/ws")
    def ws_listing(path: str = "") -> dict[str, Any]:
        _apply()
        return _workspace_call(workspace.listing, path)

    @app.get("/ws/download")
    def ws_download(path: str) -> FileResponse:
        _apply()
        target = _workspace_call(workspace.resolve, path)
        if not target.is_file():
            raise HTTPException(status_code=404, detail=f"no such file: {path}")
        return FileResponse(target, filename=target.name)

    @app.post("/ws/folder")
    def ws_new_folder(payload: NewFolderPayload) -> dict[str, Any]:
        _apply()
        return _workspace_call(workspace.make_folder, payload.path)

    @app.post("/ws/rename")
    def ws_rename(payload: RenamePayload) -> dict[str, Any]:
        _apply()
        return _workspace_call(workspace.rename, payload.path, payload.name)

    @app.delete("/ws")
    def ws_delete(path: str, recursive: bool = False) -> dict[str, Any]:
        _apply()
        return _workspace_call(workspace.delete, path, recursive)

    @app.post("/ws/move")
    def ws_move(payload: TransferPayload) -> dict[str, Any]:
        _apply()
        return _workspace_call(workspace.move, payload.path, payload.to)

    @app.post("/ws/copy")
    def ws_copy(payload: TransferPayload) -> dict[str, Any]:
        _apply()
        return _workspace_call(workspace.copy, payload.path, payload.to)

    @app.get("/ws/text")
    def ws_read_text(path: str) -> dict[str, Any]:
        _apply()
        return _workspace_call(workspace.read_text, path)

    @app.post("/ws/text")
    def ws_create_text(payload: TextPayload) -> dict[str, Any]:
        _apply()
        return _workspace_call(workspace.create_text, payload.path, payload.text)

    @app.put("/ws/text")
    def ws_save_text(payload: TextPayload) -> dict[str, Any]:
        _apply()
        return _workspace_call(workspace.save_text, payload.path, payload.text)

    @app.post("/ws/upload")
    async def ws_upload(path: str = Query(default=""), file: UploadFile = File(...)) -> dict[str, Any]:
        _apply()
        if not path:
            raise HTTPException(status_code=400, detail="choose the folder to upload into")
        try:
            return _workspace_call(workspace.save_upload, path, file.filename or "", file.file)
        finally:
            await file.close()

    @app.get("/geodetic")
    def geodetic_readings(overlays: str = "") -> dict[str, Any]:
        """Satellite geodetic readings for the current AOI.

        The sandbox sidebar asks for these directly, the same way a survey run does:
        ``src.geodetic`` is the one implementation, so the panel and the report can
        never show different numbers for the same AOI. Never fails the request — an
        overlay that cannot be fetched comes back as a reading that says why.
        """
        _apply()
        requested = [part.strip() for part in overlays.split(",") if part.strip()]
        known = [name for name in requested if name in geodetic.GEODETIC_OVERLAYS]
        unknown = [name for name in requested if name not in geodetic.GEODETIC_OVERLAYS]
        result: dict[str, Any] = {}
        geodetic.attach(result, {"geodetic": ",".join(known)})
        return {
            "aoi": {"lat": cfg.TARGET_LAT, "lon": cfg.TARGET_LON, "half_deg": cfg.HALF_DEG},
            "overlays": [{"id": name, **geodetic.GEODETIC_OVERLAYS[name]} for name in known],
            "unknown": unknown,
            "readings": result.get("geodetic", []),
        }

    # ------------------------------------------------------------- the archive

    @app.get("/artifacts")
    def artifact_list(kind: str = "", site: str = "", limit: int = 200) -> dict[str, Any]:
        """What this workspace holds in Storage, not only on this disk."""
        return {
            "enabled": artifacts.enabled(),
            "items": artifacts.listing(
                kind=kind.strip() or None,
                site_slug=site.strip() or None,
                limit=limit,
            ),
        }

    @app.post("/artifacts/restore")
    def artifact_restore(payload: ArtifactPayload) -> dict[str, Any]:
        """Bring one archived file back into the workspace's folders."""
        path = artifacts.restore_object(payload.path)
        if path is None:
            raise HTTPException(status_code=404, detail="not in this workspace's archive")
        return {"name": path.name, "path": str(path), "bytes": Path(path).stat().st_size}

    @app.get("/artifacts/download")
    def artifact_download(path: str = Query(min_length=1)) -> Response:
        body = artifacts.object_bytes(path)
        if body is None:
            raise HTTPException(status_code=404, detail="not in this workspace's archive")
        name = path.rsplit("/", 1)[-1] or "artifact"
        return Response(
            content=body,
            media_type="application/octet-stream",
            headers={"Content-Disposition": f'attachment; filename="{name}"'},
        )

    # ---------------------------------------------------------- console scripts

    def _scripts_dir() -> Path:
        """Beside outputs, not inside it: a saved script is source, not an artifact."""
        return Path(cfg.OUT).parent / "scripts"

    def _script_path(name: str) -> Path:
        """The one place a script name becomes a path.

        Flat names only: no separators, no traversal, and it must end .py so a
        stray request cannot write a .tif the layer tree would try to image.
        """
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.py", name):
            raise HTTPException(
                status_code=400,
                detail="script names are 1-64 letters, digits, dots, dashes or "
                "underscores and must end in .py",
            )
        return _scripts_dir() / name

    @app.get("/scripts")
    def list_scripts() -> list[dict[str, Any]]:
        _apply()
        folder = _scripts_dir()
        if not folder.is_dir():
            return []
        return [
            {"name": path.name, "size_bytes": path.stat().st_size, "mtime": path.stat().st_mtime}
            for path in sorted(folder.glob("*.py"), key=lambda item: item.name.lower())
            if path.is_file()
        ]

    @app.get("/scripts/{name}")
    def read_script(name: str) -> dict[str, Any]:
        _apply()
        path = _script_path(name)
        if not path.is_file():
            raise HTTPException(status_code=404, detail=f"unknown script: {name}")
        # `newline=""` keeps the file exactly as it is on disk (CRLF included),
        # and only pathlib's 3.13 spelling takes it as a keyword -- the CI
        # interpreter is older, so open the file instead of assuming.
        with path.open("r", encoding="utf-8", errors="replace", newline="") as handle:
            code = handle.read()
        return {"name": path.name, "code": code}

    @app.put("/scripts/{name}")
    def write_script(name: str, payload: ScriptPayload) -> dict[str, Any]:
        _apply()
        path = _script_path(name)
        path.parent.mkdir(parents=True, exist_ok=True)
        # Write-then-rename: a half-written script must never replace a good one.
        staging = path.with_name(path.name + ".tmp")
        staging.write_text(payload.code, encoding="utf-8", newline="")
        staging.replace(path)
        return {"name": path.name, "size_bytes": path.stat().st_size}

    @app.delete("/scripts/{name}")
    def delete_script(name: str) -> dict[str, Any]:
        _apply()
        path = _script_path(name)
        if not path.is_file():
            raise HTTPException(status_code=404, detail=f"unknown script: {name}")
        path.unlink()
        return {"status": "deleted", "name": path.name}

    return app


# ---------------------------------------------------------------- helpers


def _clip(raw: str) -> tuple[float, float]:
    try:
        lo, hi = (float(part) for part in raw.split(","))
        if 0 <= lo < hi <= 100:
            return lo, hi
    except ValueError:
        pass
    return 2.0, 98.0


def _sample(path: Path, lat: float, lon: float) -> float | None:
    import numpy as np
    import rasterio
    from pyproj import Transformer

    try:
        with rasterio.open(path) as src:
            to_src = Transformer.from_crs("EPSG:4326", src.crs, always_xy=True)
            x, y = to_src.transform(lon, lat)
            if not (src.bounds.left <= x <= src.bounds.right and src.bounds.bottom <= y <= src.bounds.top):
                return None
            sample = next(src.sample([(x, y)]), None)
            if sample is None:
                return None
            value = float(np.asarray(sample)[0])
            return value if np.isfinite(value) else None
    except (rasterio.errors.RasterioIOError, StopIteration, ValueError):
        return None


def _file_kind(path: Path) -> str:
    """Artifact kind for the flat list; the workspace owns the table."""
    return workspace.file_kind(path)


