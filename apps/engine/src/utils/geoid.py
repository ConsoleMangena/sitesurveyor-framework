"""Geoid undulation, so heights from different satellites can be compared at all.

ICESat-2 ATL06 reports height above the WGS84 **ellipsoid**. Copernicus DEM, every
orthometric map and every surveyed spot height report height above the **EGM2008
geoid**. The two differ by the geoid undulation N, which over Zimbabwe is of order
+25 m — five times the ±5 m tolerance the elevation cross-check runs at. An
uncorrected comparison therefore fails everywhere by a constant, and it looks like a
broken DEM rather than a datum mismatch.

N is a property of the Earth, not of a survey, so it is read from data:

* ``GEODETIC_GEOID_GRID`` — a GeoTIFF of N in metres (EGM2008/EGM96/GOCO06s,
  exported once from ICGEM), sampled at the point;
* ``data/external/geoid_undulation.tif`` (or ``egm2008_geoid.tif``, ``geoid.tif``) —
  the same grid, provisioned once for the workspace;
* otherwise no grid, and the caller decides: ``src/geodetic.py`` falls back to the
  AOI median, which *is* the long-wavelength part of the field, and says so in the
  reading it publishes.

Nothing here downloads anything: a geoid grid is a provisioning decision, not a
per-run network call.
"""

from __future__ import annotations

import logging
import os
from collections.abc import Callable, Sequence
from pathlib import Path

logger = logging.getLogger("sitesurveyor.geoid")

GEOID_GRID_ENV = "GEODETIC_GEOID_GRID"

#: Names looked for in the workspace's external data directory.
GEOID_GRID_FILENAMES = ("geoid_undulation.tif", "egm2008_geoid.tif", "geoid.tif")

#: An observation: latitude, longitude, ellipsoidal height, orthometric height.
ElevationSample = tuple[float, float, float, float]


def _workspace_dirs() -> list[Path]:
    try:
        from src import config as cfg

        return [Path(cfg.EXTERNAL), Path(cfg.ROOT) / "data" / "external"]
    except Exception:  # noqa: BLE001 - standalone use has no workspace
        logger.debug("config unavailable for geoid grid lookup", exc_info=True)
        return []


def geoid_grid_path() -> Path | None:
    """The geoid raster this workspace has, if any. Env wins over provisioned files."""
    candidates: list[Path] = []
    override = os.getenv(GEOID_GRID_ENV, "").strip()
    if override:
        candidates.append(Path(override).expanduser())
    for folder in _workspace_dirs():
        candidates.extend(folder / name for name in GEOID_GRID_FILENAMES)
    for path in candidates:
        try:
            if path.is_file() and path.stat().st_size > 0:
                return path
        except OSError:  # pragma: no cover - unreadable path is simply not a grid
            continue
    return None


def undulation_at(lat: float, lon: float, path: Path | None = None) -> float | None:
    """Geoid undulation N in metres at a point, or None when there is no grid."""
    grid = path if path is not None else geoid_grid_path()
    if grid is None:
        return None
    try:
        import rasterio
        from pyproj import Transformer

        with rasterio.open(grid) as ds:
            if ds.crs is None:
                logger.info("geoid grid %s has no CRS; ignoring it", grid)
                return None
            to_grid = Transformer.from_crs("EPSG:4326", ds.crs, always_xy=True)
            x, y = to_grid.transform(lon, lat)
            for sample in ds.sample([(x, y)]):
                value = float(sample[0])
                if ds.nodata is not None and value == ds.nodata:
                    return None
                return value
    except Exception as exc:  # noqa: BLE001 - an unreadable grid is no grid, never a failure
        logger.info("geoid grid %s unreadable: %s", grid, exc)
        return None
    return None


def median(values: Sequence[float]) -> float | None:
    """Median of a short series, or None when there is nothing to take it of."""
    ordered = sorted(values)
    if not ordered:
        return None
    middle = len(ordered) // 2
    if len(ordered) % 2:
        return float(ordered[middle])
    return (ordered[middle - 1] + ordered[middle]) / 2.0


def resolve_undulation(
    samples: Sequence[ElevationSample],
    lookup: Callable[[float, float], float | None] | None = None,
) -> tuple[float | None, str]:
    """One undulation for the AOI, plus a label saying where it came from.

    Three outcomes, in order of authority:

    ``("geoid-grid", N)`` — every sample resolved from a geoid raster, so N is the
    mean of the sampled undulations and the elevation check can be judged absolutely.

    ``("aoi-median", N)`` — no usable grid: N is taken as the median of
    (ellipsoidal − orthometric) over the samples. The geoid is smooth at 2–55 km, so
    that difference *is* N plus noise; the readings say so rather than pretending to
    a model they do not have.

    ``(None, "none")`` — no samples to learn anything from.
    """
    if not samples:
        return None, "none"
    probe = lookup if lookup is not None else undulation_at
    resolved = [value for lat, lon, _ellipsoidal, _orthometric in samples if (value := probe(lat, lon)) is not None]
    if resolved and len(resolved) == len(samples):
        return sum(resolved) / len(resolved), "geoid-grid"
    estimate = median([ellipsoidal - orthometric for _lat, _lon, ellipsoidal, orthometric in samples])
    if estimate is None:
        return None, "none"
    return estimate, "aoi-median"
