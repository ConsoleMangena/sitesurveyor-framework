"""Smoke test for the screening-validation harness: one tiny synthetic AOI with one
injected alteration halo must produce well-formed metrics (hit rate in [0, 1],
non-negative distances), proving the harness runs the shared scorer end to end.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import synth_aoi  # noqa: F401  (sets PROJ_LIB from pyproj's bundled proj.db first)
import pytest

pytest.importorskip("rasterio")
pytest.importorskip("scipy")

from validate_screening import validate_once  # noqa: E402


def test_validate_once_returns_well_formed_metrics(tmp_path, monkeypatch):
    import validate_screening as vs

    monkeypatch.setattr(vs, "ROOT", tmp_path)
    metrics = vs.validate_once(seed=3, n_sites=1, half_deg=0.03)

    assert metrics["sites"] == 1
    assert 0.0 <= metrics["hit_rate"] <= 1.0
    assert metrics["mean_nearest_m"] >= 0.0
    assert metrics["n_candidates"] >= 0
    assert metrics["false_positives"] >= 0
