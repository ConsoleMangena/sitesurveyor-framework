/**
 * `applyTarget` is the one door to POST /target, so an AOI the engine would
 * reject has to stop here — with a sentence, and without a request.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EngineApi } from "./engineApi";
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
