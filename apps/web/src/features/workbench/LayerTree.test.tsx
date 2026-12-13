/**
 * The Layers sidebar is the sandbox's project tree: what is loaded, what is on
 * the map, and the style editor for the row that is open.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";

import LayerTree from "./LayerTree";
import { useWorkbenchStore } from "./workbench-store";
import type { LayerInfo } from "./types";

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
});
