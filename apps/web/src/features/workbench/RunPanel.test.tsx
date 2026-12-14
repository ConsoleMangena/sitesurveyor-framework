/**
 * The sandbox panel is deliberately category-free: guided survey
 * categories (water/minerals/soil/hazard, weights, presets, constraints)
 * belong to the Earth Observation flow. The sandbox opens as a blank
 * canvas -- place, layer acquisition, generic tools -- so the operator
 * starts afresh and drives the engine from the console.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { EngineApi } from "./engineApi";
import RunPanel from "./RunPanel";
import { useWorkbenchStore } from "./workbench-store";

describe("sandbox RunPanel", () => {
  beforeEach(() => {
    useWorkbenchStore.setState({
      connection: "ready",
      api: null,
      health: null,
      job: null,
      log: [],
      sources: null,
      runSources: {},
      runComposite: { year: 2023, window: "annual" },
      aoiPolygon: null,
      vectors: [],
    });
  });

  it("refuses to fetch before a place is set, and says why", () => {
    // The sandbox has a default target, so an undefined AOI is not a missing
    // number: it is a thing the operator has not done. Fetching anyway is how a
    // run ended up asking a provider about 0,0 and reporting its 404.
    useWorkbenchStore.setState({ aoiDefined: false });
    render(<RunPanel />);
    openSection(/Data & coverage/);

    const fetchButton = screen.getByRole("button", { name: /Fetch missing/ });
    expect(fetchButton).toBeDisabled();
    expect(screen.getByText(/No AOI yet/i)).toBeInTheDocument();
  });

  it("offers the fetch once a place is set", () => {
    useWorkbenchStore.setState({ aoiDefined: true });
    render(<RunPanel />);
    openSection(/Data & coverage/);

    expect(screen.getByRole("button", { name: /Fetch missing/ })).toBeEnabled();
    expect(screen.queryByText(/No AOI yet/i)).toBeNull();
  });

  it("runs the water overlay on matching prepared layers and reveals its output", async () => {
    const runOverlay = vi.fn(async () => ({
      category: "water",
      output: "outputs/water-suitability-test.tif",
      width: 2,
      height: 2,
      valid_pixels: 4,
      min: 0.1,
      mean: 0.5,
      max: 0.9,
      weights: {},
      limitations: "screening only",
    }));
    const refresh = vi.fn(async () => undefined);
    const revealLayer = vi.fn();
    useWorkbenchStore.setState({
      api: { runOverlay } as unknown as EngineApi,
      layers: [
        "drainage_density", "landcover_infiltration", "lineament_density", "ndvi", "rainfall", "slope", "twi",
      ].map((name) => ({ name, id: `data/raw/${name}.tif`, group: "raw" })) as never,
      weights: { water: { drainage_density: 0.1, landcover_infiltration: 0.12, lineament_density: 0.26, ndvi: 0.08, rainfall: 0.08, slope: 0.18, twi: 0.18 } },
      refresh,
      revealLayer,
      aoiDefined: true,
    });
    render(<RunPanel />);
    openSection(/Water suitability/);
    fireEvent.click(screen.getByRole("button", { name: /Run water overlay/ }));

    await waitFor(() => expect(runOverlay).toHaveBeenCalledWith("water", expect.anything(), expect.anything()));
    await waitFor(() => expect(revealLayer).toHaveBeenCalledWith("outputs/water-suitability-test.tif"));
    expect(refresh).toHaveBeenCalled();
  });

  it("shows no survey categories, weights or run-category controls", () => {
    render(<RunPanel />);
    for (const category of ["water", "minerals", "soil", "hazard"]) {
      expect(screen.queryByText(new RegExp(`^${category}$`, "i"))).toBeNull();
      expect(screen.queryByLabelText(new RegExp(`Select ${category}`, "i"))).toBeNull();
    }
    expect(screen.queryByLabelText(/Weight preset/i)).toBeNull();
    expect(screen.queryByText(/exclude:/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Run / })).toBeNull();
    // No checkboxes at all in the sandbox panel.
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  /** The sections start folded; a click on the heading shows the controls. */
  const openSection = (name: RegExp) => {
    fireEvent.click(screen.getByRole("button", { name }));
  };

  it("keeps only the essential tools: place and layer fetching", () => {
    render(<RunPanel />);
    openSection(/Data & coverage/);
    // No explanatory prose in the sidebar -- heading and controls only.
    expect(screen.queryByText(/blank canvas/i)).toBeNull();
    expect(screen.queryByText(/Fixed inputs/i)).toBeNull();
    // Niche one-off actions stay in the console where they belong.
    expect(screen.queryByRole("button", { name: /NDVI trend/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Generate dossier/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Force re-fetch/ })).toBeNull();
    expect(screen.queryByLabelText(/Client \/ project/i)).toBeNull();
    expect(screen.queryByLabelText(/Address \/ description/i)).toBeNull();
    expect(screen.getByRole("button", { name: /Fetch missing/ })).toBeTruthy();
  });

  it("shows the AOI on the map as GeoJSON instead of a lat/lon pair", () => {
    useWorkbenchStore.setState({
      aoiPolygon: [[29.3, -20], [30.35, -20], [30.35, -18.95], [29.3, -18.95]],
    });
    render(<RunPanel />);
    openSection(/Target site/);

    const field = screen.getByLabelText("AOI GeoJSON") as HTMLTextAreaElement;
    expect(field.value).toContain('"type": "Polygon"');
    expect(field.value).toContain("[29.3, -20]");
    expect(field.value).toContain("[30.35, -18.95]");
    // The corner list replaces the coordinate inputs.
    expect(screen.queryByLabelText("Latitude")).toBeNull();
    expect(screen.queryByLabelText("Longitude")).toBeNull();
  });

  it("moves the target to a pasted Point, without a ring", async () => {
    const setTarget = vi.fn(async () => ({ status: "ok" }));
    useWorkbenchStore.setState({
      api: { setTarget } as unknown as EngineApi,
      refresh: async () => undefined,
      aoiPolygon: null,
    });
    render(<RunPanel />);
    openSection(/Target site/);

    fireEvent.change(screen.getByLabelText("AOI GeoJSON"), {
      target: { value: '{"type":"Point","coordinates":[29.9,-19.4]}' },
    });
    fireEvent.click(screen.getByRole("button", { name: /Apply target site/ }));

    await waitFor(() => expect(setTarget).toHaveBeenCalled());
    expect(setTarget).toHaveBeenCalledWith({
      lat: -19.4,
      lon: 29.9,
      half_deg: 0.12,
      client: "",
      polygon: null,
    });
    expect(useWorkbenchStore.getState().aoiPolygon).toBeNull();
  });

  it("starts a time-series job and a dossier job from the Products section", async () => {
    const timeseries = vi.fn(async () => ({ id: "job-ts", status: "queued" }) as never);
    const dossier = vi.fn(async () => ({ id: "job-dossier", status: "queued" }) as never);
    const api = { timeseries, dossier } as unknown as EngineApi;
    // The store owns the guard; the mock just runs the submit the panel hands
    // it, against the panel's api, like the real startJob does.
    const startJob = vi.fn(async (submit: (a: EngineApi) => Promise<unknown>) => {
      await submit(api);
    });
    useWorkbenchStore.setState({
      api,
      startJob: startJob as never,
      aoiDefined: true,
    });
    render(<RunPanel />);
    openSection(/Products/);

    fireEvent.click(screen.getByRole("button", { name: /Time series/ }));
    await waitFor(() =>
      expect(startJob).toHaveBeenCalledWith(expect.any(Function), "Time series", { needsAoi: true }),
    );
    expect(timeseries).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /^Dossier/ }));
    await waitFor(() =>
      expect(startJob).toHaveBeenCalledWith(expect.any(Function), "Generate dossier", { needsAoi: true }),
    );
    expect(dossier).toHaveBeenCalledTimes(1);
  });

  it("disables the product buttons without an AOI, and says why", () => {
    useWorkbenchStore.setState({ aoiDefined: false });
    render(<RunPanel />);
    openSection(/Products/);

    expect(screen.getByRole("button", { name: /Time series/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Dossier/ })).toBeDisabled();
    expect(screen.getByText(/No AOI yet/i)).toBeInTheDocument();
  });

  it("disables the product buttons while a job is busy", () => {
    useWorkbenchStore.setState({
      aoiDefined: true,
      job: { id: "job-1", status: "running" } as never,
    });
    render(<RunPanel />);
    openSection(/Products/);

    expect(screen.getByRole("button", { name: /Time series/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Dossier/ })).toBeDisabled();
  });

  it("disables a product this engine build does not serve, with an amber note", () => {
    useWorkbenchStore.setState({
      aoiDefined: true,
      health: { capabilities: { timeseries: false, dossier: true } } as never,
    });
    render(<RunPanel />);
    openSection(/Products/);

    expect(screen.getByRole("button", { name: /Time series/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Dossier/ })).toBeEnabled();
    expect(screen.getByText(/no timeseries endpoint/i)).toBeInTheDocument();
  });

  it("starts the NDVI, NDWI and NDBI index jobs from the Products section", async () => {
    const indices = vi.fn(async (index: string) => ({ id: `job-${index}`, status: "queued" }) as never);
    const api = { indices } as unknown as EngineApi;
    // The store owns the guard; the mock just runs the submit the panel hands
    // it, against the panel's api, like the real startJob does.
    const startJob = vi.fn(async (submit: (a: EngineApi) => Promise<unknown>) => {
      await submit(api);
    });
    useWorkbenchStore.setState({
      api,
      startJob: startJob as never,
      aoiDefined: true,
    });
    render(<RunPanel />);
    openSection(/Products/);

    fireEvent.click(screen.getByRole("button", { name: "NDVI" }));
    await waitFor(() =>
      expect(startJob).toHaveBeenCalledWith(expect.any(Function), "NDVI", { needsAoi: true }),
    );
    expect(indices).toHaveBeenCalledWith("ndvi");

    fireEvent.click(screen.getByRole("button", { name: "NDWI" }));
    await waitFor(() =>
      expect(startJob).toHaveBeenCalledWith(expect.any(Function), "NDWI", { needsAoi: true }),
    );
    expect(indices).toHaveBeenCalledWith("ndwi");

    fireEvent.click(screen.getByRole("button", { name: "NDBI" }));
    await waitFor(() =>
      expect(startJob).toHaveBeenCalledWith(expect.any(Function), "NDBI", { needsAoi: true }),
    );
    expect(indices).toHaveBeenCalledWith("ndbi");
    expect(indices).toHaveBeenCalledTimes(3);
  });

  it("disables the index buttons without an AOI, and says why", () => {
    useWorkbenchStore.setState({ aoiDefined: false });
    render(<RunPanel />);
    openSection(/Products/);

    expect(screen.getByRole("button", { name: "NDVI" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "NDWI" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "NDBI" })).toBeDisabled();
    expect(screen.getByText(/No AOI yet/i)).toBeInTheDocument();
  });

  it("disables the index buttons when this engine build does not serve indices", () => {
    useWorkbenchStore.setState({
      aoiDefined: true,
      health: { capabilities: { indices: false } } as never,
    });
    render(<RunPanel />);
    openSection(/Products/);

    expect(screen.getByRole("button", { name: "NDVI" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "NDWI" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "NDBI" })).toBeDisabled();
    expect(screen.getByText(/no indices endpoint/i)).toBeInTheDocument();
  });
});
