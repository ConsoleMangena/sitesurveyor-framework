"""
SiteSurveyor AI — Central Configuration & Dynamic AOI Context
=============================================================
All site parameters, dynamic AOI definitions, automatic UTM zone CRS projection,
grid extents, and AHP model weights are managed here.
"""
from __future__ import annotations

import hashlib
import os
import sys
import types as _types
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from pathlib import Path

# Configure PROJ data paths before importing rasterio/pyproj
import pyproj.datadir
proj_dir = pyproj.datadir.get_data_dir()
os.environ["PROJ_DATA"] = proj_dir
os.environ["PROJ_LIB"] = proj_dir

import numpy as np
from dotenv import load_dotenv
from pyproj import Transformer
from rasterio.crs import CRS
from rasterio.transform import from_origin

load_dotenv()

# --- Paths ---
ROOT = Path(__file__).resolve().parents[1]

# Render's container filesystem is ephemeral: anything written under /app is discarded on
# every deploy and restart, which took the deliverable maps, the KMZ files and the
# executive report with it. SITESURVEYOR_STATE_DIR points the survey cache and the
# published outputs at a mounted disk instead. Unset, it is the repository root, so local
# runs and the test suite keep working exactly as before.
_state_override = os.getenv("SITESURVEYOR_STATE_DIR", "").strip()
STATE_DIR = Path(_state_override).expanduser() if _state_override else ROOT
DATA_DIR = STATE_DIR / "data"
RAW_BASE = DATA_DIR / "raw"
EXTERNAL = DATA_DIR / "external"
OUT = STATE_DIR / "outputs"
for d in (RAW_BASE, EXTERNAL, OUT):
    d.mkdir(parents=True, exist_ok=True)

# --- API ---
WCS_URL = "https://ows.digitalearth.africa/wcs"
# The catalogue is what tells us which Sentinel-2 scenes exist in a season and how cloudy
# each one is; WCS then delivers the pixels. Without it a composite would be built by
# guessing dates and counting 404s.
STAC_URL = "https://explorer.digitalearth.africa/stac/search"
API_KEY = (
    os.getenv("DEAFRICA_SANDBOX_API_KEY")
    or os.getenv("DE_AFRICA_TOKEN")
    or os.getenv("DE_AFRICA_API_KEY")
    or ""
)

HEADERS = {
    "User-Agent": "SiteSurveyorAI/2.0",
}
if API_KEY:
    HEADERS["Authorization"] = f"Bearer {API_KEY}"
    HEADERS["x-api-key"] = API_KEY

# --- User-set DE Africa token (Settings page / per-workspace worker runs) ---
_ENV_API_KEY = API_KEY
_TOKEN_SOURCE = "env" if API_KEY else "none"


def token_source() -> str:
    """Where the active DE Africa token came from: env | user | none."""
    return _TOKEN_SOURCE


def set_api_token(token: str | None) -> str:
    """Install a user-supplied DE Africa token; empty/None restores the env key.

    Returns the source now active. The worker applies a workspace's token
    for one claimed run and restores the env key afterwards, so tokens never
    leak across workspaces sharing one worker process.
    """
    global API_KEY, _TOKEN_SOURCE
    value = (token or "").strip()
    if value:
        API_KEY = value
        HEADERS["Authorization"] = f"Bearer {value}"
        HEADERS["x-api-key"] = value
        _TOKEN_SOURCE = "user"
    else:
        API_KEY = _ENV_API_KEY
        if _ENV_API_KEY:
            HEADERS["Authorization"] = f"Bearer {_ENV_API_KEY}"
            HEADERS["x-api-key"] = _ENV_API_KEY
            _TOKEN_SOURCE = "env"
        else:
            HEADERS.pop("Authorization", None)
            HEADERS.pop("x-api-key", None)
            _TOKEN_SOURCE = "none"
    return _TOKEN_SOURCE

# --- Branding & Grid Base Constants ---
ANALYST = "Eineva Labs"
BRAND_COLOR = "#D14141"
CELL = 30.0  # metres

# Limit GDAL block cache to prevent greedy RAM consumption on constrained containers (512MB RAM)
os.environ.setdefault("GDAL_CACHEMAX", "32")
# Instruct glibc to promptly return freed heap pages back to the Linux OS kernel
os.environ.setdefault("MALLOC_TRIM_THRESHOLD_", "65536")

# Map render buffers scale with the square of this: a survey peaks at >500 MB of
# process memory with maps at 120 dpi, tripping the 512 MB Linux cgroup limit on Starter tier.
# At 90 dpi on-screen clarity is pristine while memory footprint drops by >44%.
MAP_DPI = int(os.getenv("MAP_DPI", "90"))

# --- Water Model Weights (AHP) ---
WATER_WEIGHTS = {
    "lineament_density": 0.26,
    "slope": 0.18,
    "twi": 0.18,
    "landcover_infiltration": 0.12,
    "drainage_density": 0.10,
    "rainfall": 0.08,
    "ndvi": 0.08,
}

# --- Mineral Model Weights (AHP) ---
# Gold is shear-hosted, so the gravity product that belongs here is the horizontal
# gradient (density contacts) rather than the residual, which says how dense the rock
# is and not where it is broken. minerals.py only puts the gravity layers into the
# overlay when the raster declares itself a measured survey; a modelled or unverified
# grid is withheld and the index renormalises over the weight that remains. That share
# has to stay below 1 - MIN_WEIGHT_COVERAGE (0.4) or withholding it would push every
# cell under the coverage floor and refuse the whole survey.
MINERAL_WEIGHTS = {
    "lineament_density": 0.24,
    "lineament_intersections": 0.17,
    "iron_oxide": 0.12,
    "hydroxyl_clay": 0.12,
    "ferrous_mafic": 0.12,
    "gravity_gradient": 0.10,
    "relative_relief": 0.07,
    "endowment": 0.06,
}

# --- Soil & Land Model Weights (AHP) ---
SOIL_WEIGHTS = {
    "erosion_risk":   0.25,
    "soil_moisture":  0.20,
    "vegetation":     0.18,
    "landcover":      0.15,
    "wetness":        0.12,
    "rainfall":       0.10,
}

# --- Hazard & Environmental Risk Weights (AHP) ---
HAZARD_WEIGHTS = {
    "flood_inundation": 0.30,
    "slope_failure":    0.20,
    "erosion_washout":  0.20,
    "wildfire_fuel":    0.15,
    "drought_stress":   0.15,
}

# --- Screening Depth Model ---
# Two questions a crew asks before it mobilises: how deep is the water, and how deep is
# the soil before solid rock. Neither is measured from orbit; both are read off the same
# 30 m DEM the indices use, so every report calls them estimates and names the method.
# These are the calibration knobs; the reasoning lives in src/utils/depth.py.
DEPTH_MODEL = {
    # A cell counts as valley floor once its D8 catchment reaches this many 30 m cells.
    # The threshold has to clear first-order rills: on this low-relief craton a single
    # 30 m cell in a narrow hollow is not a local base level, and if it counts as one,
    # every valley-floor candidate comes back at the same shallow depth and the column
    # says nothing. At ~2.25 km² of rising ground behind it, the valley is a valley.
    "channel_catchment_cells": 2500,
    # Water table: depth below surface = floor + ratio x height above the channel floor.
    # The dry-season ratio carries the drawdown between the November rains and the May low.
    "groundwater_wet_floor_m": 1.0,
    "groundwater_wet_ratio": 0.30,
    "groundwater_dry_floor_m": 3.0,
    "groundwater_dry_ratio": 0.70,
    "groundwater_max_m": 60.0,
    # Seasonally saturated land keeps its wet-season table at or near the surface.
    "wetland_wet_max_m": 0.5,
    "wetland_dry_max_m": 3.0,
    # Overburden bands: (upper slope limit in degrees, landform, cover metres low, high).
    "overburden_bands": [
        (3.0, "Valley floor and alluvial flat", 4.0, 12.0),
        (8.0, "Lower slope and colluvial apron", 2.0, 6.0),
        (15.0, "Mid-slope residual mantle", 1.0, 3.0),
        (float("inf"), "Crest, ridge and scarp", 0.0, 1.0),
    ],
    # Ground this broken has been stripped of mantle, so the band moves one step thinner.
    "dissected_relief_m": 10.0,
    # The first hole has to prove the contact, so it goes this far past the cover.
    "test_hole_penetration_m": 3.0,
    # Method ladders: (depth limit in metres, what that depth needs on site).
    "borehole_reads": [
        (5.0, "Hand-dug well or sand point"),
        (30.0, "Hand-pump borehole"),
        (float("inf"), "Rig-drilled cased borehole"),
    ],
    "sampling_reads": [
        (4.0, "Hand-excavated test pit"),
        (20.0, "Truck-mounted auger rig"),
        (float("inf"), "Wireline or diamond core rig"),
    ],
}

# ESA WorldCover class names, so a candidate row can say what stands on the ground
# rather than leaving the crew with a code.
LANDCOVER_NAMES = {
    10: "Trees",
    20: "Shrubland",
    30: "Grassland",
    40: "Cropland",
    50: "Built-up",
    60: "Bare ground",
    70: "Snow and ice",
    80: "Water body",
    90: "Wetland",
    95: "Mangrove",
    100: "Moss and lichen",
}

# --- Selectable Input Sources ---
# Elevation and land cover qualify because their alternative coverages are interchangeable at
# the engine level: one band, same units, same class scheme. Optical qualifies on one condition
# only -- the fetch asks WCS for the five analysis bands BY NAME, so a product swap cannot
# renumber them. That condition is what lets Landsat in alongside Sentinel-2: both publish the
# five bands the engines read, at reflectance x10000 on the same 30 m analysis grid, and none of
# them reads a red-edge band, so Landsat's narrower layout scores the same part of the spectrum.
# What each optical product publishes at this survey area: the year stamps that return pixels,
# the windows that can be built from it, and the agency the pixels belong to. The spans were read
# off the live service rather than a product page, because a year a coverage does not answer for
# is a 404 in the middle of a survey. One source of truth: the registry options are derived from
# this table, so an entry here is an option and the two cannot drift.
OPTICAL_PRODUCTS: dict[str, dict] = {
    "gm_s2_annual": {
        "label": "Sentinel-2 Annual GeoMAD (median composite)",
        "years": (2019, 2025),
        "windows": ("annual",),
        "credit": "Copernicus Sentinel-2",
        "family": "Sentinel-2",
    },
    # Not a mosaic: the fetch pulls the clearest scenes inside the window from the catalogue and
    # medians them itself, which is what makes a season available at all.
    "s2_l2a": {
        "label": "Sentinel-2 L2A (clear-scene composite)",
        "years": (2019, 2026),
        "windows": ("annual", "dry", "wet"),
        "credit": "Copernicus Sentinel-2",
        "family": "Sentinel-2",
    },
    # Three generations of Landsat, and each answers for a different span of years: 2015 is a
    # valid stamp for Landsat 8 and a 404 for Landsat 5-7, so the year control has to follow the
    # coverage rather than offer the union of all of them.
    "gm_ls8_ls9_annual": {
        "label": "Landsat 8-9 Annual GeoMAD (median composite)",
        "years": (2021, 2025),
        "windows": ("annual",),
        "credit": "USGS/NASA Landsat",
        "family": "Landsat",
    },
    "gm_ls8_annual": {
        "label": "Landsat 8 Annual GeoMAD (median composite)",
        "years": (2013, 2020),
        "windows": ("annual",),
        "credit": "USGS/NASA Landsat",
        "family": "Landsat",
    },
    "gm_ls5_ls7_annual": {
        "label": "Landsat 5-7 Annual GeoMAD (median composite)",
        "years": (1984, 2012),
        "windows": ("annual",),
        "credit": "USGS/NASA Landsat",
        "family": "Landsat",
    },
}

DATA_SOURCES: dict[str, dict] = {
    "dem": {
        "label": "Elevation model",
        "layer": "dem",
        "default": "dem_cop_30",
        "options": {
            "dem_cop_30": "Copernicus DEM 30 m",
            "dem_srtm": "SRTM 30 m",
            "nasadem": "NASA DEM 30 m",
        },
    },
    "landcover": {
        "label": "Land cover map",
        "layer": "landcover",
        "default": "esa_worldcover_2021",
        "options": {
            "esa_worldcover_2021": "ESA WorldCover 2021",
            "esa_worldcover_2020": "ESA WorldCover 2020",
        },
    },
    # The menu is the product table, so the sandbox can never offer a coverage the composite
    # controls have no serving entry for. Sentinel-2 first because the model is calibrated on it.
    "optical": {
        "label": "Optical source",
        "layer": "optical",
        "default": "gm_s2_annual",
        "options": {cid: p["label"] for cid, p in OPTICAL_PRODUCTS.items()},
    },
}

# The window the optical layer aggregates over. Both settings belong to the chosen coverage, not
# to the engine: Landsat 5-7 stops where Sentinel-2 starts, and a GeoMAD mosaic publishes exactly
# one median per year with no seasonal slice, so the same control is a valid request for one
# source and a guaranteed 404 for another.
COMPOSITE_WINDOWS: dict[str, str] = {
    "annual": "Full year",
    "dry": "Dry season",
    "wet": "Wet season",
}
DEFAULT_COMPOSITE: dict[str, object] = {"year": 2023, "window": "annual"}

ACTIVE_COMPOSITE: dict[str, object] = dict(DEFAULT_COMPOSITE)

ACTIVE_SOURCES: dict[str, str] = {k: v["default"] for k, v in DATA_SOURCES.items()}

# The inputs a caller cannot choose: one coverage each, pinned in fetch_data.fetch_all.
# Listed so the API, the sandbox and every report can name what produced a score instead of
# leaving it implied -- a reader who knows the vegetation maths runs on the optical composite
# this run selected, over the window it selected, can judge the number; one who does not, cannot.
FIXED_SOURCES: dict[str, str] = {
    "alos": "ALOS PALSAR 2007 L-band mosaic",
    "wofs": "Water Observations from Space, Landsat all-time summary",
    "rainfall": "CHIRPS monthly rainfall, 24-month mean",
    "crop_mask": "Digital Earth Africa cropland extent",
    "fc_ls": "Digital Earth Africa Landsat fractional-cover annual summary",
}

# --- Dynamic AOI state ----------------------------------------------------
# The AOI used to live in ~25 module globals that `set_target_site()` mutated,
# which made two surveys in one process corrupt each other (see
# tests/test_site_isolation.py). The state now lives in a ContextVar-backed
# dict: every thread/async context sees its own copy, `cfg.TARGET_LAT` and
# friends resolve through the module class below, and an immutable
# `SiteContext` snapshot can be captured, carried into a job, and re-activated
# on the worker thread that runs it. Legacy callers that read/write `cfg.X`
# keep working unchanged; new code should prefer `SiteContext`.
_DEFAULT_TARGET_LON: float = 29.84597927542165
_DEFAULT_TARGET_LAT: float = -19.50487490194389
_DEFAULT_HALF_DEG: float = 0.12
# Neutral defaults on purpose: a real person's name and street address used to be baked
# into these and published on the public dossier of every instance, including installs
# that never ran a survey of that property.
DEFAULT_CLIENT: str = "Site Survey"
DEFAULT_CLIENT_ADDRESS: str = "Property location not specified"

#: Hard ceiling on grid cells per AOI. At 30 m a 0.5-degree half-size AOI is
#: already ~14M cells; beyond this the engines run out of RAM mid-survey rather
#: than answering, so refuse up front with a message the caller can act on.
MAX_GRID_CELLS = 16_000_000

_STATE_NAMES = frozenset({
    "TARGET_LON", "TARGET_LAT", "HALF_DEG", "UTM_ZONE", "EPSG", "BBOX_WGS84",
    "LOCAL_CRS", "TO_LOCAL", "TO_WGS", "TO_6933", "XMIN", "XMAX", "YMIN", "YMAX",
    "WIDTH", "HEIGHT", "TRANSFORM", "TARGET_X", "TARGET_Y", "TARGET_COL", "TARGET_ROW",
    "CLIENT", "CLIENT_ADDRESS", "RAW", "AOI_SLUG", "OUT", "POLYGON",
    "ACTIVE_SOURCES", "ACTIVE_COMPOSITE", "ACTIVE_CONSTRAINTS",
    "WATER_WEIGHTS", "MINERAL_WEIGHTS", "SOIL_WEIGHTS", "HAZARD_WEIGHTS",
    "CELL", "ROOT", "STATE_DIR", "DATA_DIR", "RAW_BASE", "EXTERNAL", "MAP_DPI",
})

#: Category -> state key carrying its (weighted-overlay) weights.
WEIGHT_STATE_KEYS = {
    "water": "WATER_WEIGHTS",
    "minerals": "MINERAL_WEIGHTS",
    "soil": "SOIL_WEIGHTS",
    "hazard": "HAZARD_WEIGHTS",
}

#: Exclusion constraints a caller can switch on per category. These *exclude*
#: cells (nodata in the index) rather than merely down-weighting them: a
#: floodway or open-water cell must not average away against benign slope.
CONSTRAINT_OPTIONS: dict[str, tuple[str, ...]] = {
    "water": ("open_water", "wetland", "very_steep", "builtup"),
    "minerals": ("open_water", "builtup"),
    "soil": ("open_water", "wetland", "builtup"),
    "hazard": ("open_water", "floodway", "very_steep"),
}

#: Named weight presets, as multipliers over the calibrated defaults. A preset
#: is data, not code paths: the sandbox and the API resolve it to absolute
#: weights so a run records exactly the numbers it used.
WEIGHT_PRESETS: dict[str, dict] = {
    "balanced": {
        "label": "Balanced (calibrated defaults)",
        "description": "The engine's published weights, unchanged.",
        "multipliers": {},
    },
    "structure_first": {
        "label": "Structure first",
        "description": "Leans harder on lineaments/intersections for water and minerals.",
        "multipliers": {
            "water": {"lineament_density": 1.6, "drainage_density": 1.3},
            "minerals": {"lineament_density": 1.4, "lineament_intersections": 1.4},
        },
    },
    "rainfall_first": {
        "label": "Rainfall & moisture first",
        "description": "Leans on rainfall/moisture evidence over structure.",
        "multipliers": {
            "water": {"rainfall": 1.8, "twi": 1.3, "lineament_density": 0.6},
            "soil": {"rainfall": 1.6, "soil_moisture": 1.3},
            "hazard": {"drought_stress": 1.4, "flood_inundation": 0.8},
        },
    },
    "conservative_hazard": {
        "label": "Conservative hazard",
        "description": "Raises flood and slope-failure stakes so risky ground cannot hide.",
        "multipliers": {
            "hazard": {"flood_inundation": 1.5, "slope_failure": 1.4, "erosion_washout": 1.2},
        },
    },
}

# Populated at the bottom of the module, before any external code runs.
_DEFAULT_STATE: dict = {}
_STATE_VAR: ContextVar = ContextVar("sitesurveyor_site_state", default={})
_DEFAULT_WEIGHTS: dict[str, dict[str, float]] = {}


def _state_dict() -> dict:
    state = _STATE_VAR.get() or _DEFAULT_STATE
    followed = _follow_workspace(state)
    if followed is not state:
        # Kept, not recomputed per attribute read: this context is now working
        # in that workspace until something binds another.
        _STATE_VAR.set(followed)
    return followed


def _follow_workspace(state: dict) -> dict:
    """Re-point a state's folders at the workspace this context is bound to.

    A hosted engine serves several workspaces from one process, and the live
    state was derived for whichever one loaded it last. Directories are the only
    part that must move: the AOI, the weights and the client identity are the
    analyst's, not the tenant's. Returns `state` itself when nothing changes, so
    the common case stays a plain lookup.
    """
    from src.api import tenancy

    workspace = tenancy.current()
    if state.get("WORKSPACE") == workspace:
        return state

    directories = state_dirs()
    moved = dict(state)
    moved.update(directories)
    moved["WORKSPACE"] = workspace
    # The site's own folders sit inside the base, so they move with it --
    # otherwise this workspace's survey would write into the last one's box.
    previous_state_dir = state.get("STATE_DIR")
    raw = state.get("RAW")
    if isinstance(raw, Path):
        moved["RAW"] = directories["RAW_BASE"] / raw.name
    out = state.get("OUT")
    if isinstance(out, Path):
        try:
            moved["OUT"] = directories["STATE_DIR"] / out.relative_to(previous_state_dir)
        except (ValueError, TypeError):
            moved["OUT"] = out  # a caller-chosen directory stays where it was put
    return moved


def _mutable_state() -> dict:
    """This context's own state dict, copied-on-write from the shared default."""
    state = _STATE_VAR.get()
    if not state or state is _DEFAULT_STATE:
        state = _copy_state(_DEFAULT_STATE if not state else state)
        _STATE_VAR.set(state)
    return state


def _copy_state(state: dict) -> dict:
    copied = dict(state)
    for key in ("ACTIVE_SOURCES", "ACTIVE_COMPOSITE", "ACTIVE_CONSTRAINTS",
                "WATER_WEIGHTS", "MINERAL_WEIGHTS", "SOIL_WEIGHTS", "HAZARD_WEIGHTS"):
        value = copied.get(key)
        if isinstance(value, dict):
            copied[key] = dict(value)
    return copied


class _ConfigModule(_types.ModuleType):
    """Routes state attribute access to the current context's state dict."""

    def __getattribute__(self, name):
        if name in _STATE_NAMES:
            state = _state_dict()
            if name in state:
                return state[name]
            raise AttributeError(name)
        return super().__getattribute__(name)

    def __setattr__(self, name, value):
        if name in _STATE_NAMES:
            _mutable_state()[name] = value
            return
        super().__setattr__(name, value)

    def __delattr__(self, name):
        if name in _STATE_NAMES:
            _mutable_state().pop(name, None)
            try:
                super().__delattr__(name)
            except AttributeError:
                pass
            return
        super().__delattr__(name)


def _state_property(name: str) -> property:
    def fget(self):
        state = _state_dict()
        if name in state:
            return state[name]
        raise AttributeError(name)

    def fset(self, value):
        _mutable_state()[name] = value

    def fdel(self):
        _mutable_state().pop(name, None)

    return property(fget, fset, fdel)


# Data descriptors on the module class: besides serving attribute access for
# anyone who goes through the descriptor protocol, their presence is what
# makes pytest's monkeypatch trust `getattr` for the old value instead of
# re-reading the module __dict__ (where state names deliberately do not live).
for _state_name in _STATE_NAMES:
    setattr(_ConfigModule, _state_name, _state_property(_state_name))
del _state_name


#: Where the engine keeps per-workspace working directories. A hosted engine
#: serves several tenants from one container, and they must not read each
#: other's rasters; a desktop sidecar keeps `local` at the historical roots so
#: existing data and the Files panel do not move under it.
WORKSPACES_ROOT = STATE_DIR / "workspaces"


def state_dirs() -> dict:
    """This workspace's data, raw, external and output directories."""
    from src.api import tenancy

    workspace = tenancy.current()
    if not workspace or workspace == tenancy.LOCAL_WORKSPACE:
        return {
            "STATE_DIR": STATE_DIR, "DATA_DIR": DATA_DIR,
            "RAW_BASE": RAW_BASE, "EXTERNAL": EXTERNAL, "OUT": STATE_DIR / "outputs",
        }
    root = WORKSPACES_ROOT / workspace
    return {
        "STATE_DIR": root, "DATA_DIR": root / "data",
        "RAW_BASE": root / "data" / "raw", "EXTERNAL": root / "data" / "external",
        "OUT": root / "outputs",
    }


def _fallback_previous() -> dict:
    from src.api import tenancy

    return {
        "ROOT": ROOT, **state_dirs(), "WORKSPACE": tenancy.current(),
        "CELL": 30.0, "MAP_DPI": MAP_DPI,
        "ACTIVE_SOURCES": {k: v["default"] for k, v in DATA_SOURCES.items()},
        "ACTIVE_COMPOSITE": dict(DEFAULT_COMPOSITE),
        "ACTIVE_CONSTRAINTS": {c: () for c in CONSTRAINT_OPTIONS},
        "WATER_WEIGHTS": dict(WATER_WEIGHTS), "MINERAL_WEIGHTS": dict(MINERAL_WEIGHTS),
        "SOIL_WEIGHTS": dict(SOIL_WEIGHTS), "HAZARD_WEIGHTS": dict(HAZARD_WEIGHTS),
    }


def _derive_state(
    lat: float,
    lon: float,
    half_deg: float,
    client: str | None,
    address: str | None,
    polygon=None,
    job_id: str | None = None,
    isolate_outputs: bool = False,
    previous: dict | None = None,
    raw_dir=None,
    out_dir=None,
) -> dict:
    """Pure derivation of a complete AOI state dict (no globals touched)."""
    prev = previous if previous is not None else _fallback_previous()
    cell = float(prev.get("CELL") or 30.0)

    from src.utils.geometry import polygon_bbox, polygon_centroid, validate_polygon

    ring = validate_polygon(polygon)
    lat_f, lon_f, half_f = float(lat), float(lon), float(half_deg)
    if ring is not None:
        bbox = polygon_bbox(ring)
        lon_f, lat_f = polygon_centroid(ring)
        half_f = max(bbox[2] - bbox[0], bbox[3] - bbox[1]) / 2.0 or half_f
    else:
        bbox = (lon_f - half_f, lat_f - half_f, lon_f + half_f, lat_f + half_f)

    if not (-90.0 <= lat_f <= 90.0 and -180.0 <= lon_f <= 180.0):
        raise ValueError(f"target ({lat_f}, {lon_f}) is outside valid lon/lat ranges")
    if not (0.0 < half_f <= 5.0):
        raise ValueError("half_deg must be in (0, 5]")

    # Automatic UTM zone: 6-degree zones, 326xx north / 327xx south. Above 80N
    # or below 84S the projection distorts badly; warn rather than refuse, the
    # caller asked for this AOI knowingly (see set_target_site docstring).
    if abs(lat_f) > 80.0:
        import warnings
        warnings.warn(
            f"AOI at latitude {lat_f} is outside the valid UTM range (84S-80N); "
            "consider a polar stereographic CRS before running.",
            stacklevel=3,
        )
    zone_number = int(np.floor((lon_f + 180.0) / 6.0)) + 1
    epsg_code = (32700 + zone_number) if lat_f < 0 else (32600 + zone_number)

    local_crs = CRS.from_epsg(epsg_code)
    to_local = Transformer.from_crs("EPSG:4326", f"EPSG:{epsg_code}", always_xy=True)
    to_wgs = Transformer.from_crs(f"EPSG:{epsg_code}", "EPSG:4326", always_xy=True)
    to_6933 = Transformer.from_crs("EPSG:4326", "EPSG:6933", always_xy=True)

    _lon = [bbox[0], bbox[2], bbox[2], bbox[0]]
    _lat = [bbox[1], bbox[1], bbox[3], bbox[3]]
    _x, _y = to_local.transform(_lon, _lat)
    xmin = float(np.floor(min(_x) / cell) * cell)
    xmax = float(np.ceil(max(_x) / cell) * cell)
    ymin = float(np.floor(min(_y) / cell) * cell)
    ymax = float(np.ceil(max(_y) / cell) * cell)
    width = int(round((xmax - xmin) / cell))
    height = int(round((ymax - ymin) / cell))
    if width * height > MAX_GRID_CELLS:
        raise ValueError(
            f"AOI grid {width}x{height} ({width*height/1e6:.1f}M cells at {cell:.0f} m) "
            f"exceeds the {MAX_GRID_CELLS/1e6:.0f}M-cell limit; shrink half_deg or draw a tighter polygon"
        )
    transform = from_origin(xmin, ymax, cell, cell)
    target_x, target_y = to_local.transform(lon_f, lat_f)

    lat_h = 'S' if lat_f < 0 else 'N'
    lon_h = 'E' if lon_f >= 0 else 'W'
    slug = f"{abs(lat_f):.2f}{lat_h}_{abs(lon_f):.2f}{lon_h}"
    geometry = repr((bbox, cell, epsg_code, ring)).encode("ascii")
    cache_key = hashlib.sha256(geometry).hexdigest()[:20]

    raw_base = Path(prev.get("RAW_BASE") or state_dirs()["RAW_BASE"])
    raw = Path(raw_dir) if raw_dir is not None else raw_base / f"{slug}_{cache_key}"
    raw.mkdir(parents=True, exist_ok=True)

    state_dir = Path(prev.get("STATE_DIR") or state_dirs()["STATE_DIR"])
    if out_dir is not None:
        out = Path(out_dir)
    elif job_id or isolate_outputs:
        # Per-AOI (and optionally per-job) deliverables: two sites can no
        # longer publish over each other's summary.json (the second xfail in
        # tests/test_site_isolation.py).
        out = state_dir / "outputs" / f"{slug}_{cache_key[:12]}"
        if job_id:
            out = out / job_id
    else:
        out = prev.get("OUT") or (state_dir / "outputs")
    Path(out).mkdir(parents=True, exist_ok=True)

    state = dict(prev)
    state.update({
        "TARGET_LAT": lat_f, "TARGET_LON": lon_f, "HALF_DEG": half_f,
        "UTM_ZONE": zone_number, "EPSG": epsg_code, "BBOX_WGS84": bbox,
        "LOCAL_CRS": local_crs, "TO_LOCAL": to_local, "TO_WGS": to_wgs, "TO_6933": to_6933,
        "XMIN": xmin, "XMAX": xmax, "YMIN": ymin, "YMAX": ymax,
        "WIDTH": width, "HEIGHT": height, "TRANSFORM": transform,
        "TARGET_X": float(target_x), "TARGET_Y": float(target_y),
        "TARGET_COL": int((float(target_x) - xmin) / cell),
        "TARGET_ROW": int((ymax - float(target_y)) / cell),
        # Each call describes a complete run: omitted identity restores the
        # neutral defaults, never the previous sequential survey's client.
        "CLIENT": (client or "").strip() or DEFAULT_CLIENT,
        "CLIENT_ADDRESS": (address or "").strip() or DEFAULT_CLIENT_ADDRESS,
        "RAW": raw, "AOI_SLUG": slug, "OUT": Path(out), "POLYGON": ring,
        "CELL": cell,
    })
    for key in ("ACTIVE_SOURCES", "ACTIVE_COMPOSITE", "ACTIVE_CONSTRAINTS",
                "WATER_WEIGHTS", "MINERAL_WEIGHTS", "SOIL_WEIGHTS", "HAZARD_WEIGHTS"):
        if isinstance(state.get(key), dict):
            state[key] = dict(state[key])
    return state


def _state_for_context(ctx: "SiteContext") -> dict:
    prev = _state_dict()
    state = _derive_state(
        ctx.latitude, ctx.longitude, ctx.half_deg, ctx.client, ctx.address,
        polygon=ctx.polygon, job_id=ctx.job_id, isolate_outputs=ctx.isolate_outputs,
        previous=prev, raw_dir=ctx.raw_dir, out_dir=ctx.out_dir,
    )
    if ctx.raw_base is not None:
        state["RAW_BASE"] = Path(ctx.raw_base)
    if ctx.state_dir is not None:
        state["STATE_DIR"] = Path(ctx.state_dir)
    if ctx.root is not None:
        state["ROOT"] = Path(ctx.root)
    sources = check_data_sources(ctx.sources or None)
    state["ACTIVE_SOURCES"] = sources
    state["ACTIVE_COMPOSITE"] = check_composite(ctx.composite or None, sources)
    state["ACTIVE_CONSTRAINTS"] = check_constraints(ctx.constraints or None)
    weights = ctx.weights or {}
    for category, attr in WEIGHT_STATE_KEYS.items():
        chosen = weights.get(category)
        state[attr] = dict(chosen) if chosen else dict(state.get(attr) or _DEFAULT_WEIGHTS.get(category, {}))
    return state


@dataclass(frozen=True)
class SiteContext:
    """Immutable snapshot of one survey's site + model choices.

    Capture it on the request thread, carry it into the job queue, and
    `activate()` it on the worker thread: the engines keep reading
    `src.config`, but each context sees only its own state dict.
    """

    latitude: float
    longitude: float
    half_deg: float = 0.12
    polygon: tuple | None = None
    client: str | None = None
    address: str | None = None
    sources: dict = field(default_factory=dict)
    composite: dict = field(default_factory=dict)
    weights: dict = field(default_factory=dict)
    constraints: dict = field(default_factory=dict)
    job_id: str | None = None
    isolate_outputs: bool = False
    raw_dir: Path | None = None
    out_dir: Path | None = None
    raw_base: Path | None = None
    state_dir: Path | None = None
    root: Path | None = None

    def __post_init__(self) -> None:
        from src.utils.geometry import validate_polygon
        object.__setattr__(self, "polygon", validate_polygon(self.polygon))
        object.__setattr__(self, "sources", dict(self.sources or {}))
        object.__setattr__(self, "composite", dict(self.composite or {}))
        object.__setattr__(self, "weights", {k: dict(v) for k, v in (self.weights or {}).items()})
        object.__setattr__(self, "constraints", {
            k: tuple(v) for k, v in (self.constraints or {}).items()
        })

    # -- derived views (no engine state touched) --
    @property
    def bbox_wgs84(self) -> tuple[float, float, float, float]:
        if self.polygon:
            from src.utils.geometry import polygon_bbox
            return polygon_bbox(self.polygon)
        h = self.half_deg
        return (self.longitude - h, self.latitude - h, self.longitude + h, self.latitude + h)

    @property
    def slug(self) -> str:
        lat_h = 'S' if self.latitude < 0 else 'N'
        lon_h = 'E' if self.longitude >= 0 else 'W'
        return f"{abs(self.latitude):.2f}{lat_h}_{abs(self.longitude):.2f}{lon_h}"

    @property
    def cache_key(self) -> str:
        zone = int(np.floor((self.longitude + 180.0) / 6.0)) + 1
        epsg = (32700 + zone) if self.latitude < 0 else (32600 + zone)
        geometry = repr((self.bbox_wgs84, 30.0, epsg, self.polygon)).encode("ascii")
        return hashlib.sha256(geometry).hexdigest()[:20]

    def raw_path(self, base: Path | None = None) -> Path:
        if self.raw_dir is not None:
            return Path(self.raw_dir)
        return (base or self.raw_base or RAW_BASE) / f"{self.slug}_{self.cache_key}"

    def out_path(self, base: Path | None = None) -> Path:
        if self.out_dir is not None:
            return Path(self.out_dir)
        root = Path(base or self.state_dir or STATE_DIR) / "outputs" / f"{self.slug}_{self.cache_key[:12]}"
        return root / self.job_id if self.job_id else root

    def to_dict(self) -> dict:
        return {
            "latitude": self.latitude, "longitude": self.longitude, "half_deg": self.half_deg,
            "polygon": [list(p) for p in self.polygon] if self.polygon else None,
            "client": self.client, "address": self.address,
            "sources": dict(self.sources), "composite": dict(self.composite),
            "weights": {k: dict(v) for k, v in self.weights.items()},
            "constraints": {k: list(v) for k, v in self.constraints.items()},
            "job_id": self.job_id, "isolate_outputs": self.isolate_outputs,
            "bbox_wgs84": list(self.bbox_wgs84), "slug": self.slug, "cache_key": self.cache_key,
        }

    @classmethod
    def from_point(cls, latitude: float, longitude: float, half_deg: float = 0.12, **kwargs) -> "SiteContext":
        return cls(latitude=float(latitude), longitude=float(longitude), half_deg=float(half_deg), **kwargs)

    @classmethod
    def current(cls) -> "SiteContext":
        s = _state_dict()
        return cls(
            latitude=s["TARGET_LAT"], longitude=s["TARGET_LON"], half_deg=s["HALF_DEG"],
            polygon=s.get("POLYGON"), client=s.get("CLIENT"), address=s.get("CLIENT_ADDRESS"),
            sources=dict(s.get("ACTIVE_SOURCES") or {}),
            composite=dict(s.get("ACTIVE_COMPOSITE") or {}),
            weights={c: dict(s[a]) for c, a in WEIGHT_STATE_KEYS.items() if isinstance(s.get(a), dict)},
            constraints={k: tuple(v) for k, v in (s.get("ACTIVE_CONSTRAINTS") or {}).items()},
            raw_dir=s.get("RAW"), out_dir=s.get("OUT"),
            raw_base=s.get("RAW_BASE"), state_dir=s.get("STATE_DIR"), root=s.get("ROOT"),
        )

    @contextmanager
    def activate(self):
        token = _STATE_VAR.set(_state_for_context(self))
        try:
            yield self
        finally:
            _STATE_VAR.reset(token)

    def apply(self) -> None:
        """Install this context in the current thread/context (API handlers)."""
        _STATE_VAR.set(_state_for_context(self))


def set_target_site(
    lat: float = _DEFAULT_TARGET_LAT,
    lon: float = _DEFAULT_TARGET_LON,
    half_deg: float = 0.12,
    client: str | None = None,
    address: str | None = None,
    polygon=None,
    job_id: str | None = None,
    isolate_outputs: bool = False,
) -> SiteContext:
    """Point this context at a target site and re-derive the analysis grid.

    Args:
        lat/lon: Target in decimal degrees. With `polygon`, these only name
            the proximity centre when omitted -- the bbox comes from the ring.
        half_deg: Half-size of the square AOI in degrees (default 0.12, ~13 km).
        polygon: Optional WGS84 ring [(lon, lat), ...]; scores and candidates
            are masked to the ring, the grid still covers its bbox.
        job_id / isolate_outputs: Namespace deliverables per AOI (and per job)
            instead of the shared outputs dir -- used by the worker and the
            workbench API so sequential sites cannot overwrite each other's
            summaries.
    """
    state = _derive_state(
        lat, lon, half_deg, client, address,
        polygon=polygon, job_id=job_id, isolate_outputs=isolate_outputs,
        previous=_state_dict(),
    )
    _STATE_VAR.set(state)
    return SiteContext.current()


def clear_target_site() -> None:
    """Return the live AOI and client identity to the neutral defaults.

    ``set_target_site`` restores neutral identity defaults when client or address is
    omitted, so sequential surveys cannot retain another client's metadata. Wiping the
    data has to replace it, or the next report would stamp this client's name on an
    instance that now holds no data about them at all.
    """
    set_target_site(client=DEFAULT_CLIENT, address=DEFAULT_CLIENT_ADDRESS)


# --- weights & constraints ---------------------------------------------------

def check_weights(payload: dict | None) -> dict[str, dict[str, float]]:
    """Validate a {category: {layer: weight}} payload against the registries."""
    if not payload:
        return {}
    chosen: dict[str, dict[str, float]] = {}
    for category, weights in payload.items():
        attr = WEIGHT_STATE_KEYS.get(category)
        if attr is None:
            raise ValueError(f"unknown weight category '{category}'; choose from {', '.join(WEIGHT_STATE_KEYS)}")
        known = _DEFAULT_WEIGHTS.get(category) or _state_dict().get(attr) or {}
        if not isinstance(weights, dict):
            raise ValueError(f"weights for '{category}' must be an object of layer: weight")
        cleaned: dict[str, float] = {}
        for key, value in weights.items():
            if key not in known:
                raise ValueError(f"'{key}' is not a {category} evidence layer; choose from {', '.join(sorted(known))}")
            try:
                number = float(value)
            except (TypeError, ValueError) as exc:
                raise ValueError(f"weight for {category}.{key} is not a number") from exc
            if not (0.0 <= number <= 1.0) or number != number:  # NaN check included
                raise ValueError(f"weight for {category}.{key} must be between 0 and 1")
            cleaned[key] = number
        if cleaned and sum(cleaned.values()) <= 0:
            raise ValueError(f"weights for '{category}' must sum to more than zero")
        chosen[category] = cleaned
    return chosen


def set_weights(payload: dict | None) -> dict[str, dict[str, float]]:
    """Replace this context's weights for the categories given (validated)."""
    chosen = check_weights(payload)
    if chosen:
        state = _mutable_state()
        for category, weights in chosen.items():
            state[WEIGHT_STATE_KEYS[category]] = dict(weights)
    return {c: dict(_state_dict()[a]) for c, a in WEIGHT_STATE_KEYS.items()}


def reset_weights() -> dict[str, dict[str, float]]:
    state = _mutable_state()
    for category, attr in WEIGHT_STATE_KEYS.items():
        state[attr] = dict(_DEFAULT_WEIGHTS[category])
    return {c: dict(state[a]) for c, a in WEIGHT_STATE_KEYS.items()}


def resolved_preset(name: str) -> dict[str, dict[str, float]]:
    """Absolute weights for a named preset (multipliers over the defaults)."""
    preset = WEIGHT_PRESETS.get(name)
    if preset is None:
        raise ValueError(f"unknown weight preset '{name}'; choose from {', '.join(WEIGHT_PRESETS)}")
    out: dict[str, dict[str, float]] = {}
    for category, attr in WEIGHT_STATE_KEYS.items():
        base = dict(_DEFAULT_WEIGHTS[category])
        for key, multiplier in (preset.get("multipliers") or {}).get(category, {}).items():
            if key in base:
                base[key] *= float(multiplier)
        total = sum(base.values()) or 1.0
        out[category] = {k: v / total for k, v in base.items()}
    return out


def check_constraints(payload: dict | None) -> dict[str, tuple[str, ...]]:
    """Validate {category: [constraint names]} against CONSTRAINT_OPTIONS."""
    chosen = {c: () for c in CONSTRAINT_OPTIONS}
    for key, value in (payload or {}).items():
        if key not in CONSTRAINT_OPTIONS:
            raise ValueError(f"unknown constraint category '{key}'; choose from {', '.join(CONSTRAINT_OPTIONS)}")
        names = [str(v) for v in (value or [])]
        unknown = [n for n in names if n not in CONSTRAINT_OPTIONS[key]]
        if unknown:
            raise ValueError(
                f"unknown {key} constraint(s) {unknown}; choose from {', '.join(CONSTRAINT_OPTIONS[key])}"
            )
        chosen[key] = tuple(dict.fromkeys(names))
    return chosen


def set_constraints(payload: dict | None) -> dict[str, tuple[str, ...]]:
    state = _mutable_state()
    state["ACTIVE_CONSTRAINTS"] = check_constraints(payload)
    return dict(state["ACTIVE_CONSTRAINTS"])


def target_block(lat: float, lon: float, half_deg: float) -> dict:
    """Describe the AOI a survey ran over, from its parameters alone.

    Computed from the arguments rather than read back out of the module globals above,
    because another caller may have re-pointed those mid-run: a REST threadpool and a
    job worker both publish this block beside a finished score, and a block naming the
    wrong bbox would mislabel results a reader cannot check.
    """
    zone = int((lon + 180.0) // 6.0) + 1
    epsg = (32700 + zone) if lat < 0 else (32600 + zone)
    block = {
        "latitude": lat,
        "longitude": lon,
        "half_deg": half_deg,
        "cell_m": _state_dict().get("CELL", CELL),
        "bbox_wgs84": [lon - half_deg, lat - half_deg, lon + half_deg, lat + half_deg],
        "utm_zone": f"{zone}{'S' if lat < 0 else 'N'}",
        "epsg": epsg,
        "crs": f"EPSG:{epsg}",
    }
    polygon = _state_dict().get("POLYGON")
    if polygon:
        block["polygon"] = [list(point) for point in polygon]
        lons = [p[0] for p in polygon]
        lats = [p[1] for p in polygon]
        block["bbox_wgs84"] = [min(lons), min(lats), max(lons), max(lats)]
    return block


def check_data_sources(sources: dict[str, str] | None) -> dict[str, str]:
    """Validate a selection against DATA_SOURCES and return the complete choice set.

    Rejects anything outside the registry rather than passing a bad coverageid through to
    WCS, where it would surface as a download failure several layers away from the choice
    that caused it. Layers the caller leaves out come back as their defaults rather than as
    whatever the previous survey selected: a request should describe the run it produces in
    full, or a report would state a source nobody asked for.
    """
    chosen = {key: spec["default"] for key, spec in DATA_SOURCES.items()}
    for key, value in (sources or {}).items():
        spec = DATA_SOURCES.get(key)
        if spec is None:
            raise ValueError(
                f"unknown data source '{key}'; selectable layers are "
                f"{', '.join(sorted(DATA_SOURCES))}"
            )
        if value not in spec["options"]:
            raise ValueError(
                f"'{value}' is not an available {spec['label'].lower()}; choose one of "
                f"{', '.join(spec['options'])}"
            )
        chosen[key] = value
    return chosen


def set_data_sources(sources: dict[str, str] | None) -> dict[str, str]:
    """Point the selectable input layers at the requested DEA coverages."""
    chosen = check_data_sources(sources)
    _mutable_state()["ACTIVE_SOURCES"] = dict(chosen)
    return chosen


def clear_data_sources() -> None:
    """Restore every selectable layer to the coverage the model is calibrated on."""
    state = _mutable_state()
    state["ACTIVE_SOURCES"] = {k: v["default"] for k, v in DATA_SOURCES.items()}
    state["ACTIVE_COMPOSITE"] = dict(DEFAULT_COMPOSITE)


def composite_months(window: str, lat: float | None = None) -> list[int]:
    """Months inside a composite window, ordered, with the seasons read by hemisphere.

    Dry and wet are properties of the site's climate calendar, not of the northern one: at
    Gweru the rain falls Nov-Apr, so a "wet season" composite asked for in Europe would be
    built from this side's dry months and labelled the opposite of what it measures.
    """
    if window == "annual":
        return list(range(1, 13))
    lat = _state_dict()["TARGET_LAT"] if lat is None else lat
    dry = [5, 6, 7, 8, 9, 10] if lat < 0 else [11, 12, 1, 2, 3, 4]
    wet = [11, 12, 1, 2, 3, 4] if lat < 0 else [5, 6, 7, 8, 9, 10]
    # Ordered so the wrapped half of a season runs continuously across the new year.
    return dry if window == "dry" else wet


def optical_serves(source: str) -> dict:
    """The years and windows an optical coverage publishes: ``years`` is a closed range."""
    return OPTICAL_PRODUCTS[source]


def optical_years(source: str) -> list[int]:
    """Every composite year the selected optical coverage answers a GetCoverage for."""
    lo, hi = optical_serves(source)["years"]
    return list(range(lo, hi + 1))


def optical_credit(source: str) -> str:
    """Who to thank for the optical pixels, for anywhere a report cites its inputs.

    Optical is the one layer with more than one agency behind it, and crediting Copernicus for
    a Landsat median is a false attribution on a document someone signs off on.
    """
    return OPTICAL_PRODUCTS[source]["credit"]


def check_composite(composite: dict | None, sources: dict[str, str] | None = None) -> dict:
    """Validate a composite window against the optical source that has to serve it.

    Returns the complete choice set, so a request that names only a year still says out loud
    which season it was computed over. A year nobody asked for is inherited from the default
    and clamped into what the chosen coverage publishes -- a Landsat 5-7 survey of 2023 is not
    a request anyone made, whereas 2023 spelled out in a payload is, and gets answered with the
    span the product has rather than a median silently fetched from a different decade.
    """
    if sources is None:
        sources = _state_dict()["ACTIVE_SOURCES"]
    optical = sources.get("optical", _state_dict()["ACTIVE_SOURCES"]["optical"])
    served = optical_serves(optical)
    lo, hi = served["years"]
    name = DATA_SOURCES["optical"]["options"][optical]

    year = int(DEFAULT_COMPOSITE["year"])
    chosen = {"year": min(max(year, lo), hi), "window": DEFAULT_COMPOSITE["window"]}
    for key, value in (composite or {}).items():
        if key == "year":
            try:
                value = int(value)
            except (TypeError, ValueError):
                raise ValueError(f"composite year {value!r} is not a year")
            if not lo <= value <= hi:
                raise ValueError(
                    f"{name} publishes no {value} composite; this coverage serves {lo}-{hi}"
                )
        elif key == "window":
            if value not in COMPOSITE_WINDOWS:
                raise ValueError(
                    f"'{value}' is not a composite window; choose one of {', '.join(COMPOSITE_WINDOWS)}"
                )
            if value not in served["windows"]:
                raise ValueError(
                    f"{name} publishes only {' and '.join(served['windows'])} composites -- "
                    f"there is no {value} slice to fetch. Sentinel-2 L2A is the source that ships "
                    "scene dates, and seasons are built from those."
                )
        else:
            raise ValueError(f"unknown composite setting '{key}'; the window takes year and window")
        chosen[key] = value
    return chosen


def set_composite(composite: dict | None, sources: dict[str, str] | None = None) -> dict:
    chosen = check_composite(composite, sources)
    _mutable_state()["ACTIVE_COMPOSITE"] = dict(chosen)
    return chosen


def composite_signature(source: str | None = None, composite: dict | None = None) -> str:
    """The one string that names an optical run: product, year and window together.

    Stored in the provenance sidecar, because a cached raster chosen by coverage alone cannot
    tell a 2023 annual median from a 2024 dry season -- and a score computed from the wrong
    one of those looks exactly like a score computed from the right one.
    """
    state = _state_dict()
    source = state["ACTIVE_SOURCES"]["optical"] if source is None else source
    composite = state["ACTIVE_COMPOSITE"] if composite is None else composite
    return f"{source} {composite['year']} {composite['window']}"


def composite_label(signature: str) -> str:
    """Human wording for a signature, for anywhere a report quotes the input."""
    parts = signature.split()
    if len(parts) != 3:
        return signature
    source, year, window = parts
    base = DATA_SOURCES["optical"]["options"].get(source, source)
    if window == "annual":
        return f"{base}, {year}"
    return f"{base}, {window} season {year}"



def source_labels(sources: dict[str, str] | None = None) -> dict[str, str]:
    """Coverage id -> registry display name, for the places that quote a source to a person."""
    chosen = _state_dict()["ACTIVE_SOURCES"] if sources is None else sources
    return {
        key: DATA_SOURCES[key]["options"][value]
        for key, value in chosen.items()
        if DATA_SOURCES.get(key) and value in DATA_SOURCES[key]["options"]
    }


# Capture the literal calibrated weights before the module class swap routes
# attribute access through the state dict, then build the default state.
_DEFAULT_WEIGHTS = {
    "water": dict(WATER_WEIGHTS),
    "minerals": dict(MINERAL_WEIGHTS),
    "soil": dict(SOIL_WEIGHTS),
    "hazard": dict(HAZARD_WEIGHTS),
}
_DEFAULT_STATE = _derive_state(
    _DEFAULT_TARGET_LAT, _DEFAULT_TARGET_LON, _DEFAULT_HALF_DEG,
    DEFAULT_CLIENT, DEFAULT_CLIENT_ADDRESS, previous=None,
)
_STATE_VAR = ContextVar("sitesurveyor_site_state", default=_DEFAULT_STATE)
sys.modules[__name__].__class__ = _ConfigModule

# Initialize default AOI on import (Gweru, Zimbabwe)
set_target_site()
