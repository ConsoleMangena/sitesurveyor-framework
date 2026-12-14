import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import EngineSettingsSection from "./EngineSettingsSection";

const { desktopEngineStatus, desktopEngineStats, startEngineContainer, stopEngineContainer, openSandbox } =
  vi.hoisted(() => ({
    desktopEngineStatus: vi.fn(),
    desktopEngineStats: vi.fn(),
    startEngineContainer: vi.fn(),
    stopEngineContainer: vi.fn(),
    openSandbox: vi.fn(async () => null),
  }));

// Pretend the page runs in the desktop shell, where the Sandbox exists.
vi.mock("@/lib/desktop/tauri", () => ({
  isTauri: () => true,
  invokeShell: vi.fn(),
  loadEvent: vi.fn(async () => ({ listen: vi.fn(async () => vi.fn()) })),
}));
vi.mock("@/lib/platform", () => ({ isMobileShell: () => false }));
vi.mock("./engineApi", () => ({
  desktopEngineStatus,
  desktopEngineStats,
  startEngineContainer,
  stopEngineContainer,
}));
vi.mock("./openSandbox", () => ({
  canOpenSandbox: () => true,
  openSandbox,
}));

describe("EngineSettingsSection", () => {
  it("reports the runtime and starts the engine container", async () => {
    desktopEngineStatus.mockResolvedValue({
      docker: true,
      runtime: "kiri",
      running: false,
      port: null,
      token: null,
      image: "ghcr.io/consolemangena/sitesurveyor-engine:2.2.2",
      error: null,
    });
    startEngineContainer.mockResolvedValue({
      docker: true,
      runtime: "kiri",
      running: true,
      port: 48642,
      token: "t".repeat(48),
      image: "ghcr.io/consolemangena/sitesurveyor-engine:2.2.2",
      error: null,
    });
    desktopEngineStats.mockResolvedValue({
      cpu_percent: 4.2,
      memory_bytes: 120 * 1048576,
      memory_limit: 1024 * 1048576,
    });

    render(<EngineSettingsSection />);

    expect(await screen.findByText("kiri")).toBeInTheDocument();
    expect(screen.getByText("engine stopped")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /start engine/i }));

    expect(startEngineContainer).toHaveBeenCalled();
    expect(await screen.findByText("engine running")).toBeInTheDocument();
    expect(screen.getByText("48642")).toBeInTheDocument();
    expect(await screen.findByText(/cpu 4\.2%/)).toBeInTheDocument();
  });

  it("surfaces the shell's failure sentence when the container will not start", async () => {
    desktopEngineStatus.mockResolvedValue({
      docker: false,
      runtime: "none",
      running: false,
      port: null,
      token: null,
      image: "img:tag",
      error: "no container runtime answered…",
    });
    startEngineContainer.mockResolvedValue({
      docker: false,
      runtime: "none",
      running: false,
      port: null,
      token: null,
      image: "img:tag",
      error: "could not pull img:tag: the registry asked for a login",
    });

    render(<EngineSettingsSection />);

    await userEvent.click(await screen.findByRole("button", { name: /start engine/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/registry asked for a login/);
  });

  it("opens the Sandbox window from settings", async () => {
    desktopEngineStatus.mockResolvedValue({
      docker: true,
      runtime: "kiri",
      running: true,
      port: 48642,
      token: "t".repeat(48),
      image: "img:tag",
      error: null,
    });
    desktopEngineStats.mockResolvedValue(null);

    render(<EngineSettingsSection />);

    await userEvent.click(await screen.findByRole("button", { name: /open sandbox/i }));
    expect(openSandbox).toHaveBeenCalled();
  });
});
