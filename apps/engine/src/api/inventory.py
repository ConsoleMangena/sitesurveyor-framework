"""
Layer discovery: every GeoTIFF the engine reads or writes, with the metadata
the workbench's layer tree and map canvas need. Files are discovered from
disk on each call — no hand-maintained registry — and stale entries are
impossible because discovery does not cache.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import rasterio
from rasterio.warp import transform_bounds

import src.config as cfg

GROUPS: dict[str, Path] = {}  # filled per call: paths move when the AOI moves

SEP = "__"  # group "__" filename — flat ids so URLs stay one path segment


def _groups() -> dict[str, Path]:
    return {
        "raw": cfg.RAW,
        "external": cfg.EXTERNAL,
        "output": cfg.OUT,
    }


def discover() -> list[dict[str, Any]]:
    layers: list[dict[str, Any]] = []
    for group, directory in _groups().items():
        if not directory.exists():
            continue
        for path in sorted(directory.glob("*.tif*")):
            info = _describe(path, group)
            if info is not None:
                layers.append(info)
    return layers


def find(layer_id: str) -> dict[str, Any] | None:
    group, _, name = layer_id.partition(SEP)
    directory = _groups().get(group)
    if directory is None or not name or SEP in name or "/" in name or "\\" in name:
        return None
    path = directory / name
    if not path.exists():
        return None
    return _describe(path, group)


def _describe(path: Path, group: str) -> dict[str, Any] | None:
    try:
        with rasterio.open(path) as src:
            bounds = transform_bounds(src.crs, "EPSG:4326", *src.bounds, densify_pts=21)
            return {
                "id": f"{group}{SEP}{path.name}",
                "name": path.name,
                "group": group,
                "path": str(path),
                "crs": str(src.crs),
                "bounds_wgs84": list(bounds),
                "width": src.width,
                "height": src.height,
                "count": src.count,
                "bands": [d for d in (src.descriptions or ())] if any(src.descriptions or ())
                else [str(i + 1) for i in range(src.count)],
                "dtype": src.dtypes[0],
                "nodata": src.nodata,
                "suggested_cmap": _suggest_cmap(path.name),
                "size_bytes": path.stat().st_size,
                "mtime": path.stat().st_mtime,
            }
    except (rasterio.errors.RasterioIOError, TypeError):
        # Not a readable raster (or a broken one): skip rather than fail the tree.
        return None


def _suggest_cmap(name: str) -> str:
    lowered = name.lower()
    if any(hint in lowered for hint in ("dem", "elevation", "alos", "height")):
        return "terrain"
    if "ndvi" in lowered or "vegetation" in lowered:
        return "RdYlGn"
    if "twi" in lowered or "water" in lowered or "wofs" in lowered or "rain" in lowered:
        return "Blues"
    if "landcover" in lowered or "soil" in lowered:
        return "YlOrBr"
    if "hazard" in lowered or "fire" in lowered:
        return "OrRd"
    if "gravity" in lowered or "magnetic" in lowered:
        return "viridis"
    if "index" in lowered or "potential" in lowered or "prospect" in lowered:
        return "magma"
    return "viridis"
