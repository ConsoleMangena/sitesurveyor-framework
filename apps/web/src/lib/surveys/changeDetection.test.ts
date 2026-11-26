import { describe, expect, it } from "vitest";

import type {
  SurveyCommodity,
  SurveyResult,
  SurveyScore,
  SurveyTarget,
} from "../repositories/satelliteSurveys.ts";
import {
  diffCommodities,
  diffScores,
  diffTargets,
  summarizeChange,
} from "./changeDetection.ts";

function score(category: string, label: string, value: number | null): SurveyScore {
  return { category, label, score: value, klass: null };
}

function target(id: string, lat: number, lon: number, category = "water"): SurveyTarget {
  return {
    id,
    runId: "run",
    category,
    rank: 1,
    latitude: lat,
    longitude: lon,
    score: 0.8,
    distanceKm: 0.1,
    readout: null,
  };
}

function result(overrides: Partial<SurveyResult>): SurveyResult {
  return {
    summary: null,
    scores: [],
    claimCeiling: null,
    scoreBasis: null,
    dataSources: { selectable: {}, fixed: {} },
    target: null,
    waterDepth: null,
    commodities: [],
    unscreenableCommodities: [],
    geodetic: null,
    ...overrides,
  };
}

describe("diffScores", () => {
  it("computes per-category deltas and handles categories present on one side", () => {
    const before = [score("water", "Groundwater", 40), score("minerals", "Mineral prospectivity", 60)];
    const after = [score("water", "Groundwater", 55), score("soil_land", "Soil & land capability", 70)];
    const deltas = diffScores(before, after);
    expect(deltas).toEqual([
      { category: "water", label: "Groundwater", before: 40, after: 55, delta: 15 },
      { category: "minerals", label: "Mineral prospectivity", before: 60, after: null, delta: null },
      { category: "soil_land", label: "Soil & land capability", before: null, after: 70, delta: null },
    ]);
  });
});

describe("diffTargets", () => {
  it("matches nearby targets and reports appeared/disappeared", () => {
    const before = [target("b1", -17.8, 31.0), target("b2", -17.9, 31.1)];
    const after = [
      target("a1", -17.8001, 31.0001), // ~15 m from b1 -> persisted
      target("a2", -17.85, 31.15), // new
    ];
    const change = diffTargets(before, after, 0.5);
    expect(change.persisted).toBe(1);
    expect(change.appeared.map((t) => t.id)).toEqual(["a2"]);
    expect(change.disappeared.map((t) => t.id)).toEqual(["b2"]);
  });

  it("ignores matches beyond the tolerance", () => {
    const change = diffTargets([target("b1", -17.8, 31.0)], [target("a1", -17.9, 31.2)], 0.5);
    expect(change.persisted).toBe(0);
    expect(change.appeared).toHaveLength(1);
    expect(change.disappeared).toHaveLength(1);
  });
});

describe("diffCommodities", () => {
  it("reports indication flips", () => {
    const gold: SurveyCommodity = {
      key: "gold", name: "Gold", group: "precious", indicated: false, confidence: "high",
      areaTopDecile: null, areaBand: "low", targetScore: null, symbol: "", color: "#fff", mapAreaKm2: null, mapSharePct: null,
    };
    const copper = { ...gold, key: "copper", name: "Copper", indicated: true };
    const before = [gold, copper];
    const after = [{ ...gold, indicated: true }, copper];
    const changes = diffCommodities(before, after);
    const goldChange = changes.find((c) => c.key === "gold");
    expect(goldChange).toMatchObject({ beforeIndicated: false, afterIndicated: true });
  });
});

describe("summarizeChange", () => {
  it("returns null when either run has no result", () => {
    expect(summarizeChange({ result: null }, { result: result({}) }, [], [])).toBeNull();
  });

  it("builds a headline from the biggest score move and target changes", () => {
    const summary = summarizeChange(
      {
        result: result({
          scores: [score("water", "Groundwater", 40), score("minerals", "Mineral prospectivity", 60)],
        }),
      },
      {
        result: result({
          scores: [score("water", "Groundwater", 52), score("minerals", "Mineral prospectivity", 60)],
        }),
      },
      [target("b1", -17.8, 31.0)],
      [target("a1", -17.8, 31.0), target("a2", -17.9, 31.2)],
    );
    expect(summary).not.toBeNull();
    expect(summary!.headline).toContain("Groundwater +12 (40 → 52)");
    expect(summary!.headline).toContain("1 new target");
    expect(summary!.targets.persisted).toBe(1);
  });

  it("notes a water-depth change", () => {
    const summary = summarizeChange(
      { result: result({ waterDepth: { wetM: 12, dryM: null, read: null } }) },
      { result: result({ waterDepth: { wetM: 9, dryM: null, read: null } }) },
      [],
      [],
    );
    expect(summary!.waterNote).toBe("Depth to water at the survey centre moved 12 m → 9 m.");
  });
});
