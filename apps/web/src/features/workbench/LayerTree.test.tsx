/**
 * The Layers sidebar is the sandbox's project tree: what is loaded, what is on
 * the map, and the style editor for the row that is open.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import LayerTree from "./LayerTree";
import { useWorkbenchStore } from "./workbench-store";
import type { EngineApi } from "./engineApi";
import type { JobInfo, LayerInfo, LayerStats } from "./types";

const DEM: LayerInfo = {
  id: "dem",
  name: "copernicus_dem.tif",
  group: "external",
  path: "/data/external/copernicus_dem.tif",
  crs: "EPSG:32735",
  bounds_wgs84: [29.73, -19.62, 29.97, -19.38],
  width: 900,
  height: 900,
  count: 1,
  bands: ["elevation"],
  dtype: "float32",
  nodata: -9999,
  suggested_cmap: "terrain",
  size_bytes: 1_258_291,
  mtime: 1_760_000_000,
};

const ZONES: LayerInfo = {
  ...DEM,
  id: "zones",
  name: "groundwater_zones.tif",
  group: "output",
  path: "/data/out/groundwater_zones.tif",
  bands: ["zone"],
  dtype: "uint8",
  suggested_cmap: "viridis",
};

const SATELLITE: LayerInfo = {
  ...DEM,
  id: "sat",
  name: "s2_composite.tif",
  group: "raw",
  path: "/data/raw/s2_composite.tif",
  bands: ["red", "green", "blue"],
  dtype: "uint16",
};

const AOI_STATS: LayerStats = {
  id: "dem",
  vmin: 0,
  vmax: 100,
  suggested_cmap: "terrain",
  min: 12.5,
  max: 98.75,
  mean: 45.2,
  std: 9.8,
  count: 810_000,
  histogram: [10, 40, 80, 60, 20],
  edges: [0, 20, 40, 60, 80, 100],
};

const CLIP_JOB: JobInfo = {
  id: "job-7",
  kind: "clip",
  title: "clip to AOI",
  status: "queued",
  error: null,
  started: null,
  finished: null,
  events: 0,
  dropped: 0,
};

/** A stand-in engine api carrying only what the actions row calls. */
function installMockApi() {
  const layerStats = vi.fn().mockResolvedValue(AOI_STATS);
  const clipLayer = vi.fn().mockResolvedValue(CLIP_JOB);
  useWorkbenchStore.setState({ api: { layerStats, clipLayer } as unknown as EngineApi });
  return { layerStats, clipLayer };
}

/** Open the "Regional context" group so the DEM row is on screen. */
function openDemGroup() {
  fireEvent.click(screen.getByRole("button", { name: /^Regional context/ }));
}

/** The rows on screen, top to bottom: only an expanded group renders any. */
function rowNames(): string[] {
  return screen
    .getAllByRole("button", { name: /^Style / })
    .map((row) => row.getAttribute("aria-label") ?? "");
}

describe("LayerTree", () => {
  beforeEach(() => {
    useWorkbenchStore.setState({
      layers: [ZONES, DEM, SATELLITE],
      styles: {
        dem: { visible: true, opacity: 1, cmap: "terrain" },
        zones: { visible: false, opacity: 1, cmap: "viridis" },
      },
      layerOrder: [],
      vectors: [],
      api: null,
      compareWith: null,
      job: null,
      log: [],
    });
  });

  it("counts what is loaded and what is on the map, in bytes", () => {
    render(<LayerTree />);
    expect(screen.getByRole("heading", { name: "Layers" })).toBeTruthy();
    expect(screen.getByText("1/3 shown · 3.6 MB")).toBeTruthy();
  });

  it("groups the rasters by where they came from", () => {
    render(<LayerTree />);
    expect(screen.getByText("Survey outputs")).toBeTruthy();
    expect(screen.getByText("Regional context")).toBeTruthy();
    expect(screen.getByText("Satellite layers")).toBeTruthy();
    // Two of the three groups have one layer, and neither is on the map.
    expect(screen.getAllByText("0/1")).toHaveLength(2);
    expect(screen.getByText("1/1")).toBeTruthy();
  });

  it("starts folded, and a reveal opens the group that holds the layer", () => {
    render(<LayerTree />);
    const group = screen.getByRole("button", { name: /^Survey outputs/ });
    expect(group.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("groundwater_zones.tif")).toBeNull();

    // The Files panel found this file in the outputs folder and points here.
    act(() => useWorkbenchStore.getState().revealLayer("zones"));
    expect(screen.getByText("groundwater_zones.tif")).toBeTruthy();
    expect(document.getElementById("layer-zones")?.className).toContain("ring-primary/50");

    act(() => useWorkbenchStore.getState().revealLayer(null));
  });

  it("toggles a layer's visibility from its row", () => {
    render(<LayerTree />);
    fireEvent.click(screen.getByRole("button", { name: /^Survey outputs/ }));
    fireEvent.click(screen.getByRole("button", { name: "Show groundwater_zones.tif" }));
    expect(useWorkbenchStore.getState().styles.zones.visible).toBe(true);
  });

  it("toggles a whole group at once", () => {
    render(<LayerTree />);
    fireEvent.click(screen.getByRole("button", { name: "Hide all Regional context" }));
    expect(useWorkbenchStore.getState().styles.dem.visible).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Show all Regional context" }));
    expect(useWorkbenchStore.getState().styles.dem.visible).toBe(true);
  });

  it("filters the tree by name", () => {
    render(<LayerTree />);
    fireEvent.change(screen.getByLabelText("Filter layers"), { target: { value: "ground" } });
    fireEvent.click(screen.getByRole("button", { name: /^Survey outputs/ }));
    expect(screen.getByText("groundwater_zones.tif")).toBeTruthy();
    expect(screen.queryByText("copernicus_dem.tif")).toBeNull();
    expect(screen.queryByText("Satellite layers")).toBeNull();

    fireEvent.change(screen.getByLabelText("Filter layers"), { target: { value: "nothing" } });
    expect(screen.getByText(/Nothing matches/)).toBeTruthy();
  });

  it("opens a styled editor: opacity, colormap, stretch and extent", () => {
    useWorkbenchStore.setState({ api: null });
    render(<LayerTree />);
    fireEvent.click(screen.getByRole("button", { name: /^Regional context/ }));
    fireEvent.click(screen.getByRole("button", { name: "Style copernicus_dem.tif" }));

    const opacity = screen.getByLabelText("Opacity for copernicus_dem.tif") as HTMLInputElement;
    expect(opacity.value).toBe("1");
    fireEvent.change(opacity, { target: { value: "0.5" } });
    expect(useWorkbenchStore.getState().styles.dem.opacity).toBe(0.5);

    const cmap = screen.getByLabelText("Colormap for copernicus_dem.tif") as HTMLSelectElement;
    expect(cmap.value).toBe("terrain");
    fireEvent.change(cmap, { target: { value: "magma" } });
    expect(useWorkbenchStore.getState().styles.dem.cmap).toBe("magma");

    fireEvent.change(screen.getByLabelText("Stretch minimum for copernicus_dem.tif"), {
      target: { value: "12" },
    });
    expect(useWorkbenchStore.getState().styles.dem.vmin).toBe(12);

    expect(screen.getByText(/EPSG:32735/)).toBeTruthy();
    // Deleting a file needs an engine connection, so it waits disabled.
    expect(
      screen.getByRole("button", { name: "Delete layer file copernicus_dem.tif" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("offers the import that fills an empty tree", () => {
    useWorkbenchStore.setState({ layers: [], styles: {} });
    render(<LayerTree />);
    expect(screen.getByText("No rasters yet")).toBeTruthy();
    const imports = screen.getAllByText("Import GeoTIFF…");
    expect(imports.length).toBeGreaterThan(0);
  });

  it("lists the operator's own vectors with a way to drop them", () => {
    useWorkbenchStore.setState({
      vectors: [{ id: "v1", name: "parcels.geojson", data: { type: "FeatureCollection", features: [] }, featureCount: 12 }],
    });
    render(<LayerTree />);
    fireEvent.click(screen.getByRole("button", { name: /^Your vectors/ }));
    const row = screen.getByText("parcels.geojson").closest("li");
    expect(row).toBeTruthy();
    fireEvent.click(within(row as HTMLElement).getByRole("button", { name: "Remove parcels.geojson" }));
    expect(useWorkbenchStore.getState().vectors).toHaveLength(0);
  });

  it("expands an inline stats-in-AOI panel with the values and the histogram", async () => {
    const { layerStats } = installMockApi();
    render(<LayerTree />);
    openDemGroup();
    fireEvent.click(screen.getByRole("button", { name: "Stats in AOI for copernicus_dem.tif" }));

    expect(await screen.findByText("std 9.80")).toBeTruthy();
    expect(screen.getByText("min 12.50")).toBeTruthy();
    expect(screen.getByText("max 98.75")).toBeTruthy();
    // The histogram footer repeats the mean, so at least the panel's own line.
    expect(screen.getAllByText("mean 45.20").length).toBeGreaterThan(0);
    expect(layerStats).toHaveBeenCalledWith("dem", { aoi: true, band: "elevation" });

    const row = document.getElementById("layer-dem") as HTMLElement;
    expect(row.querySelectorAll(".bg-primary\\/60")).toHaveLength(AOI_STATS.histogram.length);
  });

  it("clips the layer to the AOI and logs the started job", async () => {
    const { clipLayer } = installMockApi();
    render(<LayerTree />);
    openDemGroup();
    fireEvent.click(screen.getByRole("button", { name: "Clip copernicus_dem.tif to AOI" }));

    await waitFor(() => expect(clipLayer).toHaveBeenCalledWith("dem"));
    await waitFor(() =>
      expect(
        useWorkbenchStore
          .getState()
          .log.some((line) => line.includes("clip to AOI started for copernicus_dem.tif — job job-7")),
      ).toBe(true),
    );
  });

  it("toggles compare-with from the layer's actions and highlights the active layer", () => {
    const setCompareWith = vi.fn();
    useWorkbenchStore.setState({ setCompareWith });
    render(<LayerTree />);
    openDemGroup();

    const compare = screen.getByRole("button", { name: "Compare with copernicus_dem.tif" });
    expect(compare.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(compare);
    expect(setCompareWith).toHaveBeenCalledWith("dem");

    act(() => useWorkbenchStore.setState({ compareWith: "dem" }));
    expect(compare.getAttribute("aria-pressed")).toBe("true");
    expect(compare.className).toContain("bg-primary/15");
    fireEvent.click(compare);
    expect(setCompareWith).toHaveBeenCalledWith(null);
  });

  it("lists the rasters in stacking order, not the engine's inventory order", () => {
    const alpha: LayerInfo = { ...DEM, id: "alpha", name: "alpha.tif", group: "raw" };
    const beta: LayerInfo = { ...DEM, id: "beta", name: "beta.tif", group: "raw" };
    // The engine listed them alphabetically; the operator stacked beta on top.
    useWorkbenchStore.setState({
      layers: [alpha, beta, SATELLITE],
      layerOrder: ["beta", "sat", "alpha"],
    });
    render(<LayerTree />);
    fireEvent.click(screen.getByRole("button", { name: /^Satellite layers/ }));

    expect(rowNames()).toEqual([
      "Style beta.tif",
      "Style s2_composite.tif",
      "Style alpha.tif",
    ]);
  });

  it("reorders the list it renders, and gates the buttons on that same list", () => {
    const alpha: LayerInfo = { ...DEM, id: "alpha", name: "alpha.tif", group: "raw" };
    const beta: LayerInfo = { ...DEM, id: "beta", name: "beta.tif", group: "raw" };
    useWorkbenchStore.setState({ layers: [alpha, beta], layerOrder: ["alpha", "beta"] });
    render(<LayerTree />);
    fireEvent.click(screen.getByRole("button", { name: /^Satellite layers/ }));
    expect(rowNames()).toEqual(["Style alpha.tif", "Style beta.tif"]);

    fireEvent.click(screen.getByRole("button", { name: "Move beta.tif up" }));

    // The move landed in the stacking order — and the rows followed it, which
    // is what the column used to do only on screen.
    expect(useWorkbenchStore.getState().layerOrder).toEqual(["beta", "alpha"]);
    expect(rowNames()).toEqual(["Style beta.tif", "Style alpha.tif"]);
    // Top of the stack: nowhere to go up.
    expect(
      screen.getByRole("button", { name: "Move beta.tif up" }).hasAttribute("disabled"),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Move beta.tif down" }));

    expect(rowNames()).toEqual(["Style alpha.tif", "Style beta.tif"]);
    // Bottom of the stack: nowhere to go down, and it was never gated by an
    // order the rows were not drawn in.
    expect(
      screen.getByRole("button", { name: "Move beta.tif down" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  // Last, because it stubs a store action: the two tests above drive the real
  // `reorderLayer`, and a stub left in place would hide whatever it does.
  it("moves the layer up and down from its actions row", () => {
    // The buttons own the stacking order the canvas draws by; they used to
    // write a second array the map never read.
    const reorderLayer = vi.fn();
    useWorkbenchStore.setState({ reorderLayer });
    render(<LayerTree />);
    openDemGroup();

    fireEvent.click(screen.getByRole("button", { name: "Move copernicus_dem.tif up" }));
    expect(reorderLayer).toHaveBeenCalledWith("dem", "up");
    fireEvent.click(screen.getByRole("button", { name: "Move copernicus_dem.tif down" }));
    expect(reorderLayer).toHaveBeenCalledWith("dem", "down");
  });
});
