import { describe, expect, it } from "vitest";

import { confusionMatrix, haversineKm, parseGroundTruthCsv, coerceGroundTruth } from "./groundTruth.ts";

describe("parseGroundTruthCsv", () => {
  it("parses lng,lat,category lines and skips comments and bad rows", () => {
    const points = parseGroundTruthCsv(
      "# field visit 2026-12-01\n31.05,-17.82,water,Spring A\n31.06,-17.83, minerals\nbad line\n999,0,water\n",
    );
    expect(points).toHaveLength(2);
    expect(points[0]).toEqual({ lng: 31.05, lat: -17.82, category: "water", label: "Spring A" });
    expect(points[1].category).toBe("minerals");
  });
});

describe("haversineKm", () => {
  it("is zero for the same point and ~111km per degree of latitude", () => {
    expect(haversineKm(31, -17, 31, -17)).toBe(0);
    expect(haversineKm(31, -17, 31, -16)).toBeGreaterThan(110);
    expect(haversineKm(31, -17, 31, -16)).toBeLessThan(112);
  });
});

describe("confusionMatrix", () => {
  it("scores category agreement against the nearest detected target", () => {
    const truth = parseGroundTruthCsv("31.0500,-17.8200,water\n31.0600,-17.8300,minerals\n31.9000,-17.9000,soil\n");
    const targets = [
      { latitude: -17.8201, longitude: 31.0501, category: "water", score: 0.9 },
      { latitude: -17.8299, longitude: 31.0601, category: "hazard", score: 0.6 },
    ];
    const result = confusionMatrix(truth, targets, 0.25);
    expect(result.total).toBe(3);
    // water point -> water target: correct; minerals point -> hazard target: wrong;
    // soil point -> nothing within 0.25km: predicted "none".
    expect(result.accuracy).toBeCloseTo(1 / 3);
    expect(result.matched).toBe(2);
    expect(result.perCategory.water.recall).toBe(1);
    expect(result.perCategory.minerals.recall).toBe(0);
    const cells = result.cells.map((cell) => `${cell.actual}->${cell.predicted}:${cell.count}`);
    expect(cells).toContain("water->water:1");
    expect(cells).toContain("minerals->hazard:1");
    expect(cells).toContain("soil->none:1");
  });

  it("returns zeroed matrix for no ground truth", () => {
    const result = confusionMatrix([], [{ latitude: 0, longitude: 0, category: "water" }]);
    expect(result.total).toBe(0);
    expect(result.accuracy).toBe(0);
  });
});

describe("coerceGroundTruth", () => {
  it("keeps typed points and tolerates longitude/latitude key names", () => {
    const points = coerceGroundTruth([
      { lng: 29.8, lat: -19.5, category: "Water", label: "b1" },
      { longitude: 30.1, latitude: -20.0, category: "minerals" },
      "junk",
      { lng: 999, lat: -19.5, category: "water" },
      { lng: 29.9, lat: -19.6 },
    ]);
    expect(points).toEqual([
      { lng: 29.8, lat: -19.5, category: "water", label: "b1" },
      { lng: 30.1, lat: -20.0, category: "minerals", label: undefined },
    ]);
  });
});
