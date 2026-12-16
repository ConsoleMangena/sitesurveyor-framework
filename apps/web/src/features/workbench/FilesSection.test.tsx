/**
 * The sandbox's folder view: the outputs folder under the layer tree, with the
 * workspace path for each file one click away, so a file made in a run can be
 * named again without hunting for its path.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import FilesSection from "./FilesSection";
import type { EngineApi } from "./engineApi";
import type { FileArtifact } from "./types";
import { useWorkbenchStore } from "./workbench-store";

/**
 * A flat folder as the engine still serves the outputs: every artifact sits at
 * the top level, so `path` and `name` are the same string and `folder` is "".
 */
const FILES: FileArtifact[] = [
  { name: "ndvi.png", path: "ndvi.png", folder: "", kind: "image", size_bytes: 20_480, mtime: 1 },
  { name: "aoi.geojson", path: "aoi.geojson", folder: "", kind: "gis", size_bytes: 512, mtime: 1 },
  { name: "stats.csv", path: "stats.csv", folder: "", kind: "table", size_bytes: 2_048, mtime: 1 },
  {
    name: "elevation.tif",
    path: "elevation.tif",
    folder: "",
    kind: "raster",
    size_bytes: 3 * 1024 * 1024,
    mtime: 1,
  },
];

/**
 * A fetched folder as the new contract serves it: a real overpass in its own
 * dated folder, a GeoMAD composite in a windowed one, and a static coverage.
 */
const FETCHED: FileArtifact[] = [
  {
    name: "optical_red.tif",
    path: "sentinel-2/2023-06-05/optical_red.tif",
    folder: "sentinel-2/2023-06-05",
    kind: "raster",
    size_bytes: 1_024,
    mtime: 1,
  },
  {
    name: "scene.json",
    path: "sentinel-2/2023-06-05/scene.json",
    folder: "sentinel-2/2023-06-05",
    kind: "document",
    size_bytes: 128,
    mtime: 1,
  },
  {
    name: "optical_green.tif",
    path: "sentinel-2/2023-annual/optical_green.tif",
    folder: "sentinel-2/2023-annual",
    kind: "raster",
    size_bytes: 2_048,
    mtime: 1,
  },
  {
    name: "dem.tif",
    path: "cop-dem/dem.tif",
    folder: "cop-dem",
    kind: "raster",
    size_bytes: 4_096,
    mtime: 1,
  },
];

/**
 * The panel reads three folders now: the outputs, the data a fetch left in
 * `cfg.RAW`, and the evidence prepared in `cfg.EXTERNAL`. `files` here is the
 * outputs list, so the assertions below still describe what the workbench
 * produced; `fetched` is the raw folder and `prepared` the external one.
 */
function apiWith(
  files: ReturnType<typeof vi.fn>,
  layers: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue([]),
  fetched: FileArtifact[] = [],
  prepared: FileArtifact[] = [],
): EngineApi {
  return {
    files: vi.fn(async (directory: string) => {
      if (directory === "raw") return fetched;
      if (directory === "external") return prepared;
      return await (files as () => Promise<FileArtifact[]>)();
    }),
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

  it("copies the workspace path of a file", async () => {
    const files = vi.fn().mockResolvedValue(FILES);
    useWorkbenchStore.setState({ api: apiWith(files) });
    renderOpen();

    await waitFor(() => expect(screen.getByText("ndvi.png")).toBeTruthy());
    fireEvent.click(
      screen.getByRole("button", { name: "Copy the path of ndvi.png" }),
    );

    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        "outputs/ndvi.png",
      ),
    );
    expect(useWorkbenchStore.getState().log.join("\n")).toContain(
      "outputs/ndvi.png",
    );
  });

  it("says the folder is empty in the header, and shows no rows", async () => {
    const files = vi.fn().mockResolvedValue([]);
    useWorkbenchStore.setState({ api: apiWith(files) });
    renderOpen();

    await waitFor(() => expect(screen.getByText(/empty/)).toBeTruthy());
    // No explanatory block under it: an empty list is the explanation.
    expect(screen.queryByText(/No files yet/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Copy the path of/ }),
    ).toBeNull();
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

  it("lists the evidence prepared in data/external, which no survey writes", async () => {
    const files = vi.fn().mockResolvedValue(FILES);
    useWorkbenchStore.setState({
      api: apiWith(files, undefined, [], [
        {
          name: "rain_mean.tif",
          path: "rain_mean.tif",
          folder: "",
          kind: "raster",
          size_bytes: 1_024,
          mtime: 1,
        },
      ]),
    });
    renderOpen();

    expect(await screen.findByText("Prepared")).toBeTruthy();
    expect(screen.getByText("rain_mean.tif")).toBeTruthy();
    // Counted with the others, so the header measures the whole set.
    expect(screen.getByText(/5 · 3\.0 MB/)).toBeTruthy();
  });

  it("opens the workspace file manager from its header", async () => {
    const files = vi.fn().mockResolvedValue(FILES);
    useWorkbenchStore.setState({ api: apiWith(files) });
    render(<FilesSection />);

    fireEvent.click(screen.getByRole("button", { name: "Browse workspace files" }));

    expect(useWorkbenchStore.getState().fileManagerOpen).toBe(true);
    // The workspace root, not one folder: this button promises every file, and
    // these three lists are only the ones the panel itself reads.
    expect(useWorkbenchStore.getState().fileManagerPath).toBe("");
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

  it("files a fetched scene under its own folder", async () => {
    const files = vi.fn().mockResolvedValue([]);
    useWorkbenchStore.setState({ api: apiWith(files, undefined, FETCHED) });
    renderOpen();

    await waitFor(() => expect(screen.getByText("optical_red.tif")).toBeTruthy());
    // One heading per folder, not one flat list of five loose files.
    expect(screen.getByText("sentinel-2/2023-06-05")).toBeTruthy();
    expect(screen.getByText("sentinel-2/2023-annual")).toBeTruthy();
    expect(screen.getByText("cop-dem")).toBeTruthy();

    // ...and each file sits under its own heading.
    const scene = screen.getByText("sentinel-2/2023-06-05").parentElement as HTMLElement;
    expect(within(scene).getByText("optical_red.tif")).toBeTruthy();
    expect(within(scene).getByText("scene.json")).toBeTruthy();
    expect(within(scene).queryByText("dem.tif")).toBeNull();

    // The basename is the row; the path is its tooltip and its preview line.
    expect(screen.getByTitle("data/raw/sentinel-2/2023-06-05/optical_red.tif")).toBeTruthy();
    expect(
      screen.getByText("sentinel-2/2023-06-05/optical_red.tif", { selector: "span" }),
    ).toBeTruthy();
    // The heading itself says which workspace folder it is.
    expect(screen.getByTitle("data/raw/cop-dem")).toBeTruthy();
  });

  it("keeps a flat folder readable, under the top-level heading", async () => {
    const files = vi.fn().mockResolvedValue(FILES);
    useWorkbenchStore.setState({ api: apiWith(files) });
    renderOpen();

    await waitFor(() => expect(screen.getByText("ndvi.png")).toBeTruthy());
    expect(screen.getByText("(top level)")).toBeTruthy();
    // Flat outputs are unchanged: the basename is the whole relative path.
    expect(screen.getByTitle("outputs/ndvi.png")).toBeTruthy();
    expect(screen.getByText("Images")).toBeTruthy();
  });

  it("downloads a nested file by its relative path, under its basename", async () => {
    const files = vi.fn().mockResolvedValue([]);
    useWorkbenchStore.setState({
      api: apiWith(files, undefined, [FETCHED[0]]),
    });
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:band"), revokeObjectURL: vi.fn() });
    // The <a download> click is jsdom's business, not this test's.
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      blob: async () => new Blob(["tif"]),
    });
    vi.stubGlobal("fetch", fetchMock);

    renderOpen();
    await waitFor(() => expect(screen.getByText("optical_red.tif")).toBeTruthy());
    fireEvent.click(
      screen.getByRole("button", { name: "Save sentinel-2/2023-06-05/optical_red.tif" }),
    );

    // The download route takes the path below the folder, not the bare name.
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/files/sentinel-2/2023-06-05/optical_red.tif?dir=raw"),
    );
    expect(clicked).toHaveBeenCalled();
    expect(
      useWorkbenchStore.getState().log.filter((line) => line.includes("could not save")),
    ).toEqual([]);
    clicked.mockRestore();
  });

  it("adds a nested vector from a prepared folder, by its relative path", async () => {
    const files = vi.fn().mockResolvedValue([]);
    useWorkbenchStore.setState({
      api: apiWith(files, undefined, [], [
        {
          name: "sites.geojson",
          path: "evidence/sites.geojson",
          folder: "evidence",
          kind: "gis",
          size_bytes: 512,
          mtime: 1,
        },
      ]),
    });
    const body = JSON.stringify({
      type: "FeatureCollection",
      features: [
        { type: "Feature", geometry: { type: "Point", coordinates: [30.1, -19.5] }, properties: {} },
      ],
    });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => body });
    vi.stubGlobal("fetch", fetchMock);

    renderOpen();
    await waitFor(() => expect(screen.getByText("sites.geojson")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Add evidence/sites.geojson to layers" }));

    await waitFor(() => expect(useWorkbenchStore.getState().vectors).toHaveLength(1));
    expect(fetchMock).toHaveBeenCalledWith("/files/evidence/sites.geojson?dir=external");
    // The layer keeps the basename: one file, one layer name.
    expect(useWorkbenchStore.getState().vectors[0]).toMatchObject({
      name: "sites.geojson",
      featureCount: 1,
    });
  });

  it("searches the relative path, so a folder segment finds a whole scene", async () => {
    const files = vi.fn().mockResolvedValue([]);
    useWorkbenchStore.setState({ api: apiWith(files, undefined, FETCHED) });
    renderOpen();

    await waitFor(() => expect(screen.getByText("dem.tif")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Search files"), { target: { value: "2023-annual" } });

    await waitFor(() => expect(screen.queryByText("dem.tif")).toBeNull());
    expect(screen.getByText("optical_green.tif")).toBeTruthy();
    expect(screen.getByText("sentinel-2/2023-annual")).toBeTruthy();
    expect(screen.queryByText("sentinel-2/2023-06-05")).toBeNull();

    // A basename still finds its file, and an unmatched query says so.
    fireEvent.change(screen.getByLabelText("Search files"), { target: { value: "dem" } });
    await waitFor(() => expect(screen.getByText("dem.tif")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Search files"), { target: { value: "zzz" } });
    await waitFor(() => expect(screen.getByText(/no file matches/)).toBeTruthy());
  });

  it("lists what a fetch downloaded, under the folder it came from", async () => {
    const files = vi.fn().mockResolvedValue([]);
    useWorkbenchStore.setState({
      api: apiWith(files, undefined, [
        { name: "dem.tif", path: "dem.tif", folder: "", kind: "raster", size_bytes: 4_096, mtime: 1 },
      ]),
    });
    renderOpen();

    expect(await screen.findByText("Fetched data")).toBeInTheDocument();
    expect(screen.getByText("dem.tif")).toBeInTheDocument();
    // The reference points at the folder the file is actually in.
    expect(screen.getByTitle("data/raw/dem.tif")).toBeInTheDocument();
  });
});
