/**
 * The setup screen is the difference between "the engine is not reachable" and
 * "this interpreter needs eight packages, here is the line". These tests drive
 * it through a canned shell report.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import EngineSetupPanel from "./EngineSetupPanel.tsx";
import type { PythonReport } from "@/lib/desktop/engineSetup.ts";

const invoke = vi.fn();

vi.mock("@/lib/desktop/tauri", () => ({
  isTauri: () => true,
  invokeShell: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args),
}));

// The panel offers the backend choice, so it reads the Sandbox store. Mocking it
// keeps this test about the choice, not about connecting.
const setEngineMode = vi.fn(async () => {});
// Set per test: the panel shows the engine's own words when a connection was
// refused, and an install with no sources instead of "no Python was found".
const storeState = { connectionError: null as string | null, connection: "offline" as string };
vi.mock("./workbench-store", () => ({
  useWorkbenchStore: (select: (state: unknown) => unknown) =>
    select({
      engineMode: "cloud",
      setEngineMode,
      connectionError: storeState.connectionError,
      connection: storeState.connection,
    }),
}));

const READY: PythonReport = {
  program: "C:\\Python312\\python.exe",
  args: [],
  version: "3.12.7",
  major: 3,
  minor: 12,
  bits: 64,
  ok: true,
  missing: [],
  gdal: "3.9.2",
  proj: "9.4.0",
  in_venv: false,
  error: null,
};

const INCOMPLETE: PythonReport = {
  ...READY,
  program: "py",
  args: ["-3.11"],
  version: "3.11.9",
  ok: false,
  missing: ["rasterio", "fastapi"],
  gdal: null,
  proj: null,
};

describe("engine setup panel", () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "engine_python_report") return [READY, INCOMPLETE];
      if (cmd === "engine_set_python") return READY;
      return { ok: true, log: "", python: null };
    });
  });

  it("lists every interpreter with what it brings, and what it lacks", async () => {
    render(<EngineSetupPanel />);

    expect(await screen.findByText("C:\\Python312\\python.exe")).toBeInTheDocument();
    expect(screen.getByText("py -3.11")).toBeInTheDocument();
    expect(screen.getByText("GDAL 3.9.2 · PROJ 9.4.0")).toBeInTheDocument();
    expect(screen.getByText("missing rasterio, fastapi")).toBeInTheDocument();
    // The incomplete one carries the exact command it needs.
    expect(
      screen.getByText(
        "py -3.11 -m pip install -r apps/engine/requirements.txt -r apps/engine/requirements-workbench.txt",
      ),
    ).toBeInTheDocument();
  });

  it("only lets a ready interpreter be used, and tells the page when it is", async () => {
    const onReady = vi.fn();
    render(<EngineSetupPanel onReady={onReady} />);

    const buttons = await screen.findAllByRole("button", { name: "Use this" });
    expect(buttons[0]).toBeEnabled();
    expect(buttons[1]).toBeDisabled();

    fireEvent.click(buttons[0]);

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("engine_set_python", {
        program: "C:\\Python312\\python.exe",
        args: [],
      }),
    );
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
  });

  it("offers to install into the interpreter that is only missing packages", async () => {
    render(<EngineSetupPanel />);

    const install = await screen.findByRole("button", { name: /Install into py/ });
    fireEvent.click(install);

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("engine_install_requirements", { python: "py -3.11" }),
    );
    // The install's own output is shown, not swallowed.
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("engine_python_report", undefined));
  });

  it("says an installed build has no engine sources instead of blaming Python", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "engine_sources") {
        return {
          dir: null,
          error:
            "Local engine unavailable: this install carries no apps/engine sources.",
        };
      }
      if (cmd === "engine_python_report") return [READY];
      return { ok: true, log: "", python: null };
    });

    render(<EngineSetupPanel />);

    expect(await screen.findByText(/does not carry the engine sources/)).toBeInTheDocument();
    // No offer to build an environment that has no requirements file to read.
    expect(screen.queryByRole("button", { name: /Build a private environment/ })).toBeNull();
    expect(screen.queryByText(/No Python was found/)).toBeNull();
  });

  it("repeats the engine's refusal when the session was not accepted", async () => {
    storeState.connectionError = "HTTP 403: this account belongs to no workspace yet";
    storeState.connection = "refused";
    render(<EngineSetupPanel />);

    expect(await screen.findByText(/refused this session/)).toBeInTheDocument();
    expect(screen.getByText(/belongs to no workspace yet/)).toBeInTheDocument();
    storeState.connectionError = null;
    storeState.connection = "offline";
  });

  it("does not let an install with no sources be pointed at this machine", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "engine_sources") return { dir: null, error: "no sources" };
      if (cmd === "engine_python_report") return [READY];
      return { ok: true, log: "", python: null };
    });

    render(<EngineSetupPanel />);

    const local = await screen.findByRole("button", { name: /This machine/ });
    expect(local).toBeDisabled();
    // The cloud workspace, which does work here, stays available.
    expect(screen.getByRole("button", { name: /Cloud workspace/ })).toBeEnabled();
  });

  it("keeps the hosted-engine form available as the other road", async () => {
    render(
      <EngineSetupPanel>
        <p>hosted form goes here</p>
      </EngineSetupPanel>,
    );
    expect(await screen.findByText("hosted form goes here")).toBeInTheDocument();
  });
});

describe("backend choice", () => {
  it("offers the cloud workspace and this machine, and says what each costs", () => {
    render(<EngineSetupPanel />);

    expect(screen.getByText("Where the Sandbox works")).toBeTruthy();
    expect(screen.getByText("Cloud workspace")).toBeTruthy();
    expect(screen.getByText("This machine")).toBeTruthy();
    // The trade is the point: one uploads and survives, one does not.
    expect(screen.getByText(/outlives this laptop/)).toBeTruthy();
    expect(screen.getByText(/Nothing is uploaded/)).toBeTruthy();
  });

  it("switches backend on a click", () => {
    render(<EngineSetupPanel />);

    fireEvent.click(screen.getByText("This machine"));

    expect(setEngineMode).toHaveBeenCalledWith("local");
  });
});
