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
    reading = geodetic.elevation_reading(
        -19.5, 29.8, 1201.0, 1199.5, tolerance_m=5.0, geoid_m=25.0, geoid_source="geoid-grid"
    )
    assert reading["source"] == "icesat2"
    assert reading["metric"] == "land_surface_elevation_m"
    assert reading["kind"] == "geodetic"
    assert reading["datum"] == "EGM2008 orthometric"
    assert reading["geoid_m"] == pytest.approx(25.0)
    assert reading["geoid_source"] == "geoid-grid"
    assert reading["delta_m"] == pytest.approx(1.5)
    assert reading["consistent_with_imagery"] is True

    far = geodetic.elevation_reading(
        -19.5, 29.8, 1220.0, 1199.5, tolerance_m=5.0, geoid_m=25.0, geoid_source="geoid-grid"
    )
    assert far["delta_m"] == pytest.approx(20.5)
    assert far["consistent_with_imagery"] is False


def test_elevation_reading_without_a_geoid_is_not_judged():
    """Ellipsoidal against orthometric is a datum question, not an elevation verdict."""
    reading = geodetic.elevation_reading(-19.5, 29.8, 1225.0, 1199.5, tolerance_m=5.0)
    assert reading["consistent_with_imagery"] is None
    assert reading["geoid_m"] is None
    assert reading["datum"].startswith("ellipsoidal")
    assert "not judged" in reading["note"]


def test_elevation_reading_refuses_an_undulation_outside_the_geoid_range():
    reading = geodetic.elevation_reading(
        -19.5, 29.8, 1500.0, 1199.5, tolerance_m=5.0, geoid_m=300.5, geoid_source="aoi-median"
    )
    assert reading["consistent_with_imagery"] is None
    assert reading["datum"] == "datum mismatch"
    assert "outside the geoid" in reading["note"]


def test_resolve_undulation_prefers_a_grid_and_falls_back_to_the_median():
    from src.utils.geoid import resolve_undulation

    samples = [
        (-19.50, 29.80, 1225.0, 1200.0),
        (-19.55, 29.85, 1225.2, 1199.9),
    ]
    # A grid answers for every point: the mean of what it returned.
    value, source = resolve_undulation(samples, lookup=lambda lat, lon: 25.4)
    assert (source, round(value, 2)) == ("geoid-grid", 25.4)

    # No grid: the median of ellipsoidal - orthometric, which is the geoid here.
    value, source = resolve_undulation(samples, lookup=lambda lat, lon: None)
    assert source == "aoi-median"
    assert value == pytest.approx(25.15, abs=0.05)

    assert resolve_undulation([]) == (None, "none")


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


def test_cog_mirror_url_nests_the_tile_in_its_own_folder():
    """The public bucket is <tile>/<tile>.tif; the flat key answers 404."""
    tile = "Copernicus_DSM_COG_10_S20_00_E029_00_DEM.tif"
    url = geodetic.cog_mirror_url(tile)
    stem = tile.removesuffix(".tif")
    assert url.endswith(f"/{stem}/{tile}")
    assert "copernicus-dem-30m" in url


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
        assert url == "https://slideruleearth.io/source/atl06p"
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
    assert ice["consistent_with_imagery"] is True
    # The point sits 1 m above the DEM in the ellipsoidal datum, so the AOI median
    # (1 m) is removed and the residual is zero: agreement, not a 1 m disagreement.
    assert ice["geoid_source"] == "aoi-median"
    assert ice["geoid_m"] == pytest.approx(1.0)
    assert ice["delta_m"] == pytest.approx(0.0)
    assert ice["kind"] == "geodetic"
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


# --------------------------------------------------------------------------- #
# The geoid: a datum bias is not a disagreement
# --------------------------------------------------------------------------- #

def test_attach_does_not_read_a_datum_bias_as_a_disagreement(monkeypatch):
    """ICESat-2 heights sit ~25 m above the DEM because of the geoid, nothing else."""
    import src.utils.geoid as geoid_utils

    _cfg_bbox(monkeypatch)
    monkeypatch.setattr(geoid_utils, "undulation_at", lambda lat, lon, path=None: None)
    heights = [1200.0 + 25.0 + offset for offset in (0.4, -0.3, 0.1, -0.2, 0.0)]
    monkeypatch.setattr(
        geodetic,
        "fetch_icesat2_points",
        lambda bbox, limit=200: [
            {"lat": -19.5 + index * 0.01, "lon": 29.85, "h": height}
            for index, height in enumerate(heights)
        ],
    )
    monkeypatch.setattr(geodetic, "sample_dem", lambda lat, lon: 1200.0)

    result: dict = {"candidates": {}}
    geodetic.attach(result, {"geodetic": "icesat2"})

    readings = result["geodetic"]
    assert len(readings) == len(heights)
    assert all(reading["consistent_with_imagery"] is True for reading in readings)
    assert all(reading["geoid_source"] == "aoi-median" for reading in readings)
    assert all(abs(reading["delta_m"]) <= 0.5 for reading in readings)
    assert round(readings[0]["geoid_m"], 1) == 25.0


# --------------------------------------------------------------------------- #
# Satellite gravity: a level and a tilt, never a survey
# --------------------------------------------------------------------------- #

def test_free_air_trend_fits_a_plane():
    # 0.1 deg ~ 11 km: +0.5 mGal east over 11.1 km, -1.0 mGal north over 11.1 km.
    samples = [(0.0, 0.0, 10.0), (0.0, 0.1, 10.5), (0.1, 0.0, 9.0), (0.1, 0.1, 9.5)]
    trend = geodetic.free_air_trend(samples)
    assert trend is not None
    assert trend["mean_mgal"] == pytest.approx(9.75)
    assert trend["gradient_mgal_per_km"] == pytest.approx(0.101, abs=0.002)
    # Increasing east and south: south-east, i.e. between 90 and 180 degrees.
    assert 120 < trend["gradient_azimuth_deg"] < 180
    assert geodetic.free_air_trend(samples[:2]) is None


def test_copdem_without_a_local_dem_says_so_instead_of_disappearing(monkeypatch):
    _cfg_bbox(monkeypatch)
    monkeypatch.setattr(geodetic, "cog_tiles_for_bbox", lambda bbox: ["tile.tif"])
    monkeypatch.setattr(geodetic, "fetch_cog_tile", lambda name, cache: __import__("pathlib").Path("/dev/null"))
    monkeypatch.setattr(geodetic, "_sample_raster", lambda path, lat, lon: 1200.0)
    monkeypatch.setattr(geodetic, "sample_dem", lambda lat, lon: None)

    result: dict = {"candidates": {}}
    geodetic.attach(result, {"geodetic": "cop-dem-12"})
    reading = result["geodetic"][0]
    assert reading["metric"] == "fetch_status"
    assert "fetch its layers first" in reading["note"]


def test_goco06s_reading_is_geodetic_and_never_judged(monkeypatch, tmp_path):
    from pathlib import Path

    _cfg_bbox(monkeypatch)
    grid = tmp_path / "freeair.tif"
    grid.write_bytes(b"tif")
    monkeypatch.setattr(geodetic, "gravity_model_path", lambda: grid)
    monkeypatch.setattr(
        geodetic,
        "free_air_samples",
        lambda path, bbox, n=5: [(0.0, 0.0, 10.0), (0.0, 0.1, 10.5), (0.1, 0.0, 9.0)],
    )
    monkeypatch.setattr(
        geodetic, "publish_gravity_layer", lambda source: Path("external") / geodetic.GOCO06S_LAYER
    )

    result: dict = {"candidates": {}}
    geodetic.attach(result, {"geodetic": "goco06s"})

    reading = result["geodetic"][0]
    assert reading["kind"] == "geodetic"
    assert reading["source"] == "goco06s"
    assert reading["metric"] == "free_air_anomaly_mgal"
    assert reading["unit"] == "mGal"
    assert reading["consistent_with_imagery"] is None
    assert reading["layer"] == geodetic.GOCO06S_LAYER
    assert "satellite" in reading["datum"].lower()
    assert reading["gradient_mgal_per_km"] > 0


def test_goco06s_without_a_model_says_what_to_do(monkeypatch):
    _cfg_bbox(monkeypatch)
    monkeypatch.setattr(geodetic, "gravity_model_path", lambda: None)

    result: dict = {"candidates": {}}
    geodetic.attach(result, {"geodetic": "goco06s"})

    reading = result["geodetic"][0]
    assert reading["metric"] == "fetch_status"
    assert reading["kind"] == "geodetic"
    assert geodetic.GRAVITY_MODEL_ENV in reading["note"]
    assert geodetic.GOCO06S_LAYER in reading["note"]


def test_publish_gravity_layer_is_found_and_labelled_geodetic(monkeypatch, tmp_path):
    """The whole point: gravity.py picks the satellite model up and calls it geodetic."""
    import numpy as np
    import rasterio
    from rasterio.transform import from_origin

    import src.config as real_cfg
    from src.utils import gravity

    external = tmp_path / "external"
    external.mkdir()
    monkeypatch.setattr(real_cfg, "EXTERNAL", external, raising=False)
    monkeypatch.setattr(real_cfg, "RAW", tmp_path / "raw", raising=False)
    monkeypatch.setattr(real_cfg, "ROOT", tmp_path, raising=False)

    source = tmp_path / "freeair.tif"
    with rasterio.open(
        source,
        "w",
        driver="GTiff",
        width=8,
        height=8,
        count=1,
        dtype="float32",
        crs="EPSG:4326",
        transform=from_origin(29.0, -19.0, 0.05, 0.05),
    ) as dataset:
        dataset.write(np.linspace(-40, 20, 64, dtype="float32").reshape(8, 8), 1)

    published = geodetic.publish_gravity_layer(source)
    assert published.name == geodetic.GOCO06S_LAYER
    assert (external / geodetic.GOCO06S_LAYER).is_file()

    found = gravity.find_gravity_raster()
    assert found is not None and found.name == geodetic.GOCO06S_LAYER
    kind, citation = gravity.read_source_tags(found)
    assert kind == gravity.KIND_MODELLED
    assert "GOCO06s" in citation
    assert gravity.read_source_origin(found) == gravity.SOURCE_GEODETIC

    label = gravity.source_label(
        {
            "active": True,
            "source_file": found.name,
            "source_kind": kind,
            "source_citation": citation,
            "source_origin": gravity.SOURCE_GEODETIC,
            "scoreable": False,
        }
    )
    assert "geodetic satellite model" in label
    assert "excluded from scoring" in label


def test_a_real_bouguer_grid_still_wins_the_lookup(monkeypatch, tmp_path):
    import src.config as real_cfg
    from src.utils import gravity

    external = tmp_path / "external"
    external.mkdir()
    monkeypatch.setattr(real_cfg, "EXTERNAL", external, raising=False)
    monkeypatch.setattr(real_cfg, "RAW", tmp_path / "raw", raising=False)
    monkeypatch.setattr(real_cfg, "ROOT", tmp_path, raising=False)
    (external / geodetic.GOCO06S_LAYER).write_bytes(b"model")
    (external / "bouguer_gravity.tif").write_bytes(b"survey")

    found = gravity.find_gravity_raster()
    assert found is not None and found.name == "bouguer_gravity.tif"


# --------------------------------------------------------------------------- #
# The services themselves: a dead host, an auth wall, and tiles that do not exist
# --------------------------------------------------------------------------- #

def test_sliderule_points_at_a_host_that_exists():
    """sliderule.earthdatacloud.nasa.gov was retired; the default must resolve."""
    assert geodetic._SLIDERULE_URL == "https://slideruleearth.io"
    assert geodetic._SLIDERULE_PATH == "/source/atl06p"


def test_sliderule_uses_the_api_key_when_one_is_configured(monkeypatch):
    seen = {}

    def fake_post(url, payload, headers=None, timeout=45):
        seen.update(headers or {})
        return []

    monkeypatch.setattr(geodetic, "_post_json", fake_post)
    monkeypatch.setenv("SITESURVEYOR_SLIDERULE_API_KEY", "abc123")
    geodetic.fetch_icesat2_points(BBOX)
    assert seen.get("Authorization") == "Bearer abc123"


def test_sliderule_403_says_it_needs_an_api_key(monkeypatch):
    def fake_post(url, payload, headers=None, timeout=45):
        raise geodetic.GeodeticUnavailable(f"POST {url}: HTTP 403")

    monkeypatch.setattr(geodetic, "_post_json", fake_post)
    with pytest.raises(geodetic.GeodeticUnavailable) as caught:
        geodetic.fetch_icesat2_points(BBOX)
    assert "SITESURVEYOR_SLIDERULE_API_KEY" in str(caught.value)


def test_sliderule_dns_failure_says_unreachable(monkeypatch):
    def fake_post(url, payload, headers=None, timeout=45):
        raise geodetic.GeodeticUnavailable(
            "POST https://x/atl06p: ConnectionError: ... NameResolutionError ..."
        )

    monkeypatch.setattr(geodetic, "_post_json", fake_post)
    with pytest.raises(geodetic.GeodeticUnavailable) as caught:
        geodetic.fetch_icesat2_points(BBOX)
    assert "unreachable" in str(caught.value)
    assert "SITESURVEYOR_SLIDERULE_URL" in str(caught.value)


def test_a_missing_cog_tile_reads_as_land_only_coverage(monkeypatch, tmp_path):
    class Missing:
        status_code = 404
        ok = False
        content = b""

    monkeypatch.setattr(geodetic.requests, "get", lambda url, timeout=60: Missing())
    with pytest.raises(geodetic.GeodeticUnavailable) as caught:
        geodetic.fetch_cog_tile("Copernicus_DSM_COG_10_S01_00_W001_00_DEM.tif", tmp_path)
    assert "land-only" in str(caught.value)
