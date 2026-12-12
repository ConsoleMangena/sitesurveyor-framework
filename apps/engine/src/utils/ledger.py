"""Field-outcome validation ledger.

The engine has always said "ground truth before drilling" -- this is where
that ground truth goes. `record_outcome` appends one JSON line per field
observation (borehole yield, assay, soil test, construction outcome, crop
result...) to a ledger under the state dir; `validation_summary` aggregates
them into hit-rates with Wilson confidence intervals so a category can
eventually state a *measured* accuracy instead of a heuristic weight.

The same records are mirrored to the `eo_outcomes` table by the platform
(see supabase/migrations/*_eo_outcomes.sql); this file ledger is the
engine-local copy the worker/MCP/sandbox can read without a database.
"""
from __future__ import annotations

import json
import math
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

import src.config as cfg

CATEGORIES = ("water", "minerals", "soil", "hazard")
_SUCCESS = {True, "true", "success", "successful", "positive", "hit", "yes", "1"}
_FAILURE = {False, "false", "failure", "failed", "negative", "miss", "no", "0"}
_LOCK = threading.Lock()


def ledger_path(state_dir: Path | None = None) -> Path:
    base = Path(state_dir) if state_dir is not None else Path(getattr(cfg, "STATE_DIR", cfg.ROOT))
    return base / "eo_outcome_ledger.jsonl"


def _as_bool(value) -> bool | None:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return bool(value)
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in _SUCCESS:
            return True
        if lowered in _FAILURE:
            return False
    return None


def record_outcome(
    category: str,
    latitude: float,
    longitude: float,
    observed,
    *,
    kind: str = "field_outcome",
    predicted=None,
    source: str = "field",
    survey_run_id: str | None = None,
    job_id: str | None = None,
    notes: str | None = None,
    state_dir: Path | None = None,
) -> dict:
    """Append one field outcome to the ledger and return the stored record."""
    category = str(category).strip().lower()
    if category not in CATEGORIES:
        raise ValueError(f"unknown outcome category '{category}'; choose from {', '.join(CATEGORIES)}")
    lat, lon = float(latitude), float(longitude)
    if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
        raise ValueError("outcome latitude/longitude out of range")
    observed_bool = _as_bool(observed)
    if observed_bool is None:
        raise ValueError("observed must record success/failure (true/false, success/failure, hit/miss...)")
    predicted_bool = None
    if isinstance(predicted, dict):
        predicted_bool = _as_bool(predicted.get("positive", predicted.get("success")))
    elif predicted is not None:
        predicted_bool = _as_bool(predicted)

    record = {
        "id": uuid.uuid4().hex[:16],
        "recorded_at": datetime.now(timezone.utc).isoformat(),
        "category": category,
        "kind": str(kind or "field_outcome"),
        "latitude": lat,
        "longitude": lon,
        "observed": bool(observed_bool),
        "predicted_positive": predicted_bool,
        "predicted": predicted if isinstance(predicted, dict) else ({"positive": predicted_bool} if predicted_bool is not None else None),
        "source": str(source or "field"),
        "survey_run_id": survey_run_id,
        "job_id": job_id,
        "notes": notes,
    }
    path = ledger_path(state_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    with _LOCK:
        with path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(record, allow_nan=False) + "\n")
    return record


def read_outcomes(category: str | None = None, state_dir: Path | None = None) -> tuple[list[dict], int]:
    """All ledger records (optionally one category) + count of corrupt lines skipped."""
    path = ledger_path(state_dir)
    if not path.is_file():
        return [], 0
    records: list[dict] = []
    skipped = 0
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            record = json.loads(line)
        except (json.JSONDecodeError, ValueError):
            skipped += 1
            continue
        if category and record.get("category") != category:
            continue
        records.append(record)
    return records, skipped


def _wilson(successes: int, total: int, z: float = 1.96) -> list[float] | None:
    if total <= 0:
        return None
    p = successes / total
    denom = 1.0 + z * z / total
    centre = (p + z * z / (2 * total)) / denom
    margin = (z / denom) * math.sqrt(p * (1 - p) / total + z * z / (4 * total * total))
    return [round(max(0.0, centre - margin), 4), round(min(1.0, centre + margin), 4)]


def _summarise(records: list[dict]) -> dict:
    observed_known = [r for r in records if isinstance(r.get("observed"), bool)]
    successes = sum(1 for r in observed_known if r["observed"])
    judged = [r for r in observed_known if isinstance(r.get("predicted_positive"), bool)]
    correct = sum(1 for r in judged if r["observed"] == r["predicted_positive"])
    return {
        "observations": len(records),
        "observed_successes": successes,
        "observed_failures": len(observed_known) - successes,
        "success_rate": round(successes / len(observed_known), 4) if observed_known else None,
        "judged_predictions": len(judged),
        "accuracy": round(correct / len(judged), 4) if judged else None,
        "accuracy_ci95": _wilson(correct, len(judged)),
        "kinds": sorted({str(r.get("kind")) for r in records if r.get("kind")}),
    }


def validation_summary(category: str | None = None, state_dir: Path | None = None) -> dict:
    records, skipped = read_outcomes(category, state_dir)
    summary = _summarise(records)
    summary["skipped_corrupt_lines"] = skipped
    if category:
        summary["category"] = category
        return summary
    summary["by_category"] = {
        cat: _summarise([r for r in records if r.get("category") == cat]) for cat in CATEGORIES
    }
    return summary
