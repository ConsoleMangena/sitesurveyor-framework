/**
 * Change detection between two Earth Observation runs over (roughly) the same
 * area: score deltas per category, targets that appeared or disappeared, and
 * commodity-screen flips. Pure functions over the parsed run results, so they
 * are unit-tested without a map; the workbench's Compare tab renders them.
 */

import { haversineKm } from "../geo/distance.ts";
import type {
  SurveyCommodity,
  SurveyResult,
  SurveyScore,
  SurveyTarget,
} from "../repositories/satelliteSurveys.ts";

export interface ScoreDelta {
  category: string;
  label: string;
  before: number | null;
  after: number | null;
  /** after - before; null when either side did not score the category. */
  delta: number | null;
}

/** Per-category score movement, in the dossier's fixed category order. */
export function diffScores(before: SurveyScore[], after: SurveyScore[]): ScoreDelta[] {
  const afterByCategory = new Map(after.map((s) => [s.category, s]));
  const seen = new Set<string>();
  const out: ScoreDelta[] = [];
  for (const b of before) {
    seen.add(b.category);
    const a = afterByCategory.get(b.category);
    out.push({
      category: b.category,
      label: b.label,
      before: b.score,
      after: a?.score ?? null,
      delta: b.score !== null && a?.score != null ? a.score - b.score : null,
    });
  }
  for (const a of after) {
    if (seen.has(a.category)) continue;
    out.push({ category: a.category, label: a.label, before: null, after: a.score, delta: null });
  }
  return out;
}

export interface TargetChange {
  appeared: SurveyTarget[];
  disappeared: SurveyTarget[];
  persisted: number;
}

/**
 * Matches targets between two runs by nearest location within `toleranceKm`
 * (greedy, closest pairs first). Targets in `after` with no match appeared;
 * targets in `before` with no match disappeared.
 */
export function diffTargets(
  before: readonly SurveyTarget[],
  after: readonly SurveyTarget[],
  toleranceKm = 0.5,
): TargetChange {
  const pairs: Array<{ d: number; b: number; a: number }> = [];
  for (let b = 0; b < before.length; b += 1) {
    for (let a = 0; a < after.length; a += 1) {
      const d = haversineKm(
        before[b].latitude,
        before[b].longitude,
        after[a].latitude,
        after[a].longitude,
      );
      if (d <= toleranceKm) pairs.push({ d, b, a });
    }
  }
  pairs.sort((x, y) => x.d - y.d);
  const matchedB = new Set<number>();
  const matchedA = new Set<number>();
  for (const pair of pairs) {
    if (matchedB.has(pair.b) || matchedA.has(pair.a)) continue;
    matchedB.add(pair.b);
    matchedA.add(pair.a);
  }
  return {
    appeared: after.filter((_, a) => !matchedA.has(a)),
    disappeared: before.filter((_, b) => !matchedB.has(b)),
    persisted: matchedB.size,
  };
}

export interface CommodityChange {
  key: string;
  name: string;
  beforeIndicated: boolean;
  afterIndicated: boolean;
}

/** Flips in the mineral screen's indicated set between two runs. */
export function diffCommodities(
  before: readonly SurveyCommodity[],
  after: readonly SurveyCommodity[],
): CommodityChange[] {
  const afterByKey = new Map(after.map((c) => [c.key, c]));
  const keys = new Set([...before.map((c) => c.key), ...after.map((c) => c.key)]);
  const out: CommodityChange[] = [];
  for (const key of keys) {
    const b = before.find((c) => c.key === key);
    const a = afterByKey.get(key);
    const beforeIndicated = b?.indicated ?? false;
    const afterIndicated = a?.indicated ?? false;
    if (beforeIndicated !== afterIndicated || b || a) {
      out.push({
        key,
        name: a?.name ?? b?.name ?? key,
        beforeIndicated,
        afterIndicated,
      });
    }
  }
  return out.sort((x, y) => Number(y.afterIndicated) - Number(x.afterIndicated) || x.name.localeCompare(y.name));
}

export interface ChangeSummary {
  scores: ScoreDelta[];
  targets: TargetChange;
  commodities: CommodityChange[];
  waterNote: string | null;
  headline: string;
}

function fmtDelta(delta: number | null): string {
  if (delta === null) return "—";
  return `${delta > 0 ? "+" : ""}${delta}`;
}

/**
 * Full diff between a baseline run and a later run. Returns null when either
 * run has no published result, so the UI can show "waiting for results"
 * instead of a meaningless diff.
 */
export function summarizeChange(
  baseline: { result: SurveyResult | null },
  current: { result: SurveyResult | null },
  baselineTargets: readonly SurveyTarget[],
  currentTargets: readonly SurveyTarget[],
): ChangeSummary | null {
  if (!baseline.result || !current.result) return null;

  const scores = diffScores(baseline.result.scores, current.result.scores);
  const targets = diffTargets(baselineTargets, currentTargets);
  const commodities = diffCommodities(baseline.result.commodities, current.result.commodities);

  let waterNote: string | null = null;
  const bw = baseline.result.waterDepth;
  const aw = current.result.waterDepth;
  if (bw && aw && bw.wetM !== null && aw.wetM !== null && bw.wetM !== aw.wetM) {
    waterNote = `Depth to water at the survey centre moved ${bw.wetM} m → ${aw.wetM} m.`;
  }

  const biggest = [...scores]
    .filter((s) => s.delta !== null)
    .sort((a, b) => Math.abs(b.delta ?? 0) - Math.abs(a.delta ?? 0))[0];
  const parts: string[] = [];
  if (biggest) {
    parts.push(
      `${biggest.label} ${fmtDelta(biggest.delta)} (${biggest.before ?? "—"} → ${biggest.after ?? "—"})`,
    );
  }
  if (targets.appeared.length > 0) parts.push(`${targets.appeared.length} new target${targets.appeared.length === 1 ? "" : "s"}`);
  if (targets.disappeared.length > 0) parts.push(`${targets.disappeared.length} target${targets.disappeared.length === 1 ? "" : "s"} gone`);
  const newlyIndicated = commodities.filter((c) => c.afterIndicated && !c.beforeIndicated).length;
  if (newlyIndicated > 0) parts.push(`${newlyIndicated} commodity screen flip${newlyIndicated === 1 ? "" : "s"}`);

  return {
    scores,
    targets,
    commodities,
    waterNote,
    headline: parts.length > 0 ? parts.join(" · ") : "No detectable change between the two runs.",
  };
}
