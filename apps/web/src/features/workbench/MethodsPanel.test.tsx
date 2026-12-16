/**
 * The methods view: the engine's catalogue grouped by domain, one method's card
 * (needs, constraints, weights, limitations), and the run that has to refuse to
 * start when the workspace or the calibration is not ready for it.
 *
 * The engine is mocked as an object, the way the other panel suites do it: this
 * suite is about what the panel asks and what it shows, not about the transport.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

import MethodsPanel from "./MethodsPanel";
import { EngineApi } from "./engineApi";
import type {
  MethodCatalogue,
  MethodDetail,
  MethodPlan,
  MethodRunResult,
} from "./engineApi";
import { useWorkbenchStore } from "./workbench-store";

const GOLD = "orogenic-gold";
const GOLD_TITLE = "Orogenic gold — greenstone screening";
const GOLD_LIMITATIONS =
  "A screening surface, not a prospectivity finding: the weights are a " +
  "published calibration, and nothing here tests them against a known deposit.";

const CATALOGUE: MethodCatalogue = {
  version: "1",
  domains: [
    {
      domain: "minerals",
      label: "Minerals",
      methods: [
        {
          id: GOLD,
          title: GOLD_TITLE,
          summary: "Greenstone belts, lineament density and iron oxide over the AOI.",
          needs: { dem: "cop-dem-30", landcover: "esa-worldcover", optical: ["sentinel-2"] },
          limitations: GOLD_LIMITATIONS,
          criterionCount: 3,
        },
      ],
    },
    {
      domain: "water",
      label: "Water",
      methods: [
        {
          id: "baseflow",
          title: "Baseflow recharge screening",
          summary: "Rainfall, slope and drainage density where groundwater is likely.",
          needs: { dem: "cop-dem-30" },
          limitations: "Screening only.",
          criterionCount: 5,
        },
      ],
    },
  ],
};

const DETAIL: MethodDetail = {
  id: GOLD,
  version: "1.3.0",
  domain: "minerals",
  title: GOLD_TITLE,
  summary: "Weighs greenstone proximity, lineament density and iron oxide.",
  criteria: [
    { key: "greenstone", source: "landcover", fn: "class", direction: "benefit", params: {}, keep: [11, 12] },
    {
      key: "lineament_density",
      source: "dem",
      fn: "density",
      direction: "benefit",
      params: { radius: 3 },
      keep: [],
    },
    {
      key: "iron_oxide",
      source: "optical",
      fn: "minmax",
      direction: "benefit",
      params: {},
      keep: [],
    },
  ],
  constraints: [{ name: "Outside protected areas", source: "landcover" }],
  weights: { greenstone: 0.4, lineament_density: 0.35, iron_oxide: 0.25 },
  needs: { dem: "cop-dem-30", landcover: "esa-worldcover", optical: ["sentinel-2"] },
  limitations: GOLD_LIMITATIONS,
  review: "reviewed 2024-05-12",
};

const PLAN_READY: MethodPlan = {
  ready: true,
  missing: [],
  inputs: [
    { key: "dem", source: "cop-dem-30", present: true, layer: "raw__dem.tif" },
    { key: "landcover", source: "esa-worldcover", present: true, layer: "raw__landcover.tif" },
    { key: "optical", source: "sentinel-2", present: true, layer: "raw__s2.tif" },
  ],
  constraints: [
    {
      name: "Outside protected areas",
      source: "landcover",
      present: true,
      layer: "raw__landcover.tif",
    },
  ],
  requires: [{ label: "An AOI is set", key: "aoi", present: false, layer: null }],
};

/** Two inputs short, and the AOI requirement unmet: nothing here can run. */
const PLAN_SHORT: MethodPlan = {
  ready: false,
  missing: ["dem", "landcover"],
  inputs: [
    { key: "dem", source: "cop-dem-30", present: false, layer: null },
    { key: "landcover", source: "esa-worldcover", present: false, layer: null },
    { key: "optical", source: "sentinel-2", present: true, layer: "raw__s2.tif" },
  ],
  constraints: [
    { name: "Outside protected areas", source: "landcover", present: false, layer: null },
  ],
  requires: [{ label: "An AOI is set", key: "aoi", present: false, layer: null }],
};

/**
 * The recharge method's card: its layers are here, and one requirement — the
 * NDVI a method only reads from `data/external` — is not.
 */
const NDVI_REQUIREMENT = {
  label: "An NDVI raster in data/external - the engine's own NDVI lands in outputs",
  key: "ndvi",
};

const PLAN_NDVI: MethodPlan = {
  ...PLAN_READY,
  requires: [{ ...NDVI_REQUIREMENT, present: false, layer: null }],
};

const PLAN_NDVI_PREPARED: MethodPlan = {
  ...PLAN_READY,
  requires: [{ ...NDVI_REQUIREMENT, present: true, layer: "data/external/ndvi.tif" }],
};

/** Evidence no engine product answers: the operator has to bring the file. */
const PLAN_LINEAMENTS: MethodPlan = {
  ...PLAN_READY,
  requires: [
    {
      label: "A prepared lineament-density raster in data/external",
      key: "lineament_density",
      present: false,
      layer: null,
    },
  ],
};

const RUN_RESULT: MethodRunResult = {
  output: "out/method__orogenic-gold.tif",
  methodId: GOLD,
  methodVersion: "1.3.0",
  sidecar: "out/method__orogenic-gold.json",
  scores: { min: 0.02, max: 0.97, mean: 0.41, scored: 12000, excluded: 480, absent: 96 },
  criteria: [
    { key: "greenstone", weight: 0.4, min: 0, mean: 0.52, max: 1 },
    { key: "lineament_density", weight: 0.35, min: 0, mean: 0.44, max: 1 },
    { key: "iron_oxide", weight: 0.25, min: 0, mean: 0.31, max: 1 },
  ],
  constraints: ["Outside protected areas"],
  limitations: GOLD_LIMITATIONS,
};

/** The same run, asked for the band: a second GeoTIFF and its spread. */
const SPREAD_RESULT: MethodRunResult = {
  ...RUN_RESULT,
  spreadOutput: "out/method__orogenic-gold_spread.tif",
  spread: { min: 0.02, max: 0.18, mean: 0.07, perturbed: 14 },
};

function mockApi() {
  return {
    methods: vi.fn<() => Promise<MethodCatalogue>>(),
    method: vi.fn<(id: string) => Promise<MethodDetail>>(),
    planMethod: vi.fn<(id: string) => Promise<MethodPlan>>(),
    copyWorkspaceEntry: vi.fn<(path: string, to: string) => Promise<unknown>>(),
    runMethod:
      vi.fn<
        (
          id: string,
          weights?: Record<string, number>,
          spread?: boolean,
        ) => Promise<MethodRunResult>
      >(),
  };
}

type Mocks = ReturnType<typeof mockApi>;

/** An engine that answers everything, so each test only overrides what it is about. */
function readyApi(): Mocks {
  const mocks = mockApi();
  mocks.methods.mockResolvedValue(CATALOGUE);
  mocks.method.mockResolvedValue(DETAIL);
  mocks.planMethod.mockResolvedValue(PLAN_READY);
  mocks.runMethod.mockResolvedValue(RUN_RESULT);
  return mocks;
}

let reloadLayers: Mock<() => Promise<void>>;

function renderPanel(mocks: Mocks, overrides: Record<string, unknown> = {}) {
  useWorkbenchStore.setState({
    api: mocks as unknown as EngineApi,
    connection: "ready",
    connectionError: null,
    log: [],
    logSources: [],
    ...overrides,
  } as never);
  return render(<MethodsPanel />);
}

/** Open the gold card, which every card test needs and none of them is about. */
async function openGold() {
  fireEvent.click(await screen.findByRole("button", { name: /Orogenic gold/ }));
  await screen.findByRole("heading", { name: GOLD_TITLE });
}

beforeEach(() => {
  reloadLayers = vi.fn<() => Promise<void>>(async () => undefined);
  useWorkbenchStore.setState({
    api: null,
    connection: "connecting",
    connectionError: null,
    log: [],
    logSources: [],
    reloadLayers,
  });
});

describe("MethodsPanel", () => {
  it("lists the engine's methods grouped by domain", async () => {
    renderPanel(readyApi());

    expect(await screen.findByRole("heading", { name: "Minerals" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Water" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Orogenic gold/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Baseflow recharge/ })).toBeInTheDocument();
    // The row's one number, and the one-line summary under the title.
    expect(screen.getByText("3 criteria")).toBeInTheDocument();
    expect(screen.getByText("5 criteria")).toBeInTheDocument();
    expect(screen.getByText(/Greenstone belts, lineament density/)).toBeInTheDocument();
  });

  it("says the engine is not running instead of spinning forever", () => {
    useWorkbenchStore.setState({ api: null, connection: "offline" });
    render(<MethodsPanel />);

    expect(screen.getByText("The engine is not running")).toBeInTheDocument();
    // No request is out, so there is nothing to spin about.
    expect(screen.queryByText(/Reading the engine's catalogue/)).toBeNull();
  });

  it("repeats the engine's words when the catalogue fails, and loads it on Retry", async () => {
    const mocks = readyApi();
    mocks.methods.mockRejectedValueOnce(
      new Error("/methods → HTTP 503 — catalogue unavailable"),
    );
    renderPanel(mocks);

    expect((await screen.findByRole("alert")).textContent).toContain(
      "/methods → HTTP 503 — catalogue unavailable",
    );

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByRole("button", { name: /Orogenic gold/ })).toBeInTheDocument();
    expect(mocks.methods).toHaveBeenCalledTimes(2);
  });

  it("opens a method's card with its needs, constraints, weights and limitations", async () => {
    const mocks = readyApi();
    renderPanel(mocks);
    await openGold();

    expect(mocks.method).toHaveBeenCalledWith(GOLD);
    expect(mocks.planMethod).toHaveBeenCalledWith(GOLD);

    // Title and version first, then what it needs.
    expect(screen.getByText("v1.3.0")).toBeInTheDocument();
    expect(screen.getByText(DETAIL.summary)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Needs" })).toBeInTheDocument();
    expect(screen.getByText("Elevation (DEM)")).toBeInTheDocument();
    // The plan's own layer, so the operator knows which file will be read.
    expect(screen.getByText(/cop-dem-30 · raw__dem\.tif/)).toBeInTheDocument();
    expect(screen.getAllByText("present").length).toBeGreaterThanOrEqual(3);

    // Constraints are the method's; shown read-only.
    expect(screen.getByRole("heading", { name: "Constraints" })).toBeInTheDocument();
    expect(screen.getByText("Outside protected areas")).toBeInTheDocument();

    // Weights start at the method's own calibration.
    expect(screen.getByRole("heading", { name: "Advanced" })).toBeInTheDocument();
    expect(screen.getByLabelText("Weight for greenstone")).toHaveValue(0.4);
    expect(screen.getByLabelText("Weight for lineament_density")).toHaveValue(0.35);

    // The limitations are the last thing before Run.
    expect(screen.getByRole("heading", { name: "Limitations" })).toBeInTheDocument();
    expect(screen.getByText(GOLD_LIMITATIONS)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Back to the method catalogue" }));
    expect(screen.getByRole("button", { name: /Baseflow recharge/ })).toBeInTheDocument();
  });

  it("keeps Run disabled and names what the workspace is missing", async () => {
    const mocks = readyApi();
    mocks.planMethod.mockResolvedValue(PLAN_SHORT);
    renderPanel(mocks);
    await openGold();

    expect(screen.getByRole("button", { name: "Run method" })).toBeDisabled();
    expect(screen.getByText("Missing: dem, landcover.")).toBeInTheDocument();
    expect(screen.getAllByText("missing").length).toBeGreaterThanOrEqual(2);

    // A `requires` entry is advisory: the run reads none of them, so it is
    // listed with its own state and never blocks the button.
    expect(screen.getByText("An AOI is set")).toBeInTheDocument();
    expect(screen.getByText("not prepared")).toBeInTheDocument();
    expect(screen.queryByText(/^Not ready:/)).toBeNull();

    // Nothing was posted.
    expect(mocks.runMethod).not.toHaveBeenCalled();
  });

  it("marks an edited weight as changed and blocks Run when the total is not 1", async () => {
    renderPanel(readyApi());
    await openGold();

    fireEvent.change(screen.getByLabelText("Weight for greenstone"), {
      target: { value: "0.2" },
    });

    expect(screen.getByText("edited")).toBeInTheDocument();
    expect(screen.getByText("sum 0.800")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run method" })).toBeDisabled();
    expect(screen.getByText("The weights sum to 0.800, not 1.")).toBeInTheDocument();

    // Reset restores the method's own calibration and the button comes back.
    fireEvent.click(
      screen.getByRole("button", { name: "Reset the weights to the method's own" }),
    );
    expect(screen.queryByText("edited")).toBeNull();
    expect(screen.getByRole("button", { name: "Run method" })).toBeEnabled();
  });

  it("keeps Run outside the scrolling body so it is reachable without scrolling", async () => {
    const mocks = readyApi();
    renderPanel(mocks);
    await openGold();

    // The card is five sections tall in a 340px rail. Run has to sit in a bar
    // that does not scroll with them, or the operator scrolls past the
    // limitations every time to find the button that acts on them.
    const run = screen.getByRole("button", { name: "Run method" });
    expect(run.closest(".overflow-y-auto")).toBeNull();
    // The section that must scroll and the bar that must not are siblings.
    expect(run.parentElement).toBe(screen.getByRole("heading", { name: "Limitations" })
      .closest(".overflow-y-auto")?.nextElementSibling);
  });

  it("fetches every missing source in one press, in the mode that cannot re-download", async () => {
    const mocks = readyApi();
    mocks.planMethod.mockResolvedValue(PLAN_SHORT);
    const startJob = vi.fn(async () => ({ id: "job-1", status: "queued" }));
    renderPanel(mocks, {
      startJob,
      aoiDefined: true,
      health: { capabilities: { fetch: true } },
    });
    await openGold();

    // The button names what it will go and get, so pressing it is not a guess.
    fireEvent.click(
      await screen.findByRole("button", { name: "Fetch dem, landcover" }),
    );

    await waitFor(() => expect(startJob).toHaveBeenCalledTimes(1));
    const [submit, title, options] = startJob.mock.calls[0] as unknown as [
      (engine: unknown) => Promise<unknown>,
      string,
      unknown,
    ];
    expect(title).toBe("Fetch dem, landcover for " + GOLD_TITLE);
    expect(options).toEqual({ needsAoi: true });

    // The fetch it asks for is "missing": the engine skips what is already
    // here, so a second press cannot pull the same coverage twice.
    const fetch = vi.fn(async () => ({ id: "job-1" }));
    await submit({ fetch });
    expect(fetch).toHaveBeenCalledWith(
      ["dem", "landcover"],
      expect.objectContaining({ mode: "missing", composite: expect.anything() }),
    );
  });

  it("re-reads the plan when the fetch finishes, and names what a fetch cannot get", async () => {
    const mocks = readyApi();
    mocks.planMethod
      .mockResolvedValueOnce(PLAN_SHORT)
      // After the fetch: land cover arrived, the prepared optical index did not.
      .mockResolvedValueOnce({ ...PLAN_SHORT, missing: ["optical"] });
    const startJob = vi.fn(async () => ({ id: "job-7", status: "queued" }));
    renderPanel(mocks, {
      startJob,
      aoiDefined: true,
      health: { capabilities: { fetch: true } },
    });
    await openGold();
    fireEvent.click(await screen.findByRole("button", { name: /^Fetch / }));

    // The job the card started reports done.
    act(() => {
      useWorkbenchStore.setState({ job: { id: "job-7", status: "done" } } as never);
    });

    expect(await screen.findByText(/still missing: optical/i)).toBeInTheDocument();
    expect(mocks.planMethod).toHaveBeenCalledTimes(2);
    expect(mocks.planMethod).toHaveBeenLastCalledWith(GOLD);
  });

  it("will not offer a fetch without an AOI to fetch around", async () => {
    const mocks = readyApi();
    mocks.planMethod.mockResolvedValue(PLAN_SHORT);
    renderPanel(mocks, {
      startJob: vi.fn(),
      aoiDefined: false,
      health: { capabilities: { fetch: true } },
    });
    await openGold();

    expect(screen.getByRole("button", { name: /^Fetch / })).toBeDisabled();
    expect(screen.getByText(/No AOI yet/i)).toBeInTheDocument();
  });

  it("builds the NDVI a method wants prepared, rather than only naming it", async () => {
    const mocks = readyApi();
    mocks.planMethod.mockResolvedValue(PLAN_NDVI);
    const startJob = vi.fn(async () => ({ id: "job-9", status: "queued" }));
    renderPanel(mocks, { startJob, aoiDefined: true });
    await openGold();

    // The requirement is named with its own state, and carries a control.
    expect(screen.getByText("NDVI")).toBeInTheDocument();
    expect(screen.getByText("not prepared")).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Build NDVI" }));

    await waitFor(() => expect(startJob).toHaveBeenCalledTimes(1));
    const [submit, title, options] = startJob.mock.calls[0] as unknown as [
      (engine: unknown) => Promise<unknown>,
      string,
      unknown,
    ];
    expect(title).toBe("Build NDVI for " + GOLD_TITLE);
    expect(options).toEqual({ needsAoi: true });

    const indices = vi.fn(async () => ({ id: "job-9" }));
    await submit({ indices });
    expect(indices).toHaveBeenCalledWith("ndvi", "ndvi");
  });

  it("puts what it built where a method reads it, then re-reads the plan", async () => {
    const mocks = readyApi();
    mocks.planMethod
      .mockResolvedValueOnce(PLAN_NDVI)
      // After the copy: the NDVI is in data/external, and the plan says so.
      .mockResolvedValueOnce(PLAN_NDVI_PREPARED);
    mocks.copyWorkspaceEntry.mockResolvedValue({ path: "data/external/ndvi.tif" });
    const startJob = vi.fn(async () => ({ id: "job-4", status: "queued" }));
    renderPanel(mocks, { startJob, aoiDefined: true });
    await openGold();
    fireEvent.click(await screen.findByRole("button", { name: "Build NDVI" }));

    act(() => {
      useWorkbenchStore.setState({ job: { id: "job-4", status: "done" } } as never);
    });

    // The engine writes outputs/ndvi.tif; a method reads data/external only.
    await waitFor(() =>
      expect(mocks.copyWorkspaceEntry).toHaveBeenCalledWith(
        "outputs/ndvi.tif",
        "data/external",
      ),
    );
    await waitFor(() => expect(mocks.planMethod).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("prepared")).toBeInTheDocument();
    expect(screen.getByText("data/external/ndvi.tif")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Build NDVI" })).toBeNull();
  });

  it("repeats the engine's reason when a preparation fails", async () => {
    const mocks = readyApi();
    mocks.planMethod.mockResolvedValue(PLAN_NDVI);
    const startJob = vi.fn(async () => ({ id: "job-5", status: "queued" }));
    renderPanel(mocks, { startJob, aoiDefined: true });
    await openGold();
    fireEvent.click(await screen.findByRole("button", { name: "Build NDVI" }));

    act(() => {
      useWorkbenchStore.setState({
        job: { id: "job-5", status: "error", error: "optical_nir.tif is missing" },
      } as never);
    });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Build NDVI failed — optical_nir.tif is missing",
    );
    // Nothing was copied, and the button is still there to try again.
    expect(mocks.copyWorkspaceEntry).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Build NDVI" })).toBeInTheDocument();
  });

  it("offers no button for evidence the engine cannot produce", async () => {
    const mocks = readyApi();
    mocks.planMethod.mockResolvedValue(PLAN_LINEAMENTS);
    renderPanel(mocks, { startJob: vi.fn(), aoiDefined: true });
    await openGold();

    expect(screen.getByText("Lineament density")).toBeInTheDocument();
    expect(screen.getByText("not prepared")).toBeInTheDocument();
    // A prepared lineament raster has to come from outside: no button pretends
    // otherwise.
    expect(screen.queryByRole("button", { name: /Build|Fetch rainfall/ })).toBeNull();
  });

  it("runs the method, logs the engine's summary and reloads the layers", async () => {
    const mocks = readyApi();
    renderPanel(mocks);
    await openGold();

    fireEvent.click(screen.getByRole("button", { name: "Run method" }));

    // Untouched weights are the method's own: nothing to override, and no band
    // unless the operator asked for one.
    await waitFor(() =>
      expect(mocks.runMethod).toHaveBeenCalledWith(GOLD, undefined, false),
    );
    await waitFor(() => expect(reloadLayers).toHaveBeenCalledTimes(1));

    const log = useWorkbenchStore.getState().log.join("\n");
    expect(log).toContain("out/method__orogenic-gold.tif");
    expect(log).toContain("0.020–0.970");
    expect(log).toContain("480 pixels excluded");
    // Pixels with a hole in a criterion are counted out loud, not left as a
    // silently unpainted patch of the map.
    expect(log).toContain("96 with no evidence");

    // And the report stays on the card: path, range, excluded count.
    expect(screen.getByText("out/method__orogenic-gold.tif")).toBeInTheDocument();
    expect(screen.getByText(/0\.020–0\.970/)).toBeInTheDocument();
    expect(screen.getByText(/480 excluded/)).toBeInTheDocument();
    expect(screen.getByText(/96 with no evidence/)).toBeInTheDocument();
  });

  it("sends the operator's weights when the run is edited and still adds up", async () => {
    const mocks = readyApi();
    renderPanel(mocks);
    await openGold();

    // Move a tenth between two criteria: edited, and still 1.
    fireEvent.change(screen.getByLabelText("Weight for greenstone"), {
      target: { value: "0.3" },
    });
    fireEvent.change(screen.getByLabelText("Weight for iron_oxide"), {
      target: { value: "0.35" },
    });

    const run = screen.getByRole("button", { name: "Run method" });
    expect(run).toBeEnabled();
    fireEvent.click(run);

    await waitFor(() =>
      expect(mocks.runMethod).toHaveBeenCalledWith(
        GOLD,
        {
          greenstone: 0.3,
          lineament_density: 0.35,
          iron_oxide: 0.35,
        },
        false,
      ),
    );
  });

  it("asks for the weights band only when the operator ticks it", async () => {
    const mocks = readyApi();
    renderPanel(mocks);
    await openGold();

    // Off by default, and the caption says what the number will mean before it
    // is asked for: a band, not a confidence interval.
    const box = screen.getByRole("checkbox", { name: "Weights sensitivity" });
    expect(box).not.toBeChecked();
    expect(
      screen.getByText(/sensitivity band, not a confidence interval/),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Run method" }));
    await waitFor(() =>
      expect(mocks.runMethod).toHaveBeenCalledWith(GOLD, undefined, false),
    );

    fireEvent.click(box);
    expect(box).toBeChecked();
    const again = screen.getByRole("button", { name: "Run method" });
    await waitFor(() => expect(again).toBeEnabled());
    fireEvent.click(again);

    await waitFor(() =>
      expect(mocks.runMethod).toHaveBeenLastCalledWith(GOLD, undefined, true),
    );
  });

  it("shows the band, the file written beside the surface, and copies its path", async () => {
    const mocks = readyApi();
    mocks.runMethod.mockResolvedValue(SPREAD_RESULT);
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    renderPanel(mocks);
    await openGold();

    fireEvent.click(screen.getByRole("checkbox", { name: "Weights sensitivity" }));
    fireEvent.click(screen.getByRole("button", { name: "Run method" }));

    // One line under the scores: how far the surface moved across the weight
    // sets the engine perturbed.
    expect(
      await screen.findByText("spread 0.020–0.180 · mean 0.070 over 14 weight sets"),
    ).toBeInTheDocument();
    // The note names the raster behind that number, so the band is a file the
    // operator can go and look at.
    expect(screen.getByText(/written to/).textContent).toContain(
      "out/method__orogenic-gold_spread.tif",
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy the spread path" }));
    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        "out/method__orogenic-gold_spread.tif",
      ),
    );
    expect(await screen.findByText("Copied")).toBeInTheDocument();

    // And the engine pane carries the band, not only the card.
    const log = useWorkbenchStore.getState().log.join("\n");
    expect(log).toContain("spread 0.020–0.180 · mean 0.070 over 14 weight sets");
    expect(log).toContain("out/method__orogenic-gold_spread.tif");
  });

  it("says nothing about a band when the engine returns none", async () => {
    // An engine that predates the option answers the request with the report it
    // has always sent: no band, and no file. Nothing is rendered for it.
    renderPanel(readyApi());
    await openGold();

    fireEvent.click(screen.getByRole("checkbox", { name: "Weights sensitivity" }));
    fireEvent.click(screen.getByRole("button", { name: "Run method" }));

    expect(await screen.findByText("out/method__orogenic-gold.tif")).toBeInTheDocument();
    expect(screen.queryByText(/spread/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy the spread path" })).toBeNull();
  });

  it("shows the band without inventing a file when the engine names none", async () => {
    const mocks = readyApi();
    mocks.runMethod.mockResolvedValue({
      ...RUN_RESULT,
      spread: { min: 0.01, max: 0.04, mean: 0.02, perturbed: 8 },
    });
    renderPanel(mocks);
    await openGold();

    fireEvent.click(screen.getByRole("button", { name: "Run method" }));

    expect(
      await screen.findByText("spread 0.010–0.040 · mean 0.020 over 8 weight sets"),
    ).toBeInTheDocument();
    // Nothing to copy, so no button that would copy nothing, and no made-up path.
    expect(screen.queryByRole("button", { name: "Copy the spread path" })).toBeNull();
    expect(screen.queryByText(/written to/)).toBeNull();
  });

  it("still repeats the engine's detail when a banded run is refused", async () => {
    const mocks = readyApi();
    mocks.runMethod.mockRejectedValue(
      new Error(`/methods/${GOLD}/run → HTTP 400 — weights must sum to 1 (received 0.900)`),
    );
    renderPanel(mocks);
    await openGold();

    fireEvent.click(screen.getByRole("checkbox", { name: "Weights sensitivity" }));
    fireEvent.click(screen.getByRole("button", { name: "Run method" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "HTTP 400 — weights must sum to 1 (received 0.900)",
    );
    // A refusal is the whole report: nothing ran, so there is no band to show.
    expect(screen.queryByText(/spread/)).toBeNull();
  });

  it("shows the engine's message when the run is refused", async () => {
    const mocks = readyApi();
    mocks.runMethod.mockRejectedValue(
      new Error(
        `/methods/${GOLD}/run → HTTP 400 — weights must sum to 1 (received 0.900)`,
      ),
    );
    renderPanel(mocks);
    await openGold();

    fireEvent.click(screen.getByRole("button", { name: "Run method" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "HTTP 400 — weights must sum to 1 (received 0.900)",
    );
    // The button comes back, and nothing claims the tree was reloaded.
    expect(screen.getByRole("button", { name: "Run method" })).toBeEnabled();
    expect(reloadLayers).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().log.join("\n")).toContain("run failed");
  });
});

describe("EngineApi method routes", () => {
  const api = () => new EngineApi(undefined, { baseUrl: "http://engine.test", token: "t" });

  function jsonResponse(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }

  function lastRequest(): { url: string; init: RequestInit } {
    const stub = vi.mocked(fetch);
    const [url, init] = stub.mock.calls[stub.mock.calls.length - 1] as [
      string,
      RequestInit,
    ];
    return { url, init };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("posts the sensitivity flag only when the run asks for one", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(200, { output: "out/method__gold.tif" })),
    );

    await api().runMethod(GOLD, undefined, true);
    expect(JSON.parse(lastRequest().init.body as string)).toEqual({ spread: true });

    // Off is the absence of the flag, not `spread: false`: an engine that
    // predates the option has to see the body it has always seen.
    await api().runMethod(GOLD);
    expect(JSON.parse(lastRequest().init.body as string)).toEqual({});
  });

  it("reads the catalogue, one card and one plan, with the id path-encoded", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(200, { ok: true })));

    await api().methods();
    expect(lastRequest().url).toBe("http://engine.test/methods");

    await api().method("orogenic gold");
    expect(lastRequest().url).toBe("http://engine.test/methods/orogenic%20gold");

    await api().planMethod(GOLD);
    const plan = lastRequest();
    expect(plan.url).toBe(`http://engine.test/methods/${GOLD}/plan`);
    expect(plan.init.method ?? "GET").toBe("GET");
  });

  it("posts a run that carries the operator's weights only when given", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(200, { output: "out/method__gold.tif" })),
    );

    const result = await api().runMethod(GOLD);
    const untouched = lastRequest();
    expect(untouched.url).toBe(`http://engine.test/methods/${GOLD}/run`);
    expect(untouched.init.method).toBe("POST");
    expect(JSON.parse(untouched.init.body as string)).toEqual({});
    expect(result).toEqual({ output: "out/method__gold.tif" });

    await api().runMethod(GOLD, { greenstone: 0.4, iron_oxide: 0.6 });
    expect(JSON.parse(lastRequest().init.body as string)).toEqual({
      weights: { greenstone: 0.4, iron_oxide: 0.6 },
    });
  });
});
