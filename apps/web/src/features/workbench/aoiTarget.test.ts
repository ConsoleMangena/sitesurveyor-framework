/**
 * The AOI before it reaches the engine: the ranges `TargetPayload` enforces,
 * and the ones a drawn ring or a handoff is allowed to widen.
 */

import { describe, expect, it } from "vitest";

import { targetProblem } from "./aoiTarget";
import { MAX_HALF_DEG, MIN_HALF_DEG, clampHalfDeg, ringAoi } from "./vectors";

const target = { lat: -19.5, lon: 29.85, half_deg: 0.12 };

describe("targetProblem", () => {
  it("accepts the box the form starts with", () => {
    expect(targetProblem(target)).toBeNull();
  });

  it("names the field when a coordinate is missing or off the globe", () => {
    expect(targetProblem({ ...target, lat: Number.NaN })).toMatch(/Latitude/);
    expect(targetProblem({ ...target, lon: Number.NaN })).toMatch(/Longitude/);
    expect(targetProblem({ ...target, lat: 91 })).toMatch(/Latitude/);
    expect(targetProblem({ ...target, lon: -181 })).toMatch(/Longitude/);
  });

  it("refuses a half-size the engine would answer with 422", () => {
    expect(targetProblem({ ...target, half_deg: 0 })).toMatch(/half-size/);
    expect(targetProblem({ ...target, half_deg: 0.9 })).toMatch(/half-size/);
    expect(targetProblem({ ...target, half_deg: Number.NaN })).toMatch(/half-size/);
  });

  it("does not bound the box of a ring, which the engine derives itself", () => {
    // A 1.05° ring is inside the engine's 16M-cell budget, and the engine
    // reports its half extent as 0.525 — above the 0.5 a payload may carry.
    // That number comes back through /health and used to block every Apply.
    const ring: Array<[number, number]> = [[29.3, -20], [30.35, -20], [30.35, -18.95], [29.3, -18.95]];
    expect(targetProblem({ ...target, half_deg: 0.525, polygon: ring })).toBeNull();
    expect(targetProblem({ ...target, half_deg: 0.525 })).toMatch(/half-size/);
  });

  it("reads a polygon only when it has corners", () => {
    expect(targetProblem({ ...target, polygon: [] })).toBeNull();
    expect(targetProblem({ ...target, polygon: [[29.7, -19.6], [30, -19.6]] })).toMatch(/three corners/);
    expect(
      targetProblem({ ...target, polygon: [[29.7, -19.6], [30, -19.6], [30, -19.4]] }),
    ).toBeNull();
    expect(
      targetProblem({ ...target, polygon: [[29.7, -19.6], [30, -19.6], [200, -19.4]] }),
    ).toMatch(/longitude\/latitude/);
  });
});

describe("clampHalfDeg", () => {
  it("keeps a derived box inside the engine's range", () => {
    expect(clampHalfDeg(0.001)).toBe(MIN_HALF_DEG);
    expect(clampHalfDeg(4)).toBe(MAX_HALF_DEG);
    expect(clampHalfDeg(0.12)).toBe(0.12);
    expect(clampHalfDeg(Number.NaN)).toBe(MIN_HALF_DEG);
  });

  it("widens the guided survey's 0.005 floor into the sandbox range", () => {
    // aoiFromShapefile keeps 0.005–0.5 for the satellite flow, so a small
    // shapefile seeded the sandbox form below its own minimum and every
    // Apply came back with the half-size message.
    expect(clampHalfDeg(0.005)).toBe(MIN_HALF_DEG);
  });

  it("clamps a ring wider than the engine allows, which used to 422", () => {
    const wide: Array<[number, number]> = [
      [28, -20],
      [32, -20],
      [32, -18],
      [28, -18],
    ];
    expect(ringAoi(wide).halfDeg).toBe(MAX_HALF_DEG);
  });

  it("clamps a ring smaller than the engine allows, which used to 422", () => {
    const tiny: Array<[number, number]> = [
      [29.85, -19.5],
      [29.8502, -19.5],
      [29.8502, -19.4998],
    ];
    expect(ringAoi(tiny).halfDeg).toBe(MIN_HALF_DEG);
  });
});
