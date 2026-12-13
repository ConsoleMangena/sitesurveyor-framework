"""
Workbench API tests: tile math, layer discovery, and the FastAPI surface.

The API wraps engine code, so these tests hold the wrapping to account —
that a raster the engine can read is discoverable, renderable as a styled
tile, samplable at a point, and that the endpoints guard what they must.
"""

from __future__ import annotations

import io
import math
import time
from pathlib import Path

# Import config FIRST, before rasterio/pyproj: config points PROJ_DATA at
# pyproj's database, and a rasterio that initialises first cannot find proj.db.
import src.config as cfg

import numpy as np
import pytest
import rasterio
from fastapi.testclient import TestClient
from PIL import Image
from pyproj import Transformer
from rasterio.transform import from_origin

from src.api import inventory, tiles
from src.api.app import create_app

WORLD = 2 * math.pi * 6378137.0


@pytest.fixture()
def client(tmp_path, monkeypatch):
    """A TestClient over an isolated engine state with one synthetic DEM."""
    raw = tmp_path / "raw"
    external = tmp_path / "external"
    out = tmp_path / "outputs"
    raw.mkdir(parents=True)
    external.mkdir(parents=True)
    out.mkdir(parents=True)
    monkeypatch.setattr(cfg, "RAW", raw)
    monkeypatch.setattr(cfg, "EXTERNAL", external)
    monkeypatch.setattr(cfg, "OUT", out)

    write_utm_raster(raw / "dem.tif")

    with TestClient(create_app()) as test_client:
        yield test_client


def write_utm_raster(path, width=100, height=100):
    """A 30 m UTM 35S raster: deterministic values, nodata -9999."""
    transform = from_origin(774000, 7860000, 30, 30)
    data = np.arange(width * height, dtype="float32").reshape(height, width)
    with rasterio.open(
        path,
        "w",
        driver="GTiff",
        height=height,
        width=width,
        count=1,
        dtype="float32",
        crs="EPSG:32735",
        transform=transform,
        nodata=-9999.0,
    ) as dst:
        dst.write(data, 1)
    return path


def raster_center_lonlat(width=100, height=100):
    to_wgs = Transformer.from_crs("EPSG:32735", "EPSG:4326", always_xy=True)
    return to_wgs.transform(774000 + 30 * width / 2, 7860000 - 30 * height / 2)


# ---------------------------------------------------------------- tile math


def test_tile_z0_covers_the_world():
    left, bottom, right, top = tiles.tile_bounds_3857(0, 0, 0)
    assert left == pytest.approx(-WORLD / 2)
    assert bottom == pytest.approx(-WORLD / 2)
    assert right == pytest.approx(WORLD / 2)
    assert top == pytest.approx(WORLD / 2)


def test_tile_z1_northeast_quadrant():
    # x=1 east half, y=0 north half: from the meridian up to the pole edge.
    left, bottom, right, top = tiles.tile_bounds_3857(1, 1, 0)
    assert left == pytest.approx(0.0)
    assert bottom == pytest.approx(0.0)
    assert right == pytest.approx(WORLD / 2)
    assert top == pytest.approx(WORLD / 2)


def test_tiles_tile_the_plane_without_gaps():
    # Neighbouring tiles share edges exactly at every zoom.
    for z in (1, 4, 7):
        n = 2**z
        for x in range(n - 1):
            assert tiles.tile_bounds_3857(z, x, 0)[2] == pytest.approx(
                tiles.tile_bounds_3857(z, x + 1, 0)[0]
            )


# ---------------------------------------------------------------- rendering


def test_render_tile_draws_pixels_over_the_raster(tmp_path):
    path = write_utm_raster(tmp_path / "dem.tif")
    # The tile that contains the raster at z=6 (lon ~29.8, lat ~-19.5).
    png = tiles.render_tile(path, 6, 37, 35, cmap_name="terrain")
    assert png is not None
    image = Image.open(io.BytesIO(png))
    assert image.size == (256, 256)
    visible = (np.asarray(image)[..., 3] > 0).sum()
    assert visible > 0, "a tile over the raster must carry pixels"


def test_render_tile_is_none_far_from_the_raster(tmp_path):
    path = write_utm_raster(tmp_path / "dem.tif")
    assert tiles.render_tile(path, 6, 0, 0) is None


def test_colorize_masks_nodata():
    band = np.ma.masked_array(
        np.array([[1.0, 2.0], [3.0, 4.0]]),
        mask=np.array([[False, True], [False, False]]),
    )
    rgba = tiles.colorize(band, "viridis", 1.0, 4.0)
    assert rgba is not None
    assert rgba[0, 1, 3] == 0, "nodata must be transparent"
    assert rgba[0, 0, 3] == 255


def test_percentile_bounds_ignore_nodata(tmp_path):
    path = tmp_path / "vals.tif"
    transform = from_origin(0, 90, 1, 1)
    data = np.array([[1.0, 2.0], [3.0, -9999.0]], dtype="float32")
    with rasterio.open(
        path,
        "w",
        driver="GTiff",
        height=2,
        width=2,
        count=1,
        dtype="float32",
        crs="EPSG:4326",
        transform=transform,
        nodata=-9999.0,
    ) as dst:
        dst.write(data, 1)

    vmin, vmax = tiles.percentile_bounds(path, (2.0, 98.0))
    assert 1.0 <= vmin <= 3.0
    assert vmax > vmin


# ---------------------------------------------------------------- endpoints


def test_job_event_overflow_counts_the_events_it_actually_dropped():
    from src.api.jobs import MAX_EVENTS, Job

    job = Job("j1", "exec", "Console")
    emitted = MAX_EVENTS + 10
    for index in range(emitted):
        job.emit({"type": "log", "line": str(index)})
    # The buffer trims itself on overflow; `dropped` must account for every
    # event no longer in the list -- the count is a promise to the operator
    # that the log they see is short by exactly this much.
    assert len(job.events) <= MAX_EVENTS
    assert job.dropped == emitted - len(job.events)
    assert job.events[-1]["line"] == str(emitted - 1)


def test_health_reports_the_active_aoi(client):
    payload = client.get("/health").json()
    assert payload["status"] == "ok"
    assert payload["aoi"]["epsg"] == cfg.EPSG
    assert set(payload["dirs"]) == {"raw", "external", "out"}


def test_layers_lists_the_raster_with_a_flat_id(client):
    layers = client.get("/layers").json()
    assert [layer["id"] for layer in layers] == ["raw__dem.tif"]
    assert layers[0]["suggested_cmap"] == "terrain"
    assert layers[0]["width"] == 100


def test_tile_endpoint_serves_a_rendered_png(client):
    response = client.get("/tiles/raw__dem.tif/6/37/35.png?cmap=terrain")
    assert response.status_code == 200
    assert response.headers["content-type"] == "image/png"
    image = Image.open(io.BytesIO(response.content))
    assert image.size == (256, 256)
    assert (np.asarray(image)[..., 3] > 0).sum() > 0


def test_tile_endpoint_serves_transparent_elsewhere(client):
    response = client.get("/tiles/raw__dem.tif/6/0/0.png")
    assert response.status_code == 200
    image = Image.open(io.BytesIO(response.content))
    assert (np.asarray(image)[..., 3] > 0).sum() == 0


def test_tile_endpoint_rejects_unknown_layer(client):
    response = client.get("/tiles/raw__nope.tif/6/37/35.png")
    assert response.status_code == 404


def test_identify_samples_the_raster_center(client):
    lon, lat = raster_center_lonlat()
    payload = client.get("/identify", params={"layers": "raw__dem.tif", "lat": lat, "lon": lon}).json()
    assert len(payload) == 1
    assert payload[0]["name"] == "dem.tif"
    assert payload[0]["value"] == pytest.approx(
        np.arange(10000, dtype="float32").reshape(100, 100)[50, 50]
    )


def test_identify_outside_the_raster_is_empty(client):
    payload = client.get("/identify", params={"layers": "raw__dem.tif", "lat": 0.0, "lon": 0.0}).json()
    assert payload == []


def test_status_counts_missing_layers(client):
    payload = client.get("/status").json()
    by_category = {c["category"]: c for c in payload["categories"]}
    # dem.tif exists; the rest of every category's list is missing.
    assert by_category["minerals"]["missing"] == ["landcover.tif", "alos.tif", "optical.tif"]
    assert by_category["hazard"]["ready"] is False


def test_weights_endpoint_exposes_the_ahp_sets(client):
    weights = client.get("/weights").json()
    assert set(weights) == {"water", "minerals", "soil", "hazard"}
    assert abs(sum(weights["water"].values()) - 1.0) < 0.05


def test_run_rejects_unknown_and_empty_categories(client):
    assert client.post("/run", json={"categories": []}).status_code == 400
    assert client.post("/run", json={"categories": ["crypto"]}).status_code == 400


def test_files_endpoints_guard_traversal(client):
    response = client.get("/files/..%2F..%2Fmain.py")
    assert response.status_code == 404


def test_files_lists_the_folder_asked_for(client):
    """`raw` is what a fetch downloaded: the inputs a survey actually read."""
    # A provenance sidecar is not a file the analyst works with.
    (cfg.RAW / "dem.src").write_text("dem_cog_30m", encoding="utf-8")
    raw = client.get("/files?dir=raw").json()

    assert [f["name"] for f in raw] == ["dem.tif"]
    # The default is unchanged, so an existing caller keeps its meaning.
    assert client.get("/files").json() == []


def test_files_refuses_an_unknown_folder(client):
    assert client.get("/files?dir=secrets").status_code == 400
    assert client.get("/files?dir=../../etc").status_code == 400


def test_a_file_is_only_downloaded_from_its_own_folder(client):
    assert client.get("/files/dem.tif?dir=raw").status_code == 200
    # The same name in the wrong folder is not a file the caller asked for.
    assert client.get("/files/dem.tif?dir=out").status_code == 404


def test_dossier_job_completes(client):
    submit = client.post("/dossier")
    assert submit.status_code == 200
    job_id = submit.json()["job_id"]

    deadline = time.time() + 60
    while time.time() < deadline:
        job = client.get(f"/jobs/{job_id}").json()
        if job["status"] not in ("queued", "running"):
            break
        time.sleep(0.1)

    assert job["status"] == "done", job.get("error")
    listing = client.get("/files").json()
    assert any(f["name"] == "master_site_dossier.json" for f in listing)


def _wait_for_job(client, job_id, timeout=90):
    deadline = time.time() + timeout
    while time.time() < deadline:
        job = client.get(f"/jobs/{job_id}").json()
        if job["status"] not in ("queued", "running"):
            return job
        time.sleep(0.1)
    raise AssertionError(f"job {job_id} did not finish")


def _job_events(client, job_id):
    import json as jsonlib

    text = client.get(f"/jobs/{job_id}/events").text
    return [
        jsonlib.loads(line[len("data: ") :])
        for line in text.splitlines()
        if line.startswith("data: ")
    ]


def test_exec_runs_code_and_streams_its_output(client):
    submit = client.post("/exec", json={"code": "print('console says: hello')\n"})
    assert submit.status_code == 200
    job = _wait_for_job(client, submit.json()["job_id"])
    assert job["status"] == "done", job.get("error")

    events = _job_events(client, submit.json()["job_id"])
    logs = [e["line"] for e in events if e["type"] == "log"]
    assert any("console says: hello" in line for line in logs)


def test_exec_reports_errors_from_user_code(client):
    submit = client.post("/exec", json={"code": "raise ValueError('deliberate')\n"})
    job = _wait_for_job(client, submit.json()["job_id"])
    assert job["status"] == "error"
    assert "code 1" in (job["error"] or "")

    events = _job_events(client, submit.json()["job_id"])
    logs = [e["line"] for e in events if e["type"] == "log"]
    assert any("ValueError: deliberate" in line for line in logs)


def test_exec_kills_code_that_exceeds_its_timeout(client):
    submit = client.post("/exec", json={"code": "import time\ntime.sleep(30)\n", "timeout_seconds": 2})
    job = _wait_for_job(client, submit.json()["job_id"], timeout=30)
    assert job["status"] == "error"
    assert "killed after exceeding 2s" in (job["error"] or "")


def test_exec_rejects_empty_code(client):
    assert client.post("/exec", json={"code": "   "}).status_code == 400


def test_exec_sees_the_engine_environment(client):
    """Console code runs in the real engine env: cfg is importable and its
    OUT dir is where artifacts belong. The sidecar's test isolation does not
    leak into the child — that is the contract, so the artifact lands in the
    real outputs dir and the test cleans up after itself."""
    import os as oslib

    code = (
        "import src.config as cfg\n"
        "print('OUT_DIR', cfg.OUT)\n"
        "(cfg.OUT / 'console_selftest.txt').write_text('ok', encoding='utf-8')\n"
    )
    submit = client.post("/exec", json={"code": code})
    job = _wait_for_job(client, submit.json()["job_id"])
    assert job["status"] == "done", job.get("error")

    events = _job_events(client, submit.json()["job_id"])
    logs = [e["line"] for e in events if e["type"] == "log"]
    out_dir = next(line.split(" ", 1)[1] for line in logs if line.startswith("OUT_DIR "))
    artifact = Path(out_dir) / "console_selftest.txt"
    try:
        assert artifact.exists()
        assert artifact.read_text(encoding="utf-8") == "ok"
    finally:
        oslib.remove(artifact)


def test_inventory_find_rejects_groupless_ids(client):
    assert inventory.find("dem.tif") is None
    assert inventory.find("raw__missing.tif") is None
    assert inventory.find("../dem.tif") is None
