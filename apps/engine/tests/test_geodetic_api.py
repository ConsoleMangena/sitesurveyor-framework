"""The sandbox's geodetic panel: GET /geodetic for the engine's current AOI.

The panel and the survey report must agree, so the endpoint runs the very same
``src.geodetic.attach`` the worker runs. Network and raster IO are monkeypatched here;
what is asserted is the contract the sidebar renders — the AOI it answered for, the
overlays it recognised, and one honest reading per source (a soft failure is a
reading that says why, never an HTTP error).
"""

from __future__ import annotations

import src.config as cfg

import pytest
from fastapi.testclient import TestClient

import src.geodetic as geodetic
from src.api.app import create_app


@pytest.fixture()
def client(monkeypatch, tmp_path):
    monkeypatch.setattr(cfg, "TARGET_LAT", -19.5, raising=False)
    monkeypatch.setattr(cfg, "TARGET_LON", 29.85, raising=False)
    monkeypatch.setattr(cfg, "HALF_DEG", 0.12, raising=False)
    monkeypatch.setattr(cfg, "STATE_DIR", tmp_path, raising=False)
    monkeypatch.setattr(geodetic, "fetch_icesat2_points", lambda bbox, limit=200: [
        {"lat": -19.5, "lon": 29.85, "h": 1225.0},
    ])
    monkeypatch.setattr(geodetic, "sample_dem", lambda lat, lon: 1200.0)
    monkeypatch.setattr(geodetic, "gravity_model_path", lambda: None)
    with TestClient(create_app()) as test_client:
        yield test_client


def test_reports_the_aoi_it_answered_for(client):
    body = client.get("/geodetic?overlays=icesat2").json()
    assert body["aoi"] == {"lat": -19.5, "lon": 29.85, "half_deg": 0.12}


def test_each_reading_is_labelled_geodetic_with_its_datum(client):
    body = client.get("/geodetic?overlays=icesat2").json()
    assert [overlay["id"] for overlay in body["overlays"]] == ["icesat2"]
    reading = body["readings"][0]
    assert reading["kind"] == "geodetic"
    assert reading["source"] == "icesat2"
    # 25 m of geoid removed from a single point, so the reading carries it.
    assert reading["geoid_m"] == pytest.approx(25.0)
    assert reading["datum"] == "EGM2008 orthometric"
    assert reading["consistent_with_imagery"] is True


def test_unknown_overlays_are_reported_not_fatal(client):
    body = client.get("/geodetic?overlays=icesat2,hubble").json()
    assert body["unknown"] == ["hubble"]
    assert [overlay["id"] for overlay in body["overlays"]] == ["icesat2"]
    assert body["readings"]


def test_a_missing_gravity_model_is_a_reading_that_says_what_to_do(client):
    body = client.get("/geodetic?overlays=goco06s").json()
    reading = body["readings"][0]
    assert reading["metric"] == "fetch_status"
    assert reading["kind"] == "geodetic"
    assert geodetic.GRAVITY_MODEL_ENV in reading["note"]


def test_no_overlays_asked_for_means_no_fetch(client):
    body = client.get("/geodetic").json()
    assert body["overlays"] == []
    assert body["readings"] == []
