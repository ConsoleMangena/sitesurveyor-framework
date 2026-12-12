"""Polygon AOI geometry: validation, bbox, point-in-polygon, grid masks.

Deliberately dependency-free (numpy only, and `src.config` imported lazily):
`src.config` itself calls `validate_polygon` while deriving a site, so this
module must be importable without GDAL/proj state being ready.
"""
from __future__ import annotations

from collections.abc import Sequence

import numpy as np

Point = tuple[float, float]  # (lon, lat)


def validate_polygon(points: Sequence[Sequence[float]] | None) -> tuple[Point, ...] | None:
    """Normalise a WGS84 ring: float (lon, lat) pairs, closed, >= 4 points.

    Raises ValueError with an actionable message for anything a surveyor could
    plausibly paste by accident (lat/lon swapped extremes, a 2-point "polygon",
    NaNs). Returns None for None so callers can pass an optional polygon through.
    """
    if points is None:
        return None
    ring: list[Point] = []
    for i, pt in enumerate(points):
        try:
            lon, lat = float(pt[0]), float(pt[1])
        except (TypeError, IndexError, ValueError) as exc:
            raise ValueError(f"polygon point {i} must be a (lon, lat) pair") from exc
        if not (np.isfinite(lon) and np.isfinite(lat)):
            raise ValueError(f"polygon point {i} is not finite: {pt!r}")
        if not (-180.0 <= lon <= 180.0 and -90.0 <= lat <= 90.0):
            raise ValueError(
                f"polygon point {i} ({lon}, {lat}) is outside lon/lat ranges -- "
                "points are (lon, lat), not (lat, lon)"
            )
        ring.append((lon, lat))
    if len(ring) >= 2 and ring[0] == ring[-1]:
        ring = ring[:-1]
    if len(ring) < 3:
        raise ValueError("a polygon AOI needs at least 3 distinct corners")
    ring.append(ring[0])
    return tuple(ring)


def polygon_bbox(polygon: Sequence[Point]) -> tuple[float, float, float, float]:
    """(min_lon, min_lat, max_lon, max_lat) of a ring."""
    lons = [p[0] for p in polygon]
    lats = [p[1] for p in polygon]
    return (min(lons), min(lats), max(lons), max(lats))


def polygon_centroid(polygon: Sequence[Point]) -> Point:
    """Mean of the ring vertices (closing point excluded) -- a serviceable
    centre for proximity ranking, not a survey-grade centroid."""
    pts = polygon[:-1] if len(polygon) > 1 and polygon[0] == polygon[-1] else polygon
    return (float(np.mean([p[0] for p in pts])), float(np.mean([p[1] for p in pts])))


def point_in_polygon(lon: float, lat: float, polygon: Sequence[Point]) -> bool:
    """Ray-casting point-in-polygon test in lon/lat space (AOIs are small)."""
    inside = False
    n = len(polygon)
    for i in range(n):
        x1, y1 = polygon[i]
        x2, y2 = polygon[(i + 1) % n]
        if (y1 > lat) == (y2 > lat):
            continue
        x_at_lat = x1 + (lat - y1) * (x2 - x1) / (y2 - y1)
        if lon < x_at_lat:
            inside = not inside
    return inside


def points_in_polygon(lons: np.ndarray, lats: np.ndarray, polygon: Sequence[Point]) -> np.ndarray:
    """Vectorised ray casting over arrays of lon/lat (one edge at a time)."""
    lons = np.asarray(lons, dtype="float64")
    lats = np.asarray(lats, dtype="float64")
    inside = np.zeros(lons.shape, dtype=bool)
    n = len(polygon)
    for i in range(n):
        x1, y1 = polygon[i]
        x2, y2 = polygon[(i + 1) % n]
        if y1 == y2:
            continue
        crosses = ((y1 > lats) != (y2 > lats)) & (
            lons < x1 + (lats - y1) * (x2 - x1) / (y2 - y1)
        )
        inside ^= crosses
    return inside


def grid_outside_mask(shape: tuple[int, int], polygon: Sequence[Point] | None) -> np.ndarray | None:
    """Boolean mask (True = outside the polygon) for the active cfg grid.

    None when no polygon is set, so callers can treat "no polygon" and "whole
    grid inside" identically. Cell centres are taken in the local CRS and
    converted to WGS84, then tested against the ring.
    """
    if not polygon:
        return None
    import src.config as cfg

    rows, cols = shape
    xs = cfg.XMIN + (np.arange(cols) + 0.5) * cfg.CELL
    ys = cfg.YMAX - (np.arange(rows) + 0.5) * cfg.CELL
    xx, yy = np.meshgrid(xs, ys)
    lons, lats = cfg.TO_WGS.transform(xx, yy)
    return ~points_in_polygon(np.asarray(lons), np.asarray(lats), polygon)


def filter_points_outside(points: list[dict], polygon: Sequence[Point] | None, *, lat_key: str = "latitude", lon_key: str = "longitude") -> list[dict]:
    """Drop candidate dicts whose lat/lon fall outside the polygon."""
    if not polygon:
        return points
    return [
        p for p in points
        if point_in_polygon(float(p[lon_key]), float(p[lat_key]), polygon)
    ]
