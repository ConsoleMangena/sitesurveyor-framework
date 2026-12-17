import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const isTauri = vi.fn(() => true);
const loadUpdater = vi.fn();

vi.mock("./tauri.ts", () => ({
  isTauri: () => isTauri(),
  loadDialog: vi.fn(),
  loadProcess: vi.fn(),
  loadUpdater: (...args: unknown[]) => loadUpdater(...args),
}));

vi.mock("./notifications.ts", () => ({
  notify: vi.fn(),
}));

import { checkForDesktopUpdate } from "./updates.ts";

describe("checkForDesktopUpdate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isTauri.mockReturnValue(true);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("skips the in-app updater on Store MSIX builds", async () => {
    vi.stubEnv("VITE_STORE_BUILD", "1");

    await expect(checkForDesktopUpdate()).resolves.toBe("none");
    expect(loadUpdater).not.toHaveBeenCalled();
  });
});
