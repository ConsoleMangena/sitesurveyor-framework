import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import EngineSettingsSection from "./EngineSettingsSection";

const {
  desktopEngineStatus,
  desktopEngineStats,
  startEngineContainer,
  stopEngineContainer,
  openSandbox,
  sandboxIsOpen,
} = vi.hoisted(() => ({
  desktopEngineStatus: vi.fn(),
  desktopEngineStats: vi.fn(),
  startEngineContainer: vi.fn(),
  stopEngineContainer: vi.fn(),
  openSandbox: vi.fn(async () => null),
  sandboxIsOpen: vi.fn(async () => false as boolean | null),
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
  sandboxIsOpen,
}));

describe("EngineSettingsSection", () => {
  beforeEach(() => {
    sandboxIsOpen.mockResolvedValue(false);
  });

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

  it("re-checks on demand, and says when it last did", async () => {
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
    await screen.findByText("engine running");
    const calls = desktopEngineStatus.mock.calls.length;

    await userEvent.click(screen.getByRole("button", { name: /refresh engine status/i }));

    expect(desktopEngineStatus.mock.calls.length).toBeGreaterThan(calls);
    expect(await screen.findByText(/^checked /)).toBeInTheDocument();
  });

  it("states only caps the daemon reported, not a fixed line of limits", async () => {
    // The panel used to print "1 GB · 2 CPU · 512 pids · logs 10 MB × 3" as if it
    // had read them. Nothing did, and this runtime was seen ignoring the caps
    // entirely, so the memory figure now comes from the stats snapshot.
    desktopEngineStatus.mockResolvedValue({
      docker: true,
      runtime: "kiri",
      running: true,
      port: 48642,
      token: "t".repeat(48),
      image: "img:tag",
      error: null,
    });
    desktopEngineStats.mockResolvedValue({
      cpu_percent: 1.5,
      memory_bytes: 256 * 1048576,
      memory_limit: 2048 * 1048576,
    });

    render(<EngineSettingsSection />);

    expect(await screen.findByText(/mem 256\/2048 MB/)).toBeInTheDocument();
    expect(screen.queryByText(/512 pids/)).toBeNull();
    expect(screen.queryByText(/2 CPU/)).toBeNull();
  });

  it("drops Open Sandbox once the window is up, and keeps it while it is not", async () => {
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

    sandboxIsOpen.mockResolvedValue(true);
    const open = render(<EngineSettingsSection />);
    // The window is the only truth, so a settings page that has one open must
    // not offer a button whose only effect is to refocus it.
    expect(await screen.findByText(/Sandbox open in its own window/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /open sandbox/i })).toBeNull();
    open.unmount();

    sandboxIsOpen.mockResolvedValue(false);
    render(<EngineSettingsSection />);
    expect(await screen.findByRole("button", { name: /open sandbox/i })).toBeInTheDocument();
  });

  it("keeps the button when the shell cannot answer", async () => {
    // An older shell has no `workbench_is_open`; a missing answer must not hide
    // the only way into the Sandbox.
    desktopEngineStatus.mockResolvedValue({
      docker: true,
      runtime: "kiri",
      running: false,
      port: null,
      token: null,
      image: "img:tag",
      error: null,
    });
    sandboxIsOpen.mockResolvedValue(null);

    render(<EngineSettingsSection />);

    expect(await screen.findByRole("button", { name: /open sandbox/i })).toBeInTheDocument();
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
