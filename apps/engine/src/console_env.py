"""What a console run starts with: the AOI drawn on the map, already bound.

A desktop GIS has one order of work -- draw the area, then run the analysis
against it -- and the console keeps it. The AOI the workbench sends with the
run is applied to `src.config` before the first line of the snippet executes,
so an engine called from the console scores the area on the map instead of
whatever default the fresh interpreter came up with. The same ring is bound to
two names in the snippet's namespace:

    aoi        the drawn AOI (alias: geometry)
    site       the run's SiteContext -- centre, half_deg, bbox_wgs84, slug

`prepare()` is called by the fresh-interpreter runner and by the stateful
kernel bootstrap with the path to the run's site payload, which has the same
shape the workbench posts to POST /target.
"""
from __future__ import annotations

import json
import math
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

SITE_ENV = "SITESURVEYOR_CONSOLE_SITE"

# Metres per degree at the equator; longitude shrinks with cos(latitude).
_M_PER_DEG_LAT = 110_574.0
_M_PER_DEG_LON = 111_320.0


@dataclass(frozen=True)
class AOI:
    """The run's area of interest: a WGS84 ring and the square it was cut from.

    Deliberately small and inspectable -- a snippet should be able to print it,
    hand `aoi.bounds` to rasterio and `aoi.geometry` (a GeoJSON dict) to any
    library that takes one, use `aoi.to_shapely()` / `aoi.to_geopandas()` when
    those are installed, and mask a grid with `aoi.contains(lat, lon)` without
    importing anything itself.
    """

    ring: tuple[tuple[float, float], ...]  # closed [(lon, lat), ...]
    centre: tuple[float, float]  # (lat, lon)
    half_deg: float
    drawn: bool = True  # False when the square AOI stands in for a drawn ring

    # -- shape ---------------------------------------------------------
    @property
    def vertices(self) -> tuple[tuple[float, float], ...]:
        """The ring without its closing duplicate."""
        return self.ring[:-1] if len(self.ring) > 1 and self.ring[0] == self.ring[-1] else self.ring

    @property
    def bounds(self) -> tuple[float, float, float, float]:
        """(west, south, east, north) in degrees -- rasterio's window, unaltered."""
        lons = [point[0] for point in self.ring]
        lats = [point[1] for point in self.ring]
        return (min(lons), min(lats), max(lons), max(lats))

    @property
    def bbox_wgs84(self) -> tuple[float, float, float, float]:
        """The engine's own name for `bounds`, so both read the same."""
        return self.bounds

    @property
    def is_ring(self) -> bool:
        """True when the operator drew the outline, False for the square AOI."""
        return self.drawn

    @property
    def area_km2(self) -> float:
        """Planar area in km², scaled at the AOI's mean latitude."""
        return _ring_area_km2(self.ring)

    # -- interchange ---------------------------------------------------
    @property
    def coordinates(self) -> list[list[float]]:
        """GeoJSON coordinates: [[lon, lat], ...], closed."""
        return [[lon, lat] for lon, lat in self.ring]

    @property
    def geometry(self) -> dict[str, Any]:
        """A GeoJSON Polygon -- what a `.geojson` file or a STAC search wants."""
        return {"type": "Polygon", "coordinates": [self.coordinates]}

    @property
    def geojson(self) -> dict[str, Any]:
        """A GeoJSON Feature, with the numbers a report would quote."""
        return {
            "type": "Feature",
            "geometry": self.geometry,
            "properties": {
                "area_km2": round(self.area_km2, 4),
                "centre": [self.centre[1], self.centre[0]],  # GeoJSON order: lon, lat
                "half_deg": self.half_deg,
                "vertices": len(self.vertices),
            },
        }

    @property
    def wkt(self) -> str:
        ring = ", ".join(f"{lon} {lat}" for lon, lat in self.ring)
        return f"POLYGON (({ring}))"

    def to_shapely(self):
        """A shapely Polygon, when the interpreter has shapely installed."""
        try:
            from shapely.geometry import Polygon
        except ImportError as exc:  # shapely is optional: `geometry` needs nothing
            raise ImportError(
                "aoi.to_shapely() needs shapely: install it in this interpreter, "
                "or pass aoi.geometry (a GeoJSON dict) to the library instead"
            ) from exc

        return Polygon(self.ring)

    def to_geopandas(self):
        """A one-row GeoDataFrame in EPSG:4326, when geopandas is installed."""
        try:
            import geopandas as gpd
        except ImportError as exc:
            raise ImportError(
                "aoi.to_geopandas() needs geopandas: install it in this interpreter, "
                "or build the frame yourself from aoi.geometry"
            ) from exc

        return gpd.GeoDataFrame(
            [{"aoi": "drawn", "area_km2": round(self.area_km2, 4)}],
            geometry=[self.to_shapely()],
            crs="EPSG:4326",
        )

    def contains(self, lat: float, lon: float) -> bool:
        """Is this point inside the AOI? (lat/lon, as every other engine call takes them.)"""
        from src.utils.geometry import point_in_polygon

        return bool(point_in_polygon(float(lon), float(lat), self.ring))

    # -- display -------------------------------------------------------
    def __repr__(self) -> str:
        lat, lon = self.centre
        kind = "ring" if self.is_ring else "square"
        return (
            f"<AOI {kind} · {len(self.vertices)} vertices · {self.area_km2:,.1f} km² · "
            f"centre {lat:.5f}, {lon:.5f}>"
        )


def _ring_area_km2(ring: tuple[tuple[float, float], ...]) -> float:
    """Shoelace area with lon degrees scaled by cos(mean latitude)."""
    if len(ring) < 3:
        return 0.0
    mean_lat = sum(point[1] for point in ring) / len(ring)
    scale_x = _M_PER_DEG_LON * math.cos(math.radians(mean_lat)) / 1000.0
    scale_y = _M_PER_DEG_LAT / 1000.0
    total = 0.0
    for (lon_a, lat_a), (lon_b, lat_b) in zip(ring, ring[1:]):
        total += (lon_a * scale_x) * (lat_b * scale_y) - (lon_b * scale_x) * (lat_a * scale_y)
    return abs(total) / 2.0


def _square_ring(lat: float, lon: float, half_deg: float) -> tuple[tuple[float, float], ...]:
    return (
        (lon - half_deg, lat - half_deg),
        (lon + half_deg, lat - half_deg),
        (lon + half_deg, lat + half_deg),
        (lon - half_deg, lat + half_deg),
        (lon - half_deg, lat - half_deg),
    )


def from_context(ctx) -> AOI:
    """The AOI an engine context describes: the ring when drawn, else the square."""
    ring = getattr(ctx, "polygon", None)
    if ring:
        closed = tuple((float(lon), float(lat)) for lon, lat in ring)
        if closed[0] != closed[-1]:
            closed = closed + (closed[0],)
        return AOI(ring=closed, centre=(ctx.latitude, ctx.longitude), half_deg=ctx.half_deg, drawn=True)
    square = _square_ring(ctx.latitude, ctx.longitude, ctx.half_deg)
    return AOI(ring=square, centre=(ctx.latitude, ctx.longitude), half_deg=ctx.half_deg, drawn=False)


def load_site(site_path: str | os.PathLike | None = None) -> dict[str, Any] | None:
    """The site payload for this run, or None when the caller sent none."""
    path = site_path or os.getenv(SITE_ENV, "")
    if not path:
        return None
    try:
        payload = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return payload if isinstance(payload, dict) and payload else None


def apply_site(payload: dict[str, Any]):
    """Point `src.config` at the payload's site, keeping the console's other state."""
    from src import config as cfg

    polygon = payload.get("polygon") or None
    return cfg.set_target_site(
        lat=float(payload.get("lat", cfg.TARGET_LAT)),
        lon=float(payload.get("lon", cfg.TARGET_LON)),
        half_deg=float(payload.get("half_deg", cfg.HALF_DEG)),
        client=payload.get("client"),
        address=payload.get("address"),
        polygon=[(float(point[0]), float(point[1])) for point in polygon] if polygon else None,
    )


def prepare(site_path: str | os.PathLike | None = None) -> dict[str, Any]:
    """Build the console namespace: apply the run's site, bind `aoi`, `geometry`, `site`.

    A payload the engine refuses (a ring it cannot validate, a half-size out of
    range) is reported and skipped rather than killing the run: the snippet
    still runs, against the defaults, and says so on the first line.
    """
    from src import config as cfg

    payload = load_site(site_path)
    if payload:
        try:
            apply_site(payload)
        except (TypeError, ValueError) as exc:
            print(f"!! aoi: the drawn AOI could not be applied ({exc}) -- using the engine default")

    ctx = cfg.SiteContext.current()
    aoi = from_context(ctx)
    print(f"aoi · {aoi}")
    return {"__name__": "__main__", "aoi": aoi, "geometry": aoi, "site": ctx}
