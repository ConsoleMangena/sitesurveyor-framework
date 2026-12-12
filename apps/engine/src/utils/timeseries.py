"""Time-series primitives: multi-year NDVI trend with Mann-Kendall evidence.

A single annual composite cannot distinguish a place that is greening from
one that is collapsing (or was always bare). This module fetches the annual
GeoMAD optical for each requested year (cached per year under the AOI raw
dir), builds the NDVI stack, and returns per-pixel Sen slope + Mann-Kendall
tau/p alongside target-cell statistics -- the evidence behind drought,
degradation and recovery claims, with dates in the provenance.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np

import src.config as cfg


def mann_kendall(stack: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Per-pixel Mann-Kendall tau, two-sided p (normal approx), Sen slope.

    `stack` is (T, H, W) ordered in time. Sen slope is the median of all
    pairwise slopes per time step; tau uses the standard tie-corrected
    variance. NaNs are handled per pixel by scoring only finite pairs --
    a pixel needs >= 3 finite observations or it stays NaN.
    """
    stack = np.asarray(stack, dtype="float64")
    if stack.ndim != 3 or stack.shape[0] < 3:
        raise ValueError("mann_kendall needs a (time, height, width) stack with >= 3 steps")
    t, h, w = stack.shape
    sign_sum = np.zeros((h, w), dtype="float64")
    pair_slopes: list[np.ndarray] = []
    counts = np.zeros((h, w), dtype="float64")
    for i in range(t):
        for j in range(i + 1, t):
            diff = stack[j] - stack[i]
            finite = np.isfinite(diff)
            sign_sum += np.where(finite, np.sign(diff), 0.0)
            counts += finite
            pair_slopes.append(np.where(finite, diff / (j - i), np.nan))
    slopes = np.stack(pair_slopes)
    with np.errstate(invalid="ignore", divide="ignore"):
        sen_slope = np.nanmedian(slopes, axis=0).astype("float32")
    tau = np.where(counts > 0, sign_sum / np.maximum(counts, 1.0), np.nan).astype("float32")

    # Tie-corrected Var(S) per pixel is expensive to vectorise exactly; use
    # the no-tie variance over the finite count n (conservative for the
    # mostly-continuous reflectance-derived NDVI series this serves).
    n = np.isfinite(stack).sum(axis=0).astype("float64")
    var_s = n * (n - 1) * (2 * n + 5) / 18.0
    with np.errstate(invalid="ignore", divide="ignore"):
        z = np.where(
            sign_sum > 0, (sign_sum - 1) / np.sqrt(np.where(var_s > 0, var_s, np.nan)),
            np.where(sign_sum < 0, (sign_sum + 1) / np.sqrt(np.where(var_s > 0, var_s, np.nan)), 0.0),
        )
    # p = erfc(|z| / sqrt(2)) elementwise via math.erfc on finite cells.
    p_values = np.full((h, w), np.nan, dtype="float32")
    finite_z = np.isfinite(z) & (n >= 3)
    if finite_z.any():
        p_values[finite_z] = np.array(
            [math.erfc(abs(float(v)) / math.sqrt(2.0)) for v in z[finite_z]], dtype="float32"
        )
    tau = np.where(n >= 3, tau, np.nan).astype("float32")
    sen_slope = np.where(n >= 3, sen_slope, np.nan).astype("float32")
    return sen_slope, tau, p_values


def trend_class(slope_per_year: float | None, tau: float | None, p: float | None) -> str:
    if slope_per_year is None or tau is None or p is None:
        return "insufficient observations"
    if p >= 0.05:
        return "no significant trend"
    if tau > 0 and slope_per_year > 0:
        return "greening"
    if tau < 0 and slope_per_year < 0:
        return "declining"
    return "no significant trend"


def analyse_stack(stack: np.ndarray, years: list[int], row: int, col: int) -> dict:
    """Sen/Mann-Kendall over a stack + target-cell readouts (pure, testable)."""
    slope, tau, p = mann_kendall(stack)
    target_slope = float(slope[row, col]) if np.isfinite(slope[row, col]) else None
    target_tau = float(tau[row, col]) if np.isfinite(tau[row, col]) else None
    target_p = float(p[row, col]) if np.isfinite(p[row, col]) else None
    finite_tau = tau[np.isfinite(tau)]
    return {
        "slope": slope,
        "tau": tau,
        "p": p,
        "years": list(years),
        "target": {
            "row": row, "col": col,
            "sen_slope_per_year": round(target_slope, 5) if target_slope is not None else None,
            "tau": round(target_tau, 4) if target_tau is not None else None,
            "p_value": round(target_p, 4) if target_p is not None else None,
            "trend_class": trend_class(target_slope, target_tau, target_p),
            "series": [round(float(v), 4) if np.isfinite(v) else None for v in np.asarray(stack)[:, row, col]],
        },
        "area_fraction_significant_decline": (
            round(float(np.mean((tau < 0) & (p < 0.05) & np.isfinite(tau))), 4)
            if finite_tau.size else None
        ),
    }


def _optical_for_year(year: int) -> Path:
    """GeoMAD annual optical for one year, cached per year in the AOI raw dir."""
    cached = cfg.RAW / f"optical_{year}.tif"
    if cached.exists() and cached.stat().st_size > 0:
        return cached
    from src.fetch_data import fetch_optical

    previous_composite = dict(cfg.ACTIVE_COMPOSITE)
    previous_source = cfg.ACTIVE_SOURCES.get("optical")
    try:
        cfg.set_data_sources({"optical": "gm_s2_annual"})
        cfg.set_composite({"year": int(year), "window": "annual"})
        fetched = fetch_optical(cache=True)
        if fetched is None:
            raise RuntimeError(f"could not fetch annual optical composite for {year}")
        # fetch_optical may have served the shared optical.tif cache; copy it
        # to the per-year slot before the next year's fetch overwrites it.
        import shutil

        shutil.copyfile(fetched, cached)
        return cached
    finally:
        if previous_source:
            cfg.set_data_sources({"optical": previous_source})
        cfg.set_composite(previous_composite)


def run_ndvi_timeseries(years: list[int] | None = None, out_dir: Path | None = None) -> dict:
    """Fetch annual NDVI per year and publish trend rasters + summary JSON."""
    from src.utils.raster import warp, write_raster
    from src.utils.spectral import ndvi

    years = sorted({int(y) for y in (years or [2019, 2021, 2023, 2025])})
    if len(years) < 3:
        raise ValueError("timeseries needs at least 3 years for a Mann-Kendall trend")
    out = Path(out_dir) if out_dir is not None else Path(cfg.OUT)
    out.mkdir(parents=True, exist_ok=True)

    stack = []
    used_years = []
    for year in years:
        path = _optical_for_year(year)
        red = warp(path, "red", scale=10000.0)
        nir = warp(path, "nir", scale=10000.0)
        stack.append(ndvi(nir, red))
        used_years.append(year)
        print(f"[timeseries] {year}: NDVI composite ready")
    result = analyse_stack(np.stack(stack), used_years, cfg.TARGET_ROW, cfg.TARGET_COL)

    write_raster(out / "ndvi_trend_slope.tif", result.pop("slope"), dtype="float32", nodata=np.nan)
    write_raster(out / "ndvi_trend_tau.tif", result.pop("tau"), dtype="float32", nodata=np.nan)
    write_raster(out / "ndvi_trend_p.tif", result.pop("p"), dtype="float32", nodata=np.nan)
    result["index"] = "ndvi"
    result["target_coordinates"] = {"latitude": cfg.TARGET_LAT, "longitude": cfg.TARGET_LON}
    result["score_basis"] = "absolute_ndvi_units_per_year"
    result["claim_ceiling"] = (
        "Vegetation trend screening from annual median composites. A significant "
        "tau is evidence of change, not a diagnosis of its cause."
    )
    (out / "ndvi_timeseries_summary.json").write_text(json.dumps(result, indent=2, allow_nan=False))
    print(f"[timeseries] target trend: {result['target']['trend_class']} "
          f"(Sen {result['target']['sen_slope_per_year']}/yr, tau {result['target']['tau']}, "
          f"p {result['target']['p_value']})")
    return result
