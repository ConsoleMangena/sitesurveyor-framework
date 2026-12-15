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
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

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
  requires: [{ label: "An AOI is set", key: "aoi", present: false }],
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
  requires: [{ label: "An AOI is set", key: "aoi", present: false }],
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

function mockApi() {
  return {
    methods: vi.fn<() => Promise<MethodCatalogue>>(),
    method: vi.fn<(id: string) => Promise<MethodDetail>>(),
    planMethod: vi.fn<(id: string) => Promise<MethodPlan>>(),
    runMethod:
      vi.fn<
        (id: string, weights?: Record<string, number>) => Promise<MethodRunResult>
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

function renderPanel(mocks: Mocks) {
  useWorkbenchStore.setState({
    api: mocks as unknown as EngineApi,
    connection: "ready",
    connectionError: null,
    log: [],
    logSources: [],
  });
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

    // A `requires` entry is advisory: the engine can never report one as met,
    // so it is named in the needs list and never blocks the button.
    expect(
      screen.getByText("An AOI is set — prepare it before running"),
    ).toBeInTheDocument();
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

  it("runs the method, logs the engine's summary and reloads the layers", async () => {
    const mocks = readyApi();
    renderPanel(mocks);
    await openGold();

    fireEvent.click(screen.getByRole("button", { name: "Run method" }));

    // Untouched weights are the method's own: nothing to override.
    await waitFor(() =>
      expect(mocks.runMethod).toHaveBeenCalledWith(GOLD, undefined),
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
      expect(mocks.runMethod).toHaveBeenCalledWith(GOLD, {
        greenstone: 0.3,
        lineament_density: 0.35,
        iron_oxide: 0.35,
      }),
    );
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
