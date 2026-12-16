/**
 * The sandbox panel is deliberately category-free: guided survey
 * categories (water/minerals/soil/hazard, weights, presets, constraints)
 * belong to the Earth Observation flow. The sandbox opens as a blank
 * canvas -- place, layer acquisition, generic tools -- so the operator
 * starts afresh and drives the engine from the console. The suitability
 * screens are the engine's methods, listed in the Methods view, and this panel
 * carries neither them nor a pointer to them.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { EngineApi } from "./engineApi";
import RunPanel from "./RunPanel";
import { useWorkbenchStore } from "./workbench-store";
import type { SourceRegistry } from "./types";
import { CLOUD_MASK_KEY } from "./prepare";

/** The catalogue as the engine serves it, cut down to what the panel reads. */
const REGISTRY: SourceRegistry = {
  data_sources: {
    optical: {
      label: "Optical source",
      layer: "optical",
      default: "s2_l2a",
      options: { s2_l2a: "Sentinel-2 L2A (single scene, 10 m)" },
    },
    dem: {
      label: "DEM source",
      layer: "dem",
      default: "dem_cop_30",
      options: { dem_cop_30: "Copernicus DEM 30 m" },
    },
    landcover: {
      label: "Land cover source",
      layer: "landcover",
      default: "esa_worldcover_2021",
      options: { esa_worldcover_2021: "ESA WorldCover 2021" },
    },
  },
  optical_products: {
    s2_l2a: {
      label: "Sentinel-2 L2A (per-scene surface reflectance)",
      years: [2022, 2023, 2024],
      years_range: [2016, 2026],
      windows: ["annual"],
      credit: "Copernicus Sentinel-2",
      family: "Sentinel-2",
    },
  },
  composite_windows: { annual: "Annual" },
  active: { sources: {}, composite: { year: 2023, window: "annual" } },
  fixed: {},
};

describe("sandbox RunPanel", () => {
  beforeEach(() => {
    localStorage.clear();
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
    openSection(/Satellite imagery/);

    const fetchButton = screen.getByRole("button", { name: /Fetch imagery/ });
    expect(fetchButton).toBeDisabled();
    // Every section that fetches says why it cannot; one is enough to read.
    expect(screen.getAllByText(/No AOI yet/i).length).toBeGreaterThan(0);
  });

  it("offers the fetch once a place is set", () => {
    useWorkbenchStore.setState({ aoiDefined: true });
    render(<RunPanel />);
    openSection(/Satellite imagery/);

    expect(screen.getByRole("button", { name: /Fetch imagery/ })).toBeEnabled();
    expect(screen.queryByText(/No AOI yet/i)).toBeNull();
  });

  it("shows no survey categories, weights or run-category controls", () => {
    // The catalogue is what the imagery card is built from; without it the
    // section already says so and none of its controls exist.
    useWorkbenchStore.setState({ sources: REGISTRY });
    render(<RunPanel />);
    for (const category of ["water", "minerals", "soil", "hazard"]) {
      expect(screen.queryByText(new RegExp(`^${category}$`, "i"))).toBeNull();
      expect(screen.queryByLabelText(new RegExp(`Select ${category}`, "i"))).toBeNull();
    }
    expect(screen.queryByLabelText(/Weight preset/i)).toBeNull();
    expect(screen.queryByText(/exclude:/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Run / })).toBeNull();
    // One checkbox, and it is not a category: it says what an index does with
    // the cloud the scene classification marks.
    expect(screen.getByRole("checkbox", { name: "Mask clouds" })).toBeInTheDocument();
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
  });

  /**
   * Sections start folded -- except the imagery card, which is open already.
   * Clicking a heading toggles it, so a helper that always clicked would close
   * the one section that needs no opening.
   */
  const openSection = (name: RegExp) => {
    const heading = screen.getByRole("button", { name });
    if (heading.getAttribute("aria-expanded") === "false") fireEvent.click(heading);
  };

  it("shows the provider, its product and the fields on offer", async () => {
    useWorkbenchStore.setState({ aoiDefined: true, sources: REGISTRY });
    render(<RunPanel />);
    openSection(/Satellite imagery/);

    // The provider is named, not implied -- and carries no third-party mark.
    expect(screen.getByText("Digital Earth Africa")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /Digital Earth Africa/i })).toBeNull();
    expect(screen.getByText(/Sentinel-2 L2A · 10 m · one overpass/)).toBeInTheDocument();

    // Every field is offered, all ticked, and a field can be dropped.
    const red = screen.getByRole("button", { name: "Red" });
    expect(red).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(red);
    expect(red).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText(/6 fields of the clearest overpass/)).toBeInTheDocument();

    // Context is its own section, and starts empty.
    openSection(/Context layers/);
    expect(screen.getByRole("button", { name: "DEM" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Fetch context" })).toBeDisabled();
  });

  it("lists the overpasses that exist instead of asking for a date", async () => {
    const scenes = vi.fn(async () => ({
      year: 2023,
      window: "annual",
      aoi: { bbox_wgs84: [29.8, -19.5, 29.9, -19.4] as [number, number, number, number], cache_key: "k" },
      scenes: [
        { id: "S2B_x", datetime: "2023-06-05T08:00:00Z", date: "2023-06-05", cloud_cover_percent: 3 },
        { id: "S2A_y", datetime: "2023-08-12T08:00:00Z", date: "2023-08-12", cloud_cover_percent: 12 },
      ],
    }));
    useWorkbenchStore.setState({
      aoiDefined: true,
      sources: REGISTRY,
      api: { scenes } as unknown as EngineApi,
    });
    render(<RunPanel />);

    // The field is a list of acquisitions, not a blank date to guess at.
    const select = await screen.findByLabelText("Overpass");
    await waitFor(() =>
      expect(screen.getByRole("option", { name: /2023-06-05 · 3% cloud/ })).toBeInTheDocument(),
    );
    expect(screen.getByRole("option", { name: /Clearest in season/ })).toBeInTheDocument();

    fireEvent.change(select, { target: { value: "2023-08-12" } });
    expect(useWorkbenchStore.getState().runFetch.date).toBe("2023-08-12");
  });

  it("keeps only the essential tools: place and layer fetching", () => {
    render(<RunPanel />);
    openSection(/Satellite imagery/);
    // No explanatory prose in the sidebar -- heading and controls only.
    expect(screen.queryByText(/blank canvas/i)).toBeNull();
    expect(screen.queryByText(/Fixed inputs/i)).toBeNull();
    // Niche one-off actions stay in the console where they belong.
    expect(screen.queryByRole("button", { name: /NDVI trend/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Generate dossier/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Force re-fetch/ })).toBeNull();
    expect(screen.queryByLabelText(/Client \/ project/i)).toBeNull();
    expect(screen.queryByLabelText(/Address \/ description/i)).toBeNull();
    expect(screen.getByRole("button", { name: /Fetch imagery/ })).toBeTruthy();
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

  it("starts a dossier job from the Products section", async () => {
    const dossier = vi.fn(async () => ({ id: "job-dossier", status: "queued" }) as never);
    const api = { dossier } as unknown as EngineApi;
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

    expect(screen.getByRole("button", { name: /^Dossier/ })).toBeDisabled();
    // Every section that fetches says why it cannot; one is enough to read.
    expect(screen.getAllByText(/No AOI yet/i).length).toBeGreaterThan(0);
  });

  it("disables the product buttons while a job is busy", () => {
    useWorkbenchStore.setState({
      aoiDefined: true,
      job: { id: "job-1", status: "running" } as never,
    });
    render(<RunPanel />);
    openSection(/Products/);

    expect(screen.getByRole("button", { name: /^Dossier/ })).toBeDisabled();
  });

  it("disables a product this engine build does not serve, with an amber note", () => {
    useWorkbenchStore.setState({
      aoiDefined: true,
      health: { capabilities: { dossier: false, indices: true } } as never,
    });
    render(<RunPanel />);
    openSection(/Products/);

    expect(screen.getByRole("button", { name: /^Dossier/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "NDVI" })).toBeEnabled();
    expect(screen.getByText(/no dossier endpoint/i)).toBeInTheDocument();
  });

  it("stacks the products downwards, one control per row", () => {
    useWorkbenchStore.setState({ aoiDefined: true });
    render(<RunPanel />);
    openSection(/Products/);

    // Five products in one column: the same container, and it is a column, not
    // a grid of three. A row of three is what squeezed "Time series" and
    // "Dossier" out of the rail.
    const names = ["Dossier", "NDVI", "NDWI", "NDBI"];
    const rows = names.map((name) =>
      screen.getByRole("button", { name: new RegExp(`^${name}$`) }),
    );
    const column = rows[0].parentElement;
    expect(column?.className).toContain("flex-col");
    for (const row of rows) expect(row.parentElement).toBe(column);
  });

  it("offers the workspace's files from its header, whatever the engine says", () => {
    // No api, no health, no AOI: the workspace's files are the operator's own,
    // so the way in cannot depend on any of them.
    useWorkbenchStore.setState({ api: null, health: null, aoiDefined: false });
    render(<RunPanel />);

    const files = screen.getByRole("button", { name: "Workspace files" });
    expect(files).toBeEnabled();
    fireEvent.click(files);

    // The whole workspace, not one folder.
    expect(useWorkbenchStore.getState().fileManagerOpen).toBe(true);
    expect(useWorkbenchStore.getState().fileManagerPath).toBe("");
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
    // Masked by default: an index through cloud is a number about the cloud.
    expect(indices).toHaveBeenCalledWith("ndvi", undefined, true);

    fireEvent.click(screen.getByRole("button", { name: "NDWI" }));
    await waitFor(() =>
      expect(startJob).toHaveBeenCalledWith(expect.any(Function), "NDWI", { needsAoi: true }),
    );
    expect(indices).toHaveBeenCalledWith("ndwi", undefined, true);

    fireEvent.click(screen.getByRole("button", { name: "NDBI" }));
    await waitFor(() =>
      expect(startJob).toHaveBeenCalledWith(expect.any(Function), "NDBI", { needsAoi: true }),
    );
    expect(indices).toHaveBeenCalledWith("ndbi", undefined, true);
    expect(indices).toHaveBeenCalledTimes(3);
  });

  it("passes the cloud-mask choice to an index, ticked or not", async () => {
    const indices = vi.fn(async (index: string) => ({ id: `job-${index}`, status: "queued" }) as never);
    const api = { indices } as unknown as EngineApi;
    const startJob = vi.fn(async (submit: (a: EngineApi) => Promise<unknown>) => {
      await submit(api);
    });
    useWorkbenchStore.setState({
      api,
      startJob: startJob as never,
      sources: REGISTRY,
      aoiDefined: true,
    });
    render(<RunPanel />);

    const mask = screen.getByRole("checkbox", { name: "Mask clouds" });
    // The scene classification is honoured until the operator says otherwise.
    expect(mask).toBeChecked();
    // The caption names what goes, and what the numbers then mean.
    expect(screen.getByText(/cloud, cloud shadow and snow/i)).toBeInTheDocument();
    expect(screen.getByText(/masked pixels are NoData/i)).toBeInTheDocument();

    openSection(/Products/);
    fireEvent.click(screen.getByRole("button", { name: "NDVI" }));
    await waitFor(() => expect(indices).toHaveBeenCalledTimes(1));
    expect(indices).toHaveBeenLastCalledWith("ndvi", undefined, true);

    // Unmasked on purpose: the choice rides the request, and is remembered.
    fireEvent.click(mask);
    expect(mask).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "NDVI" }));
    await waitFor(() => expect(indices).toHaveBeenCalledTimes(2));
    expect(indices).toHaveBeenLastCalledWith("ndvi", undefined, false);
    expect(localStorage.getItem(CLOUD_MASK_KEY)).toBe("0");
  });

  it("disables the index buttons without an AOI, and says why", () => {
    useWorkbenchStore.setState({ aoiDefined: false });
    render(<RunPanel />);
    openSection(/Products/);

    expect(screen.getByRole("button", { name: "NDVI" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "NDWI" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "NDBI" })).toBeDisabled();
    // Every section that fetches says why it cannot; one is enough to read.
    expect(screen.getAllByText(/No AOI yet/i).length).toBeGreaterThan(0);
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
