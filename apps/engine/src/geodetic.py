"""Geodetic overlay fetch and cross-check for survey runs.

Geodetic satellites do not take pictures: they measure shape, gravity and water
height. The web form attaches them to a run as a comma-separated id list in
``data_sources.geodetic`` (the satellite-survey edge function validates the ids).
This module turns that request into ``result.geodetic`` — a list of readings the
web survey report prints, each carrying ``consistent_with_imagery`` so the report
can show a cross-check agreement percentage against the imagery-derived detections.

Every fetch is soft-fail by design: a geodetic overlay is a cross-check, never a
reason a paid survey fails. A source that cannot be fetched (no credentials,
network down, API changed shape) is logged and recorded as an unjudged reading,
and the run publishes anyway.

Live without credentials:
  * ``icesat2``    — NASA SlideRule (public, anonymous): ICESat-2 ATL06 land-surface
                     elevation points inside the AOI, compared against the run's DEM.
  * ``cop-dem-12`` — Copernicus DEM COG tiles from the public AWS open-data mirror,
                     compared against the run's DEM as an independent elevation check.

Credential-gated (soft-skip without ``EARTHDATA_TOKEN``):
  * ``swot``       — NASA SWOT HR river single-pass (PO.DAAC/Harmony); with no token
                     the AOI's SWOT granule coverage from CMR is still recorded.
  * ``grace-fo``   — GRACE-FO terrestrial water storage; regional context only, so
                     its reading is never judged against site detections.
"""

from __future__ import annotations

import logging
import math
import os
from pathlib import Path
from typing import Any

import requests

logger = logging.getLogger("sitesurveyor.geodetic")


class GeodeticUnavailable(RuntimeError):
    """A source cannot be fetched right now; the run must still publish."""


GEODETIC_OVERLAYS: dict[str, dict[str, str]] = {
    "swot": {
        "label": "SWOT surface water height & extent",
        "provider": "NASA · CNES · UKSA · CSA",
        "resolution": "~50 m at nadir, rivers >= 100 m wide",
        "revisit": "21 days",
        "cross_checks": "water",
    },
    "grace-fo": {
        "label": "GRACE-FO groundwater storage anomaly",
        "provider": "NASA · GFZ",
        "resolution": "~300 km (regional context only)",
        "revisit": "monthly",
        "cross_checks": "water",
    },
    "icesat2": {
        "label": "ICESat-2 laser altimetry",
        "provider": "NASA",
        "resolution": "~3 m along track, photon cloud",
        "revisit": "91 days",
        "cross_checks": "terrain & canopy",
    },
    "cop-dem-12": {
        "label": "Copernicus DEM (COG mirror cross-check)",
        "provider": "ESA · Airbus",
        "resolution": "30 m COG on the public AWS open-data mirror",
        "revisit": "static",
        "cross_checks": "all categories",
    },
}

#: How far a geodetic water point may sit from a detected water target and still
#: count as agreement — the same radius the ground-truth confusion matrix uses.
WATER_MATCH_RADIUS_KM = 0.25

_SLIDERULE_URL = os.getenv(
    "SITESURVEYOR_SLIDERULE_URL", "https://sliderule.earthdatacloud.nasa.gov"
)
_CMR_URL = "https://cmr.earthdata.nasa.gov/search/granules.json"
_HARMONY_URL = os.getenv("SITESURVEYOR_HARMONY_URL", "https://harmony.earthdata.nasa.gov")
_COG_MIRROR = os.getenv(
    "SITESURVEYOR_COG_MIRROR", "https://copernicus-dem-30m.s3.amazonaws.com"
)
_ELEV_TOLERANCE_M = float(os.getenv("GEODETIC_ELEV_TOLERANCE_M", "5"))
_MAX_COG_TILES = 16


def parse_overlays(data_sources: object) -> list[str]:
    """The requested overlay ids, in request order, known ids only."""
    if not isinstance(data_sources, dict):
        return []
    raw = data_sources.get("geodetic")
    if not isinstance(raw, str):
        return []
    seen: list[str] = []
    for part in raw.split(","):
        overlay = part.strip()
        if overlay in GEODETIC_OVERLAYS and overlay not in seen:
            seen.append(overlay)
    return seen


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in km between two WGS84 points."""
    to_rad = math.radians
    dlat = to_rad(lat2 - lat1)
    dlon = to_rad(lon2 - lon1)
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(to_rad(lat1)) * math.cos(to_rad(lat2)) * math.sin(dlon / 2) ** 2
    )
    return 2 * 6371.0 * math.asin(math.sqrt(a))


# --------------------------------------------------------------------------- #
# Pure reading builders — unit-tested without any network or raster IO.
# --------------------------------------------------------------------------- #

def elevation_reading(
    lat: float, lon: float, value_m: float, dem_m: float, tolerance_m: float
) -> dict[str, Any]:
    """One ICESat-2 ATL06 point against the run's DEM at the same spot.

    ``consistent_with_imagery`` is the cross-check verdict: the laser-measured
    surface agrees with the elevation the imagery pipeline used when the two are
    within the tolerance.
    """
    delta = value_m - dem_m
    return {
        "source": "icesat2",
        "metric": "land_surface_elevation_m",
        "lat": round(lat, 6),
        "lon": round(lon, 6),
        "value": round(value_m, 2),
        "unit": "m",
        "delta_m": round(delta, 2),
        "consistent_with_imagery": abs(delta) <= tolerance_m,
        "note": f"ICESat-2 ATL06 vs run DEM ({dem_m:.1f} m); tolerance ±{tolerance_m:g} m",
    }


def water_reading(
    lat: float,
    lon: float,
    value_m: float,
    candidates: list[dict[str, Any]],
    radius_km: float = WATER_MATCH_RADIUS_KM,
    judged: bool = True,
) -> dict[str, Any]:
    """One SWOT water-surface point against the run's detected water targets.

    Agreement means the imagery-derived water detection sits within
    ``radius_km`` of the geodetically measured water surface. ``judged=False``
    (the run did not include the water category) leaves the verdict null — an
    unjudged reading is not a disagreement.
    """
    best_km: float | None = None
    for candidate in candidates:
        try:
            clat = float(candidate["latitude"])
            clon = float(candidate["longitude"])
        except (KeyError, TypeError, ValueError):
            continue
        dist = haversine_km(lat, lon, clat, clon)
        if best_km is None or dist < best_km:
            best_km = dist
    if not judged:
        consistent = None
    else:
        consistent = best_km is not None and best_km <= radius_km
    return {
        "source": "swot",
        "metric": "water_surface_elevation_m",
        "lat": round(lat, 6),
        "lon": round(lon, 6),
        "value": round(value_m, 2),
        "unit": "m",
        "nearest_water_target_km": round(best_km, 3) if best_km is not None else None,
        "consistent_with_imagery": consistent,
        "note": (
            "SWOT river reach vs nearest imagery water target"
            + (f" ({best_km:.3f} km away)" if best_km is not None else " (no water targets in run)")
        ),
    }


def dem_crosscheck_reading(
    deltas_m: list[float], tolerance_m: float
) -> dict[str, Any] | None:
    """Aggregate a second DEM against the run's DEM: mean absolute delta."""
    if not deltas_m:
        return None
    mean_abs = sum(abs(delta) for delta in deltas_m) / len(deltas_m)
    return {
        "source": "cop-dem-12",
        "metric": "dem_crosscheck_mean_abs_delta_m",
        "value": round(mean_abs, 2),
        "unit": "m",
        "consistent_with_imagery": mean_abs <= tolerance_m,
        "note": (
            f"Copernicus DEM COG mirror vs run DEM over {len(deltas_m)} sample points; "
            f"tolerance ±{tolerance_m:g} m"
        ),
    }


def granule_count_reading(source: str, metric: str, count: int, note: str) -> dict[str, Any]:
    """A coverage fact (how many granules of a source cover the AOI), never judged."""
    return {
        "source": source,
        "metric": metric,
        "value": count,
        "unit": "granules",
        "consistent_with_imagery": None,
        "note": note,
    }


# --------------------------------------------------------------------------- #
# HTTP + raster IO — every entry point raises GeodeticUnavailable, never fatal.
# --------------------------------------------------------------------------- #

def _post_json(url: str, payload: dict, headers: dict | None = None, timeout: int = 45) -> Any:
    try:
        response = requests.post(url, json=payload, headers=headers or {}, timeout=timeout)
    except requests.RequestException as exc:
        raise GeodeticUnavailable(f"POST {url}: {type(exc).__name__}: {exc}") from exc
    if not response.ok:
        raise GeodeticUnavailable(f"POST {url}: HTTP {response.status_code}")
    try:
        return response.json()
    except ValueError as exc:
        raise GeodeticUnavailable(f"POST {url}: response was not JSON") from exc


def _get_json(url: str, params: dict, headers: dict | None = None, timeout: int = 45) -> Any:
    try:
        response = requests.get(url, params=params, headers=headers or {}, timeout=timeout)
    except requests.RequestException as exc:
        raise GeodeticUnavailable(f"GET {url}: {type(exc).__name__}: {exc}") from exc
    if not response.ok:
        raise GeodeticUnavailable(f"GET {url}: HTTP {response.status_code}")
    try:
        return response.json()
    except ValueError as exc:
        raise GeodeticUnavailable(f"GET {url}: response was not JSON") from exc


def _earthdata_token() -> str:
    token = os.getenv("EARTHDATA_TOKEN", "").strip()
    if not token:
        raise GeodeticUnavailable(
            "EARTHDATA_TOKEN not set — PO.DAAC/Harmony subsetting needs a NASA "
            "Earthdata token (https://urs.earthdata.nasa.gov)"
        )
    return token


def fetch_icesat2_points(bbox: tuple[float, float, float, float], limit: int = 200) -> list[dict[str, float]]:
    """ICESat-2 ATL06 land-surface elevation points inside the AOI, via SlideRule.

    SlideRule processes ATL06 on demand and is public — no credentials. The request
    follows the atl06p recipe; if NASA changes the recipe the fetch raises
    GeodeticUnavailable and the run still publishes without these readings.
    """
    west, south, east, north = bbox
    poly = [
        {"lat": south, "lon": west},
        {"lat": south, "lon": east},
        {"lat": north, "lon": east},
        {"lat": north, "lon": west},
    ]
    payload = {
        "asset": "icesat2",
        "parms": {"poly": poly, "max": int(limit)},
    }
    raw = _post_json(f"{_SLIDERULE_URL.rstrip('/')}/atl06p", payload)
    records = raw if isinstance(raw, list) else (raw or {}).get("data", [])
    points: list[dict[str, float]] = []
    for record in records:
        if not isinstance(record, dict):
            continue
        lat = record.get("lat_li", record.get("latitude"))
        lon = record.get("lon_li", record.get("longitude"))
        height = record.get("h_li", record.get("h"))
        try:
            points.append({"lat": float(lat), "lon": float(lon), "h": float(height)})
        except (TypeError, ValueError):
            continue
    return points


def fetch_cmr_granule_count(short_name: str, bbox: tuple[float, float, float, float]) -> int:
    """How many granules of a NASA collection intersect the AOI (CMR search is anonymous)."""
    west, south, east, north = bbox
    raw = _get_json(
        _CMR_URL,
        {
            "short_name": short_name,
            "bounding_box": f"{west},{south},{east},{north}",
            "page_size": 1,
        },
    )
    try:
        return int(raw["feed"]["entry"] and raw["hits"]["count"] or raw["hits"]["count"])
    except (KeyError, TypeError, ValueError):
        try:
            return int(raw["hits"]["count"])
        except (KeyError, TypeError, ValueError) as exc:
            raise GeodeticUnavailable(f"CMR response for {short_name} had no hit count") from exc


def fetch_swot_points(bbox: tuple[float, float, float, float]) -> list[dict[str, float]]:
    """SWOT HR river-reach water-surface elevation points inside the AOI.

    The deep path subsets SWOT L2 HR RiverSP through PO.DAAC Harmony, which needs
    an Earthdata token; the collection concept id is configurable because PO.DAAC
    re-issues them. Without a token this raises GeodeticUnavailable and the caller
    falls back to the anonymous CMR granule count.
    """
    token = _earthdata_token()
    # Default: SWOT_L2_HR_RiverSP_2.0 (NASA/JPL/PODAAC), CMR concept id C2799438299-POCLOUD.
    collection = os.getenv("SWOT_RIVERSP_CONCEPT_ID", "C2799438299-POCLOUD").strip()
    west, south, east, north = bbox
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/geo+json"}
    url = (
        f"{_HARMONY_URL.rstrip('/')}/{collection}/ogc-api-coverages/1.0.0/"
        f"collections/all/coverage/ranges"
    )
    raw = _get_json(
        url,
        {
            "subset": [
                f"lat({south}:{north})",
                f"lon({west}:{east})",
            ]
        },
        headers=headers,
    )
    features = (raw or {}).get("features", [])
    points: list[dict[str, float]] = []
    for feature in features:
        geometry = (feature or {}).get("geometry") or {}
        coords = geometry.get("coordinates")
        properties = feature.get("properties") or {}
        if not coords:
            continue
        # River SP reaches are line strings; take the first vertex as the sample point.
        vertex = coords[0] if geometry.get("type") == "LineString" else coords
        try:
            lon, lat = float(vertex[0]), float(vertex[1])
            wse = float(properties.get("wse", properties.get("water_surface_elev_m", float("nan"))))
        except (TypeError, ValueError, IndexError):
            continue
        if math.isfinite(wse):
            points.append({"lat": lat, "lon": lon, "h": wse})
    return points


def cog_tile_name(lat: float, lon: float) -> str:
    """The Copernicus DEM COG 1-degree tile name covering a point (AWS open-data mirror)."""
    tile_lat = math.floor(lat)
    tile_lon = math.floor(lon)
    ns = "N" if tile_lat >= 0 else "S"
    ew = "E" if tile_lon >= 0 else "W"
    return (
        f"Copernicus_DSM_COG_10_{ns}{abs(tile_lat):02d}_00_"
        f"{ew}{abs(tile_lon):03d}_00_DEM.tif"
    )


def cog_tiles_for_bbox(bbox: tuple[float, float, float, float]) -> list[str]:
    """The COG tile names intersecting the AOI, capped so a huge AOI cannot sprawl."""
    west, south, east, north = bbox
    names: list[str] = []
    lat = math.floor(south)
    while lat <= math.floor(north) and len(names) < _MAX_COG_TILES:
        lon = math.floor(west)
        while lon <= math.floor(east) and len(names) < _MAX_COG_TILES:
            names.append(cog_tile_name(lat, lon))
            lon += 1
        lat += 1
    return names


def fetch_cog_tile(name: str, cache_dir: Path) -> Path:
    """Download one COG tile from the public mirror into the state cache."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    target = cache_dir / name
    if target.exists():
        return target
    url = f"{_COG_MIRROR.rstrip('/')}/{name}"
    try:
        response = requests.get(url, timeout=60)
    except requests.RequestException as exc:
        raise GeodeticUnavailable(f"GET {url}: {type(exc).__name__}: {exc}") from exc
    if not response.ok:
        raise GeodeticUnavailable(f"GET {url}: HTTP {response.status_code}")
    tmp = target.with_suffix(".part")
    tmp.write_bytes(response.content)
    os.replace(tmp, target)
    return target


def sample_dem(lat: float, lon: float) -> float | None:
    """The run's DEM elevation at a WGS84 point, or None when it cannot be read.

    rasterio/pyproj are imported lazily so this module (and its tests) load without
    the raster stack installed.
    """
    from src import config as cfg

    path = cfg.RAW / "dem.tif"
    if not path.is_file():
        return None
    import rasterio
    from pyproj import Transformer

    with rasterio.open(path) as ds:
        if ds.crs is None:
            return None
        to_ds = Transformer.from_crs("EPSG:4326", ds.crs, always_xy=True)
        x, y = to_ds.transform(lon, lat)
        for value in ds.sample([(x, y)]):
            v = float(value[0])
            if ds.nodata is not None and v == ds.nodata:
                return None
            return v
    return None


def _sample_raster(path: Path, lat: float, lon: float) -> float | None:
    import rasterio
    from pyproj import Transformer

    with rasterio.open(path) as ds:
        if ds.crs is None:
            return None
        to_ds = Transformer.from_crs("EPSG:4326", ds.crs, always_xy=True)
        x, y = to_ds.transform(lon, lat)
        for value in ds.sample([(x, y)]):
            v = float(value[0])
            if ds.nodata is not None and v == ds.nodata:
                return None
            return v
    return None


# --------------------------------------------------------------------------- #
# Orchestration — attach() is the single entry point the worker calls.
# --------------------------------------------------------------------------- #

def _icesat2_readings(bbox: tuple[float, float, float, float]) -> list[dict[str, Any]]:
    points = fetch_icesat2_points(bbox)
    readings: list[dict[str, Any]] = []
    for point in points:
        dem_m = sample_dem(point["lat"], point["lon"])
        if dem_m is None:
            continue
        readings.append(
            elevation_reading(point["lat"], point["lon"], point["h"], dem_m, _ELEV_TOLERANCE_M)
        )
    return readings


def _swot_readings(
    bbox: tuple[float, float, float, float], water_candidates: list[dict[str, Any]], judged: bool
) -> list[dict[str, Any]]:
    try:
        points = fetch_swot_points(bbox)
    except GeodeticUnavailable as exc:
        logger.info("SWOT points unavailable (%s); recording CMR coverage instead", exc)
        count = fetch_cmr_granule_count("SWOT_L2_HR_RiverSP_2.0", bbox)
        return [
            granule_count_reading(
                "swot",
                "hr_riversp_granules_in_aoi",
                count,
                "SWOT HR RiverSP granules intersecting the AOI (CMR, anonymous); "
                "water-surface points need EARTHDATA_TOKEN + SWOT_RIVERSP_CONCEPT_ID",
            )
        ]
    return [
        water_reading(point["lat"], point["lon"], point["h"], water_candidates, judged=judged)
        for point in points
    ]


def _copdem_reading(bbox: tuple[float, float, float, float]) -> dict[str, Any] | None:
    from src import config as cfg

    tiles = cog_tiles_for_bbox(bbox)
    cache = cfg.STATE_DIR / "geodetic" / "cog"
    deltas: list[float] = []
    west, south, east, north = bbox
    # A coarse 5x5 sample grid over the AOI keeps the cross-check cheap.
    for i in range(5):
        for j in range(5):
            lat = south + (north - south) * (i + 0.5) / 5
            lon = west + (east - west) * (j + 0.5) / 5
            tile = fetch_cog_tile(cog_tile_name(lat, lon), cache)
            cog_m = _sample_raster(tile, lat, lon)
            run_m = sample_dem(lat, lon)
            if cog_m is not None and run_m is not None:
                deltas.append(cog_m - run_m)
    return dem_crosscheck_reading(deltas, _ELEV_TOLERANCE_M)


def _grace_reading(bbox: tuple[float, float, float, float]) -> dict[str, Any]:
    count = fetch_cmr_granule_count("GRACE-FO_MASCON_CRI_GRID_RL06_V3", bbox)
    return granule_count_reading(
        "grace-fo",
        "mascon_granules_available",
        count,
        "GRACE-FO mascon coverage is basin-scale (~300 km) — regional groundwater "
        "context for the water category, never a site measurement; not judged",
    )


def attach(result: dict, data_sources: object) -> None:
    """Fetch the requested overlays and write ``result["geodetic"]``.

    Never raises: the overlay is a cross-check on a survey the workspace already
    paid for, so any failure here is logged and recorded, not propagated.
    """
    overlays = parse_overlays(data_sources)
    if not overlays:
        return
    from src import config as cfg

    try:
        bbox = (
            cfg.TARGET_LON - cfg.HALF_DEG,
            cfg.TARGET_LAT - cfg.HALF_DEG,
            cfg.TARGET_LON + cfg.HALF_DEG,
            cfg.TARGET_LAT + cfg.HALF_DEG,
        )
        candidates = (result.get("candidates") or {})
        water_candidates = candidates.get("water") or []
        water_ran = "water" in candidates and candidates["water"] is not None or bool(water_candidates)
        readings: list[dict[str, Any]] = []
        for overlay in overlays:
            try:
                if overlay == "icesat2":
                    readings.extend(_icesat2_readings(bbox))
                elif overlay == "swot":
                    readings.extend(_swot_readings(bbox, water_candidates, judged=water_ran))
                elif overlay == "grace-fo":
                    readings.append(_grace_reading(bbox))
                elif overlay == "cop-dem-12":
                    reading = _copdem_reading(bbox)
                    if reading:
                        readings.append(reading)
            except GeodeticUnavailable as exc:
                logger.info("geodetic overlay %s unavailable: %s", overlay, exc)
                readings.append(
                    {
                        "source": overlay,
                        "metric": "fetch_status",
                        "value": None,
                        "unit": None,
                        "consistent_with_imagery": None,
                        "note": f"unavailable: {exc}",
                    }
                )
            except Exception as exc:  # noqa: BLE001 - never fail the survey over an overlay
                logger.warning("geodetic overlay %s failed: %s", overlay, exc)
                readings.append(
                    {
                        "source": overlay,
                        "metric": "fetch_status",
                        "value": None,
                        "unit": None,
                        "consistent_with_imagery": None,
                        "note": f"unavailable: {type(exc).__name__}: {exc}",
                    }
                )
        result["geodetic"] = readings
        logger.info(
            "geodetic overlays %s produced %d reading(s)", ",".join(overlays), len(readings)
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("geodetic overlays skipped entirely: %s", exc)
        result.setdefault("geodetic", [])
