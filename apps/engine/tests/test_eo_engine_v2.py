"""EO engine v2: SiteContext weights/constraints, sensitivity, ledger,
timeseries, STAC fallback, tile bands/RGB, and the extended workbench API.
"""
from __future__ import annotations

import io
import json
import time

import src.config as cfg

import numpy as np
import pytest
import rasterio
from fastapi.testclient import TestClient
from PIL import Image
from rasterio.transform import from_origin

from src.api import tiles
from src.api.app import create_app
from src.providers import stac
from src.utils import geometry, ledger, lineaments, sensitivity, timeseries


# ------------------------------------------------------------------ config


def test_check_weights_rejects_unknown_layer_and_bad_value():
    with pytest.raises(ValueError, match="not a water evidence layer"):
        cfg.check_weights({"water": {"nope": 0.5}})
    with pytest.raises(ValueError, match="between 0 and 1"):
        cfg.check_weights({"water": {"slope": 1.5}})


def test_resolved_preset_sums_to_one_and_structure_first_raises_lineaments():
    balanced = cfg.resolved_preset("balanced")
    structure = cfg.resolved_preset("structure_first")
    for category, weights in structure.items():
        assert abs(sum(weights.values()) - 1.0) < 1e-9
    assert structure["water"]["lineament_density"] > balanced["water"]["lineament_density"]


def test_check_constraints_rejects_unknown_constraint():
    with pytest.raises(ValueError, match="unknown water constraint"):
        cfg.check_constraints({"water": ["nope"]})


# ------------------------------------------------------------------ geometry


def test_polygon_validation_closes_ring_and_rejects_degenerate():
    ring = geometry.validate_polygon([(29.7, -19.6), (30.0, -19.6), (30.0, -19.4)])
    assert len(ring) == 4 and ring[0] == ring[-1]
    with pytest.raises(ValueError, match="at least 3"):
        geometry.validate_polygon([(29.7, -19.6), (30.0, -19.6)])
    with pytest.raises(ValueError, match="outside lon/lat ranges"):
        geometry.validate_polygon([(200.0, -19.6), (30.0, -19.6), (30.0, -19.4)])


def test_point_in_polygon():
    ring = geometry.validate_polygon([(29.7, -19.6), (30.0, -19.6), (30.0, -19.4), (29.7, -19.4)])
    assert geometry.point_in_polygon(29.85, -19.5, ring)
    assert not geometry.point_in_polygon(29.0, -19.5, ring)


# ------------------------------------------------------------------ sensitivity


def test_spearman_extremes():
    a = np.array([1.0, 2.0, 3.0, 4.0])
    assert sensitivity.spearman(a, a) == pytest.approx(1.0)
    assert sensitivity.spearman(a, a[::-1]) == pytest.approx(-1.0)


def test_overlay_sensitivity_reports_each_layer():
    rng = np.random.default_rng(7)
    layers = {"a": rng.random((20, 20)), "b": rng.random((20, 20))}
    weights = {"a": 0.6, "b": 0.4}
    base = (layers["a"] * 0.6 + layers["b"] * 0.4) * 100.0
    report = sensitivity.overlay_sensitivity(layers, weights, base)
    assert set(report["rank_stability"]) == {"a", "b"}
    assert report["rank_stability_min"] <= report["rank_stability_mean"] <= 1.0
    assert report["score_basis"] == "relative_to_aoi_percentile"
    assert report["pixels_used"] == 400


def test_weighted_overlay_applies_exclusion_and_polygon_masks(monkeypatch):
    monkeypatch.setattr(cfg, "POLYGON", None)
    layers = {"a": np.full((4, 4), 0.5), "b": np.full((4, 4), 0.5)}
    exclude = np.zeros((4, 4), dtype=bool)
    exclude[0, 0] = True
    out = __import__("src.utils.classification", fromlist=["weighted_overlay"]).weighted_overlay(
        layers, {"a": 0.5, "b": 0.5}, exclude_mask=exclude, sensitivity=True,
    )
    assert np.isnan(out[0, 0])
    assert np.isfinite(out[1, 1])


# ------------------------------------------------------------------ ledger


def test_ledger_records_and_summarises_accuracy(tmp_path, monkeypatch):
    monkeypatch.setattr(cfg, "STATE_DIR", tmp_path)
    ledger.record_outcome("water", -19.5, 29.8, True, kind="borehole_yield", predicted=True)
    ledger.record_outcome("water", -19.6, 29.9, "failure", kind="borehole_yield", predicted=True)
    ledger.record_outcome("water", -19.7, 30.0, False, kind="borehole_yield", predicted=False)
    # Corrupt line must be skipped, not fatal.
    with ledger.ledger_path().open("a", encoding="utf-8") as fh:
        fh.write("{not json\n")
    summary = ledger.validation_summary("water")
    assert summary["observations"] == 3
    assert summary["accuracy"] == pytest.approx(2 / 3, abs=1e-3)
    assert summary["accuracy_ci95"] is not None
    assert summary["skipped_corrupt_lines"] == 1
    # Provenance picks the ledger up (and the legacy zero-obs shape otherwise).
    from src.utils.provenance import field_validation

    status = field_validation("water")
    assert status["reference_observations"] == 3
    assert status["status"] == "validated_against_field_outcomes"


# ------------------------------------------------------------------ timeseries


def test_mann_kendall_detects_trends():
    rng = np.random.default_rng(42)
    t = np.arange(8, dtype="float64")
    up = (0.02 * t + rng.normal(0, 0.005, 8)).reshape(8, 1, 1) * np.ones((8, 5, 5))
    down = (-0.02 * t + rng.normal(0, 0.005, 8)).reshape(8, 1, 1) * np.ones((8, 5, 5))
    slope, tau, p = timeseries.mann_kendall(np.concatenate([up], axis=0))
    assert float(tau[0, 0]) > 0.8
    assert float(slope[0, 0]) == pytest.approx(0.02, abs=0.01)
    _, tau_down, _ = timeseries.mann_kendall(down)
    assert float(tau_down[0, 0]) < -0.8
    result = timeseries.analyse_stack(np.concatenate([up], axis=0), list(range(2018, 2026)), 2, 2)
    assert result["target"]["trend_class"] == "greening"
    assert result["target"]["series"]


# ------------------------------------------------------------------ lineaments


def test_combined_segments_dedupes_and_labels(monkeypatch):
    primary = np.zeros((10, 10), dtype="float32")
    secondary = np.zeros((10, 10), dtype="float32")
    seg_a = ((0, 0), (20, 0))
    seg_a_near = ((1, 1), (21, 1))  # same endpoints to within 2px after keying
    seg_b = ((0, 5), (20, 5))
    calls = iter([[seg_a], [seg_a_near, seg_b]])

    monkeypatch.setattr(lineaments, "detect_lineaments", lambda edges, **kw: next(calls))
    monkeypatch.setattr(lineaments, "extract_edges", lambda arr, hs: np.zeros((2, 2), dtype=bool))
    segments, valid, label = lineaments.combined_segments(primary, primary, secondary)
    assert segments == [seg_a, seg_b]
    assert "Sentinel-1" in label


# ------------------------------------------------------------------ STAC


def _write_band(path, value):
    with rasterio.open(
        path, "w", driver="GTiff", height=4, width=4, count=1, dtype="float32",
        crs="EPSG:4326", transform=from_origin(29.84, -19.49, 0.005, 0.005), nodata=0.0,
    ) as dst:
        dst.write(np.full((4, 4), value, dtype="float32"), 1)
    return str(path)


def test_stac_coverage_recommendation_switches_outside_deafrica():
    inside = stac.check_coverage(-19.5, 29.85)
    outside = stac.check_coverage(51.5, -0.12)
    assert inside["recommended"] == "deafrica"
    assert outside["recommended"] == "earth-search"
    assert outside["providers"][0]["available"] is False


def test_stac_fetch_optical_builds_named_band_composite(tmp_path, monkeypatch):
    monkeypatch.setattr(cfg, "STATE_DIR", tmp_path)
    monkeypatch.setattr(cfg, "RAW_BASE", tmp_path / "raw-base")
    cfg.set_target_site(-19.5, 29.85, half_deg=0.02)
    cfg.set_composite({"year": 2023, "window": "annual"})

    def assets_for(values):
        return {
            asset: _write_band(tmp_path / f"asset_{asset}_{values[asset]}.tif", values[asset])
            for asset in stac.S2_ASSETS
        }

    low = {a: 1000.0 * (i + 1) for i, a in enumerate(stac.S2_ASSETS)}
    high = {a: 1000.0 * (i + 2) for i, a in enumerate(stac.S2_ASSETS)}
    items = [
        {"id": "b", "datetime": "2023-06-01T00:00:00Z", "cloud_cover": 20.0, "assets": assets_for(high)},
        {"id": "a", "datetime": "2023-03-01T00:00:00Z", "cloud_cover": 10.0, "assets": assets_for(low)},
    ]
    monkeypatch.setattr(stac, "search_items", lambda *a, **k: items)
    out = tmp_path / "optical_stac.tif"
    info = stac.fetch_optical(out)
    assert info["scenes"] == ["2023-03-01", "2023-06-01"]
    with rasterio.open(out) as ds:
        assert list(ds.descriptions) == list(__import__("src.fetch_data", fromlist=["OPTICAL_BANDS"]).OPTICAL_BANDS)
        # Median of the two scenes per band, away from the resampling edge.
        centre = ds.read(1)[ds.height // 2 - 2: ds.height // 2 + 2, ds.width // 2 - 2: ds.width // 2 + 2]
        assert float(centre.mean()) == pytest.approx((low["blue"] + high["blue"]) / 2, rel=0.05)


# ------------------------------------------------------------------ tiles


def _write_multiband(path):
    data = np.zeros((3, 40, 40), dtype="float32")
    data[0] = np.linspace(0, 100, 1600).reshape(40, 40)
    data[1] = data[0] * 0.5
    data[2] = data[0] * 0.25
    with rasterio.open(
        path, "w", driver="GTiff", height=40, width=40, count=3, dtype="float32",
        crs="EPSG:4326", transform=from_origin(29.8, -19.4, 0.001, 0.001), nodata=0.0,
    ) as dst:
        for i, name in enumerate(("blue", "green", "red"), start=1):
            dst.write(data[i - 1], i)
            dst.set_band_description(i, name)
    return path


def test_tile_band_selection_rgb_and_stats(tmp_path):
    path = _write_multiband(tmp_path / "optical.tif")
    assert tiles.render_tile(path, 6, 37, 35, band="green") is not None
    with pytest.raises(LookupError):
        tiles.render_tile(path, 6, 37, 35, band="nir")
    rgb = tiles.render_rgb_tile(path, 6, 37, 35, bands=("red", "green", "blue"))
    assert rgb is not None
    image = Image.open(io.BytesIO(rgb))
    assert image.size == (256, 256)
    stats = tiles.layer_stats(path, band="red")
    assert stats["count"] > 0 and len(stats["edges"]) == 25


# ------------------------------------------------------------------ API


@pytest.fixture()
def client(tmp_path, monkeypatch):
    raw, external, out = tmp_path / "raw", tmp_path / "external", tmp_path / "outputs"
    for d in (raw, external, out):
        d.mkdir(parents=True)
    monkeypatch.setattr(cfg, "RAW", raw)
    monkeypatch.setattr(cfg, "EXTERNAL", external)
    monkeypatch.setattr(cfg, "OUT", out)
    _write_multiband(raw / "optical.tif")
    with TestClient(create_app()) as test_client:
        yield test_client


def _wait(client, job_id, timeout=30):
    deadline = time.time() + timeout
    while time.time() < deadline:
        job = client.get(f"/jobs/{job_id}").json()
        if job["status"] not in ("queued", "running"):
            return job
        time.sleep(0.1)
    raise AssertionError("job did not finish")


def test_sources_presets_constraints_endpoints(client):
    sources = client.get("/sources").json()
    assert 2023 in sources["optical_products"]["gm_s2_annual"]["years"]
    presets = {p["name"]: p for p in client.get("/presets").json()}
    assert presets["structure_first"]["weights"]["water"]["lineament_density"] > \
        presets["balanced"]["weights"]["water"]["lineament_density"]
    constraints = client.get("/constraints").json()
    assert "floodway" in constraints["options"]["hazard"]


def test_coverage_endpoint_recommends_stac_outside_africa(client):
    inside = client.get("/coverage", params={"lat": -19.5, "lon": 29.85}).json()
    outside = client.get("/coverage", params={"lat": 51.5, "lon": -0.12}).json()
    assert inside["recommended"] == "deafrica"
    assert outside["recommended"] == "earth-search"


def test_run_validates_weights_constraints_and_preset(client):
    bad_weights = client.post("/run", json={
        "categories": ["water"], "weights": {"water": {"nope": 1.0}},
    })
    assert bad_weights.status_code == 400
    bad_constraints = client.post("/run", json={
        "categories": ["hazard"], "constraints": {"hazard": ["nope"]},
    })
    assert bad_constraints.status_code == 400
    ok = client.post("/run", json={"categories": ["water"], "preset": "structure_first"})
    assert ok.status_code == 200
    job = _wait(client, ok.json()["job_id"])
    assert job["status"] == "done", job.get("error")


def test_target_polygon_endpoint_and_validation(client):
    payload = {
        "lat": -19.5, "lon": 29.85, "half_deg": 0.12,
        "polygon": [[29.7, -19.6], [30.0, -19.6], [30.0, -19.4], [29.7, -19.4]],
    }
    resp = client.post("/target", json=payload)
    assert resp.status_code == 200
    assert len(resp.json()["aoi"]["polygon"]) == 5
    bad = client.post("/target", json={**payload, "polygon": [[29.7, -19.6], [30.0, -19.6]]})
    assert bad.status_code == 400


def test_outcomes_roundtrip_through_api(client, tmp_path, monkeypatch):
    monkeypatch.setattr(cfg, "STATE_DIR", tmp_path / "ledger-state")
    resp = client.post("/outcomes", json={
        "category": "water", "latitude": -19.5, "longitude": 29.85,
        "observed": True, "kind": "borehole_yield", "predicted_positive": True,
    })
    assert resp.status_code == 200
    listing = client.get("/outcomes", params={"category": "water"}).json()
    assert listing["summary"]["observations"] == 1
    assert listing["summary"]["accuracy"] == 1.0


def test_cache_clear_removes_only_known_outputs(client):
    out = cfg.OUT
    (out / "summary.json").write_text("{}", encoding="utf-8")
    (out / "keep.dat").write_text("keep", encoding="utf-8")
    resp = client.post("/cache/clear", json={"target": "outputs"})
    assert resp.status_code == 200
    assert resp.json()["files_removed"] == 1
    assert (out / "keep.dat").exists()


def test_engine_token_guards_all_but_health(client, monkeypatch):
    monkeypatch.setenv("ENGINE_API_TOKEN", "secret123")
    assert client.get("/health").status_code == 200
    assert client.get("/layers").status_code == 401
    assert client.get("/layers", headers={"Authorization": "Bearer secret123"}).status_code == 200


def test_timeseries_rejects_too_few_years(client):
    resp = client.post("/timeseries", json={"years": [2023, 2024]})
    assert resp.status_code == 400


def test_tile_endpoints_band_rgb_and_etag(client):
    layer_id = "raw__optical.tif"
    stats = client.get(f"/layers/{layer_id}/stats", params={"band": "red"}).json()
    assert len(stats["histogram"]) == 24
    one = client.get(f"/tiles/{layer_id}/6/37/35.png", params={"band": "green"})
    assert one.status_code == 200 and one.headers.get("etag")
    again = client.get(
        f"/tiles/{layer_id}/6/37/35.png", params={"band": "green"},
        headers={"If-None-Match": one.headers["etag"]},
    )
    assert again.status_code == 304
    rgb = client.get(f"/tiles-rgb/{layer_id}/6/37/35.png")
    assert rgb.status_code == 200
    bad_band = client.get(f"/tiles/{layer_id}/6/37/35.png", params={"band": "nir"})
    assert bad_band.status_code == 400
    bad_range = client.get(f"/tiles/{layer_id}/6/37/35.png", params={"vmin": 10, "vmax": 5})
    assert bad_range.status_code == 400
