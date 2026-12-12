/**
 * The sandbox panel is deliberately category-free: guided survey
 * categories (water/minerals/soil/hazard, weights, presets, constraints)
 * belong to the Earth Observation flow. The sandbox opens as a blank
 * canvas -- place, layer acquisition, generic tools -- so the operator
 * starts afresh and drives the engine from the console.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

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

  it("keeps only the essential tools: place and layer fetching", () => {
    render(<RunPanel />);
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
    expect(screen.getByLabelText("Latitude")).toBeTruthy();
  });
});
