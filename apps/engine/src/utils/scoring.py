"""Shared mineral scoring path: normalised evidence -> weighted index -> Jenks
classes -> ranked candidate targets.

Used by the engine (`src/engines/minerals.py`) and by the offline evaluation scripts
(`scripts/sensitivity.py`, `scripts/validate_screening.py`), so the numbers those
scripts report are the engine's own arithmetic, not a re-implementation of it.
"""

from __future__ import annotations

from collections.abc import Callable

import numpy as np

from src.utils.classification import classify_zones, find_candidate_sites, jenks_breaks
from src.utils.commodities import commodity_index
from src.utils.raster import robust_norm

#: WorldCover codes excluded from both the fit and the map.
WATER_CODE = 80
BUILTUP_CODE = 50


def normalise_evidence(raw_layers: dict[str, np.ndarray]) -> dict[str, np.ndarray]:
    """Robust-normalise (2nd-98th percentile clip) every finite evidence layer."""
    out: dict[str, np.ndarray] = {}
    for key, arr in raw_layers.items():
        if arr is None:
            continue
        a = np.asarray(arr)
        if not np.isfinite(a).any():
            continue
        out[key] = robust_norm(a)
    return out


def score_prospectivity(
    norm_layers: dict[str, np.ndarray],
    weights: dict[str, float],
    landcover: np.ndarray,
    *,
    target_row: int,
    target_col: int,
    min_class: int = 4,
    min_distance_m: float = 500.0,
    top_k: int = 8,
    border_margin_px: int = 25,
    proximity_weight: float = 0.03,
    k: int = 5,
    log: Callable[[str], None] | None = None,
) -> dict:
    """Weighted overlay -> Jenks classes -> ranked candidate targets.

    Returns a dict with the 0-100 `index`, the class `breaks`, the `classes` raster
    and the ranked `candidates` (the same rows the workbench's attribute dock shows).
    """
    index = commodity_index(norm_layers, weights)
    from src.utils.classification import apply_polygon_mask

    index = apply_polygon_mask(index)
    water_mask = landcover == WATER_CODE
    builtup_mask = landcover == BUILTUP_CODE

    valid = index[np.isfinite(index) & ~water_mask & ~builtup_mask]
    breaks = jenks_breaks(valid, k=k)
    if log:
        log(f"Natural breaks (k={k}): {[round(float(b), 1) for b in breaks]}")

    classes = classify_zones(index, breaks, water_mask=water_mask, builtup_mask=builtup_mask)
    candidates = find_candidate_sites(
        index,
        classes,
        min_class=min_class,
        min_distance_m=min_distance_m,
        top_k=top_k,
        target_row=target_row,
        target_col=target_col,
        border_margin_px=border_margin_px,
        proximity_weight=proximity_weight,
    )
    from src.utils.sensitivity import overlay_sensitivity

    sensitivity = overlay_sensitivity(norm_layers, weights, index)
    return {"index": index, "breaks": breaks, "classes": classes,
            "candidates": candidates, "sensitivity": sensitivity}
