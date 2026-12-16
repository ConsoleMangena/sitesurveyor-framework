/**
 * The Outcomes view: the field ledger.
 *
 * Two jobs, and both are tested here. The form has to post exactly the record
 * shape the engine stores — a category its catalogue knows, a numeric
 * coordinate pair, `observed` as a boolean, and the operator's note only when
 * there is one. And the list has to read the ledger back as the engine
 * summarises it: the count, the rate, and the interval that says how much the
 * rate is worth.
 *
 * The engine is mocked; the store is real, so an engine that does not advertise
 * its categories is answered the way `/methods` groups them.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import type { EngineApi, MethodCatalogue } from "./engineApi";
import OutcomesPanel from "./OutcomesPanel";
import type { EngineHealth, OutcomeRecord, OutcomeSummary } from "./types";
import { useWorkbenchStore } from "./workbench-store";

const CATALOGUE: MethodCatalogue = {
  version: "1.0.0",
  domains: [
    { domain: "water", label: "Water", methods: [] },
    { domain: "minerals", label: "Minerals", methods: [] },
    { domain: "soil", label: "Soil", methods: [] },
    { domain: "hazard", label: "Hazard", methods: [] },
  ],
};

const RECORDS: OutcomeRecord[] = [
  {
    id: "o-1",
    category: "water",
    latitude: -19.5,
    longitude: 29.85,
    observed: true,
    notes: "spring flowing at the gully head",
    recorded_at: "2024-05-01T09:00:00Z",
  },
  {
    id: "o-2",
    category: "minerals",
    latitude: -19.52,
    longitude: 29.87,
    observed: false,
    recorded_at: "2024-05-02T07:30:00Z",
  },
];

const SUMMARY: OutcomeSummary = {
  observations: 2,
  observed_successes: 1,
  observed_failures: 1,
  success_rate: 0.5,
  judged_predictions: 4,
  accuracy: 0.5,
  accuracy_ci95: [0.15, 0.85],
  kinds: [],
  by_category: {
    water: {
      observations: 1,
      observed_successes: 1,
      observed_failures: 0,
      success_rate: 1,
      judged_predictions: 2,
      accuracy: 1,
      accuracy_ci95: [0.34, 1],
      kinds: [],
    },
  },
};

/** An engine that has already catalogued its four survey categories. */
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
  capabilities: { fetch: true, run: true, run_categories: ["water", "minerals", "soil", "hazard"] },
} as unknown as EngineHealth;

function mockApi(overrides: Partial<EngineApi> = {}): EngineApi {
  const api = {
    outcomes: vi.fn(async () => ({ records: RECORDS, summary: SUMMARY })),
    recordOutcome: vi.fn(async () => ({ record: RECORDS[0] })),
    methods: vi.fn(async () => CATALOGUE),
    ...overrides,
  };
  useWorkbenchStore.setState({ api: api as unknown as EngineApi });
  return api as unknown as EngineApi;
}

describe("OutcomesPanel", () => {
  beforeEach(() => {
    useWorkbenchStore.setState({ api: null, health: null, log: [] });
  });

  it("posts the record shape the engine stores", async () => {
    useWorkbenchStore.setState({ health: HEALTH });
    const api = mockApi();
    render(<OutcomesPanel />);

    // The coordinates follow the AOI centre until the operator types over them.
    const latitude = screen.getByLabelText("Latitude") as HTMLInputElement;
    const longitude = screen.getByLabelText("Longitude") as HTMLInputElement;
    expect(latitude.value).toBe("-19.5");
    expect(longitude.value).toBe("29.85");

    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "soil" } });
    fireEvent.change(screen.getByLabelText("Observed"), { target: { value: "no" } });
    fireEvent.change(screen.getByLabelText("Notes"), {
      target: { value: "no water at 1.2 m in the pit" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Record" }));

    await waitFor(() =>
      expect(api.recordOutcome).toHaveBeenCalledWith({
        category: "soil",
        latitude: -19.5,
        longitude: 29.85,
        observed: false,
        notes: "no water at 1.2 m in the pit",
      }),
    );
    expect(useWorkbenchStore.getState().log.join("\n")).toContain(
      "outcome recorded: soil at -19.5000, 29.8500 (not seen)",
    );
  });

  it("leaves an empty note out of the record rather than posting a blank", async () => {
    useWorkbenchStore.setState({ health: HEALTH });
    const api = mockApi();
    render(<OutcomesPanel />);

    fireEvent.click(screen.getByRole("button", { name: "Record" }));

    await waitFor(() => expect(api.recordOutcome).toHaveBeenCalled());
    expect(api.recordOutcome).toHaveBeenCalledWith({
      category: "water",
      latitude: -19.5,
      longitude: 29.85,
      observed: true,
    });
  });

  it("reads the ledger back after recording, so the summary stays the engine's", async () => {
    useWorkbenchStore.setState({ health: HEALTH });
    const api = mockApi();
    render(<OutcomesPanel />);

    await waitFor(() => expect(api.outcomes).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Record" }));

    await waitFor(() => expect(api.outcomes).toHaveBeenCalledTimes(2));
    // The note is cleared, because the next observation is a different place.
    expect((screen.getByLabelText("Notes") as HTMLTextAreaElement).value).toBe("");
  });

  it("renders the summary — the count, the rate and the interval", async () => {
    useWorkbenchStore.setState({ health: HEALTH });
    mockApi();
    render(<OutcomesPanel />);

    expect(await screen.findByText("2 observations · 1 seen, 1 not")).toBeTruthy();
    expect(screen.getByText("50% success")).toBeTruthy();
    expect(screen.getByText("accuracy 50% over 4 judged · 95% CI 15%–85%")).toBeTruthy();
    // The per-category reading, when the engine sends one.
    expect(screen.getByText("water · 1 observation · 100% success")).toBeTruthy();
  });

  it("lists each observation with what was found and when", async () => {
    useWorkbenchStore.setState({ health: HEALTH });
    mockApi();
    render(<OutcomesPanel />);

    const rows = await screen.findAllByRole("listitem");
    const seen = rows.find((row) => row.textContent?.includes("spring flowing"));
    expect(seen).toBeTruthy();
    expect(within(seen as HTMLElement).getByText("seen")).toBeTruthy();
    expect(seen?.textContent).toContain("-19.5000, 29.8500");
    expect(seen?.textContent).toContain("2024-05-01 09:00 UTC");

    const absent = rows.find((row) => row.textContent?.includes("-19.5200"));
    expect(within(absent as HTMLElement).getByText("not seen")).toBeTruthy();
  });

  it("shows the engine's detail sentence when a record is refused", async () => {
    useWorkbenchStore.setState({ health: HEALTH });
    mockApi({
      recordOutcome: vi.fn(async () => {
        throw new Error(
          "/outcomes → HTTP 400 — 'gold' is not a survey category; choose from water, minerals, soil, hazard",
        );
      }),
    });
    render(<OutcomesPanel />);

    fireEvent.click(await screen.findByRole("button", { name: "Record" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "/outcomes → HTTP 400 — 'gold' is not a survey category; choose from water, minerals, soil, hazard",
    );
  });

  it("refuses to post a coordinate the operator left blank", async () => {
    useWorkbenchStore.setState({ health: HEALTH });
    const api = mockApi();
    render(<OutcomesPanel />);

    fireEvent.change(screen.getByLabelText("Latitude"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Record" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Enter the latitude and longitude of the observation, in degrees",
    );
    expect(api.recordOutcome).not.toHaveBeenCalled();
  });

  it("takes its categories from the engine's roster when health names none", async () => {
    useWorkbenchStore.setState({
      health: { ...HEALTH, capabilities: {} } as unknown as EngineHealth,
    });
    const api = mockApi();
    render(<OutcomesPanel />);

    await waitFor(() => expect(api.methods).toHaveBeenCalled());
    // The roster's own labels, so the picker reads "Water" and not "water".
    const select = screen.getByLabelText("Category") as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("water"));
    expect(select.textContent).toContain("Water");
    expect(select.textContent).toContain("Minerals");
  });

  it("says to type the place when no AOI is set", async () => {
    mockApi();
    render(<OutcomesPanel />);

    expect(await screen.findByText("No AOI set — type the place you stood.")).toBeTruthy();
    expect((screen.getByLabelText("Latitude") as HTMLInputElement).value).toBe("");
  });

  it("reads an empty ledger as one that has started answering nothing yet", async () => {
    useWorkbenchStore.setState({ health: HEALTH });
    mockApi({
      outcomes: vi.fn(async () => ({
        records: [] as OutcomeRecord[],
        summary: { ...SUMMARY, observations: 0, observed_successes: 0, observed_failures: 0, success_rate: null, judged_predictions: 0, accuracy: null, accuracy_ci95: null, by_category: {} },
      })),
    });
    render(<OutcomesPanel />);

    expect(
      await screen.findByText("No observations yet — record one above and the summary starts answering."),
    ).toBeTruthy();
    // A rate the engine cannot compute reads as a dash, not as zero.
    expect(await screen.findByText("0 observations · 0 seen, 0 not")).toBeTruthy();
    expect(screen.getByText("— success")).toBeTruthy();
  });
});
