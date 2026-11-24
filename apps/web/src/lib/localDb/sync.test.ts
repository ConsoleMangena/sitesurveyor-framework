import { describe, expect, it } from "vitest";
import { offlineSyncStatus$, startWorkspaceSync, stopAllSync } from "./sync";

describe("workspace sync status", () => {
  it("starts idle and never claims the no-op has synced", () => {
    expect(offlineSyncStatus$.getValue()).toEqual({ status: "idle" });

    startWorkspaceSync({}, "workspace-1");

    expect(offlineSyncStatus$.getValue()).toEqual({ status: "idle" });
    stopAllSync();
    expect(offlineSyncStatus$.getValue()).toEqual({ status: "idle" });
  });
});
