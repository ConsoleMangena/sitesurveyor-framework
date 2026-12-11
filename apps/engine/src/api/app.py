"""
FastAPI application: the workbench's view of the engine.

Every route wraps engine code. Nothing here computes geoscience — it lists,
runs, styles and ships what `src/fetch_data`, `src/engines/*`, `src/report`
and `src/config` already do.
"""

from __future__ import annotations

import csv
import faulthandler
import importlib
import os
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

import src.config as cfg
from main import CATEGORY_REQUIRED_FILES, check_data_present
from src.api import inventory, tiles
from src.api.jobs import JobBusy, JobManager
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


# ---------------------------------------------------------------- models


class TargetPayload(BaseModel):
    lat: float = Field(ge=-84.0, le=84.0)
    lon: float = Field(ge=-180.0, le=180.0)
    half_deg: float = Field(default=0.12, ge=0.02, le=0.5)
    client: str | None = None
    address: str | None = None


class FetchPayload(BaseModel):
    mode: str = "missing"  # "missing" | "all"
    force: bool = False


class RunPayload(BaseModel):
    categories: list[str]
    weights: dict[str, dict[str, float]] = Field(default_factory=dict)


class ExecPayload(BaseModel):
    """Python source for the console. Runs in a subprocess, not in the sidecar:
    the engines mutate module state, and user code must never corrupt a
    survey mid-flight. Same trust model as the QGIS console — the analyst's
    own machine, their own files, no artificial restrictions."""

    code: str
    timeout_seconds: int = Field(default=300, ge=1, le=3600)


def _run_console_code(code: str, timeout_seconds: int) -> None:
    """Execute console code in a fresh interpreter and stream its output.

    The child runs with the engine importable (`import src.config as cfg`
    works) and the engine root as cwd, so artifacts written to `cfg.OUT`
    appear in the workbench layer tree and artifact list after the run.
    """
    import subprocess
    import sys
    import tempfile
    import threading
    from pathlib import Path

    code_path = Path(tempfile.gettempdir()) / f"sitesurveyor-console-{os.getpid()}.py"
    code_path.write_text(code, encoding="utf-8")

    # A script launched by absolute path puts its own directory on sys.path,
    # not the cwd — the engine root has to be importable explicitly.
    env = os.environ.copy()
    env["PYTHONPATH"] = os.pathsep.join(
        part for part in (str(cfg.ROOT), env.get("PYTHONPATH", "")) if part
    )

    killed = threading.Event()

    try:
        process = subprocess.Popen(
            [sys.executable, "-u", str(code_path)],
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
                print(line, end="")  # the job's captured stdout streams it to the UI
        finally:
            watchdog.cancel()

        exit_code = process.wait()
        if exit_code != 0:
            # A Windows kill lands as exit code 1, not a negative signal —
            # the event is the reliable witness.
            if killed.is_set():
                raise RuntimeError(f"console code killed after exceeding {timeout_seconds}s")
            raise RuntimeError(f"console code exited with code {exit_code}")
    finally:
        code_path.unlink(missing_ok=True)


def create_app() -> FastAPI:
    manager = JobManager()

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        manager.start()
        # The server is bound: retire the startup watchdog (see
        # `__main__.py`) so a healthy sidecar is never killed by it.
        faulthandler.cancel_dump_traceback_later()
        # Tauri waits for this line on the child's stdout; the port is the
        # one it told us to use via ENGINE_API_PORT. No line ⇒ bind failed.
        print(f"ENGINE_API_READY port={os.environ.get('ENGINE_API_PORT', '')}", flush=True)
        yield

    app = FastAPI(title="SiteSurveyor EO Engine", version="1.0.0", lifespan=lifespan)

    # The workbench runs in a Tauri webview (http://tauri.localhost) or the
    # Vite dev server (http://localhost:5174). The server is bound to
    # 127.0.0.1 and holds no secrets, so the origin list stays open.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # ------------------------------------------------------------ state

    def _aoi() -> dict[str, Any]:
        return {
            "lat": cfg.TARGET_LAT,
            "lon": cfg.TARGET_LON,
            "half_deg": cfg.HALF_DEG,
            "bbox_wgs84": list(cfg.BBOX_WGS84),
            "slug": cfg.AOI_SLUG,
            "utm_zone": cfg.UTM_ZONE,
            "epsg": cfg.EPSG,
            "cell_m": cfg.CELL,
        }

    @app.get("/health")
    def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "python": sys.version.split()[0],
            "aoi": _aoi(),
            "client": cfg.CLIENT,
            "has_api_key": bool(cfg.API_KEY),
            "dirs": {
                "raw": str(cfg.RAW),
                "external": str(cfg.EXTERNAL),
                "out": str(cfg.OUT),
            },
        }

    @app.post("/target")
    def set_target(payload: TargetPayload) -> dict[str, Any]:
        cfg.set_target_site(
            payload.lat,
            payload.lon,
            half_deg=payload.half_deg,
            client=payload.client,
            address=payload.address,
        )
        return {"status": "ok", "aoi": _aoi()}

    # ------------------------------------------------------------ layers

    @app.get("/layers")
    def layers() -> list[dict[str, Any]]:
        return inventory.discover()

    @app.get("/layers/{layer_id}/stats")
    def layer_stats(layer_id: str, clip: str = "2,98") -> dict[str, Any]:
        layer = inventory.find(layer_id)
        if layer is None:
            raise HTTPException(status_code=404, detail=f"unknown layer: {layer_id}")
        lo, hi = _clip(clip)
        vmin, vmax = tiles.percentile_bounds(Path(layer["path"]), (lo, hi))
        return {
            "id": layer_id,
            "vmin": vmin,
            "vmax": vmax,
            "suggested_cmap": layer["suggested_cmap"],
        }

    @app.get("/tiles/{layer_id}/{z}/{x}/{y}.png")
    def tile(layer_id: str, z: int, x: int, y: int, cmap: str = "", clip: str = "2,98") -> Response:
        layer = inventory.find(layer_id)
        if layer is None:
            raise HTTPException(status_code=404, detail=f"unknown layer: {layer_id}")
        if not (0 <= z <= 22):
            raise HTTPException(status_code=400, detail="zoom out of range")
        png = tiles.render_tile(
            Path(layer["path"]),
            z,
            x,
            y,
            cmap_name=cmap or layer["suggested_cmap"],
            clip=_clip(clip),
        )
        if png is None:
            return Response(content=tiles.empty_tile(), media_type="image/png")
        return Response(content=png, media_type="image/png")

    @app.get("/identify")
    def identify(layers: str, lat: float, lon: float) -> list[dict[str, Any]]:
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
            "outputs": sorted(p.name for p in cfg.OUT.glob("*")) if cfg.OUT.exists() else [],
        }

    @app.get("/weights")
    def weights() -> dict[str, dict[str, float]]:
        return {cat: dict(getattr(cfg, attr)) for cat, attr in WEIGHT_ATTRS.items()}

    # ------------------------------------------------------------ jobs

    def _submit(kind: str, title: str, fn) -> dict[str, Any]:
        try:
            job = manager.submit(kind, title, fn)
        except JobBusy as busy:
            raise HTTPException(status_code=409, detail=f"a job is already running: {busy.active_id}")
        return {"job_id": job.id, **job.to_dict()}

    @app.post("/fetch")
    def fetch(payload: FetchPayload) -> dict[str, Any]:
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

        def fn() -> None:
            for category, weights in payload.weights.items():
                attr = WEIGHT_ATTRS.get(category)
                if attr and weights:
                    getattr(cfg, attr).update(weights)
                    print(f"weights updated: {category}")
            for category in payload.categories:
                if not check_data_present(category):
                    print(f"!! {category}: missing required layers — fetch first, skipping")
                    continue
                module_name, func = ENGINE_MODULES[category]
                print(f"\n==== running {category} survey ====")
                getattr(importlib.import_module(module_name), func)()

        return _submit("run", f"Run {', '.join(payload.categories)}", fn)

    @app.post("/dossier")
    def dossier() -> dict[str, Any]:
        from src.report import generate_site_dossier

        return _submit("dossier", "Generate site dossier", generate_site_dossier)

    @app.post("/exec")
    def exec_code(payload: ExecPayload) -> dict[str, Any]:
        if not payload.code.strip():
            raise HTTPException(status_code=400, detail="no code to run")
        title = f"Console ({len(payload.code.splitlines())} lines)"
        fn = lambda: _run_console_code(payload.code, payload.timeout_seconds)  # noqa: E731
        return _submit("exec", title, fn)

    @app.get("/jobs")
    def jobs() -> list[dict[str, Any]]:
        return manager.list()

    @app.get("/jobs/{job_id}")
    def job_detail(job_id: str) -> dict[str, Any]:
        job = manager.get(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="unknown job")
        return job.to_dict()

    @app.get("/jobs/{job_id}/events")
    def job_events(job_id: str, frm: int = Query(default=0, alias="from")) -> StreamingResponse:
        job = manager.get(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="unknown job")
        return StreamingResponse(
            manager.sse(job, start_at=max(0, frm)),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    # ------------------------------------------------------------ data out

    @app.get("/sites")
    def sites() -> list[dict[str, Any]]:
        tables = []
        if not cfg.OUT.exists():
            return tables
        for path in sorted(cfg.OUT.glob("*.csv")):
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

    @app.get("/files")
    def files() -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        if not cfg.OUT.exists():
            return out
        for path in sorted(cfg.OUT.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
            if not path.is_file():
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
    def file_download(name: str) -> FileResponse:
        target = cfg.OUT / name
        if target.parent != cfg.OUT or not target.is_file():
            raise HTTPException(status_code=404, detail="unknown file")
        return FileResponse(target, filename=name)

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
    suffix = path.suffix.lower()
    if suffix in {".pdf", ".md", ".txt", ".json"}:
        return "document"
    if suffix == ".png":
        return "image"
    if suffix == ".csv":
        return "table"
    if suffix in {".kml", ".kmz", ".geojson"}:
        return "gis"
    if suffix in {".tif", ".tiff"}:
        return "raster"
    return "other"
