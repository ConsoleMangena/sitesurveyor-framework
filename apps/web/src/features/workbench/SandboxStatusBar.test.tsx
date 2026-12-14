/**
 * The status bar is the operator's instrument panel: where the pointer is, what
 * grid and scale the canvas is in, how much is drawn, and whether the engine is
 * answering. These tests pin the readouts and the one action (copy).
 */

import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const { getMyWorkspaces, engineWorkspaceId, setEngineWorkspace } = vi.hoisted(() => ({
  getMyWorkspaces: vi.fn(),
  engineWorkspaceId: vi.fn(),
  setEngineWorkspace: vi.fn(),
}));

vi.mock("@/lib/repositories/workspaces", () => ({
  getMyWorkspaces: (...args: unknown[]) => getMyWorkspaces(...args),
}));

vi.mock("@/lib/activeWorkspace", () => ({
  engineWorkspaceId: () => engineWorkspaceId(),
  setEngineWorkspace: (...args: unknown[]) => setEngineWorkspace(...args),
}));

import SandboxStatusBar from "./SandboxStatusBar.tsx";
import { useWorkbenchStore } from "./workbench-store.ts";
import type { EngineAoi } from "./types.ts";

const AOI: EngineAoi = {
  lat: -19.50487,
  lon: 29.84598,
  half_deg: 0.12,
  bbox_wgs84: [29.72, -19.63, 29.97, -19.38],
  slug: "gweru",
  utm_zone: 36,
  epsg: 32736,
  cell_m: 30,
};

const CURSOR: [number, number] = [-19.50487, 29.84598];

const MEMBERSHIPS = [
  {
    membershipId: "m-1",
    workspaceId: "ws-1",
    role: "owner",
    status: "active",
    joinedAt: null,
    workspace: { id: "ws-1", name: "Acme Surveys", slug: "acme" },
  },
  {
    membershipId: "m-2",
    workspaceId: "ws-2",
    role: "member",
    status: "active",
    joinedAt: null,
    workspace: { id: "ws-2", name: "Field Team", slug: "field-team" },
  },
];

function renderBar(overrides: Partial<React.ComponentProps<typeof SandboxStatusBar>> = {}) {
  return render(
    <SandboxStatusBar
      cursor={CURSOR}
      zoom={12}
      aoi={AOI}
      visibleLayers={3}
      totalLayers={8}
      measure={null}
      aoiAreaKm2={null}
      job={null}
      runtime="sitesurveyor-engine 0.1.0"
      connection="ready"
      {...overrides}
    />,
  );
}

describe("sandbox status bar", () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  let connect: Mock<() => Promise<void>>;

  beforeEach(() => {
    writeText.mockClear();
    connect = vi.fn(async () => undefined);
    useWorkbenchStore.setState({ connect });
    getMyWorkspaces.mockResolvedValue(MEMBERSHIPS as never);
    engineWorkspaceId.mockReturnValue("ws-1");
    setEngineWorkspace.mockClear();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
  });

  it("reads the pointer in degrees and in the engine's UTM grid", () => {
    renderBar();
    expect(screen.getByRole("button", { name: /copy coordinates/i })).toHaveTextContent("19.50487° S, 29.84598° E");
    expect(screen.getByText(/^35S .* E, .* N$/)).toBeInTheDocument();
  });

  it("reports the scale, the CRS pair and how much is drawn", () => {
    renderBar();
    expect(screen.getByText(/^z12 · 1 : /)).toBeInTheDocument();
    expect(screen.getByText(/EPSG:4326 · EPSG:32736/)).toBeInTheDocument();
    expect(screen.getByText("3/8 layers")).toBeInTheDocument();
    expect(screen.getByText(/engine · sitesurveyor-engine 0\.1\.0/)).toBeInTheDocument();
  });

  it("copies the coordinates as a script-ready pair", async () => {
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: /copy coordinates/i }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("-19.50487, 29.84598"));
    await waitFor(() => expect(screen.getByRole("button", { name: /copy coordinates/i })).toHaveTextContent("copied"));
  });

  it("shows the live measurement instead of the AOI area while measuring", () => {
    const { rerender } = renderBar({ aoiAreaKm2: 5.5 });
    expect(screen.getByText("aoi · 5.50 km²")).toBeInTheDocument();

    rerender(
      <SandboxStatusBar
        cursor={CURSOR}
        zoom={12}
        aoi={AOI}
        visibleLayers={3}
        totalLayers={8}
        measure={{ mode: "area", distanceKm: null, areaKm2: 12.44 }}
        aoiAreaKm2={5.5}
        job={null}
        runtime="sitesurveyor-engine 0.1.0"
        connection="ready"
      />,
    );
    expect(screen.getByText("area · 12.44 km²")).toBeInTheDocument();
    expect(screen.queryByText(/^aoi ·/)).toBeNull();
  });

  it("says so when the pointer is off the canvas and the engine is down", () => {
    renderBar({ cursor: null, connection: "offline", runtime: null });
    expect(screen.getByRole("button", { name: /copy coordinates/i })).toBeDisabled();
    expect(screen.getByText(/engine offline/)).toBeInTheDocument();
  });

  it("lists the operator's workspaces with the current one selected by name", async () => {
    renderBar();
    const select = (await screen.findByLabelText("Workspace")) as HTMLSelectElement;
    await waitFor(() => expect(getMyWorkspaces).toHaveBeenCalled());
    await waitFor(() => expect(select.value).toBe("ws-1"));
    expect(screen.getByRole("option", { name: "Acme Surveys" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Field Team" })).toBeInTheDocument();
    expect(select).toHaveDisplayValue("Acme Surveys");
  });

  it("switching workspace re-points the engine and reconnects", async () => {
    renderBar();
    const select = await screen.findByLabelText("Workspace");
    fireEvent.change(select, { target: { value: "ws-2" } });
    await waitFor(() => expect(setEngineWorkspace).toHaveBeenCalledWith("ws-2"));
    await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    expect((select as HTMLSelectElement).value).toBe("ws-2");
  });
});
