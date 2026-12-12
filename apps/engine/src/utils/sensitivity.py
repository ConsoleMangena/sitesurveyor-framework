"""Weight sensitivity for weighted overlays.

Every composite score in this engine is a weighted linear combination of
normalised evidence, renormalised per pixel. A single number ("76/100") hides
how much that number depends on the weights being exactly right. This module
measures it the honest way: perturb each weight by +/-50% (one at a time),
recompute the overlay on a deterministic subsample of pixels, and report the
Spearman rank correlation against the unperturbed index. A layer whose
perturbation barely moves the ranking is carrying little information; a
composite whose ranking collapses under perturbation should not be quoted
to one decimal place.

The subsample is a fixed-stride flattening of the finite pixels -- no RNG,
so the same inputs always produce the same report (reproducibility contract).
"""
from __future__ import annotations

import numpy as np


def _ranks(values: np.ndarray) -> np.ndarray:
    order = np.argsort(values, kind="mergesort")
    ranks = np.empty(len(values), dtype="float64")
    ranks[order] = np.arange(len(values), dtype="float64")
    # Average ranks for ties so constant stretches do not inflate correlation.
    sorted_values = values[order]
    i = 0
    n = len(values)
    while i < n:
        j = i + 1
        while j < n and sorted_values[j] == sorted_values[i]:
            j += 1
        if j > i + 1:
            ranks[order[i:j]] = (i + j - 1) / 2.0
        i = j
    return ranks


def spearman(a: np.ndarray, b: np.ndarray) -> float:
    """Spearman rank correlation of two finite 1-D arrays (0.0 if degenerate)."""
    a = np.asarray(a, dtype="float64")
    b = np.asarray(b, dtype="float64")
    finite = np.isfinite(a) & np.isfinite(b)
    if int(finite.sum()) < 3:
        return 0.0
    ra, rb = _ranks(a[finite]), _ranks(b[finite])
    ra -= ra.mean()
    rb -= rb.mean()
    denom = float(np.sqrt((ra * ra).sum() * (rb * rb).sum()))
    if denom == 0.0:
        return 0.0
    return float((ra * rb).sum() / denom)


def _overlay_flat(layers: dict[str, np.ndarray], weights: dict[str, float],
                  index_flat: np.ndarray) -> np.ndarray:
    total = np.zeros_like(index_flat, dtype="float64")
    mass = np.zeros_like(index_flat, dtype="float64")
    for key, weight in weights.items():
        layer = layers.get(key)
        if layer is None or weight == 0:
            continue
        values = np.asarray(layer, dtype="float64").ravel()[index_flat]
        finite = np.isfinite(values)
        total += np.where(finite, values * weight, 0.0)
        mass += np.where(finite, weight, 0.0)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(mass > 0, total / mass, np.nan)


def overlay_sensitivity(
    layers: dict[str, np.ndarray],
    weights: dict[str, float],
    base_index: np.ndarray | None = None,
    *,
    perturb: float = 0.5,
    max_pixels: int = 60_000,
) -> dict:
    """One-at-a-time +/-perturb weight sensitivity of a weighted overlay.

    Returns the per-layer rank correlations plus the worst/mean stability --
    the numbers a dossier can quote next to the score itself.
    """
    if not layers:
        return {"method": "one_at_a_time_weight_perturbation", "perturb_fraction": perturb,
                "rank_stability": {}, "rank_stability_min": None, "rank_stability_mean": None,
                "pixels_used": 0, "score_basis": "relative_to_aoi_percentile"}
    shape = next(iter(layers.values())).shape
    size = int(np.prod(shape))
    if base_index is None:
        flat_index = np.arange(size)
    else:
        finite = np.isfinite(np.asarray(base_index, dtype="float64").ravel())
        flat_index = np.flatnonzero(finite)
    if flat_index.size == 0:
        return {"method": "one_at_a_time_weight_perturbation", "perturb_fraction": perturb,
                "rank_stability": {}, "rank_stability_min": None, "rank_stability_mean": None,
                "pixels_used": 0, "score_basis": "relative_to_aoi_percentile"}
    if flat_index.size > max_pixels:
        stride = int(np.ceil(flat_index.size / max_pixels))
        flat_index = flat_index[::stride]

    if base_index is None:
        base_flat = _overlay_flat(layers, weights, flat_index) * 100.0
    else:
        base_flat = np.asarray(base_index, dtype="float64").ravel()[flat_index]

    stability: dict[str, dict] = {}
    for key, weight in weights.items():
        if key not in layers or weight == 0:
            continue
        entry: dict[str, float] = {}
        for label, factor in (("up", 1.0 + perturb), ("down", 1.0 - perturb)):
            tweaked = dict(weights)
            tweaked[key] = weight * factor
            perturbed = _overlay_flat(layers, tweaked, flat_index) * 100.0
            # Compare on the perturbed overlay's own scale: if the base index
            # was robust-rescaled (water), ranks are scale-free anyway.
            entry[label] = round(spearman(base_flat, perturbed), 4)
        stability[key] = entry

    all_values = [v for entry in stability.values() for v in entry.values()]
    return {
        "method": "one_at_a_time_weight_perturbation",
        "perturb_fraction": perturb,
        "rank_stability": stability,
        "rank_stability_min": round(min(all_values), 4) if all_values else None,
        "rank_stability_mean": round(float(np.mean(all_values)), 4) if all_values else None,
        "pixels_used": int(flat_index.size),
        "score_basis": "relative_to_aoi_percentile",
    }
