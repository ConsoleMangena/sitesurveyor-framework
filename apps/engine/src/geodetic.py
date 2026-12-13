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
  * ``icesat2``    — NASA SlideRule: ICESat-2 ATL06 land-surface elevation points inside
                     the AOI, compared against the run's DEM. Since SlideRule v5 the
                     public service wants a free API key (Settings → Secrets, or
                     ``SITESURVEYOR_SLIDERULE_API_KEY``);
                     without one the reading says so instead of failing the run.
  * ``cop-dem-12`` — Copernicus DEM COG tiles from the public AWS open-data mirror,
                     compared against the run's DEM as an independent elevation check.

Credential-gated (soft-skip without ``EARTHDATA_TOKEN``):
  * ``swot``       — NASA SWOT HR river single-pass (PO.DAAC/Harmony); with no token
                     the AOI's SWOT granule coverage from CMR is still recorded.
  * ``grace-fo``   — GRACE-FO terrestrial water storage; regional context only, so
                     its reading is never judged against site detections.
  * ``goco06s``    — satellite free-air gravity from a GOCO06s-class model grid
                     (``GEODETIC_GRAVITY_GRID``, or a provisioned
                     ``data/external/geodetic_goco06s_freeair.tif``); a regional
                     trend the minerals engine may use, never a survey.

Every reading declares itself geodetic: ``kind``, and for elevations ``datum``, the
``geoid_m`` that was removed and where that value came from. ICESat-2 measures height
above the WGS84 ellipsoid while every orthometric product — Copernicus DEM included —
measures height above the EGM2008 geoid. Over Zimbabwe that difference is of order
+25 m, five times the cross-check tolerance, so it is removed before anything is
compared; otherwise the verdict describes the datum, not the elevation.
"""

from __future__ import annotations

import logging
import math
import os
from pathlib import Path
from typing import Any

import requests

from src.utils.geoid import resolve_undulation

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
    "goco06s": {
        "label": "GOCO06s satellite free-air gravity (regional trend)",
        "provider": "ESA · GFZ · TU Graz",
        "resolution": "~60 km half-wavelength — regional trend only",
        "revisit": "static (multi-year mean field)",
        "cross_checks": "minerals",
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

#: SlideRule moved: ``sliderule.earthdatacloud.nasa.gov`` no longer resolves (NXDOMAIN).
#: The public deployment serves the source API at /source/<service> on slideruleearth.io.
_SLIDERULE_URL = os.getenv(
    "SITESURVEYOR_SLIDERULE_URL", "https://slideruleearth.io"
)
_SLIDERULE_PATH = "/source/atl06p"
_CMR_URL = "https://cmr.earthdata.nasa.gov/search/granules.json"
_HARMONY_URL = os.getenv("SITESURVEYOR_HARMONY_URL", "https://harmony.earthdata.nasa.gov")
_COG_MIRROR = os.getenv(
    "SITESURVEYOR_COG_MIRROR", "https://copernicus-dem-30m.s3.amazonaws.com"
)
_ELEV_TOLERANCE_M = float(os.getenv("GEODETIC_ELEV_TOLERANCE_M", "5"))

#: The geoid undulation spans roughly -106..+85 m worldwide. A larger apparent
#: "undulation" is not a datum offset but a disagreement in the data, and removing it
#: would hide exactly the failure the elevation cross-check exists to find.
_ELEV_PLAUSIBLE_GEOID_M = 120.0

#: The satellite gravity layer, written where the layer tree and the gravity engine
#: look for it. The name says where the field came from: an analyst reads a file name
#: in the layer list long before they read a citation.
GOCO06S_LAYER = "geodetic_goco06s_freeair.tif"
GRAVITY_MODEL_ENV = "GEODETIC_GRAVITY_GRID"
GOCO06S_CITATION = (
    "GOCO06s satellite free-air gravity (Kvas et al. 2021; ESA · GFZ · TU Graz) — "
    "geodetic satellite model at ~60 km half-wavelength, not a gravity survey"
)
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
    lat: float,
    lon: float,
    value_m: float,
    dem_m: float,
    tolerance_m: float,
    geoid_m: float | None = None,
    geoid_source: str = "none",
) -> dict[str, Any]:
    """One ICESat-2 ATL06 point against the run's DEM at the same spot.

    ``value_m`` must already be orthometric: ATL06 reports height above the WGS84
    ellipsoid, so the caller removes the geoid undulation first and passes what it
    removed. ``consistent_with_imagery`` is the cross-check verdict — but only when
    the two heights are in one datum. With no undulation, or with one outside the
    geoid's own range, the verdict is None: an unjudged reading is not a disagreement,
    and guessing a datum is how a good DEM gets reported as a broken one.
    """
    delta = value_m - dem_m
    judged = geoid_m is not None and abs(geoid_m) <= _ELEV_PLAUSIBLE_GEOID_M
    if geoid_m is None:
        note = (
            "ICESat-2 ATL06 height left in its ellipsoidal datum — no geoid grid and "
            f"no offset to estimate; not judged against the run DEM ({dem_m:.1f} m)"
        )
    elif not judged:
        note = (
            f"ICESat-2 ATL06 and the run DEM differ by {geoid_m:.1f} m, outside the "
            "geoid's range: that is a data disagreement, not a datum; not judged"
        )
    else:
        note = (
            f"ICESat-2 ATL06 ellipsoidal height, geoid N {geoid_m:.1f} m removed "
            f"({geoid_source}) vs run DEM ({dem_m:.1f} m, EGM2008); "
            f"tolerance ±{tolerance_m:g} m"
        )
    return {
        "kind": "geodetic",
        "source": "icesat2",
        "metric": "land_surface_elevation_m",
        "lat": round(lat, 6),
        "lon": round(lon, 6),
        "value": round(value_m, 2),
        "unit": "m",
        "datum": "EGM2008 orthometric" if judged else (
            "ellipsoidal vs orthometric — not compared" if geoid_m is None else "datum mismatch"
        ),
        "geoid_m": round(geoid_m, 2) if geoid_m is not None else None,
        "geoid_source": geoid_source,
        "delta_m": round(delta, 2),
        "consistent_with_imagery": (abs(delta) <= tolerance_m) if judged else None,
        "note": note,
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
            "NASA Earthdata token not set — SWOT subsetting needs one. Paste it in "
            "Settings → Secrets (or set EARTHDATA_TOKEN on the server); free from "
            "https://urs.earthdata.nasa.gov"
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
    headers = {}
    api_key = os.getenv("SITESURVEYOR_SLIDERULE_API_KEY", "").strip()
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    url = f"{_SLIDERULE_URL.rstrip('/')}{_SLIDERULE_PATH}"
    try:
        raw = _post_json(url, payload, headers=headers)
    except GeodeticUnavailable as exc:
        # Say which wall the request hit: a dead host, or the v5 auth requirement.
        message = str(exc)
        if "HTTP 401" in message or "HTTP 403" in message:
            raise GeodeticUnavailable(
                "SlideRule refused the request (HTTP 403): since v5 the public service "
                "needs an API key. Paste one in Settings → Secrets (or set "
                "SITESURVEYOR_SLIDERULE_API_KEY on the server); free from "
                "slideruleearth.io. Anonymous atl06p is no longer served."
            ) from exc
        if "getaddrinfo" in message or "NameResolutionError" in message or "ConnectionError" in message:
            raise GeodeticUnavailable(
                f"SlideRule unreachable at {_SLIDERULE_URL} — check the network, or set "
                "SITESURVEYOR_SLIDERULE_URL to a reachable deployment"
            ) from exc
        raise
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


def cog_mirror_url(name: str) -> str:
    """Where the public mirror keeps a tile: each one sits in a folder of its own.

    ``<mirror>/<stem>/<tile>.tif`` — not ``<mirror>/<tile>``, which answers 404 and
    quietly turned the DEM cross-check into a permanent "unavailable".
    """
    stem = name[:-4] if name.lower().endswith(".tif") else name
    return f"{_COG_MIRROR.rstrip('/')}/{stem}/{name}"


def fetch_cog_tile(name: str, cache_dir: Path) -> Path:
    """Download one COG tile from the public mirror into the state cache."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    target = cache_dir / name
    if target.exists():
        return target
    url = cog_mirror_url(name)
    try:
        response = requests.get(url, timeout=60)
    except requests.RequestException as exc:
        raise GeodeticUnavailable(f"GET {url}: {type(exc).__name__}: {exc}") from exc
    if response.status_code == 404:
        raise GeodeticUnavailable(
            f"no Copernicus DEM tile at {name} — the 30 m DEM is land-only, so an AOI "
            "over water (or outside its coverage) has none"
        )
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
    """ICESat-2 land-surface points, converted to the DEM's datum before comparison."""
    points = fetch_icesat2_points(bbox)
    samples: list[tuple[float, float, float, float]] = []
    for point in points:
        dem_m = sample_dem(point["lat"], point["lon"])
        if dem_m is None:
            continue
        samples.append((point["lat"], point["lon"], point["h"], dem_m))
    if not samples:
        return []
    undulation, geoid_source = resolve_undulation(samples)
    readings: list[dict[str, Any]] = []
    for lat, lon, ellipsoidal_m, dem_m in samples:
        orthometric_m = ellipsoidal_m if undulation is None else ellipsoidal_m - undulation
        readings.append(
            elevation_reading(
                lat, lon, orthometric_m, dem_m, _ELEV_TOLERANCE_M, undulation, geoid_source
            )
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
    if not deltas:
        # A tile that arrives but finds no local DEM is not a disagreement, and not
        # nothing either: the operator needs to know the AOI has no elevation yet.
        return {
            "kind": "geodetic",
            "source": "cop-dem-12",
            "metric": "fetch_status",
            "value": None,
            "unit": None,
            "consistent_with_imagery": None,
            "note": "no comparison yet: this AOI has no run DEM — fetch its layers first, "
            "then check again",
        }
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


def free_air_trend(
    samples: list[tuple[float, float, float]],
) -> dict[str, float] | None:
    """Mean free-air anomaly and the tilt of a plane fitted through the samples.

    A satellite-only gravity model resolves ~60–80 km. Over a 2–55 km AOI it carries
    a level and a tilt, not a density contact, so the only honest summary is the mean
    anomaly and the gradient of the fitted plane — never a 30 m raster pretending to
    be a survey. ``gradient_azimuth_deg`` is the direction of increase, clockwise from
    north.
    """
    if len(samples) < 3:
        return None
    n = float(len(samples))
    lat0 = sum(lat for lat, _lon, _value in samples) / n
    lon0 = sum(lon for _lat, lon, _value in samples) / n
    km_per_deg_lat = 110.574
    km_per_deg_lon = 111.320 * math.cos(math.radians(lat0))
    xs = [(lon - lon0) * km_per_deg_lon for _lat, lon, _value in samples]
    ys = [(lat - lat0) * km_per_deg_lat for lat, _lon, _value in samples]
    zs = [value for _lat, _lon, value in samples]
    solution = _solve3(
        [
            [n, sum(xs), sum(ys)],
            [sum(xs), sum(x * x for x in xs), sum(x * y for x, y in zip(xs, ys))],
            [sum(ys), sum(x * y for x, y in zip(xs, ys)), sum(y * y for y in ys)],
        ],
        [sum(zs), sum(x * z for x, z in zip(xs, zs)), sum(y * z for y, z in zip(ys, zs))],
    )
    if solution is None:
        return None
    level, east_west, north_south = solution
    return {
        "mean_mgal": level,
        "gradient_mgal_per_km": math.hypot(east_west, north_south),
        "gradient_azimuth_deg": (math.degrees(math.atan2(east_west, north_south)) + 360.0) % 360.0,
        "samples": n,
    }


def _solve3(matrix: list[list[float]], rhs: list[float]) -> tuple[float, float, float] | None:
    """Gauss-Jordan solve of a 3x3 system, or None when the samples are degenerate."""
    rows = [row[:] + [value] for row, value in zip(matrix, rhs)]
    for col in range(3):
        pivot = max(range(col, 3), key=lambda index: abs(rows[index][col]))
        if abs(rows[pivot][col]) < 1e-9:
            return None
        rows[col], rows[pivot] = rows[pivot], rows[col]
        for index in range(3):
            if index == col:
                continue
            factor = rows[index][col] / rows[col][col]
            for k in range(col, 4):
                rows[index][k] -= factor * rows[col][k]
    return (
        rows[0][3] / rows[0][0],
        rows[1][3] / rows[1][1],
        rows[2][3] / rows[2][2],
    )


def gravity_model_path() -> Path | None:
    """A satellite free-air gravity raster this workspace can read, if any."""
    from src import config as cfg

    candidates: list[Path] = []
    override = os.getenv(GRAVITY_MODEL_ENV, "").strip()
    if override:
        candidates.append(Path(override).expanduser())
    candidates.extend(
        [Path(cfg.EXTERNAL) / GOCO06S_LAYER, Path(cfg.EXTERNAL) / "goco06s_freeair.tif"]
    )
    for path in candidates:
        try:
            if path.is_file() and path.stat().st_size > 0:
                return path
        except OSError:  # pragma: no cover - an unreadable path is simply not a model
            continue
    return None


def free_air_samples(
    grid: Path, bbox: tuple[float, float, float, float], n: int = 5
) -> list[tuple[float, float, float]]:
    """Sample the model grid on an n x n lattice inside the AOI."""
    west, south, east, north = bbox
    samples: list[tuple[float, float, float]] = []
    for i in range(n):
        for j in range(n):
            lat = south + (north - south) * (i + 0.5) / n
            lon = west + (east - west) * (j + 0.5) / n
            value = _sample_raster(grid, lat, lon)
            if value is not None:
                samples.append((lat, lon, value))
    return samples


def publish_gravity_layer(source: Path) -> Path:
    """Put the model grid where the layer tree and the gravity engine look for it.

    Tagged ``SITESURVEYOR_KIND=modelled`` with its citation and a geodetic origin, so
    ``src/utils/gravity.py`` reports it as a satellite model and withholds it from
    scoring: a 60 km trend must never be mistaken for a measured Bouguer survey.
    """
    import shutil

    import rasterio

    from src import config as cfg
    from src.utils.gravity import KIND_MODELLED, TAG_CITATION, TAG_KIND, TAG_SOURCE, SOURCE_GEODETIC

    external = Path(cfg.EXTERNAL)
    destination = external / GOCO06S_LAYER
    if destination.resolve() != source.resolve():
        external.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, destination)
    try:
        with rasterio.open(destination, "r+") as dataset:
            dataset.update_tags(
                **{
                    TAG_KIND: KIND_MODELLED,
                    TAG_CITATION: GOCO06S_CITATION,
                    TAG_SOURCE: SOURCE_GEODETIC,
                }
            )
    except Exception as exc:  # noqa: BLE001 - an untagged grid is still usable, just unlabelled
        logger.info("could not tag %s: %s", destination, exc)
    destination.with_suffix(".src").write_text(
        f"geodetic goco06s {destination.name}", encoding="utf-8"
    )
    return destination


def _goco06s_readings(bbox: tuple[float, float, float, float]) -> list[dict[str, Any]]:
    """The satellite gravity model over the AOI: a level, a tilt, and its provenance."""
    grid = gravity_model_path()
    if grid is None:
        raise GeodeticUnavailable(
            f"no satellite gravity model grid — set {GRAVITY_MODEL_ENV} to a "
            "GOCO06s/WGM2012 free-air COG, or provision "
            f"data/external/{GOCO06S_LAYER}"
        )
    samples = free_air_samples(grid, bbox)
    trend = free_air_trend(samples)
    if trend is None:
        raise GeodeticUnavailable(
            f"{grid.name} gave {len(samples)} usable sample(s) inside the AOI — too few "
            "to fit a trend"
        )
    published = publish_gravity_layer(grid)
    west, south, east, north = bbox
    return [
        {
            "kind": "geodetic",
            "source": "goco06s",
            "metric": "free_air_anomaly_mgal",
            "lat": round((south + north) / 2, 6),
            "lon": round((west + east) / 2, 6),
            "value": round(trend["mean_mgal"], 2),
            "unit": "mGal",
            "datum": "GOCO06s satellite free-air, WGS84 ellipsoid (no terrain correction)",
            "gradient_mgal_per_km": round(trend["gradient_mgal_per_km"], 4),
            "gradient_azimuth_deg": round(trend["gradient_azimuth_deg"], 1),
            "samples": int(trend["samples"]),
            "layer": published.name,
            "consistent_with_imagery": None,
            "note": (
                "Geodetic satellite model, ~60 km half-wavelength: a regional level and "
                f"tilt over {int(trend['samples'])} samples, not a gravity survey. "
                f"Published as {published.name} and reported by the gravity engine as a "
                "modelled field, excluded from scoring."
            ),
        }
    ]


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
                elif overlay == "goco06s":
                    readings.extend(_goco06s_readings(bbox))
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
        # One label for every reading, so no consumer has to guess that these came
        # from a geodetic satellite rather than from imagery.
        for reading in readings:
            reading.setdefault("kind", "geodetic")
        result["geodetic"] = readings
        logger.info(
            "geodetic overlays %s produced %d reading(s)", ",".join(overlays), len(readings)
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("geodetic overlays skipped entirely: %s", exc)
        result.setdefault("geodetic", [])
