/**
 * The Runs view: the sidecars the engine wrote beside its outputs, newest
 * first, each row naming what the method was, when it ran, the scores it
 * reported over the pixels it actually scored, the grid it was written on and
 * what it had to resample — with the output path, the map layer and the sidecar
 * one click away.
 *
 * The engine is mocked; the store is real, so "the map" and "the editor" are
 * checked through the state those actions leave behind rather than through a
 * second mock of the route they take.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { EngineApi } from "./engineApi";
import RunsPanel from "./RunsPanel";
import { useScriptStore } from "./scriptStore";
import type { JobInfo, LayerInfo, RunSummary } from "./types";
import { useWorkbenchStore } from "./workbench-store";
import { useWorkspaceLayout } from "./workspaceLayout";

/** Fixtures sit a fixed distance behind now, so the relative times are stable. */
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function makeRun(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    method: "minerals.orogenic-gold",
    title: "Orogenic gold",
    output: "outputs/minerals-orogenic-gold-1.tif",
    sidecar: "outputs/minerals-orogenic-gold-1.json",
    created: minutesAgo(90),
    scores: { min: 0.02, max: 0.93, mean: 0.41, scored: 1240, excluded: 60, absent: 0 },
    grid: { width: 900, height: 900, cell_m: 10 },
    resampled: ["dem", "landcover"],
    resampled_masks: [],
    inputs: { dem: "data/raw/dem.tif" },
    limitations: "A screening surface, not a resource estimate.",
    ...overrides,
  };
}

/** The newer run: no title, and a sidecar from before the score fields existed. */
const WATER = makeRun({
  method: "water.groundwater",
  title: undefined,
  output: "outputs/water-groundwater-1.tif",
  sidecar: "outputs/water-groundwater-1.json",
  created: minutesAgo(10),
  scores: undefined,
  grid: undefined,
  resampled: undefined,
  resampled_masks: undefined,
});

const GOLD = makeRun();

/** The layer `/layers` serves for a written output. */
const OUTPUT_LAYER: LayerInfo = {
  id: "outputs/minerals-orogenic-gold-1.tif",
  name: "minerals-orogenic-gold-1",
  group: "output",
  path: "outputs/minerals-orogenic-gold-1.tif",
  crs: "EPSG:32735",
  bounds_wgs84: [29.73, -19.62, 29.97, -19.38],
  width: 900,
  height: 900,
  count: 1,
  bands: ["1"],
  georeferenced: true,
  dtype: "float32",
  nodata: null,
  suggested_cmap: "viridis",
  size_bytes: 1_048_576,
  mtime: 1_760_000_000,
};

function makeJob(overrides: Partial<JobInfo> = {}): JobInfo {
  return {
    id: "job-1",
    kind: "method",
    title: "Run Orogenic gold",
    status: "done",
    error: null,
    started: 1_700_000_000_000,
    finished: 1_700_000_060_000,
    events: 4,
    dropped: 0,
    ...overrides,
  };
}

/** A stand-in engine carrying only the calls the panel makes. */
function mockApi(overrides: Partial<EngineApi> = {}): EngineApi {
  const api = {
    runs: vi.fn(async () => ({ runs: [GOLD, WATER] })),
    layers: vi.fn(async () => [OUTPUT_LAYER]),
    readWorkspaceText: vi.fn(async (path: string) => ({ path, text: '{"method":"water"}', size_bytes: 21 })),
    ...overrides,
  };
  useWorkbenchStore.setState({ api: api as unknown as EngineApi });
  return api as unknown as EngineApi;
}

describe("RunsPanel", () => {
  beforeEach(() => {
    useWorkbenchStore.setState({
      api: null,
      health: null,
      job: null,
      log: [],
      layers: [],
      layerOrder: [],
      styles: {},
      revealLayerId: null,
    });
    useScriptStore.setState({ tabs: [], activePath: null });
    useWorkspaceLayout.setState({ screen: "canvas" });
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
  });

  it("lists the runs newest first, with the scores, the grid and what was resampled", async () => {
    // The engine lists newest first, but this payload does not: the panel has
    // to order what it is given, not trust the order it arrives in.
    mockApi({ runs: vi.fn(async () => ({ runs: [GOLD, WATER] })) });
    render(<RunsPanel />);

    await waitFor(() => expect(screen.getByText("Orogenic gold")).toBeTruthy());

    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("water.groundwater");
    expect(rows[1].textContent).toContain("Orogenic gold");

    // Title, method id and the output it wrote.
    expect(rows[1].textContent).toContain("minerals.orogenic-gold");
    expect(rows[1].textContent).toContain("outputs/minerals-orogenic-gold-1.tif");
    // The scores over the pixels that were scored, and the masked count when
    // there is one to name.
    expect(rows[1].textContent).toContain("min 0.02 · mean 0.41 · max 0.93 · 1240 px scored · 60 masked");
    expect(rows[1].textContent).toContain("900 × 900 grid · 10 m cells");
    expect(rows[1].textContent).toContain("resampled dem, landcover");
    // When it ran, in the words the job list uses.
    expect(rows[1].textContent).toContain("2 hours ago");
  });

  it("says nothing a sidecar does not say", async () => {
    mockApi({ runs: vi.fn(async () => ({ runs: [WATER] })) });
    render(<RunsPanel />);

    await waitFor(() => expect(screen.getByText("water.groundwater")).toBeTruthy());
    const row = screen.getAllByRole("listitem")[0];
    // No title, so the method id is the heading — and it is not repeated under
    // it. A sidecar that predates scores, a grid or a resample list is silent
    // about them rather than reading "none".
    expect(row.textContent).toContain("10 minutes ago");
    expect(row.textContent).not.toContain("px scored");
    expect(row.textContent).not.toContain("grid");
    expect(row.textContent).not.toContain("resampled");
    expect(row.textContent?.match(/water\.groundwater/g)).toHaveLength(1);
  });

  it("shows the engine's detail sentence when the list cannot be read", async () => {
    mockApi({
      runs: vi.fn(async () => {
        throw new Error("/runs → HTTP 500 — the outputs folder could not be read");
      }),
    });
    render(<RunsPanel />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("/runs → HTTP 500 — the outputs folder could not be read");
  });

  it("says where runs come from when there are none", async () => {
    mockApi({ runs: vi.fn(async () => ({ runs: [] })) });
    render(<RunsPanel />);

    expect(await screen.findByText("No runs yet — run a method in Methods.")).toBeTruthy();
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  });

  it("copies a run's output path", async () => {
    mockApi();
    render(<RunsPanel />);

    await waitFor(() => expect(screen.getByText("Orogenic gold")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Copy the output path of Orogenic gold" }));

    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        "outputs/minerals-orogenic-gold-1.tif",
      ),
    );
    expect(useWorkbenchStore.getState().log.join("\n")).toContain(
      "copied outputs/minerals-orogenic-gold-1.tif",
    );
  });

  it("shows a run's output in the map layers through the store's reload path", async () => {
    const api = mockApi();
    render(<RunsPanel />);

    await waitFor(() => expect(screen.getByText("Orogenic gold")).toBeTruthy());
    fireEvent.click(
      screen.getByRole("button", { name: "Show Orogenic gold in the map layers" }),
    );

    await waitFor(() => expect(api.layers).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        useWorkbenchStore.getState().styles["outputs/minerals-orogenic-gold-1.tif"]?.visible,
      ).toBe(true),
    );
    expect(useWorkbenchStore.getState().revealLayerId).toBe(
      "outputs/minerals-orogenic-gold-1.tif",
    );
    expect(useWorkbenchStore.getState().log.join("\n")).toContain(
      "layer shown: minerals-orogenic-gold-1.tif",
    );
  });

  it("opens the sidecar as text in the editor", async () => {
    const api = mockApi();
    render(<RunsPanel />);

    await waitFor(() => expect(screen.getByText("Orogenic gold")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Open the sidecar of Orogenic gold" }));

    await waitFor(() =>
      expect(api.readWorkspaceText).toHaveBeenCalledWith("outputs/minerals-orogenic-gold-1.json"),
    );
    await waitFor(() =>
      expect(
        useScriptStore.getState().tabs.some((tab) => tab.path === "outputs/minerals-orogenic-gold-1.json"),
      ).toBe(true),
    );
    expect(useWorkspaceLayout.getState().screen).toBe("editor");
  });

  it("does not offer the map for a run whose output is not a GeoTIFF", async () => {
    mockApi({
      runs: vi.fn(async () => ({
        runs: [makeRun({ output: "outputs/orogenic-gold-scores.csv", sidecar: "outputs/x.json" })],
      })),
    });
    render(<RunsPanel />);

    const map = await screen.findByRole("button", { name: "Show Orogenic gold in the map layers" });
    expect(map).toBeDisabled();
    expect(map.getAttribute("title")).toContain("not a GeoTIFF");
  });

  it("re-reads the list when a job finishes, which is how a new run arrives", async () => {
    const runs = vi.fn(async () => ({ runs: [GOLD] }));
    mockApi({ runs });
    useWorkbenchStore.setState({ job: makeJob({ status: "running", finished: null }) });
    render(<RunsPanel />);

    await waitFor(() => expect(runs).toHaveBeenCalledTimes(1));

    act(() => useWorkbenchStore.setState({ job: makeJob({ status: "done" }) }));

    await waitFor(() => expect(runs).toHaveBeenCalledTimes(2));
  });
});
