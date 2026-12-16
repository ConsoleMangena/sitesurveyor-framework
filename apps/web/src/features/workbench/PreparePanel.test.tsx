/**
 * The Prepare view: five derived products, an align, a mosaic, a report.
 *
 * The panel's job is to send the body the engine's contract names, and to keep
 * a control that cannot work disabled with its reason written next to it — a
 * button that starts a job which dies a second later is worse than a greyed one
 * that says which fetch is missing. The engine is mocked here; the job shape and
 * the store's own behaviour are tested where they live.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { EngineApi } from "./engineApi";
import PreparePanel from "./PreparePanel";
import { useWorkbenchStore } from "./workbench-store";
import type { JobInfo, LayerInfo } from "./types";
import { CLOUD_MASK_KEY } from "./prepare";

const JOB: JobInfo = {
  id: "job-1",
  kind: "derive",
  title: "Derive slope",
  status: "queued",
  error: null,
  started: null,
  finished: null,
  events: 0,
  dropped: 0,
};

/** A layer as `/layers` serves it, complete except for the field under test. */
function layer(overrides: Partial<LayerInfo> & { name: string }): LayerInfo {
  const { name, ...rest } = overrides;
  return {
    id: `data/raw/${name}.tif`,
    group: "raw",
    path: `/workspace/data/raw/${name}.tif`,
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
    ...rest,
    name,
  };
}

const DEM = layer({
  name: "dem",
  dtype: "int16",
  bands: ["elevation"],
  suggested_cmap: "terrain",
});
const DEM_NORTH = layer({ name: "dem_north", dtype: "int16", suggested_cmap: "terrain" });
const DEM_SOUTH = layer({ name: "dem_south", dtype: "int16", suggested_cmap: "terrain" });
const OPTICAL_RED = layer({
  name: "optical_red",
  id: "data/raw/sentinel-2/2023-06-05/optical_red.tif",
  dtype: "uint16",
});
const OPTICAL_NIR = layer({
  name: "optical_nir",
  id: "data/raw/sentinel-2/2023-06-05/optical_nir.tif",
  dtype: "uint16",
});
const LANDCOVER = layer({ name: "landcover", dtype: "uint8", bands: ["class"] });
/** The same two bands, over a second overpass — what a median needs. */
const OPTICAL_RED_2024 = layer({
  name: "optical_red",
  id: "data/raw/sentinel-2/2024-08-11/optical_red.tif",
  dtype: "uint16",
});
const NDVI_2023 = layer({
  name: "ndvi_2023",
  id: "outputs/ndvi_2023.tif",
  group: "output",
  mtime: 1_700_000_000,
  suggested_cmap: "RdYlGn",
});
const NDVI_2024 = layer({
  name: "ndvi_2024",
  id: "outputs/ndvi_2024.tif",
  group: "output",
  mtime: 1_760_000_000,
  suggested_cmap: "RdYlGn",
});
const SCORE = layer({
  name: "site_score",
  id: "outputs/site_score.tif",
  group: "output",
  mtime: 1_730_000_000,
});

/** The store's own actions, restored before each test that replaces them. */
const store = useWorkbenchStore.getState();

/** A stand-in engine carrying only the calls the panel makes. */
function mockApi(overrides: Partial<EngineApi> = {}) {
  const api = {
    derive: vi.fn(async () => JOB),
    align: vi.fn(async () => JOB),
    mosaic: vi.fn(async () => JOB),
    composite: vi.fn(async () => JOB),
    delta: vi.fn(async () => JOB),
    report: vi.fn(async () => JOB),
    archiveUrl: vi.fn((path: string) => `http://engine.test/ws/archive?path=${path}`),
    ...overrides,
  };
  useWorkbenchStore.setState({ api: api as unknown as EngineApi });
  return api;
}

/**
 * The store's submit path, without the SSE chain: it hands the panel's callback
 * the mock engine, exactly as `startJob` does.
 */
function startJobs(api: { [key: string]: unknown }) {
  const startJob = vi.fn((submit: (engine: EngineApi) => Promise<JobInfo>) =>
    submit(api as unknown as EngineApi),
  );
  useWorkbenchStore.setState({ startJob: startJob as never });
  return startJob;
}

/** The same path on a failure: `startJob` logs it and answers null. */
function startJobsFailing(api: { [key: string]: unknown }) {
  const startJob = vi.fn(async (submit: (engine: EngineApi) => Promise<JobInfo>) => {
    try {
      return await submit(api as unknown as EngineApi);
    } catch {
      return null;
    }
  });
  useWorkbenchStore.setState({ startJob: startJob as never });
  return startJob;
}

/** Sections start folded, except the one the panel opens with. */
function openSection(name: RegExp) {
  const heading = screen.getByRole("button", { name });
  if (heading.getAttribute("aria-expanded") === "false") fireEvent.click(heading);
}

beforeEach(() => {
  localStorage.clear();
  useWorkbenchStore.setState({
    connection: "ready",
    api: null,
    layers: [],
    job: null,
    log: [],
    logSources: [],
    appendLog: store.appendLog,
    startJob: store.startJob,
  });
});

describe("terrain and indices", () => {
  it("posts every product with the defaults the contract names", async () => {
    const api = mockApi();
    startJobs(api);
    useWorkbenchStore.setState({ layers: [DEM, OPTICAL_RED, OPTICAL_NIR] });
    render(<PreparePanel />);

    fireEvent.click(screen.getByRole("button", { name: "Slope" }));
    await waitFor(() => expect(api.derive).toHaveBeenCalledTimes(1));
    expect(api.derive).toHaveBeenLastCalledWith({ product: "slope", to: "external" });

    fireEvent.click(screen.getByRole("button", { name: "Aspect" }));
    await waitFor(() => expect(api.derive).toHaveBeenCalledTimes(2));
    expect(api.derive).toHaveBeenLastCalledWith({ product: "aspect", to: "external" });

    // Hillshade is lit from the north-west at the conventional 45°.
    fireEvent.click(screen.getByRole("button", { name: "Hillshade" }));
    await waitFor(() => expect(api.derive).toHaveBeenCalledTimes(3));
    expect(api.derive).toHaveBeenLastCalledWith({
      product: "hillshade",
      to: "external",
      azimuth: 315,
      altitude: 45,
    });

    // TPI reads landform at a 300 m radius.
    fireEvent.click(screen.getByRole("button", { name: "TPI" }));
    await waitFor(() => expect(api.derive).toHaveBeenCalledTimes(4));
    expect(api.derive).toHaveBeenLastCalledWith({
      product: "tpi",
      to: "external",
      radius_m: 300,
    });

    fireEvent.click(screen.getByRole("button", { name: "NDVI" }));
    await waitFor(() => expect(api.derive).toHaveBeenCalledTimes(5));
    // The mask is said out loud, and it is the engine's own default.
    expect(api.derive).toHaveBeenLastCalledWith({
      product: "ndvi",
      to: "external",
      mask: true,
    });
    expect(
      screen.getByText(/NDVI drops the pixels the scene classification calls cloud/i),
    ).toBeInTheDocument();
  });

  it("disables the terrain products without a DEM, and says which fetch", () => {
    mockApi();
    useWorkbenchStore.setState({ layers: [OPTICAL_RED, OPTICAL_NIR] });
    render(<PreparePanel />);

    const slope = screen.getByRole("button", { name: "Slope" });
    expect(slope).toBeDisabled();
    expect(slope.getAttribute("title")).toMatch(/no dem/i);
    expect(screen.getByText(/Terrain products need a DEM/i)).toBeInTheDocument();
    // NDVI reads no elevation, so it stays available on the bands it has.
    expect(screen.getByRole("button", { name: "NDVI" })).toBeEnabled();
  });

  it("disables NDVI without the optical bands, with a title that says which", () => {
    mockApi();
    useWorkbenchStore.setState({ layers: [DEM, OPTICAL_RED] });
    render(<PreparePanel />);

    const ndvi = screen.getByRole("button", { name: "NDVI" });
    expect(ndvi).toBeDisabled();
    expect(ndvi.getAttribute("title")).toMatch(/near-infrared/i);
    // The four terrain products read the DEM and are unaffected.
    for (const name of ["Slope", "Aspect", "Hillshade", "TPI"]) {
      expect(screen.getByRole("button", { name })).toBeEnabled();
    }
  });

  it("disables every action while the engine is not connected", () => {
    useWorkbenchStore.setState({ api: null, layers: [DEM, OPTICAL_NIR, OPTICAL_RED] });
    render(<PreparePanel />);
    openSection(/^Align a layer/);

    expect(screen.getByRole("button", { name: "Slope" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "NDVI" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Align" })).toBeDisabled();
    expect(screen.getByText(/The engine is not connected/i)).toBeInTheDocument();
  });
});

describe("aligning a layer", () => {
  it("aligns onto the DEM grid with the resampling the layer wants", async () => {
    const api = mockApi();
    startJobs(api);
    // The DEM is both the first layer and the grid; a float surface smooths.
    useWorkbenchStore.setState({ layers: [DEM, OPTICAL_RED] });
    render(<PreparePanel />);
    openSection(/^Align a layer/);

    // The DEM is the grid to match before anything is chosen.
    expect(screen.getByLabelText("Grid to match")).toHaveValue(DEM.id);
    expect(screen.getByRole("button", { name: "Bilinear" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: "Align" }));
    await waitFor(() => expect(api.align).toHaveBeenCalledTimes(1));
    expect(api.align).toHaveBeenLastCalledWith({
      id: DEM.id,
      like: DEM.id,
      knob: "bilinear",
      to: "external",
    });
  });

  it("aligns onto the AOI grid when that is the grid chosen", async () => {
    const api = mockApi();
    startJobs(api);
    useWorkbenchStore.setState({ layers: [OPTICAL_RED, DEM] });
    render(<PreparePanel />);
    openSection(/^Align a layer/);

    fireEvent.change(screen.getByLabelText("Grid to match"), {
      target: { value: "aoi" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Align" }));

    await waitFor(() => expect(api.align).toHaveBeenCalledTimes(1));
    // No `like`: the engine reads the AOI grid, at its own cell size.
    expect(api.align).toHaveBeenLastCalledWith({
      id: OPTICAL_RED.id,
      knob: "bilinear",
      to: "external",
    });
  });

  it("starts from nearest for a class layer, and follows the operator afterwards", async () => {
    const api = mockApi();
    startJobs(api);
    useWorkbenchStore.setState({ layers: [LANDCOVER, DEM] });
    render(<PreparePanel />);
    openSection(/^Align a layer/);

    // Blending zone 3 into zone 7 would invent a class that does not exist.
    expect(screen.getByRole("button", { name: "Nearest" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByText("classes")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Bilinear" }));
    fireEvent.click(screen.getByRole("button", { name: "Align" }));

    await waitFor(() => expect(api.align).toHaveBeenCalledTimes(1));
    expect(api.align).toHaveBeenLastCalledWith({
      id: LANDCOVER.id,
      like: DEM.id,
      knob: "bilinear",
      to: "external",
    });
  });
});

describe("mosaicking tiles", () => {
  it("stays disabled under two tiles, and says a mosaic needs two", () => {
    const api = mockApi();
    startJobs(api);
    useWorkbenchStore.setState({ layers: [DEM_NORTH, DEM_SOUTH, OPTICAL_RED] });
    render(<PreparePanel />);
    openSection(/^Mosaic tiles/);

    const mosaic = screen.getByRole("button", { name: "Mosaic" });
    expect(mosaic).toBeDisabled();
    expect(screen.getByText(/A mosaic needs two tiles/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "dem_north" }));
    expect(mosaic).toBeDisabled();

    fireEvent.click(screen.getByRole("checkbox", { name: "dem_south" }));
    expect(mosaic).toBeEnabled();
  });

  it("offers only the layers that are tiles of one product", () => {
    mockApi();
    useWorkbenchStore.setState({ layers: [DEM_NORTH, DEM_SOUTH, OPTICAL_RED] });
    render(<PreparePanel />);
    openSection(/^Mosaic tiles/);

    expect(screen.getByRole("checkbox", { name: "dem_north" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "dem_south" })).toBeInTheDocument();
    // `optical_red` has no sibling, so it is not a tile of anything.
    expect(screen.queryByRole("checkbox", { name: "optical_red" })).toBeNull();
  });

  it("posts the chosen tiles under the name in the field", async () => {
    const api = mockApi();
    startJobs(api);
    useWorkbenchStore.setState({ layers: [DEM_NORTH, DEM_SOUTH] });
    render(<PreparePanel />);
    openSection(/^Mosaic tiles/);

    fireEvent.click(screen.getByRole("checkbox", { name: "dem_north" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "dem_south" }));
    expect(screen.getByLabelText("Mosaic name")).toHaveValue("mosaic");

    fireEvent.change(screen.getByLabelText("Mosaic name"), {
      target: { value: "dem_site" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mosaic" }));

    await waitFor(() => expect(api.mosaic).toHaveBeenCalledTimes(1));
    expect(api.mosaic).toHaveBeenLastCalledWith({
      inputs: [DEM_NORTH.id, DEM_SOUTH.id],
      out: "dem_site",
      to: "external",
    });
  });
});

describe("a median over the overpasses on disk", () => {
  it("stays disabled under two overpasses, and says how many are held", () => {
    mockApi();
    // Two bands of one overpass are one date, not two: the count is folders.
    useWorkbenchStore.setState({ layers: [OPTICAL_RED, OPTICAL_NIR, DEM] });
    render(<PreparePanel />);
    openSection(/^Median composite/);

    const composite = screen.getByRole("button", { name: "Composite" });
    expect(composite).toBeDisabled();
    expect(composite.getAttribute("title")).toMatch(/holds 2023-06-05 only/i);
    expect(
      screen.getByText(/A median needs two overpasses .* holds 2023-06-05 only/i),
    ).toBeInTheDocument();
    // The name is the label the engine writes until it is typed over.
    expect(screen.getByLabelText("Composite name")).toHaveValue("median");
  });

  it("needs no overpass at all to say so", () => {
    mockApi();
    useWorkbenchStore.setState({ layers: [DEM, LANDCOVER] });
    render(<PreparePanel />);
    openSection(/^Median composite/);

    expect(screen.getByRole("button", { name: "Composite" })).toBeDisabled();
    expect(screen.getByText(/A median needs two overpasses .* holds none/i)).toBeInTheDocument();
  });

  it("enables at two overpasses, names them, and posts the request", async () => {
    const api = mockApi();
    startJobs(api);
    useWorkbenchStore.setState({ layers: [OPTICAL_RED, OPTICAL_NIR, OPTICAL_RED_2024] });
    render(<PreparePanel />);
    openSection(/^Median composite/);

    expect(screen.getByRole("button", { name: "Composite" })).toBeEnabled();
    expect(screen.getByText(/Reading 2023-06-05, 2024-08-11/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Composite" }));
    await waitFor(() => expect(api.composite).toHaveBeenCalledTimes(1));
    expect(api.composite).toHaveBeenLastCalledWith({ out: "median", min_scenes: 2 });
  });

  it("bounds the window, and labels the output the way the engine would", async () => {
    const api = mockApi();
    startJobs(api);
    useWorkbenchStore.setState({ layers: [OPTICAL_RED, OPTICAL_RED_2024] });
    render(<PreparePanel />);
    openSection(/^Median composite/);

    fireEvent.change(screen.getByLabelText("Composite from"), {
      target: { value: "2023-06-01" },
    });
    fireEvent.change(screen.getByLabelText("Composite to"), {
      target: { value: "2024-09-01" },
    });
    // Both ends given: the label the engine writes names the window.
    expect(screen.getByLabelText("Composite name")).toHaveValue(
      "2023-06-01_2024-09-01-median",
    );

    fireEvent.click(screen.getByRole("button", { name: "Composite" }));
    await waitFor(() => expect(api.composite).toHaveBeenCalledTimes(1));
    expect(api.composite).toHaveBeenLastCalledWith({
      from: "2023-06-01",
      to: "2024-09-01",
      out: "2023-06-01_2024-09-01-median",
      min_scenes: 2,
    });

    // A typed name wins over the window's label.
    fireEvent.change(screen.getByLabelText("Composite name"), {
      target: { value: "dry_season" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Composite" }));
    await waitFor(() => expect(api.composite).toHaveBeenCalledTimes(2));
    expect(api.composite).toHaveBeenLastCalledWith({
      from: "2023-06-01",
      to: "2024-09-01",
      out: "dry_season",
      min_scenes: 2,
    });
  });

  it("shows the engine's own detail when a median is refused", async () => {
    const appendLog = vi.fn();
    const api = mockApi({
      composite: vi.fn(async () => {
        throw new Error(
          "/composite → HTTP 400 — nothing to median: no scene folder holds optical_red.tif",
        );
      }),
    });
    startJobsFailing(api);
    useWorkbenchStore.setState({
      layers: [OPTICAL_RED, OPTICAL_RED_2024],
      appendLog,
    });
    render(<PreparePanel />);
    openSection(/^Median composite/);

    // Enabled, and refused for a reason the button could not have known.
    fireEvent.click(screen.getByRole("button", { name: "Composite" }));

    const note = await screen.findByRole("alert");
    expect(note).toHaveTextContent("/composite");
    expect(note).toHaveTextContent("nothing to median");
    await waitFor(() =>
      expect(appendLog).toHaveBeenCalledWith(
        expect.stringContaining("!! /composite failed: "),
      ),
    );
  });

  it("disables the median when the window holds fewer than two overpasses", () => {
    mockApi();
    useWorkbenchStore.setState({ layers: [OPTICAL_RED, OPTICAL_RED_2024] });
    render(<PreparePanel />);
    openSection(/^Median composite/);

    // Both overpasses are on disk, but the window keeps one of them.
    fireEvent.change(screen.getByLabelText("Composite from"), {
      target: { value: "2024-01-01" },
    });
    expect(screen.getByRole("button", { name: "Composite" })).toBeDisabled();
    expect(screen.getByText(/No two overpasses between those dates/i)).toBeInTheDocument();
  });
});

describe("the difference between two layers", () => {
  it("starts from the newest two outputs, and posts a − b", async () => {
    const api = mockApi();
    startJobs(api);
    useWorkbenchStore.setState({ layers: [NDVI_2023, SCORE, NDVI_2024] });
    render(<PreparePanel />);
    openSection(/^Change/);

    // Newest first: a difference between two deliverables reads as change.
    expect(screen.getByLabelText("Difference a")).toHaveValue(NDVI_2024.id);
    expect(screen.getByLabelText("Difference b")).toHaveValue(SCORE.id);
    expect(screen.getByText(/site_score\.tif/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Difference" }));
    await waitFor(() => expect(api.delta).toHaveBeenCalledTimes(1));
    expect(api.delta).toHaveBeenLastCalledWith({
      a: NDVI_2024.id,
      b: SCORE.id,
      to: "external",
    });
  });

  it("posts the pair the operator picks, and refuses one layer twice", async () => {
    const api = mockApi();
    startJobs(api);
    // Two layers that are neither outputs nor indices: the pair is theirs.
    useWorkbenchStore.setState({ layers: [DEM, LANDCOVER] });
    render(<PreparePanel />);
    openSection(/^Change/);

    const difference = screen.getByRole("button", { name: "Difference" });
    expect(difference).toBeEnabled();

    fireEvent.change(screen.getByLabelText("Difference b"), {
      target: { value: DEM.id },
    });
    expect(difference).toBeDisabled();
    expect(difference.getAttribute("title")).toMatch(/two different layers/i);

    fireEvent.change(screen.getByLabelText("Difference b"), {
      target: { value: LANDCOVER.id },
    });
    fireEvent.click(difference);
    await waitFor(() => expect(api.delta).toHaveBeenCalledTimes(1));
    expect(api.delta).toHaveBeenLastCalledWith({
      a: DEM.id,
      b: LANDCOVER.id,
      to: "external",
    });
  });

  it("needs two layers, and says so with one", () => {
    mockApi();
    useWorkbenchStore.setState({ layers: [DEM] });
    render(<PreparePanel />);
    openSection(/^Change/);

    const difference = screen.getByRole("button", { name: "Difference" });
    expect(difference).toBeDisabled();
    expect(difference.getAttribute("title")).toMatch(/needs two layers/i);
  });
});

describe("the cloud mask the imagery card sets", () => {
  it("follows a stored mask of off, and says what that means", async () => {
    const api = mockApi();
    startJobs(api);
    localStorage.setItem(CLOUD_MASK_KEY, "0");
    useWorkbenchStore.setState({ layers: [OPTICAL_RED, OPTICAL_NIR] });
    render(<PreparePanel />);

    fireEvent.click(screen.getByRole("button", { name: "NDVI" }));
    await waitFor(() => expect(api.derive).toHaveBeenCalledTimes(1));
    expect(api.derive).toHaveBeenLastCalledWith({
      product: "ndvi",
      to: "external",
      mask: false,
    });
    expect(
      screen.getByText(/keeps every pixel, cloud included/i),
    ).toBeInTheDocument();
  });
});

describe("while a job is out", () => {
  it("keeps every action disabled, with the reason on the control", () => {
    mockApi();
    useWorkbenchStore.setState({
      layers: [DEM, OPTICAL_RED, OPTICAL_NIR],
      job: { ...JOB, status: "running" },
    });
    render(<PreparePanel />);
    openSection(/^Report/);

    const report = screen.getByRole("button", { name: /Write field report/ });
    expect(report).toBeDisabled();
    expect(report.getAttribute("title")).toMatch(/A job is running/i);
    expect(screen.getByRole("button", { name: "Slope" })).toBeDisabled();
  });
});

describe("the report and the archive", () => {
  it("writes the field report", async () => {
    const api = mockApi();
    startJobs(api);
    useWorkbenchStore.setState({ layers: [] });
    render(<PreparePanel />);
    openSection(/^Report/);

    fireEvent.click(screen.getByRole("button", { name: /Write field report/ }));

    await waitFor(() => expect(api.report).toHaveBeenCalledTimes(1));
    expect(api.report).toHaveBeenCalledWith();
  });

  it("links the whole workspace as a zip the engine names", () => {
    const api = mockApi({});
    useWorkbenchStore.setState({ layers: [] });
    render(<PreparePanel />);
    openSection(/^Report/);

    const link = screen.getByRole("link", { name: /Download workspace \(\.zip\)/ });
    expect(link).toHaveAttribute("href", "http://engine.test/ws/archive?path=");
    expect(api.archiveUrl).toHaveBeenCalledWith("");
  });
});

describe("a refused tool", () => {
  it("shows the engine's own detail, and logs it against the endpoint", async () => {
    const appendLog = vi.fn();
    const api = mockApi({
      derive: vi.fn(async () => {
        throw new Error(
          "/derive → HTTP 400 — no DEM in data/raw — fetch elevation first, or name the layer with 'from'",
        );
      }),
    });
    startJobsFailing(api);
    useWorkbenchStore.setState({ layers: [DEM], appendLog });
    render(<PreparePanel />);

    fireEvent.click(screen.getByRole("button", { name: "Slope" }));

    const note = await screen.findByRole("alert");
    expect(note).toHaveTextContent("/derive");
    expect(note).toHaveTextContent("no DEM in data/raw — fetch elevation first");
    await waitFor(() =>
      expect(appendLog).toHaveBeenCalledWith(
        expect.stringContaining("!! /derive failed: "),
      ),
    );
    expect(appendLog).toHaveBeenCalledWith(
      expect.stringContaining("no DEM in data/raw — fetch elevation first"),
    );
  });
});
