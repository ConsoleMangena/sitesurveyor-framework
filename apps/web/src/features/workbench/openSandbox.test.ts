import { beforeEach, describe, expect, it, vi } from "vitest";

const isTauri = vi.fn(() => false);
const invokeShell = vi.fn();

vi.mock("@/lib/desktop/tauri", () => ({
  isTauri: () => isTauri(),
  invokeShell: (...args: unknown[]) => invokeShell(...args),
}));

import { canOpenSandbox, openSandbox, sandboxUrl } from "./openSandbox";

beforeEach(() => {
  vi.clearAllMocks();
  isTauri.mockReturnValue(false);
  localStorage.clear();
});

describe("openSandbox", () => {
  it("hands the browser the sandbox route and nothing to invoke", async () => {
    const route = await openSandbox();

    expect(route).toBe("/workbench");
    expect(invokeShell).not.toHaveBeenCalled();
  });

  it("carries the place in the route the browser navigates to", async () => {
    const route = await openSandbox({ lat: -19.50487, lon: 29.84598, halfDeg: 0.12 });

    expect(route).toBe("/workbench?lat=-19.50487&lon=29.84598&halfDeg=0.12");
  });

  it("leaves half coordinates out instead of sending NaN to the engine", () => {
    expect(sandboxUrl({ lat: Number.NaN, lon: 29.84598 })).toBe("/workbench?lon=29.84598");
    expect(sandboxUrl({ lat: null, lon: null })).toBe("/workbench");
  });

  it("writes the handoff both hosts read, even when the shell opens its own window", async () => {
    isTauri.mockReturnValue(true);

    const route = await openSandbox({ lat: -19.5, lon: 29.85, halfDeg: 0.2, client: "Gweru" });

    // The shell's window has no query string of its own: it reads storage.
    expect(route).toBeNull();
    expect(invokeShell).toHaveBeenCalledWith("workbench_open");
    expect(JSON.parse(localStorage.getItem("wb:handoff-aoi") ?? "null")).toEqual({
      lat: -19.5,
      lon: 29.85,
      halfDeg: 0.2,
      client: "Gweru",
    });
  });

  it("still opens the shell window when storage refuses the handoff", async () => {
    isTauri.mockReturnValue(true);
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });

    await expect(openSandbox({ lat: -19.5, lon: 29.85 })).resolves.toBeNull();
    expect(invokeShell).toHaveBeenCalledWith("workbench_open");

    setItem.mockRestore();
  });

  it("is offered in a browser and in the shell, and left out of the mobile app", () => {
    expect(canOpenSandbox()).toBe(true);

    // The page is a multi-panel workspace built for a pointer and a wide
    // window, so the installed mobile app does not offer it.
    vi.stubEnv("VITE_MOBILE_BUILD", "true");
    expect(canOpenSandbox()).toBe(false);
    vi.unstubAllEnvs();
  });
});
