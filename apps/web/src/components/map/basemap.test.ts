import { describe, expect, it } from "vitest";

import {
  BASEMAP_BASE_URL,
  LOCAL_RELIEF_ATTRIBUTION,
  LOCAL_RELIEF_ID,
  PUBLIC_BASEMAPS,
  defaultPublicBasemapId,
  localReliefFor,
  publicBasemapById,
  workbenchGround,
} from "./basemap.ts";

describe("public basemap catalog", () => {
  it("keeps the keyless light canvas as the default export set", () => {
    expect(BASEMAP_BASE_URL).toContain("World_Light_Gray_Base");
    expect(publicBasemapById("light").url).toBe(BASEMAP_BASE_URL);
  });

  it("offers light, street, dark and satellite styles", () => {
    expect(PUBLIC_BASEMAPS.map((b) => b.id)).toEqual(["light", "street", "dark", "satellite"]);
    for (const basemap of PUBLIC_BASEMAPS) {
      expect(basemap.url).toMatch(/^https?:\/\//);
      expect(basemap.short).toBeTruthy();
      expect(basemap.swatch).toContain("gradient");
    }
  });

  it("falls back to light for unknown ids", () => {
    expect(publicBasemapById("nope").id).toBe("light");
  });

  it("follows the app theme by default", () => {
    expect(defaultPublicBasemapId("dark")).toBe("dark");
    expect(defaultPublicBasemapId("light")).toBe("light");
    expect(defaultPublicBasemapId("system")).toBe("light");
  });
});

describe("the workbench's local relief", () => {
  /** The engine's relief route, as the map would call it. */
  const engine = {
    basemapUrl: (id?: string) =>
      `http://engine.test/basemap.png${id ? `?id=${encodeURIComponent(id)}` : ""}`,
  };

  /** A DEM as `/layers` reports it: the box comes west, south, east, north. */
  const dem = {
    id: "data/raw/sentinel-2/dem/terrain.tif",
    bounds_wgs84: [29.73, -19.62, 29.97, -19.38] as [number, number, number, number],
  };

  it("asks the engine for the DEM, placed on the layer's own bounds", () => {
    const relief = localReliefFor(engine, dem);
    expect(relief?.url).toBe(
      "http://engine.test/basemap.png?id=data%2Fraw%2Fsentinel-2%2Fdem%2Fterrain.tif",
    );
    // Leaflet takes corners, not a bbox: south/west first.
    expect(relief?.bounds).toEqual([
      [-19.62, 29.73],
      [-19.38, 29.97],
    ]);
  });

  it("has nothing to draw without an engine or a DEM", () => {
    expect(localReliefFor(null, dem)).toBeNull();
    expect(localReliefFor(engine, null)).toBeNull();
    expect(localReliefFor(engine, { id: "dem.tif", bounds_wgs84: [0, 0, 0, 0] })).toBeNull();
    expect(
      localReliefFor(engine, {
        id: "dem.tif",
        bounds_wgs84: [Number.NaN, 0, 0, 0],
      }),
    ).toBeNull();
  });

  it("draws the engine's relief when that is the ground chosen", () => {
    const ground = workbenchGround(LOCAL_RELIEF_ID, localReliefFor(engine, dem));
    expect(ground.basemap).toBeNull();
    expect(ground.relief?.url).toContain("/basemap.png?id=");
    expect(ground.fallback).toBe(false);
    // The attribution line says whose ground it is, and that it is not fetched.
    expect(LOCAL_RELIEF_ATTRIBUTION).toMatch(/this workspace's own DEM/i);
    expect(LOCAL_RELIEF_ATTRIBUTION).toMatch(/no network/i);
  });

  it("falls back to tiles when the workspace has no relief to draw", () => {
    // The option stays chosen; the map still needs ground under the layers.
    const ground = workbenchGround(LOCAL_RELIEF_ID, null);
    expect(ground.relief).toBeNull();
    expect(ground.basemap?.id).toBe("light");
    expect(ground.fallback).toBe(true);
  });

  it("keeps every tile style working while relief is available", () => {
    for (const id of ["light", "street", "dark", "satellite"]) {
      const ground = workbenchGround(id, localReliefFor(engine, dem));
      expect(ground.basemap?.id).toBe(id);
      expect(ground.relief).toBeNull();
      expect(ground.fallback).toBe(false);
    }
  });
});
