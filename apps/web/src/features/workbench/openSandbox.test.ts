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
  it("gives a browser nothing to navigate to and nothing to invoke", async () => {
    // The Sandbox ships in the desktop app only: there is no page for a
    // browser to reach, so the open is a no-op rather than a dead route.
    const route = await openSandbox();

    expect(route).toBeNull();
    expect(invokeShell).not.toHaveBeenCalled();
  });

  it("leaves no handoff behind in a browser window that cannot use it", async () => {
    await expect(
      openSandbox({ lat: -19.50487, lon: 29.84598, halfDeg: 0.12, projectId: "project-1" }),
    ).resolves.toBeNull();

    expect(localStorage.getItem("wb:handoff-aoi")).toBeNull();
    expect(localStorage.getItem("wb:handoff-project")).toBeNull();
  });

  it("still builds the desktop window's route from a place", () => {
    // The shell's window is loaded at this path, so the handoff shape has to
    // keep turning a place into a URL.
    expect(sandboxUrl({ lat: -19.50487, lon: 29.84598, halfDeg: 0.12 })).toBe(
      "/workbench?lat=-19.50487&lon=29.84598&halfDeg=0.12",
    );
    expect(sandboxUrl({ projectId: "project-1", client: "Gweru" })).toBe(
      "/workbench?projectId=project-1&client=Gweru",
    );
  });

  it("leaves half coordinates out instead of sending NaN to the engine", () => {
    expect(sandboxUrl({ lat: Number.NaN, lon: 29.84598 })).toBe("/workbench?lon=29.84598");
    expect(sandboxUrl({ lat: null, lon: null })).toBe("/workbench");
  });

  it("writes the handoff the shell's window reads, then opens that window", async () => {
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

  it("is offered in the desktop shell only -- never in a browser or the mobile app", () => {
    expect(canOpenSandbox()).toBe(false);

    isTauri.mockReturnValue(true);
    expect(canOpenSandbox()).toBe(true);

    // A Docker container on the analyst's machine is still a desktop thing,
    // and the page needs a pointer and a wide window besides.
    vi.stubEnv("VITE_MOBILE_BUILD", "true");
    expect(canOpenSandbox()).toBe(false);
    vi.unstubAllEnvs();
  });
});
