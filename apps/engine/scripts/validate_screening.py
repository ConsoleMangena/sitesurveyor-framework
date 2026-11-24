"""Ground-truth validation of the mineral screening pipeline on synthetic AOIs.

The paper's figures are specimen runs on synthetic ground, labelled as such. This
script makes that honesty measurable: for K seeds it synthesises an AOI with known
injected alteration/backscatter halos at known pixels, runs the engine's own evidence
layers and the shared scorer (src/utils/scoring.py), and measures whether the ranked
candidate targets recover the injected sites.

Metrics per run: hit = an injected site has a candidate within 500 m; false positive =
a candidate farther than 1 km from every injected site.

Usage:  python scripts/validate_screening.py [--runs 5] [--sites 2] [--half-deg 0.04]
                                              [--out reports/validation_report.md]
"""

from __future__ import annotations

import argparse
import statistics
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))

from synth_aoi import compute_evidence_layers, synth_aoi  # noqa: E402
import src.config as cfg  # noqa: E402
from src.utils.scoring import normalise_evidence, score_prospectivity  # noqa: E402

HIT_RADIUS_M = 500.0
FP_RADIUS_M = 1000.0


def validate_once(seed: int, n_sites: int, half_deg: float) -> dict:
    """One synthetic AOI with `n_sites` injected anomalies; returns its metrics."""
    rng = np.random.default_rng(seed * 7919)
    # Keep injected sites inside the border margin and apart from each other.
    sites: list[tuple[float, float]] = []
    while len(sites) < n_sites:
        cand = (float(rng.uniform(0.2, 0.8)), float(rng.uniform(0.2, 0.8)))
        if all((cand[0] - s[0]) ** 2 + (cand[1] - s[1]) ** 2 > 0.15 ** 2 for s in sites):
            sites.append(cand)

    with synth_aoi(ROOT / ".eval-cache" / f"val-{seed}", half_deg=half_deg,
                   seed=seed, anomaly_sites=sites) as aoi:
        layers, lc = compute_evidence_layers()
        norm = normalise_evidence(layers)
        scored = score_prospectivity(norm, cfg.MINERAL_WEIGHTS, lc,
                                     target_row=cfg.TARGET_ROW, target_col=cfg.TARGET_COL)
        cell_m = float(cfg.CELL)
        truth = aoi.truth_pixels
        candidates = scored["candidates"]
        classes = scored["classes"]

        dists_to_nearest: list[float] = []
        hits = 0
        class_hits = 0
        for (tr, tc) in truth:
            if not candidates:
                dists_to_nearest.append(float("inf"))
            else:
                d = min(np.hypot(c["row"] - tr, c["col"] - tc) * cell_m for c in candidates)
                dists_to_nearest.append(float(d))
                if d <= HIT_RADIUS_M:
                    hits += 1
            # Class recovery: the injected cell itself lands in the top two Jenks
            # classes (>= 4), independent of peak-picking and spacing suppression.
            if int(classes[tr, tc]) >= 4:
                class_hits += 1
        fps = 0
        for c in candidates:
            d = min(np.hypot(c["row"] - tr, c["col"] - tc) * cell_m for (tr, tc) in truth)
            if d > FP_RADIUS_M:
                fps += 1

        return {
            "seed": seed,
            "sites": len(truth),
            "hits": hits,
            "hit_rate": hits / len(truth) if truth else 0.0,
            "class_recovery": class_hits / len(truth) if truth else 0.0,
            "mean_nearest_m": statistics.mean(dists_to_nearest),
            "median_nearest_m": statistics.median(dists_to_nearest),
            "n_candidates": len(candidates),
            "false_positives": fps,
        }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--runs", type=int, default=5)
    ap.add_argument("--sites", type=int, default=2)
    ap.add_argument("--half-deg", type=float, default=0.04)
    ap.add_argument("--out", type=Path, default=ROOT / "reports" / "validation_report.md")
    args = ap.parse_args()

    results = [validate_once(seed, args.sites, args.half_deg) for seed in range(1, args.runs + 1)]

    hit_rate = statistics.mean(r["hit_rate"] for r in results)
    mean_d = statistics.mean(r["mean_nearest_m"] for r in results)
    median_d = statistics.mean(r["median_nearest_m"] for r in results)
    fps = sum(r["false_positives"] for r in results)
    total_cand = sum(r["n_candidates"] for r in results)

    args.out.parent.mkdir(parents=True, exist_ok=True)
    lines = [
        "# Screening validation on synthetic ground truth",
        "",
        f"{args.runs} synthetic AOIs (half-extent {args.half_deg} deg), {args.sites} injected "
        "alteration/backscatter halos each, scored by the engine's own evidence layers and the "
        "shared scorer. Hit = injected site within 500 m of a ranked candidate; false positive = "
        "candidate farther than 1 km from every injected site. Synthetic ground, labelled as such: "
        "this measures whether the pipeline recovers known signal, not geological truth.",
        "",
        "| Seed | Sites | Hits (<=500 m) | Hit rate | Class recovery | Mean nearest (m) | Candidates | False pos. |",
        "| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for r in results:
        lines.append(
            f"| {r['seed']} | {r['sites']} | {r['hits']} | {r['hit_rate']:.2f} | "
            f"{r['class_recovery']:.2f} | {r['mean_nearest_m']:.0f} | {r['n_candidates']} | "
            f"{r['false_positives']} |"
        )
    class_rec = statistics.mean(r["class_recovery"] for r in results)
    lines += [
        "",
        f"**Overall: hit rate (<=500 m) {hit_rate:.2f}, top-class recovery {class_rec:.2f}, "
        f"mean nearest-candidate distance {mean_d:.0f} m (median {median_d:.0f} m), "
        f"{fps} false positives in {total_cand} candidates.**",
        "",
    ]
    args.out.write_text("\n".join(lines), encoding="utf-8")
    print(f"wrote {args.out}")
    print(f"hit rate {hit_rate:.2f} | mean nearest {mean_d:.0f} m | false positives {fps}/{total_cand}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
