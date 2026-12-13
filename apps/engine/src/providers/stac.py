"""STAC fallback provider: Sentinel-2 L2A optical + Copernicus DEM outside
Digital Earth Africa's coverage envelope.

Two public catalogues are supported:

* **Element84 Earth Search** (default) -- unsigned, Sentinel-2 L2A COGs on
  AWS, DN scale 0-10000 exactly like the DE Africa GeoMAD products, so the
  engines' ``scale=10000`` reads need no provider branching.
* **Microsoft Planetary Computer** -- signed asset URLs (SAS), also hosts
  the Copernicus GLO-30 DEM collection used for the elevation fallback.

Selection is by the ``STAC_PROVIDER`` environment variable; tests inject
items by monkeypatching `search_items`.
"""
from __future__ import annotations

import os
import warnings
from pathlib import Path

import numpy as np
import rasterio
import requests
from rasterio.enums import Resampling
from rasterio.vrt import WarpedVRT

import src.config as cfg

#: Sentinel-2 L2A asset keys, in the order `fetch_data.OPTICAL_BANDS` reads.
S2_ASSETS = ("blue", "green", "red", "nir", "swir1", "swir2")
#: Sen2Cor SCL classes that describe clear ground on STAC items.
CLEAR_SCL = (4, 5, 6, 7)
COMPOSITE_SCENES = 4
MAX_SCENE_ATTEMPTS = 8
MIN_CLEAR_FRACTION = 0.25

PROVIDERS = {
    "earth-search": {
        "label": "Element84 Earth Search (Sentinel-2 on AWS)",
        "search_url": "https://earth-search.aws.element84.com/v1/search",
        "sign": False,
    },
    "planetary-computer": {
        "label": "Microsoft Planetary Computer",
        "search_url": "https://planetarycomputer.microsoft.com/api/stac/v1/search",
        "sign": True,
    },
}

# The lon/lat envelope DE Africa's WCS will consider at all. It is an envelope,
# not a promise: inside it the service still refuses a subset it holds no data
# for, and answers `InvalidSubsetting` in an OWS body (a point in the Gulf of
# Guinea is inside this box and has no coverage, because it is ocean). Treat a
# positive answer as "might serve", never as "will serve".
DEAFRICA_BBOX = (-30.0, -56.0, 66.0, 41.0)


def provider_id() -> str:
    chosen = os.getenv("STAC_PROVIDER", "earth-search").strip().lower()
    return chosen if chosen in PROVIDERS else "earth-search"


def in_deafrica(lat: float, lon: float) -> bool:
    return DEAFRICA_BBOX[0] <= lon <= DEAFRICA_BBOX[2] and DEAFRICA_BBOX[1] <= lat <= DEAFRICA_BBOX[3]


def check_coverage(lat: float, lon: float, half_deg: float = 0.12) -> dict:
    """Which providers can serve this AOI -- answered locally, no network."""
    bbox = [lon - half_deg, lat - half_deg, lon + half_deg, lat + half_deg]
    intersects_dea = not (
        bbox[2] < DEAFRICA_BBOX[0] or bbox[0] > DEAFRICA_BBOX[2]
        or bbox[3] < DEAFRICA_BBOX[1] or bbox[1] > DEAFRICA_BBOX[3]
    )
    pid = provider_id()
    providers = [
        {
            "id": "deafrica",
            "label": "Digital Earth Africa (WCS)",
            "available": intersects_dea,
            "detail": (
                "calibrated coverages; the service still answers per request"
                if intersects_dea
                else "AOI outside the DE Africa envelope"
            ),
        },
        {
            "id": pid,
            "label": PROVIDERS[pid]["label"],
            "available": True,
            "detail": "Sentinel-2 L2A + Copernicus DEM via STAC COGs (windowed reads)",
        },
    ]
    return {
        "latitude": lat, "longitude": lon, "bbox_wgs84": bbox,
        "providers": providers,
        "recommended": "deafrica" if intersects_dea else pid,
        "note": (
            "DE Africa coverages are the calibrated inputs; the STAC fallback "
            "serves Sentinel-2/DEM only and is used when DE Africa cannot."
        ),
    }


def search_items(collection: str, bbox, datetime_range: str, limit: int = 20,
                 cloud_max: float | None = None) -> list[dict]:
    """STAC search -> normalised items {id, datetime, cloud_cover, assets}."""
    url = PROVIDERS[provider_id()]["search_url"]
    payload: dict = {
        "collections": [collection],
        "bbox": list(bbox),
        "datetime": datetime_range,
        "limit": limit,
    }
    if cloud_max is not None:
        payload["query"] = {"eo:cloud_cover": {"lte": cloud_max}}
    r = requests.post(url, json=payload, timeout=90)
    r.raise_for_status()
    items = []
    for feature in r.json().get("features", []):
        props = feature.get("properties") or {}
        assets = {}
        for key, asset in (feature.get("assets") or {}).items():
            href = asset.get("href")
            if href:
                assets[key] = href
        items.append({
            "id": feature.get("id", ""),
            "datetime": props.get("datetime") or "",
            "cloud_cover": float(props.get("eo:cloud_cover") if props.get("eo:cloud_cover") is not None else 100.0),
            "assets": assets,
        })
    return items


_sign_cache: dict[str, str] = {}


def sign_href(href: str) -> str:
    """Planetary Computer SAS-signs asset hrefs; Earth Search needs none."""
    if not PROVIDERS[provider_id()]["sign"] or href in _sign_cache:
        return _sign_cache.get(href, href)
    try:
        r = requests.get(
            "https://planetarycomputer.microsoft.com/api/sas/v1/sign",
            params={"href": href}, timeout=60,
        )
        r.raise_for_status()
        signed = r.json().get("href") or href
    except Exception:
        return href
    _sign_cache[href] = signed
    return signed


def warp_asset(href: str, resampling: Resampling = Resampling.bilinear) -> np.ndarray:
    """Read one COG asset onto the active analysis grid (windowed by the VRT)."""
    href = sign_href(href)
    with rasterio.open(href) as src:
        with WarpedVRT(
            src, crs=cfg.LOCAL_CRS, transform=cfg.TRANSFORM,
            width=cfg.WIDTH, height=cfg.HEIGHT,
            resampling=resampling,
        ) as vrt:
            arr = vrt.read(1).astype("float32")
            nd = src.nodata
            if nd is not None:
                arr[arr == nd] = np.nan
            return arr


def _window_range(year: int, window: str) -> tuple[str, str]:
    import calendar as _cal
    months = cfg.composite_months(window)
    spans, offset, prev = [], 0, 0
    for month in months:
        if month < prev:
            offset += 1
        prev = month
        spans.append((year + offset, month))
    start = f"{spans[0][0]}-{spans[0][1]:02d}-01T00:00:00Z"
    y, m = spans[-1]
    end = f"{y}-{m:02d}-{_cal.monthrange(y, m)[1]:02d}T23:59:59Z"
    return start, end


def fetch_optical(out: Path) -> dict:
    """Median Sentinel-2 L2A composite (clear scenes) onto the analysis grid.

    Mirrors the DE Africa L2A path in fetch_data: same band contract (named
    bands, DN x10000), same clear-scene rule. Returns the scene provenance.
    """
    from src.fetch_data import OPTICAL_BANDS

    year = int(cfg.ACTIVE_COMPOSITE["year"])
    window = str(cfg.ACTIVE_COMPOSITE["window"])
    start, end = _window_range(year, window)
    items = search_items("sentinel-2-l2a", cfg.BBOX_WGS84, f"{start}/{end}", limit=30)
    items.sort(key=lambda it: it["cloud_cover"])
    if not items:
        raise RuntimeError(
            f"No Sentinel-2 L2A scenes over this site for {window} {year} on the "
            f"STAC catalogue ({PROVIDERS[provider_id()]['label']})."
        )

    asset_for = dict(zip(OPTICAL_BANDS, S2_ASSETS))
    stacks: dict[str, list[np.ndarray]] = {b: [] for b in OPTICAL_BANDS}
    used: list[str] = []
    for item in items[:MAX_SCENE_ATTEMPTS]:
        if len(used) >= COMPOSITE_SCENES:
            break
        assets = item["assets"]
        if any(asset_for[b] not in assets for b in OPTICAL_BANDS):
            continue
        clear = None
        if "scl" in assets:
            try:
                scl = warp_asset(assets["scl"], Resampling.nearest)
                clear = np.isin(scl, CLEAR_SCL)
                fraction = float(np.nanmean(clear.astype("float64"))) if clear.size else 0.0
                if fraction < MIN_CLEAR_FRACTION:
                    print(f"[stac] {item['datetime'][:10]}: only {fraction:.0%} clear ground, not using it")
                    continue
            except Exception as exc:  # SCL is a guard, not a requirement
                print(f"[stac] {item['datetime'][:10]}: SCL unreadable ({exc}), using cloud-cover only")
                clear = None
        try:
            for band in OPTICAL_BANDS:
                arr = warp_asset(assets[asset_for[band]])
                if clear is not None:
                    arr = np.where(clear, arr, np.nan)
                stacks[band].append(arr)
        except Exception as exc:
            print(f"[stac] {item['datetime'][:10]}: asset read failed ({exc}), skipping scene")
            continue
        used.append(item["datetime"][:10])
        print(f"[stac] {item['datetime'][:10]}: cloud {item['cloud_cover']:.0f}%, scene {len(used)}")

    if not used:
        raise RuntimeError(
            f"No usable Sentinel-2 L2A scene for {window} {year} via STAC: scenes "
            "were missing band assets or failed to read."
        )

    bands = []
    for band in OPTICAL_BANDS:
        stack = np.stack(stacks[band])
        del stacks[band]
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", category=RuntimeWarning)
            bands.append(np.nan_to_num(np.nanmedian(stack, axis=0).astype("float32"), nan=0.0))

    with rasterio.open(
        out, "w", driver="GTiff", height=cfg.HEIGHT, width=cfg.WIDTH,
        count=len(OPTICAL_BANDS), dtype="float32", crs=cfg.LOCAL_CRS,
        transform=cfg.TRANSFORM, nodata=0.0,
    ) as dst:
        for i, band in enumerate(OPTICAL_BANDS, start=1):
            dst.write(bands[i - 1], i)
            dst.set_band_description(i, band)
    return {
        "provider": provider_id(), "collection": "sentinel-2-l2a",
        "scenes": used, "window": window, "year": year,
    }


def fetch_dem(out: Path) -> dict:
    """Copernicus GLO-30 DEM (Planetary Computer) averaged onto the grid."""
    items = search_items("cop-dem-glo-30", cfg.BBOX_WGS84, "2000-01-01T00:00:00Z/2030-01-01T00:00:00Z", limit=8)
    stacks = []
    used = []
    for item in items:
        href = item["assets"].get("data")
        if not href:
            continue
        try:
            stacks.append(warp_asset(href, Resampling.bilinear))
            used.append(item["id"])
        except Exception as exc:
            print(f"[stac] DEM tile {item['id']} unreadable ({exc}), skipping")
    if not stacks:
        raise RuntimeError("No Copernicus DEM tiles could be read via STAC for this AOI.")
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", category=RuntimeWarning)
        dem = np.nanmean(np.stack(stacks), axis=0).astype("float32")
    with rasterio.open(
        out, "w", driver="GTiff", height=cfg.HEIGHT, width=cfg.WIDTH,
        count=1, dtype="float32", crs=cfg.LOCAL_CRS, transform=cfg.TRANSFORM, nodata=np.nan,
    ) as dst:
        dst.write(dem, 1)
        dst.set_band_description(1, "dem")
    return {"provider": provider_id(), "collection": "cop-dem-glo-30", "tiles": used}
