"""Wall-clock benchmark of the minerals pipeline on synthetic AOIs.

Runs the real engine (run_minerals_survey) at two AOI sizes with
SITESURVEYOR_TIMING=1 so the per-stage timings the engine prints are captured, and
reports wall time, peak RSS and the deliverable count. Writes a markdown table the
paper's engineering-evidence section quotes.

Usage:  python scripts/benchmark.py [--out reports/benchmark_report.md]
"""

from __future__ import annotations

import argparse
import contextlib
import io
import os
import re
try:
    import resource
except ImportError:  # Windows
    resource = None
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))

os.environ["SITESURVEYOR_TIMING"] = "1"

from synth_aoi import build_truthless_aoi  # noqa: E402
import src.config as cfg  # noqa: E402


def run_one(half_deg: float, seed: int) -> dict:
    from unittest.mock import patch

    from src.engines.minerals import run_minerals_survey

    t0 = time.perf_counter()
    buf = io.StringIO()
    with build_truthless_aoi(ROOT / ".eval-cache" / f"bench-{half_deg}",
                             half_deg=half_deg, seed=seed):
        with patch("src.fetch_data.ensure_raw"), contextlib.redirect_stdout(buf):
            summary = run_minerals_survey()
        cells = cfg.WIDTH * cfg.HEIGHT
        out_files = len(list(cfg.OUT.rglob("*.*")))
    wall = time.perf_counter() - t0
    if resource is not None:
        peak_kb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    else:
        peak_kb = 0  # ru_maxrss unavailable on Windows; wall time still reported
    stages = dict(re.findall(r"\[timing\] (.+?): ([\d.]+)s", buf.getvalue()))
    return {
        "half_deg": half_deg,
        "km": round(2 * half_deg * 111.0, 1),
        "cells": cells,
        "wall_s": round(wall, 1),
        "peak_mb": round(peak_kb / 1024, 0),
        "outputs": out_files,
        "targets": len(summary.get("candidate_targets", [])),
        "stages": {k: float(v) for k, v in stages.items()},
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, default=ROOT / "reports" / "benchmark_report.md")
    args = ap.parse_args()

    runs = [run_one(0.045, 21), run_one(0.12, 22)]

    args.out.parent.mkdir(parents=True, exist_ok=True)
    lines = [
        "# Minerals pipeline benchmark (synthetic AOI, single worker)",
        "",
        "Real engine (`run_minerals_survey`) over synthetic coverages, wall clock on the "
        "reference dev machine. Stage timings are the engine's own `SITESURVEYOR_TIMING=1` "
        "output.",
        "",
        "| AOI half-extent | ~width | cells | wall (s) | peak RSS | outputs | targets |",
        "| ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for r in runs:
        peak = f"{r['peak_mb']:.0f} MB" if r["peak_mb"] else "n/a (Windows)"
        lines.append(
            f"| {r['half_deg']} deg | ~{r['km']} km | {r['cells']:,} | {r['wall_s']} | "
            f"{peak} | {r['outputs']} | {r['targets']} |"
        )
    stage_keys = sorted({k for r in runs for k in r["stages"]})
    if stage_keys:
        lines += ["", f"| Stage | ~{runs[0]['km']} km AOI (s) | ~{runs[1]['km']} km AOI (s) |",
                  "| --- | ---: | ---: |"]
        for k in stage_keys:
            lines.append(f"| {k} | {runs[0]['stages'].get(k, float('nan')):.2f} | "
                         f"{runs[1]['stages'].get(k, float('nan')):.2f} |")
    lines += [""]
    args.out.write_text("\n".join(lines), encoding="utf-8")
    print(f"wrote {args.out}")
    for r in runs:
        print(f"  {r['half_deg']} deg: wall {r['wall_s']}s, peak {r['peak_mb']:.0f} MB, "
              f"{r['outputs']} outputs, {r['targets']} targets")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
