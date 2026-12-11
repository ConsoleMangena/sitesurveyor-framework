import { describe, expect, it } from "vitest";

import { areaText, footprintOf } from "./footprint.ts";

describe("footprintOf", () => {
  it("keeps the measurement and derives the hectares from it", () => {
    const footprint = footprintOf(["water"], 0.12, -19.5, 668.4);

    expect(footprint.surfaceAreaKm2).toBe(668.4);
    expect(footprint.surfaceAreaHa).toBeCloseTo(66840, 6);
    expect(footprint.categories).toEqual(["water"]);
    expect(footprint.halfDeg).toBe(0.12);
    expect(footprint.latitude).toBe(-19.5);
  });

  it("says nothing about price, because surveying is free", () => {
    const footprint = footprintOf(["soil"], 0.06, -17.8, 168.2);

    expect(Object.keys(footprint).sort()).toEqual([
      "categories",
      "halfDeg",
      "latitude",
      "surfaceAreaHa",
      "surfaceAreaKm2",
    ]);
  });
});

describe("areaText", () => {
  it("rounds large ground to whole kilometres and hectares", () => {
    expect(areaText(footprintOf(["water"], 0.12, -19.5, 668.4))).toBe("668 km² (66,840 ha)");
  });

  it("keeps one decimal on small ground, where a whole number would lose it", () => {
    expect(areaText(footprintOf(["water"], 0.02, -19.5, 18.57))).toBe("18.6 km² (1,857 ha)");
  });

  it("shows a dash when no measurement was read", () => {
    expect(areaText(null)).toBe("—");
  });
});
