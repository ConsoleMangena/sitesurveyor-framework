/**
 * `applyTarget` is the one door to POST /target, so an AOI the engine would
 * reject has to stop here — with a sentence, and without a request.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EngineApi } from "./engineApi";
import { finiteCoordinate } from "./aoiTarget";
import { useWorkbenchStore } from "./workbench-store";

describe("applyTarget", () => {
  const setTarget = vi.fn(async () => ({ status: "ok" }));
  const refresh = vi.fn(async () => undefined);

  beforeEach(() => {
    vi.clearAllMocks();
    useWorkbenchStore.setState({
      api: { setTarget } as unknown as EngineApi,
      refresh,
      log: [],
    });
  });

  it("refuses an AOI the engine would answer with 422, without posting it", async () => {
    await expect(
      useWorkbenchStore
        .getState()
        .applyTarget({ lat: -19.5, lon: 29.85, half_deg: 0.9, client: "", address: "" }),
    ).rejects.toThrow(/AOI half-size must be between/);
    expect(setTarget).not.toHaveBeenCalled();
  });

  it("sends a payload half-size the engine takes when a ring is the AOI", async () => {
    const ring: Array<[number, number]> = [[29.3, -20], [30.35, -20], [30.35, -18.95], [29.3, -18.95]];
    await useWorkbenchStore
      .getState()
      .applyTarget({ lat: -19.475, lon: 29.825, half_deg: 0.525, client: "", address: "", polygon: ring });
    expect(setTarget).toHaveBeenCalledWith({
      lat: -19.475,
      lon: 29.825,
      half_deg: 0.5,
      client: "",
      address: "",
      polygon: ring,
    });
  });

  it("refuses exactly 0, 0 — the placeholder every missing value becomes", async () => {
    await expect(
      useWorkbenchStore
        .getState()
        .applyTarget({ lat: 0, lon: 0, half_deg: 0.02, client: "", address: "" }),
    ).rejects.toThrow(/placeholder, not a place/);
    expect(setTarget).not.toHaveBeenCalled();
  });

  it("posts a target inside the engine's range", async () => {
    await useWorkbenchStore
      .getState()
      .applyTarget({ lat: -19.5, lon: 29.85, half_deg: 0.12, client: "", address: "" });
    expect(setTarget).toHaveBeenCalledWith({
      lat: -19.5,
      lon: 29.85,
      half_deg: 0.12,
      client: "",
      address: "",
    });
    expect(refresh).toHaveBeenCalled();
  });
});

describe("finiteCoordinate", () => {
  // The handoff bug: Number(null) is 0 (finite), so absent query params
  // read as a real Gulf of Guinea target and the localStorage handoff
  // behind them never ran.
  it("reads absent values as NaN, not zero", () => {
    expect(finiteCoordinate(null)).toBeNaN();
    expect(finiteCoordinate(undefined)).toBeNaN();
    expect(finiteCoordinate("")).toBeNaN();
    expect(finiteCoordinate("   ")).toBeNaN();
  });

  it("reads present values as numbers", () => {
    expect(finiteCoordinate("-19.50487")).toBe(-19.50487);
    expect(finiteCoordinate(29.84598)).toBe(29.84598);
    expect(finiteCoordinate("abc")).toBeNaN();
  });
});
