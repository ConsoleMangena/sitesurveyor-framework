"""
XYZ map-tile rendering: any engine GeoTIFF as styled PNG tiles.

The raster is warped to Web Mercator on demand with a `WarpedVRT` and the
requested tile window is read at tile resolution, colorised through a
matplotlib colormap, and positioned on a transparent 256×256 canvas.
Default contrast bounds are robust percentiles over a downsampled read,
cached per file mtime so panning doesn't recompute them.
"""

from __future__ import annotations

import math
from pathlib import Path

import matplotlib
import numpy as np
import rasterio
from PIL import Image
from rasterio.enums import Resampling
from rasterio.vrt import WarpedVRT

TILE_PX = 256
WORLD_M = 2 * math.pi * 6378137.0  # Web Mercator world size in metres

_PREVIEW_PX = 512
_stats_cache: dict[tuple[str, float], tuple[float, float]] = {}

DEFAULT_CMAP = "viridis"


def tile_bounds_3857(z: int, x: int, y: int) -> tuple[float, float, float, float]:
    """Left, bottom, right, top of an XYZ tile in EPSG:3857 metres."""
    n = 2.0**z
    left = (x / n - 0.5) * WORLD_M
    right = ((x + 1) / n - 0.5) * WORLD_M
    top = (0.5 - y / n) * WORLD_M
    bottom = (0.5 - (y + 1) / n) * WORLD_M
    return left, bottom, right, top


def resolve_band(src, band) -> int:
    """Band index (1-based) from an int or a band description name."""
    if isinstance(band, str):
        names = list(src.descriptions or ())
        if band not in names:
            raise LookupError(
                f"{src.name} has no band named '{band}' -- it carries "
                f"{', '.join(n for n in names if n) or 'no band names'}"
            )
        return names.index(band) + 1
    index = int(band)
    if not 1 <= index <= src.count:
        raise LookupError(f"band {index} out of range 1..{src.count}")
    return index


def percentile_bounds(path: Path, clip: tuple[float, float] = (2.0, 98.0), band=1) -> tuple[float, float]:
    """Robust (vmin, vmax) from a downsampled overview; cached per mtime."""
    key = (str(path), path.stat().st_mtime, str(band))
    cached = _stats_cache.get(key)
    if cached is not None:
        return cached

    with rasterio.open(path) as src:
        scale = min(1.0, _PREVIEW_PX / max(src.height, src.width))
        out_h = max(1, round(src.height * scale))
        out_w = max(1, round(src.width * scale))
        band_arr = src.read(resolve_band(src, band), out_shape=(out_h, out_w), masked=True)
        band = band_arr
    # The mask carries nodata; fill it away before percentiles so sentinel
    # values like -9999 cannot stretch the contrast range.
    values = np.asarray(np.ma.filled(band, np.nan), dtype=np.float64)
    values = values[np.isfinite(values)]
    if values.size == 0:
        return (0.0, 1.0)
    vmin, vmax = (float(v) for v in np.percentile(values, clip))
    if not vmin < vmax:
        vmax = vmin + 1.0
    if len(_stats_cache) > 64:
        _stats_cache.clear()
    _stats_cache[key] = (vmin, vmax)
    return vmin, vmax


def layer_stats(path: Path, band=1, bins: int = 24) -> dict:
    """Summary statistics + histogram for one band, from a downsampled read."""
    with rasterio.open(path) as src:
        scale = min(1.0, _PREVIEW_PX / max(src.height, src.width))
        out_h = max(1, round(src.height * scale))
        out_w = max(1, round(src.width * scale))
        arr = src.read(resolve_band(src, band), out_shape=(out_h, out_w), masked=True)
    values = np.asarray(np.ma.filled(arr, np.nan), dtype="float64")
    values = values[np.isfinite(values)]
    if values.size == 0:
        return {"min": None, "max": None, "mean": None, "std": None,
                "count": 0, "histogram": [], "edges": []}
    counts, edges = np.histogram(values, bins=bins)
    return {
        "min": round(float(values.min()), 6),
        "max": round(float(values.max()), 6),
        "mean": round(float(values.mean()), 6),
        "std": round(float(values.std()), 6),
        "count": int(values.size),
        "histogram": [int(c) for c in counts],
        "edges": [round(float(e), 6) for e in edges],
    }


def colormap(name: str):
    try:
        return matplotlib.colormaps[name]
    except KeyError:
        return matplotlib.colormaps[DEFAULT_CMAP]


def _tile_window(path: Path, z: int, x: int, y: int, band=1):
    """Read one band's tile window. Returns (masked array, off_x, off_y) or None."""
    left, bottom, right, top = tile_bounds_3857(z, x, y)
    with rasterio.open(path) as src:
        band_index = resolve_band(src, band)
        with WarpedVRT(src, crs="EPSG:3857", resampling=Resampling.bilinear) as vrt:
            tile_left_px = (left - vrt.transform.c) / vrt.transform.a
            tile_top_px = (top - vrt.transform.f) / vrt.transform.e
            # tile pixels per VRT pixel: the tile spans (right-left) metres,
            # the VRT pixel is |a| metres wide (square in Mercator).
            scale = TILE_PX * abs(vrt.transform.a) / (right - left)
            span_w = TILE_PX / scale
            span_h = TILE_PX / scale

            win_left = max(0.0, tile_left_px)
            win_top = max(0.0, tile_top_px)
            win_right = min(float(vrt.width), tile_left_px + span_w)
            win_bottom = min(float(vrt.height), tile_top_px + span_h)
            if win_right <= win_left or win_bottom <= win_top:
                return None

            from rasterio.windows import Window

            window = Window(win_left, win_top, win_right - win_left, win_bottom - win_top)
            out_w = max(1, round((win_right - win_left) * scale))
            out_h = max(1, round((win_bottom - win_top) * scale))
            band_arr = vrt.read(
                band_index,
                window=window,
                out_shape=(out_h, out_w),
                masked=True,
                resampling=Resampling.bilinear,
            )
    off_x = round((win_left - tile_left_px) * scale)
    off_y = round((win_top - tile_top_px) * scale)
    return band_arr, off_x, off_y


def render_tile(
    path: Path,
    z: int,
    x: int,
    y: int,
    cmap_name: str = DEFAULT_CMAP,
    clip: tuple[float, float] = (2.0, 98.0),
    band=1,
    vmin: float | None = None,
    vmax: float | None = None,
) -> bytes | None:
    """Render one tile. Returns PNG bytes, or None for an empty (all-transparent) tile.

    `band` is a 1-based index or a band description name; explicit
    `vmin`/`vmax` override the percentile stretch (the layer tree's
    min/max fields) and are validated by the caller to keep vmin < vmax.
    """
    if vmin is None or vmax is None:
        p_lo, p_hi = percentile_bounds(path, clip, band=band)
        vmin = p_lo if vmin is None else vmin
        vmax = p_hi if vmax is None else vmax
    got = _tile_window(path, z, x, y, band)
    if got is None:
        return None
    band_arr, off_x, off_y = got
    rgba = colorize(band_arr, cmap_name, float(vmin), float(vmax))
    if rgba is None:
        return None
    canvas = np.zeros((TILE_PX, TILE_PX, 4), dtype=np.uint8)
    out_h, out_w = rgba.shape[:2]
    paste_h = min(out_h, TILE_PX - off_y)
    paste_w = min(out_w, TILE_PX - off_x)
    if paste_h <= 0 or paste_w <= 0:
        return None
    canvas[off_y : off_y + paste_h, off_x : off_x + paste_w] = rgba[:paste_h, :paste_w]
    return _png(canvas)


def render_rgb_tile(
    path: Path,
    z: int,
    x: int,
    y: int,
    bands: tuple = ("red", "green", "blue"),
    clip: tuple[float, float] = (2.0, 98.0),
) -> bytes | None:
    """True-colour tile from three named bands of one raster (optical.tif)."""
    if len(bands) != 3:
        raise ValueError("an RGB composite needs exactly three bands")
    canvas = np.zeros((TILE_PX, TILE_PX, 4), dtype=np.uint8)
    any_pixels = False
    for channel, band in enumerate(bands):
        got = _tile_window(path, z, x, y, band)
        if got is None:
            return None
        band_arr, off_x, off_y = got
        vmin, vmax = percentile_bounds(path, clip, band=band)
        values = np.asarray(band_arr, dtype="float64")
        finite = np.isfinite(values) & ~np.ma.getmaskarray(band_arr)
        if not finite.any():
            continue
        normalized = np.clip((np.where(finite, values, vmin) - vmin) / max(vmax - vmin, 1e-9), 0.0, 1.0)
        channel_img = (normalized * 255).astype(np.uint8)
        h, w = channel_img.shape
        paste_h = min(h, TILE_PX - off_y)
        paste_w = min(w, TILE_PX - off_x)
        if paste_h <= 0 or paste_w <= 0:
            continue
        region = canvas[off_y : off_y + paste_h, off_x : off_x + paste_w]
        region[..., channel] = channel_img[:paste_h, :paste_w]
        alpha = (finite[:paste_h, :paste_w] * 255).astype(np.uint8)
        region[..., 3] = np.maximum(region[..., 3], alpha)
        canvas[off_y : off_y + paste_h, off_x : off_x + paste_w] = region
        any_pixels = True
    if not any_pixels:
        return None
    return _png(canvas)


def colorize(
    band: np.ma.MaskedArray,
    cmap_name: str,
    vmin: float,
    vmax: float,
) -> np.ndarray | None:
    """Masked band → (h, w, 4) uint8 RGBA. None when there is no valid pixel."""
    valid = ~np.ma.getmaskarray(band)
    if not valid.any():
        return None
    values = np.asarray(band, dtype=np.float64)
    finite = np.isfinite(values) & valid
    normalized = np.zeros(values.shape, dtype=np.float64)
    if vmax > vmin:
        normalized[finite] = np.clip((values[finite] - vmin) / (vmax - vmin), 0.0, 1.0)
    cmap = colormap(cmap_name)
    out = np.zeros(values.shape + (4,), dtype=np.uint8)
    out[finite] = (cmap(normalized[finite]) * 255).astype(np.uint8)
    out[..., 3] = np.where(finite, out[..., 3], 0)
    return out


def _png(rgba: np.ndarray) -> bytes:
    import io

    buffer = io.BytesIO()
    Image.fromarray(rgba, mode="RGBA").save(buffer, format="PNG")
    return buffer.getvalue()


def empty_tile() -> bytes:
    """A fully transparent 256×256 tile — the 'nothing here' answer."""
    return _png(np.zeros((TILE_PX, TILE_PX, 4), dtype=np.uint8))
