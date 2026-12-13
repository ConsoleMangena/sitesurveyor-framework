"""The console's namespace: the AOI drawn on the map is already bound.

A snippet should not have to restate coordinates. These tests hold the two
halves to account: the `AOI` object the run receives (bounds, area, masking,
GeoJSON interchange) and the binding itself -- fresh interpreter and stateful
kernel both start with `aoi`, `geometry` and `site`, and a new drawing replaces
the previous one instead of going stale.
"""
from __future__ import annotations

import json
import time

import src.config as cfg

import pytest
from fastapi.testclient import TestClient

from src.api.app import create_app
from src.api.kernel import ConsoleKernel
from src.console_env import AOI, from_context, prepare

RING = [[29.75, -19.6], [29.95, -19.6], [29.95, -19.4], [29.75, -19.4]]
SITE = {"lat": -19.5, "lon": 29.85, "half_deg": 0.12, "client": None, "address": None, "polygon": RING}


@pytest.fixture(autouse=True)
def restore_context():
    """prepare() retargets src.config, so every test puts the context back."""
    before = cfg.SiteContext.current()
    yield
    before.apply()


@pytest.fixture()
def site_file(tmp_path):
    def write(payload: dict) -> str:
        path = tmp_path / "site.json"
        path.write_text(json.dumps(payload), encoding="utf-8")
        return str(path)

    return write


# ------------------------------------------------------------------- the object


def test_ring_reports_bounds_area_and_masking():
    aoi = from_context(cfg.SiteContext.from_point(-19.5, 29.85, 0.2, polygon=[tuple(p) for p in RING]))

    assert aoi.is_ring
    assert len(aoi.vertices) == 4
    assert aoi.bounds == (29.75, -19.6, 29.95, -19.4)
    # 0.2 deg lat x 0.2 deg lon at -19.5 is about 464 km2.
    assert 440 < aoi.area_km2 < 490
    assert aoi.contains(-19.5, 29.85)
    assert not aoi.contains(-19.9, 29.85)


def test_square_aoi_stands_in_when_nothing_is_drawn():
    aoi = from_context(cfg.SiteContext.from_point(-19.5, 29.85, 0.1))

    assert not aoi.is_ring
    assert aoi.bounds == pytest.approx((29.75, -19.6, 29.95, -19.4))
    assert "square" in repr(aoi)


def test_geojson_is_a_closed_polygon_and_a_feature():
    aoi = from_context(cfg.SiteContext.from_point(-19.5, 29.85, 0.2, polygon=[tuple(p) for p in RING]))

    assert aoi.geometry["type"] == "Polygon"
    ring = aoi.geometry["coordinates"][0]
    assert ring[0] == ring[-1]
    assert aoi.geojson["properties"]["vertices"] == 4
    assert aoi.geojson["properties"]["centre"] == [29.85, -19.5]  # GeoJSON order
    assert aoi.wkt.startswith("POLYGON ((")


def test_repr_quotes_the_numbers_a_report_would():
    aoi = AOI(ring=tuple((lon, lat) for lon, lat in RING) + ((29.75, -19.6),), centre=(-19.5, 29.85), half_deg=0.1)

    text = repr(aoi)
    assert "ring" in text
    assert "4 vertices" in text
    assert "centre -19.50000, 29.85000" in text


# ------------------------------------------------------------------ the binding


def test_prepare_applies_the_site_and_binds_the_names(site_file, capsys):
    namespace = prepare(site_file(SITE))

    assert namespace["aoi"] is namespace["geometry"]
    assert namespace["__name__"] == "__main__"
    assert isinstance(namespace["aoi"], AOI)
    # src.config now describes the drawn ring, not the process default.
    assert cfg.POLYGON[0] == (29.75, -19.6)
    assert cfg.BBOX_WGS84 == (29.75, -19.6, 29.95, -19.4)
    assert cfg.TARGET_LAT == -19.5
    assert namespace["site"].slug == cfg.AOI_SLUG
    # One line says which area the run used.
    assert "aoi · <AOI ring" in capsys.readouterr().out


def test_prepare_without_a_site_keeps_the_defaults():
    before = (cfg.TARGET_LAT, cfg.TARGET_LON)
    namespace = prepare(None)

    assert (cfg.TARGET_LAT, cfg.TARGET_LON) == before
    assert not namespace["aoi"].is_ring


def test_prepare_reports_a_bad_payload_instead_of_dying(site_file, capsys):
    namespace = prepare(site_file({"lat": -19.5, "lon": 29.85, "half_deg": 0.1, "polygon": [[29.8, -19.5], [29.9, -19.4]]}))

    assert "!! aoi:" in capsys.readouterr().out
    # The snippet still runs, against the defaults.
    assert isinstance(namespace["aoi"], AOI)


def test_missing_file_is_simply_no_site(tmp_path):
    assert prepare(str(tmp_path / "nope.json"))["aoi"] is not None


# ------------------------------------------------------------------- the kernel


def test_kernel_binds_aoi_and_refreshes_it_per_run(site_file):
    kernel = ConsoleKernel()
    try:
        first = kernel.run("print(aoi.bounds)", site_path=site_file(SITE))
        assert any("(29.75, -19.6, 29.95, -19.4)" in line for line in first)

        moved = dict(SITE, polygon=[[30.0, -19.0], [30.2, -19.0], [30.2, -18.8], [30.0, -18.8]], lat=-18.9, lon=30.1)
        second = kernel.run("print(aoi.bounds)", site_path=site_file(moved))
        assert any("(30.0, -19.0, 30.2, -18.8)" in line for line in second)
    finally:
        kernel.shutdown()


# ---------------------------------------------------------------------- the API


@pytest.fixture()
def client(tmp_path, monkeypatch):
    out = tmp_path / "outputs"
    out.mkdir(parents=True)
    monkeypatch.setattr(cfg, "OUT", out)
    monkeypatch.delenv("ENGINE_API_TOKEN", raising=False)
    monkeypatch.delenv("ENGINE_API_ALLOW_EXEC", raising=False)
    with TestClient(create_app()) as test_client:
        yield test_client


def _wait(client, job_id, timeout=120):
    deadline = time.time() + timeout
    while time.time() < deadline:
        job = client.get(f"/jobs/{job_id}").json()
        if job["status"] not in ("queued", "running"):
            return job
        time.sleep(0.1)
    raise AssertionError("job did not finish")


def _lines(client, job_id) -> list[str]:
    events = [
        json.loads(line[len("data: "):])
        for line in client.get(f"/jobs/{job_id}/events").text.splitlines()
        if line.startswith("data: ")
    ]
    return [str(event.get("line", "")) for event in events]


def test_exec_carries_the_drawn_aoi_into_the_snippet(client):
    code = "import src.config as cfg\nprint(aoi.bounds)\nprint(cfg.POLYGON)"
    job = client.post("/exec", json={"code": code, "site": SITE}).json()
    assert _wait(client, job["job_id"])["status"] == "done"

    lines = _lines(client, job["job_id"])
    assert any("(29.75, -19.6, 29.95, -19.4)" in line for line in lines)
    assert any("29.75, -19.6" in line for line in lines)


def test_exec_announces_the_aoi_it_used(client):
    job = client.post("/exec", json={"code": "print('done')", "site": SITE}).json()
    assert _wait(client, job["job_id"])["status"] == "done"

    lines = _lines(client, job["job_id"])
    assert any(line.startswith("aoi · <AOI ring") for line in lines)


def test_exec_without_a_site_still_runs(client):
    job = client.post("/exec", json={"code": "print('plain')"}).json()
    assert _wait(client, job["job_id"])["status"] == "done"
    assert any(line == "plain" for line in _lines(client, job["job_id"]))
