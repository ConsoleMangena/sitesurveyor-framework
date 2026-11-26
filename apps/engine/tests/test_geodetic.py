"""Tests for the geodetic overlay fetch + cross-check (src/geodetic.py).

All network and raster IO is monkeypatched: the pure reading builders are tested
directly, and attach() is exercised with fake fetchers so no test ever leaves the
machine. The point of the suite is the contract the web report relies on —
``result["geodetic"]`` is a list of readings with ``consistent_with_imagery``
verdicts, and a failed fetch can never take the survey down with it.
"""

import math

import pytest

from src import geodetic


BBOX = (29.7, -19.6, 30.0, -19.4)  # west, south, east, north


# --------------------------------------------------------------------------- #
# parse_overlays
# --------------------------------------------------------------------------- #

def test_parse_overlays_keeps_known_ids_in_order_and_dedupes():
    assert geodetic.parse_overlays({"geodetic": "swot, icesat2 ,swot,bogus"}) == [
        "swot",
        "icesat2",
    ]


def test_parse_overlays_ignores_non_dict_and_non_string():
    assert geodetic.parse_overlays(None) == []
    assert geodetic.parse_overlays({}) == []
    assert geodetic.parse_overlays({"geodetic": ["swot"]}) == []
    assert geodetic.parse_overlays({"geodetic": ""}) == []


# --------------------------------------------------------------------------- #
# pure reading builders
# --------------------------------------------------------------------------- #

def test_haversine_known_distance():
    # ~1 degree of latitude is ~111.2 km.
    assert geodetic.haversine_km(-19.0, 29.0, -18.0, 29.0) == pytest.approx(111.2, abs=0.5)
    assert geodetic.haversine_km(10.0, 20.0, 10.0, 20.0) == 0.0


def test_elevation_reading_verdict_uses_tolerance():
    reading = geodetic.elevation_reading(-19.5, 29.8, 1201.0, 1199.5, tolerance_m=5.0)
    assert reading["source"] == "icesat2"
    assert reading["metric"] == "land_surface_elevation_m"
    assert reading["delta_m"] == pytest.approx(1.5)
    assert reading["consistent_with_imagery"] is True

    far = geodetic.elevation_reading(-19.5, 29.8, 1220.0, 1199.5, tolerance_m=5.0)
    assert far["delta_m"] == pytest.approx(20.5)
    assert far["consistent_with_imagery"] is False


def test_water_reading_agrees_only_within_radius():
    candidates = [
        {"latitude": -19.5001, "longitude": 29.8001},  # ~15 m away
        {"latitude": -19.9, "longitude": 30.5},         # far away
    ]
    near = geodetic.water_reading(-19.5, 29.8, 112.4, candidates)
    assert near["consistent_with_imagery"] is True
    assert near["nearest_water_target_km"] < 0.25

    lonely = geodetic.water_reading(-19.9, 30.5, 200.0, [{"latitude": -19.5, "longitude": 29.8}])
    assert lonely["consistent_with_imagery"] is False

    unjudged = geodetic.water_reading(-19.5, 29.8, 112.4, [], judged=False)
    assert unjudged["consistent_with_imagery"] is None


def test_dem_crosscheck_reading_aggregates_mean_abs_delta():
    reading = geodetic.dem_crosscheck_reading([1.0, -3.0, 2.0], tolerance_m=5.0)
    assert reading is not None
    assert reading["value"] == pytest.approx(2.0)
    assert reading["consistent_with_imagery"] is True
    assert geodetic.dem_crosscheck_reading([], 5.0) is None
    big = geodetic.dem_crosscheck_reading([10.0, -10.0], tolerance_m=5.0)
    assert big is not None and big["consistent_with_imagery"] is False


def test_cog_tile_names_and_bbox_enumeration():
    assert geodetic.cog_tile_name(-19.5, 29.8) == "Copernicus_DSM_COG_10_S20_00_E029_00_DEM.tif"
    assert geodetic.cog_tile_name(47.2, 6.7) == "Copernicus_DSM_COG_10_N47_00_E006_00_DEM.tif"
    tiles = geodetic.cog_tiles_for_bbox((29.7, -19.6, 30.0, -19.4))
    assert tiles == [
        "Copernicus_DSM_COG_10_S20_00_E029_00_DEM.tif",
        "Copernicus_DSM_COG_10_S20_00_E030_00_DEM.tif",
    ]
    # The cap holds for a huge AOI.
    many = geodetic.cog_tiles_for_bbox((0.0, 0.0, 40.0, 40.0))
    assert len(many) == geodetic._MAX_COG_TILES


# --------------------------------------------------------------------------- #
# fetch parsing (HTTP mocked)
# --------------------------------------------------------------------------- #

def test_fetch_icesat2_points_parses_sliderule_records(monkeypatch):
    def fake_post(url, payload, headers=None, timeout=45):
        assert url.endswith("/atl06p")
        assert payload["asset"] == "icesat2"
        poly = payload["parms"]["poly"]
        assert len(poly) == 4
        return [
            {"lat_li": -19.5, "lon_li": 29.8, "h_li": 1200.5},
            {"latitude": -19.51, "longitude": 29.81, "h": 1198.0},
            {"lat_li": "junk"},
        ]

    monkeypatch.setattr(geodetic, "_post_json", fake_post)
    points = geodetic.fetch_icesat2_points(BBOX)
    assert points == [
        {"lat": -19.5, "lon": 29.8, "h": 1200.5},
        {"lat": -19.51, "lon": 29.81, "h": 1198.0},
    ]


def test_fetch_icesat2_points_raises_unavailable_on_http_error(monkeypatch):
    def fake_post(url, payload, headers=None, timeout=45):
        raise geodetic.GeodeticUnavailable("boom")

    monkeypatch.setattr(geodetic, "_post_json", fake_post)
    with pytest.raises(geodetic.GeodeticUnavailable):
        geodetic.fetch_icesat2_points(BBOX)


def test_fetch_swot_points_requires_token(monkeypatch):
    monkeypatch.delenv("EARTHDATA_TOKEN", raising=False)
    with pytest.raises(geodetic.GeodeticUnavailable):
        geodetic.fetch_swot_points(BBOX)


def test_swot_default_concept_id_is_riversp_2_0(monkeypatch):
    # The shipped default must be the public CMR id of SWOT_L2_HR_RiverSP_2.0,
    # so a deployment needs only EARTHDATA_TOKEN, not a hand-looked-up id.
    monkeypatch.delenv("SWOT_RIVERSP_CONCEPT_ID", raising=False)
    monkeypatch.setenv("EARTHDATA_TOKEN", "test-token")
    captured = {}

    def fake_get(url, params, headers=None, timeout=45):
        captured["url"] = url
        return {"features": []}

    monkeypatch.setattr(geodetic, "_get_json", fake_get)
    assert geodetic.fetch_swot_points(BBOX) == []
    assert "C2799438299-POCLOUD" in captured["url"]


def test_fetch_cmr_granule_count(monkeypatch):
    monkeypatch.setattr(
        geodetic,
        "_get_json",
        lambda url, params, headers=None, timeout=45: {"hits": {"count": 7}},
    )
    assert geodetic.fetch_cmr_granule_count("SWOT_L2_HR_RiverSP_2.0", BBOX) == 7


# --------------------------------------------------------------------------- #
# attach() — the worker entry point
# --------------------------------------------------------------------------- #

def _cfg_bbox(monkeypatch, lat=-19.5, lon=29.85, half=0.12):
    class FakeCfg:
        TARGET_LAT = lat
        TARGET_LON = lon
        HALF_DEG = half
        STATE_DIR = __import__("pathlib").Path("/tmp/sitesurveyor-geodetic-test")

    monkeypatch.setattr(geodetic, "cfg", FakeCfg, raising=False)
    # attach() imports cfg from src inside the function; patch the src module too.
    import src.config as real_cfg

    monkeypatch.setattr(real_cfg, "TARGET_LAT", lat, raising=False)
    monkeypatch.setattr(real_cfg, "TARGET_LON", lon, raising=False)
    monkeypatch.setattr(real_cfg, "HALF_DEG", half, raising=False)


def test_attach_without_overlays_leaves_result_untouched(monkeypatch):
    _cfg_bbox(monkeypatch)
    result: dict = {"candidates": {}}
    geodetic.attach(result, {})
    geodetic.attach(result, {"geodetic": "bogus"})
    assert "geodetic" not in result


def test_attach_publishes_judged_readings(monkeypatch):
    _cfg_bbox(monkeypatch)
    monkeypatch.setattr(
        geodetic,
        "fetch_icesat2_points",
        lambda bbox, limit=200: [{"lat": -19.5, "lon": 29.85, "h": 1201.0}],
    )
    monkeypatch.setattr(geodetic, "sample_dem", lambda lat, lon: 1200.0)
    monkeypatch.setattr(geodetic, "fetch_cmr_granule_count", lambda name, bbox: 3)
    monkeypatch.delenv("EARTHDATA_TOKEN", raising=False)
    result = {"candidates": {"water": [{"latitude": -19.5, "longitude": 29.85}]}}
    geodetic.attach(result, {"geodetic": "icesat2,swot"})

    readings = result["geodetic"]
    sources = {r["source"] for r in readings}
    assert "icesat2" in sources
    ice = next(r for r in readings if r["source"] == "icesat2")
    assert ice["consistent_with_imagery"] is True  # 1.0 m delta within 5 m
    assert ice["delta_m"] == pytest.approx(1.0)
    # SWOT without a token falls back to the anonymous CMR granule count.
    swot = [r for r in readings if r["source"] == "swot"]
    assert swot and swot[0]["metric"] == "hr_riversp_granules_in_aoi"
    assert swot[0]["value"] == 3
    assert swot[0]["consistent_with_imagery"] is None


def test_attach_swot_points_judged_against_water_targets(monkeypatch):
    _cfg_bbox(monkeypatch)
    monkeypatch.setattr(
        geodetic,
        "fetch_swot_points",
        lambda bbox: [{"lat": -19.5001, "lon": 29.8501, "h": 112.4}],
    )
    result = {"candidates": {"water": [{"latitude": -19.5, "longitude": 29.85}]}}
    geodetic.attach(result, {"geodetic": "swot"})
    reading = result["geodetic"][0]
    assert reading["metric"] == "water_surface_elevation_m"
    assert reading["consistent_with_imagery"] is True  # target ~5 m away


def test_attach_survives_a_failing_overlay(monkeypatch):
    _cfg_bbox(monkeypatch)

    def boom(bbox, limit=200):
        raise geodetic.GeodeticUnavailable("network down")

    monkeypatch.setattr(geodetic, "fetch_icesat2_points", boom)
    result: dict = {"candidates": {}}
    geodetic.attach(result, {"geodetic": "icesat2"})
    assert result["geodetic"][0]["metric"] == "fetch_status"
    assert result["geodetic"][0]["consistent_with_imagery"] is None
    assert "network down" in result["geodetic"][0]["note"]


def test_attach_survives_unexpected_errors(monkeypatch):
    _cfg_bbox(monkeypatch)

    def boom(bbox):
        raise RuntimeError("unexpected")

    monkeypatch.setattr(geodetic, "_grace_reading", boom)
    result: dict = {"candidates": {}}
    geodetic.attach(result, {"geodetic": "grace-fo"})
    assert result["geodetic"][0]["metric"] == "fetch_status"
    assert "unexpected" in result["geodetic"][0]["note"]


def test_attach_copdem_crosscheck(monkeypatch, tmp_path):
    _cfg_bbox(monkeypatch)
    import src.config as real_cfg

    monkeypatch.setattr(real_cfg, "STATE_DIR", tmp_path, raising=False)
    monkeypatch.setattr(geodetic, "cog_tiles_for_bbox", lambda bbox: ["Copernicus_DSM_COG_10_S20_00_E029_00_DEM.tif"])
    monkeypatch.setattr(geodetic, "fetch_cog_tile", lambda name, cache: tmp_path / name)
    monkeypatch.setattr(geodetic, "_sample_raster", lambda path, lat, lon: 1202.0)
    monkeypatch.setattr(geodetic, "sample_dem", lambda lat, lon: 1200.0)

    result: dict = {"candidates": {}}
    geodetic.attach(result, {"geodetic": "cop-dem-12"})
    reading = result["geodetic"][0]
    assert reading["source"] == "cop-dem-12"
    assert reading["value"] == pytest.approx(2.0)  # 25 sample points, all +2 m
    assert reading["consistent_with_imagery"] is True
