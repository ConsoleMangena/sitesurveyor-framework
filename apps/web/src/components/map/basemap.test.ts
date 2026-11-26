import { describe, expect, it } from "vitest";

import {
  BASEMAP_BASE_URL,
  PUBLIC_BASEMAPS,
  defaultPublicBasemapId,
  publicBasemapById,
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
