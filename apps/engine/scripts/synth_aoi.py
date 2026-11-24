"""Shared synthetic AOI builder for the offline evaluation scripts.

Writes the same synthetic coverages the engine test-suite uses (DEM, landcover,
ALOS backscatter, Sentinel-2-style optical bands) into a temporary per-AOI cache,
optionally with a Gaussian alteration/backscatter halo at known pixels so a
validation run has ground truth to score against. Returns the injected sites as
pixel coordinates.

Used by scripts/sensitivity.py, scripts/benchmark.py and scripts/validate_screening.py.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

# rasterio's wheel does not always find proj.db on Windows; point PROJ at pyproj's
# bundled database before anything imports rasterio.crs.
import pyproj.datadir  # noqa: E402

os.environ.setdefault("PROJ_LIB", pyproj.datadir.get_data_dir())
os.environ.setdefault("PROJ_DATA", pyproj.datadir.get_data_dir())

import src.config as cfg  # noqa: E402

_CFG_ATTRS = (
    "OUT", "RAW", "RAW_BASE", "AOI_SLUG", "TARGET_LAT", "TARGET_LON", "HALF_DEG",
    "WIDTH", "HEIGHT", "TRANSFORM", "LOCAL_CRS", "EPSG", "UTM_ZONE",
    "BBOX_WGS84", "TARGET_ROW", "TARGET_COL", "CLIENT", "CLIENT_ADDRESS",
    "XMIN", "XMAX", "YMIN", "YMAX", "TO_LOCAL", "TO_WGS", "TO_6933",
    "TARGET_X", "TARGET_Y",
)


class synth_aoi:
    """Context manager: point cfg at a temp state dir with synthetic rasters."""

    def __init__(
        self,
        state_dir: str | Path,
        lat: float = -19.5,
        lon: float = 29.8,
        half_deg: float = 0.04,
        seed: int = 11,
        anomaly_sites: list[tuple[float, float]] | None = None,
    ) -> None:
        self.state_dir = Path(state_dir)
        self.lat = lat
        self.lon = lon
        self.half_deg = half_deg
        self.seed = seed
        self.anomaly_sites = anomaly_sites or []
        self.truth_pixels: list[tuple[int, int]] = []
        self._saved: dict[str, object] = {}

    def __enter__(self):
        import rasterio
        from scipy.ndimage import gaussian_filter

        state = self.state_dir
        (state / "outputs").mkdir(parents=True, exist_ok=True)
        self._saved = {name: getattr(cfg, name) for name in _CFG_ATTRS}
        cfg.OUT = state / "outputs"
        cfg.RAW_BASE = state / "raw"
        cfg.set_target_site(self.lat, self.lon, half_deg=self.half_deg,
                            client="Synthetic", address="evaluation")

        rng = np.random.default_rng(self.seed)
        height, width = cfg.HEIGHT, cfg.WIDTH

        def field(smooth: float) -> np.ndarray:
            return gaussian_filter(rng.normal(size=(height, width)), smooth)

        # Optional ground truth at each requested pixel: a regional backscatter
        # ridge in the SAR (drives the lineament layers, weight 0.41), a modest
        # hill in the DEM, and an alteration halo in the optical bands.
        yy, xx = np.indices((height, width))
        bump = np.zeros((height, width), dtype="float64")
        ridge = np.zeros((height, width), dtype="float64")
        for frac_r, frac_c in self.anomaly_sites:
            r = int(round(frac_r * (height - 1)))
            c = int(round(frac_c * (width - 1)))
            self.truth_pixels.append((r, c))
            # Point halo: wide enough to survive the 17-pixel lineament kernel
            # and the detrend sampling, but kept inside the valid reflectance
            # range so no band clips to nodata.
            bump += 2.5 * np.exp(-(((yy - r) ** 2 + (xx - c) ** 2) / (2 * 10.0 ** 2)))
            # Elongated ridge (~3.6 km x ~0.5 km at 30 m cells): its two long
            # flanks are exactly what the Hough lineament detector locks onto.
            ridge += np.exp(-(((yy - r) ** 2) / (2 * 60.0 ** 2)
                              + ((xx - c) ** 2) / (2 * 8.0 ** 2)))

        def write(name, arrays, dtype, descriptions=None, nodata=None):
            with rasterio.open(
                cfg.RAW / name, "w", driver="GTiff", height=height, width=width,
                count=len(arrays), dtype=dtype, crs=cfg.LOCAL_CRS, transform=cfg.TRANSFORM,
                nodata=nodata,
            ) as dst:
                for i, arr in enumerate(arrays, start=1):
                    dst.write(arr.astype(dtype), i)
                    if descriptions:
                        dst.set_band_description(i, descriptions[i - 1])

        write("dem.tif", [1200 + 120 * field(12) + 150 * ridge + 60 * bump], "float32")

        landcover = np.full((height, width), 30, dtype="uint8")
        landcover[: int(height * 0.08), :] = 80   # water
        landcover[-int(height * 0.08):, :] = 50   # built-up
        write("landcover.tif", [landcover], "uint8")

        alos = np.abs(field(10)) * 100 + 2500 * ridge + 400 * bump
        write("alos.tif", [alos, alos * 0.6 + np.abs(field(5)) * 40], "float32")

        blue = np.clip(0.08 + 0.02 * field(5) - 0.03 * bump, 0, 1)
        red = np.clip(blue + 0.18 + 0.06 * np.abs(field(4)) + 0.06 * bump, 0, 1)
        nir = np.clip(red + 0.25 * np.clip(0.2 + 0.25 * field(10), 0, 1) + 0.1 - 0.10 * bump, 0, 1)
        swir1 = np.clip(0.25 + 0.08 * field(6) + 0.15 * bump, 0, 1)
        swir2 = np.clip(0.18 + 0.06 * field(7) - 0.06 * bump, 0, 1)
        write("optical.tif",
              [b * 10000 for b in (blue, red, nir, swir1, swir2)], "uint16",
              descriptions=["blue", "red", "nir", "swir_1", "swir_2"], nodata=0)
        return self

    def __exit__(self, *exc):
        for name, value in self._saved.items():
            setattr(cfg, name, value)
        return False


def build_truthless_aoi(state_dir, lat: float = -19.5, lon: float = 29.8,
                       half_deg: float = 0.04, seed: int = 11) -> "synth_aoi":
    """Synthetic AOI without injected anomalies (sensitivity / benchmark runs)."""
    return synth_aoi(state_dir, lat=lat, lon=lon, half_deg=half_deg, seed=seed,
                     anomaly_sites=None)


def compute_evidence_layers() -> tuple[dict[str, np.ndarray], np.ndarray]:
    """Run the engine's own evidence-layer pipeline (steps 1-4 of the minerals
    engine) over the active synthetic AOI. Returns (raw_layers, landcover).

    Endowment is deliberately NaN: the engine only applies the deposit-decay layer
    within 50 km of Golden Quarry, and a validation AOI must not inherit that bias.
    """
    from rasterio.warp import Resampling

    from src.utils.lineaments import (
        detect_lineaments, extract_edges, lineament_density, lineament_intersections,
    )
    from src.utils.raster import warp
    from src.utils.spectral import (
        ferrous_index, hydroxyl_index, iron_oxide_index, ndvi, residual_index,
    )
    from src.utils.terrain import local_relief, slope_degrees, terrain_hillshade

    dem = warp(cfg.RAW / "dem.tif", 1)
    lc = warp(cfg.RAW / "landcover.tif", 1, resampling=Resampling.nearest)
    alos_hv = warp(cfg.RAW / "alos.tif", 2)

    blue = warp(cfg.RAW / "optical.tif", "blue", scale=10000.0)
    red = warp(cfg.RAW / "optical.tif", "red", scale=10000.0)
    nir = warp(cfg.RAW / "optical.tif", "nir", scale=10000.0)
    swir1 = warp(cfg.RAW / "optical.tif", "swir_1", scale=10000.0)
    swir2 = warp(cfg.RAW / "optical.tif", "swir_2", scale=10000.0)

    hs = terrain_hillshade(dem)
    edges = extract_edges(alos_hv, hs)
    segments = detect_lineaments(edges, threshold=25, min_length_px=30, line_gap_px=5,
                                 min_length_meters=600.0)
    valid = np.isfinite(alos_hv) & np.isfinite(hs)
    lin_dens = lineament_density(segments, kernel_radius_px=17, valid_mask=valid)
    inter_dens, _ = lineament_intersections(segments, min_angle_diff=20.0,
                                            kernel_radius_px=17, valid_mask=valid)

    ndvi_arr = ndvi(nir, red)
    iron_res = residual_index(iron_oxide_index(red, blue), ndvi_arr, deg=2)
    hyd_res = residual_index(hydroxyl_index(swir1, swir2), ndvi_arr, deg=2)
    fer_res = residual_index(ferrous_index(swir1, nir), ndvi_arr, deg=2)

    slope = slope_degrees(dem)
    relief = np.abs(local_relief(dem))

    endowment = np.full((cfg.HEIGHT, cfg.WIDTH), np.nan, dtype="float32")

    layers = {
        "lineament_density": lin_dens,
        "lineament_intersections": inter_dens,
        "iron_oxide": iron_res,
        "hydroxyl_clay": hyd_res,
        "ferrous_mafic": fer_res,
        "relative_relief": relief,
        "endowment": endowment,
    }
    return layers, lc
