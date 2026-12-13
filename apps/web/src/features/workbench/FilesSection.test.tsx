/**
 * The sandbox's folder view: the outputs folder under the layer tree, with the
 * Python expression for each file one click away, so a file made in the console
 * can be used in the console again without hunting for its path.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

import FilesSection from "./FilesSection";
import { consoleReference, formatBytes, groupFiles } from "./fileList";
import { isVectorFileName } from "./vectors";
import type { EngineApi } from "./engineApi";
import type { FileArtifact } from "./types";
import { useWorkbenchStore } from "./workbench-store";

const FILES: FileArtifact[] = [
  { name: "ndvi.png", kind: "image", size_bytes: 20_480, mtime: 1 },
  { name: "aoi.geojson", kind: "gis", size_bytes: 512, mtime: 1 },
  { name: "stats.csv", kind: "table", size_bytes: 2_048, mtime: 1 },
  { name: "elevation.tif", kind: "raster", size_bytes: 3 * 1024 * 1024, mtime: 1 },
];

/**
 * The panel reads two folders now: the outputs, and the data a fetch left in
 * `cfg.RAW`. `files` here is the outputs list, so the assertions below still
 * describe what the workbench produced; `fetched` is the raw folder.
 */
function apiWith(
  files: ReturnType<typeof vi.fn>,
  layers: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue([]),
  fetched: FileArtifact[] = [],
): EngineApi {
  return {
    files: vi.fn(async (directory: string) =>
      directory === "raw" ? fetched : await (files as () => Promise<FileArtifact[]>)(),
    ),
    layers,
    fileUrl: (name: string, directory = "out") =>
      `/files/${name}${directory === "out" ? "" : `?dir=${directory}`}`,
  } as unknown as EngineApi;
}

const OUTPUT_LAYER = {
  id: "output__elevation.tif",
  name: "elevation.tif",
  group: "output",
  path: "C:/ws/outputs/elevation.tif",
  crs: "EPSG:4326",
  bounds_wgs84: [29.9, -19.6, 30.1, -19.4],
  width: 8,
  height: 8,
  count: 1,
  bands: ["1"],
  dtype: "float32",
  nodata: null,
  suggested_cmap: "terrain",
  size_bytes: 3 * 1024 * 1024,
  mtime: 1,
};

/** The section starts folded, like the layer groups: open it to read rows. */
function renderOpen() {
  render(<FilesSection />);
  fireEvent.click(screen.getByRole("button", { name: /^Files/ }));
}

describe("FilesSection", () => {
  beforeEach(() => {
    useWorkbenchStore.setState({
      api: null,
      health: null,
      job: null,
      log: [],
      vectors: [],
      styles: {},
      revealLayerId: null,
    });
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    vi.unstubAllGlobals();
  });

  it("starts folded, with the header as the way in", async () => {
    const files = vi.fn().mockResolvedValue(FILES);
    useWorkbenchStore.setState({ api: apiWith(files) });
    render(<FilesSection />);

    const header = screen.getByRole("button", { name: /^Files/ });
    expect(header.getAttribute("aria-expanded")).toBe("false");
    await waitFor(() => expect(files).toHaveBeenCalled());
    // Counted while closed, so the header still says how much is in there.
    expect(screen.getByText(/4 · 3\.0 MB/)).toBeTruthy();
    expect(screen.queryByText("ndvi.png")).toBeNull();

    fireEvent.click(header);
    await waitFor(() => expect(screen.getByText("ndvi.png")).toBeTruthy());
  });

  it("lists the outputs folder grouped by kind, with sizes", async () => {
    const files = vi.fn().mockResolvedValue(FILES);
    useWorkbenchStore.setState({ api: apiWith(files) });
    renderOpen();

    await waitFor(() => expect(screen.getByText("ndvi.png")).toBeTruthy());
    expect(files).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Images")).toBeTruthy();
    expect(screen.getByText("GIS")).toBeTruthy();
    expect(screen.getByText("20 KB")).toBeTruthy();
    expect(screen.getByText("3.0 MB")).toBeTruthy();
    // Count and total, so the folder is measured without opening anything.
    expect(screen.getByText(/4 · 3\.0 MB/)).toBeTruthy();
  });

  it("copies the console expression for a file", async () => {
    const files = vi.fn().mockResolvedValue(FILES);
    useWorkbenchStore.setState({ api: apiWith(files) });
    renderOpen();

    await waitFor(() => expect(screen.getByText("ndvi.png")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Copy console reference for ndvi.png" }));

    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('cfg.OUT / "ndvi.png"'),
    );
    expect(useWorkbenchStore.getState().log.join("\n")).toContain('cfg.OUT / "ndvi.png"');
  });

  it("says the folder is empty in the header, and shows no rows", async () => {
    const files = vi.fn().mockResolvedValue([]);
    useWorkbenchStore.setState({ api: apiWith(files) });
    renderOpen();

    await waitFor(() => expect(screen.getByText(/empty/)).toBeTruthy());
    // No explanatory block under it: an empty list is the explanation.
    expect(screen.queryByText(/No files yet/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy cfg.OUT" })).toBeNull();
  });

  it("turns a vector in the folder into a layer on the map", async () => {
    const files = vi.fn().mockResolvedValue(FILES);
    useWorkbenchStore.setState({ api: apiWith(files) });
    const body = JSON.stringify({
      type: "FeatureCollection",
      features: [
        { type: "Feature", geometry: { type: "Point", coordinates: [30.1, -19.5] }, properties: {} },
        { type: "Feature", geometry: { type: "Point", coordinates: [30.2, -19.6] }, properties: {} },
      ],
    });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => body });
    vi.stubGlobal("fetch", fetchMock);

    renderOpen();
    await waitFor(() => expect(screen.getByText("aoi.geojson")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Add aoi.geojson to layers" }));

    await waitFor(() => expect(useWorkbenchStore.getState().vectors).toHaveLength(1));
    expect(fetchMock).toHaveBeenCalledWith("/files/aoi.geojson");
    expect(useWorkbenchStore.getState().vectors[0]).toMatchObject({
      name: "aoi.geojson",
      featureCount: 2,
    });
    expect(useWorkbenchStore.getState().log.join("\n")).toContain(
      "vector layer added: aoi.geojson (2 features)",
    );
  });

  it("offers the layer action only for vectors, and says why it failed", async () => {
    const files = vi.fn().mockResolvedValue(FILES);
    useWorkbenchStore.setState({ api: apiWith(files) });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => "not geojson at all" }),
    );

    renderOpen();
    await waitFor(() => expect(screen.getByText("aoi.geojson")).toBeTruthy());
    // A raster or a PNG is not a vector layer, so no button is offered.
    expect(screen.queryByRole("button", { name: "Add ndvi.png to layers" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add elevation.tif to layers" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Add aoi.geojson to layers" }));
    await waitFor(() =>
      expect(useWorkbenchStore.getState().log.join("\n")).toContain("could not add aoi.geojson"),
    );
    expect(useWorkbenchStore.getState().vectors).toHaveLength(0);
  });

  it("points at the layer a raster already is, without copying it", async () => {
    const files = vi.fn().mockResolvedValue(FILES);
    const layers = vi.fn().mockResolvedValue([OUTPUT_LAYER]);
    useWorkbenchStore.setState({ api: apiWith(files, layers) });

    renderOpen();
    await waitFor(() => expect(screen.getByText("elevation.tif")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Show elevation.tif in layers" }));

    await waitFor(() =>
      expect(useWorkbenchStore.getState().revealLayerId).toBe("output__elevation.tif"),
    );
    expect(layers).toHaveBeenCalled();
    // On the map, not merely listed.
    expect(useWorkbenchStore.getState().styles["output__elevation.tif"].visible).toBe(true);
    expect(useWorkbenchStore.getState().log.join("\n")).toContain("layer shown: elevation.tif");
    act(() => useWorkbenchStore.getState().revealLayer(null));
  });

  it("says so when a raster in the folder is not a layer the engine can read", async () => {
    const files = vi.fn().mockResolvedValue(FILES);
    const layers = vi.fn().mockResolvedValue([]);
    useWorkbenchStore.setState({ api: apiWith(files, layers) });

    renderOpen();
    await waitFor(() => expect(screen.getByText("elevation.tif")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Show elevation.tif in layers" }));

    await waitFor(() =>
      expect(useWorkbenchStore.getState().log.join("\n")).toContain(
        "elevation.tif is not a raster the engine can read as a layer",
      ),
    );
    expect(useWorkbenchStore.getState().revealLayerId).toBeNull();
  });

  it("opens the workspace file manager from its header", async () => {
    const files = vi.fn().mockResolvedValue(FILES);
    useWorkbenchStore.setState({ api: apiWith(files) });
    render(<FilesSection />);

    fireEvent.click(screen.getByRole("button", { name: "Browse workspace files" }));

    expect(useWorkbenchStore.getState().fileManagerOpen).toBe(true);
    expect(useWorkbenchStore.getState().fileManagerPath).toBe("outputs");
  });

  it("says when the folder could not be read", async () => {
    const files = vi.fn().mockRejectedValue(new Error("/files → HTTP 503"));
    useWorkbenchStore.setState({ api: apiWith(files) });
    renderOpen();

    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("HTTP 503"));
  });

  it("reloads when a run finishes", async () => {
    const files = vi.fn().mockResolvedValue(FILES);
    useWorkbenchStore.setState({
      api: apiWith(files),
      job: { id: "j1", status: "running" } as never,
    });
    renderOpen();
    await waitFor(() => expect(files).toHaveBeenCalledTimes(1));

    act(() => {
      useWorkbenchStore.setState({ job: { id: "j1", status: "done" } as never });
    });
    await waitFor(() => expect(files).toHaveBeenCalledTimes(2));
  });
});

describe("fileList", () => {
  it("orders groups the way the panel shows them", () => {
    expect(groupFiles(FILES).map((group) => group.kind)).toEqual(["image", "table", "gis", "raster"]);
  });

  it("knows which files the canvas can draw", () => {
    expect(isVectorFileName("aoi.geojson")).toBe(true);
    expect(isVectorFileName("sites.KML")).toBe(true);
    expect(isVectorFileName("ndvi.png")).toBe(false);
    expect(isVectorFileName("master_site_dossier.json")).toBe(false);
  });

  it("writes the console expression the sandbox takes", () => {
    expect(consoleReference("stats.csv")).toBe('cfg.OUT / "stats.csv"');
  });

  it("keeps sizes readable and never negative", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(900)).toBe("900 B");
    expect(formatBytes(5 * 1024 * 1024 * 1024)).toBe("5.00 GB");
    expect(formatBytes(-1)).toBe("—");
  });

  it("lists what a fetch downloaded, under the folder it came from", async () => {
    const files = vi.fn().mockResolvedValue([]);
    useWorkbenchStore.setState({
      api: apiWith(files, undefined, [
        { name: "dem.tif", kind: "raster", size_bytes: 4_096, mtime: 1 },
      ]),
    });
    renderOpen();

    expect(await screen.findByText("Fetched data")).toBeInTheDocument();
    expect(screen.getByText("dem.tif")).toBeInTheDocument();
    // The reference points at the folder the file is actually in.
    expect(screen.getByTitle('cfg.RAW / "dem.tif"')).toBeInTheDocument();
  });
});
