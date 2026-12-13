/**
 * The sandbox's geodetic panel: satellite measurements for the current AOI, each
 * one carrying the datum it is in, and never mistaken for imagery.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import GeodeticPanel from "./GeodeticPanel";
import { groupReadings, parseGeodeticReadings } from "./geodeticReadings";
import type { EngineApi } from "./engineApi";
import { useWorkbenchStore } from "./workbench-store";

function apiWith(geodetic: ReturnType<typeof vi.fn>): EngineApi {
  return { geodetic } as unknown as EngineApi;
}

const ELEVATION = {
  kind: "geodetic",
  source: "icesat2",
  metric: "land_surface_elevation_m",
  value: 1211.4,
  unit: "m",
  datum: "EGM2008 orthometric",
  geoid_m: 25.1,
  geoid_source: "geoid-grid",
  consistent_with_imagery: true,
};

const GRAVITY = {
  kind: "geodetic",
  source: "goco06s",
  metric: "free_air_anomaly_mgal",
  value: -38.2,
  unit: "mGal",
  datum: "GOCO06s satellite free-air, WGS84 ellipsoid (no terrain correction)",
  consistent_with_imagery: null,
};

function response(readings: unknown[]) {
  return {
    aoi: { lat: -19.5, lon: 29.85, half_deg: 0.12 },
    overlays: [],
    unknown: [],
    readings,
  };
}

describe("GeodeticPanel", () => {
  beforeEach(() => {
    useWorkbenchStore.setState({
      api: null,
      health: null,
      log: [],
    });
  });

  it("offers every geodetic source and says what the numbers are", () => {
    render(<GeodeticPanel />);
    expect(screen.getByText("Geodetic")).toBeTruthy();
    // Labels and controls only: the panel explains nothing in prose.
    expect(screen.queryByText(/not imagery/)).toBeNull();
    expect(screen.queryByText(/Cop-DEM needs/)).toBeNull();
    // One toggle per catalogue entry; the accessible name is the full label.
    for (const label of [
      "SWOT surface water",
      "GRACE-FO groundwater",
      "GOCO06s satellite",
      "ICESat-2 laser",
      "Copernicus DEM",
    ]) {
      expect(screen.getByRole("button", { name: new RegExp(`Include ${label}`) })).toBeTruthy();
    }
    // The chips themselves stay short enough for a 300 px sidebar.
    expect(screen.getByText("Cop-DEM 12")).toBeTruthy();
    // The two credential-free sources start selected; the rest do not.
    expect(
      screen.getByRole("button", { name: /Include .*ICESat-2/ }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByRole("button", { name: /Include .*SWOT/ }).getAttribute("aria-pressed")).toBe(
      "false",
    );
  });

  it("asks the engine for the selected sources and shows datum + agreement", async () => {
    const geodetic = vi.fn().mockResolvedValue(response([ELEVATION, GRAVITY]));
    useWorkbenchStore.setState({ api: apiWith(geodetic) });
    render(<GeodeticPanel />);

    fireEvent.click(screen.getByRole("button", { name: /Include .*GOCO06s/ }));
    fireEvent.click(screen.getByRole("button", { name: /Check the AOI/ }));

    await waitFor(() => expect(geodetic).toHaveBeenCalled());
    expect(geodetic.mock.calls[0][0]).toEqual(["icesat2", "cop-dem-12", "goco06s"]);

    await waitFor(() => expect(screen.getByText("EGM2008 orthometric (N 25.1 m removed)")).toBeTruthy());
    expect(screen.getByText(/1211.4 m/)).toBeTruthy();
    expect(screen.getByText(/agrees with imagery 1\/1/)).toBeTruthy();
    // Gravity is context, not a verdict.
    expect(screen.getByText(/not compared with imagery/)).toBeTruthy();
    // The AOI the readings belong to is stated.
    expect(screen.getByText(/-19\.5000, 29\.8500/)).toBeTruthy();
  });

  it("shows a source that could not be fetched with its remedy", async () => {
    const geodetic = vi.fn().mockResolvedValue(
      response([
        {
          kind: "geodetic",
          source: "goco06s",
          metric: "fetch_status",
          value: null,
          consistent_with_imagery: null,
          note: "no satellite gravity model grid — set GEODETIC_GRAVITY_GRID …",
        },
      ]),
    );
    useWorkbenchStore.setState({ api: apiWith(geodetic) });
    render(<GeodeticPanel />);

    fireEvent.click(screen.getByRole("button", { name: /Check the AOI/ }));
    await waitFor(() => expect(screen.getByText(/GEODETIC_GRAVITY_GRID/)).toBeTruthy());
  });

  it("logs a failed check instead of failing the panel", async () => {
    const geodetic = vi.fn().mockRejectedValue(new Error("/geodetic → HTTP 500"));
    useWorkbenchStore.setState({ api: apiWith(geodetic) });
    render(<GeodeticPanel />);

    fireEvent.click(screen.getByRole("button", { name: /Check the AOI/ }));
    await waitFor(() => {
      expect(screen.getByText("/geodetic → HTTP 500")).toBeTruthy();
      expect(useWorkbenchStore.getState().log.join("\n")).toContain("geodetic check failed");
    });
  });

  it("recognises an engine older than the app and says to restart it", async () => {
    // The sidecar runs the code it started with, so a new route is a 404 on an old one.
    const geodetic = vi
      .fn()
      .mockRejectedValue(new Error("/geodetic?overlays=icesat2%2Ccop-dem-12 → HTTP 404 — Not Found"));
    useWorkbenchStore.setState({ api: apiWith(geodetic) });
    render(<GeodeticPanel />);

    fireEvent.click(screen.getByRole("button", { name: /Check the AOI/ }));
    await waitFor(() => {
      expect(screen.getByText(/engine build predates the geodetic endpoint/)).toBeTruthy();
      expect(screen.getByText(/Restart the app to reload the engine/)).toBeTruthy();
    });
    expect(useWorkbenchStore.getState().log.join("\n")).toContain("engine out of date — restart the app");
  });
});

describe("parseGeodeticReadings / groupReadings", () => {
  it("coerces engine JSON and groups one card per source", () => {
    const readings = parseGeodeticReadings([ELEVATION, GRAVITY, { source: "", metric: "x" }, "junk"]);
    expect(readings).toHaveLength(2);
    expect(readings[0].label).toBe("ICESat-2 laser altimetry");
    expect(readings[0].judged).toBe(true);
    expect(readings[1].judged).toBeNull();

    const groups = groupReadings(readings);
    expect(groups.map((group) => group.source)).toEqual(["icesat2", "goco06s"]);
  });
});
