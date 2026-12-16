/**
 * The Time series view: the point, the band, and what the chart says about it.
 *
 * Two jobs, and both are tested here. The form has to read the point the AOI is
 * on until the operator types over it, offer only the bands this workspace
 * holds, and ask the engine for exactly the point and band on screen. And the
 * reply has to be drawn honestly: a masked date or a date with no value breaks
 * the line instead of being drawn at zero, the masked date carries the reason
 * it has no reading, and an empty or failed answer says so in the engine's own
 * words.
 *
 * The engine is mocked; the store is real, so the AOI prefill and the band
 * options are read the way the rest of the workbench reads them.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import type { EngineApi } from "./engineApi";
import TimeSeriesPanel from "./TimeSeriesPanel";
import type { EngineHealth, LayerInfo, TimeSeries } from "./types";
import { useWorkbenchStore } from "./workbench-store";

const HEALTH = {
  status: "ok",
  runtime: "sitesurveyor-engine 0.1.0",
  aoi: {
    lat: -19.5,
    lon: 29.85,
    half_deg: 0.12,
    bbox_wgs84: [29.73, -19.62, 29.97, -19.38],
    slug: "somabhula",
    utm_zone: 35,
    epsg: 32735,
    cell_m: 10,
  },
  client: "",
  dirs: { raw: "data/raw", external: "data/external", out: "outputs" },
} as unknown as EngineHealth;

/** The layer list a fetched workspace has: two bands, over two dates each. */
function layer(id: string): LayerInfo {
  return {
    id,
    name: id.split("/").pop() ?? id,
    group: "raw",
    path: id,
    crs: "EPSG:32735",
    bounds_wgs84: [29.73, -19.62, 29.97, -19.38],
    width: 1200,
    height: 1200,
    count: 1,
    dtype: "float32",
    nodata: null,
    suggested_cmap: "viridis",
    size_bytes: 2048,
    mtime: 1_700_000_000_000,
  };
}

const LAYERS: LayerInfo[] = [
  layer("data/raw/sentinel-2/2023-06-05/optical_red.tif"),
  layer("data/raw/sentinel-2/2023-06-05/optical_nir.tif"),
  layer("data/raw/sentinel-2/2023-10-28/optical_red.tif"),
  layer("data/raw/dem.tif"),
  layer("data/raw/landcover.tif"),
];

/**
 * Six overpasses with both kinds of hole: one date the scene masked, and one
 * that simply answered nothing. Two runs of readings sit either side of them.
 */
const SERIES: TimeSeries = {
  lat: -19.5,
  lon: 29.85,
  band: "ndvi",
  samples: [
    { label: "2023-06-05", date: "2023-06-05", value: 0.42, masked: false },
    { label: "2023-10-28", date: "2023-10-28", value: 0.51, masked: false },
    { label: "2024-02-11", date: "2024-02-11", value: null, masked: true },
    { label: "2024-05-04", date: "2024-05-04", value: null, masked: false },
    { label: "2024-08-11", date: "2024-08-11", value: 0.6, masked: false },
    { label: "2024-11-02", date: "2024-11-02", value: 0.66, masked: false },
  ],
  measured: 4,
  note: "One reading per overpass held on disk, oldest first; a masked or unmeasured date reports no value rather than a zero.",
};

function mockApi(overrides: Partial<EngineApi> = {}): EngineApi {
  const api = {
    timeseries: vi.fn(async () => SERIES),
    ...overrides,
  };
  useWorkbenchStore.setState({ api: api as unknown as EngineApi });
  return api as unknown as EngineApi;
}

/** Click the read button and wait for the chart the reply draws. */
async function readSeries() {
  fireEvent.click(screen.getByRole("button", { name: "Read series" }));
  return screen.findByRole("img");
}

describe("TimeSeriesPanel", () => {
  beforeEach(() => {
    useWorkbenchStore.setState({ api: null, health: null, layers: [], log: [] });
  });

  it("reads the AOI centre for NDVI until it is told otherwise", async () => {
    useWorkbenchStore.setState({ health: HEALTH, layers: LAYERS });
    const api = mockApi();
    render(<TimeSeriesPanel />);

    expect((screen.getByLabelText("Latitude") as HTMLInputElement).value).toBe("-19.5");
    expect((screen.getByLabelText("Longitude") as HTMLInputElement).value).toBe("29.85");
    expect(screen.getByText("Prefilled from the AOI centre (somabhula).")).toBeTruthy();

    const chart = await readSeries();

    expect(api.timeseries).toHaveBeenCalledWith(-19.5, 29.85, "ndvi");
    expect(chart.getAttribute("aria-label")).toBe(
      "NDVI (computed) at -19.5000, 29.8500: 4 of 6 dates measured from 2023-06-05 to 2024-11-02, 1 of them masked.",
    );
  });

  it("posts the point and the band the operator typed", async () => {
    useWorkbenchStore.setState({ health: HEALTH, layers: LAYERS });
    const api = mockApi();
    render(<TimeSeriesPanel />);

    fireEvent.change(screen.getByLabelText("Latitude"), { target: { value: "-20.25" } });
    fireEvent.change(screen.getByLabelText("Longitude"), { target: { value: "30.5" } });
    fireEvent.change(screen.getByLabelText("Band"), { target: { value: "optical_red" } });
    fireEvent.click(screen.getByRole("button", { name: "Read series" }));

    await waitFor(() => expect(api.timeseries).toHaveBeenCalledWith(-20.25, 30.5, "optical_red"));
  });

  it("offers the computed index and only the optical bands the list holds", () => {
    useWorkbenchStore.setState({ health: HEALTH, layers: LAYERS });
    mockApi();
    render(<TimeSeriesPanel />);

    const options = within(screen.getByLabelText("Band"))
      .getAllByRole("option")
      .map((option) => option.textContent);

    // Red twice is one option (two dates, one band), and neither the DEM nor
    // the land cover is a band the engine can read a series of.
    expect(options).toEqual(["NDVI (computed)", "Red", "NIR"]);
    expect((screen.getByLabelText("Band") as HTMLSelectElement).value).toBe("ndvi");
  });

  it("breaks the line at a hole and marks the masked date distinctly", async () => {
    useWorkbenchStore.setState({ health: HEALTH, layers: LAYERS });
    mockApi();
    render(<TimeSeriesPanel />);

    const chart = await readSeries();

    // Two runs: the masked date and the empty date each break the line rather
    // than being drawn as a zero the engine never reported.
    expect(chart.querySelectorAll("path")).toHaveLength(2);

    const tooltips = [...chart.querySelectorAll("circle title")].map(
      (node) => node.textContent ?? "",
    );
    expect(tooltips).toHaveLength(1);
    expect(tooltips[0]).toContain("2024-02-11");
    expect(tooltips[0]).toContain("the scene's classification masked this pixel");
  });

  it("names a masked row and says what masked means", async () => {
    useWorkbenchStore.setState({ health: HEALTH, layers: LAYERS });
    mockApi();
    render(<TimeSeriesPanel />);
    await readSeries();

    const masked = screen.getByText("masked");
    expect(masked.getAttribute("title")).toContain("classification");
    // The date with no value and no mask is not the same thing as a masked one.
    expect(screen.getByText("no data")).toBeTruthy();
    // The axis names the same extremes the table's measured rows carry.
    const table = within(screen.getByRole("table"));
    expect(table.getByText("0.420")).toBeTruthy();
    expect(table.getByText("0.660")).toBeTruthy();
    expect(screen.getByText("6 dates · 4 measured · 1 masked")).toBeTruthy();
    expect(screen.getByText(/A hollow dot is a date with no reading/)).toBeTruthy();
  });

  it("shows the engine's detail sentence when the read fails", async () => {
    useWorkbenchStore.setState({ health: HEALTH, layers: LAYERS });
    mockApi({
      timeseries: vi.fn(async () => {
        throw new Error("GET /timeseries → HTTP 400 — '95, 29.85' is not a point on the earth");
      }),
    });
    render(<TimeSeriesPanel />);

    fireEvent.click(screen.getByRole("button", { name: "Read series" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "GET /timeseries → HTTP 400 — '95, 29.85' is not a point on the earth",
    );
    // A refused read leaves the chart out rather than showing the last one as if
    // it were this point's.
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("asks for a point before it asks the engine", async () => {
    // No AOI and no typed point: there is nothing to read, and a request with
    // an empty coordinate is a request for the engine's own AOI instead.
    const api = mockApi();
    render(<TimeSeriesPanel />);

    fireEvent.click(screen.getByRole("button", { name: "Read series" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Enter the latitude and longitude of the point, in degrees");
    expect(api.timeseries).not.toHaveBeenCalled();
  });

  it("says where the points come from before anything is read", () => {
    mockApi();
    render(<TimeSeriesPanel />);

    expect(
      screen.getByText(/Each fetch of a date adds one point here/),
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("repeats the engine's note verbatim when it explains an empty series", async () => {
    useWorkbenchStore.setState({ health: HEALTH, layers: LAYERS });
    const note =
      "No overpasses in this workspace yet: fetch the imagery for this AOI, once per date you want in the series.";
    mockApi({
      timeseries: vi.fn(async () => ({ ...SERIES, samples: [], measured: 0, note })),
    });
    render(<TimeSeriesPanel />);

    fireEvent.click(screen.getByRole("button", { name: "Read series" }));

    expect(await screen.findByText(note)).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("refuses honestly with no engine connected", () => {
    render(<TimeSeriesPanel />);

    expect(screen.getByText(/The engine is not connected/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Read series" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});
