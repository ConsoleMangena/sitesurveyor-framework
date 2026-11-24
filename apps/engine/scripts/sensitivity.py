"""One-at-a-time sensitivity analysis of the mineral overlay's AHP weights.

For each of the eight evidence weights, scale it by 0.5x and 1.5x (relative weights
change; commodity_index renormalises over the mass present) and re-run the shared
scorer (src/utils/scoring.py). Reports how stable the ranked target set is, as the
Jaccard overlap of candidate cells against the baseline, plus the shift of the
index at the client cell.

Usage:  python scripts/sensitivity.py [--half-deg 0.04] [--out reports/sensitivity_report.md]
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))

from synth_aoi import build_truthless_aoi, compute_evidence_layers  # noqa: E402
import src.config as cfg  # noqa: E402
from src.utils.scoring import normalise_evidence, score_prospectivity  # noqa: E402


def jaccard(a: set, b: set) -> float:
    if not a and not b:
        return 1.0
    union = a | b
    return len(a & b) / len(union) if union else 1.0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--half-deg", type=float, default=0.04)
    ap.add_argument("--seed", type=int, default=11)
    ap.add_argument("--out", type=Path, default=ROOT / "reports" / "sensitivity_report.md")
    args = ap.parse_args()

    with build_truthless_aoi(state_dir=ROOT / ".eval-cache" / "sensitivity",
                             half_deg=args.half_deg, seed=args.seed):
        layers, lc = compute_evidence_layers()
        norm = normalise_evidence(layers)
        tr, tc = cfg.TARGET_ROW, cfg.TARGET_COL

        base = score_prospectivity(norm, cfg.MINERAL_WEIGHTS, lc, target_row=tr, target_col=tc)
        base_cells = {(c["row"], c["col"]) for c in base["candidates"]}
        base_target_score = float(base["index"][tr, tc])

        rows = []
        for key, w0 in cfg.MINERAL_WEIGHTS.items():
            for factor in (0.5, 1.5):
                weights = dict(cfg.MINERAL_WEIGHTS)
                weights[key] = w0 * factor
                scored = score_prospectivity(norm, weights, lc, target_row=tr, target_col=tc)
                cells = {(c["row"], c["col"]) for c in scored["candidates"]}
                rows.append({
                    "weight": key,
                    "base": round(w0, 3),
                    "factor": factor,
                    "jaccard": round(jaccard(base_cells, cells), 3),
                    "n_targets": len(cells),
                    "target_cell_shift": round(float(scored["index"][tr, tc]) - base_target_score, 2),
                })

    rows.sort(key=lambda r: r["jaccard"])
    args.out.parent.mkdir(parents=True, exist_ok=True)
    lines = [
        "# Mineral overlay weight sensitivity (one-at-a-time)",
        "",
        f"Synthetic AOI, half-extent {args.half_deg} deg, seed {args.seed}; "
        f"baseline target set: {len(base_cells)} cells, target-cell index "
        f"{base_target_score:.1f}/100. Jaccard = overlap of the perturbed target "
        "set with the baseline (1.0 = identical).",
        "",
        "| Weight | Base | x | Jaccard | #targets | target-cell shift |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    for r in rows:
        lines.append(
            f"| {r['weight']} | {r['base']} | {r['factor']}x | {r['jaccard']} | "
            f"{r['n_targets']} | {r['target_cell_shift']:+.2f} |"
        )
    lines += ["", f"Most sensitive: `{rows[0]['weight']}` (lowest Jaccard {rows[0]['jaccard']}).", ""]
    args.out.write_text("\n".join(lines), encoding="utf-8")
    print(f"wrote {args.out}")
    for r in rows[:4]:
        print(f"  {r['weight']:>24} {r['factor']}x -> jaccard {r['jaccard']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
