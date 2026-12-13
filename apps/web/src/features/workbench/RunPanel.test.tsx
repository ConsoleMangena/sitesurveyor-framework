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
      address: "",
      polygon: null,
    });
    expect(useWorkbenchStore.getState().aoiPolygon).toBeNull();
  });
});
