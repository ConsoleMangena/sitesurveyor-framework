import { describe, expect, it } from "vitest";

import type { GeodeticReading } from "./geodetic.ts";

/** A reading as the engine publishes one: always geodetic, datum fields optional. */
function reading(fields: Partial<GeodeticReading> & { source: string; metric: string }): GeodeticReading {
  return {
    kind: "geodetic",
    value: null,
    unit: null,
    datum: null,
    geoidM: null,
    geoidSource: null,
    consistentWithImagery: null,
    note: null,
    ...fields,
  };
}

import {
  GEODETIC_OVERLAY_IDS,
  formatOverlaySelection,
  geodeticAgreement,
  geodeticReadings,
  overlayById,
  parseOverlaySelection,
  requestedOverlays,
} from "./geodetic.ts";

describe("parseOverlaySelection / formatOverlaySelection", () => {
  it("round-trips known ids and drops unknown ones", () => {
    expect(parseOverlaySelection("swot, grace-fo ,bogus")).toEqual(["swot", "grace-fo"]);
    expect(parseOverlaySelection(undefined)).toEqual([]);
    expect(parseOverlaySelection("")).toEqual([]);
    expect(formatOverlaySelection(["swot", "nope", "cop-dem-12"])).toBe("swot,cop-dem-12");
    expect(GEODETIC_OVERLAY_IDS).toContain("swot");
    expect(overlayById("icesat2")?.provider).toContain("NASA");
    expect(overlayById("missing")).toBeNull();
  });
});

describe("requestedOverlays", () => {
  it("reads the data_sources.geodetic blob off a run", () => {
    const overlays = requestedOverlays({ geodetic: "swot,icesat2", optical: "s2_l2a" });
    expect(overlays.map((overlay) => overlay.id)).toEqual(["swot", "icesat2"]);
    expect(requestedOverlays(null)).toEqual([]);
    expect(requestedOverlays({})).toEqual([]);
  });
});

describe("geodeticReadings", () => {
  it("coerces engine JSON defensively", () => {
    const readings = geodeticReadings({
      geodetic: [
        { source: "swot", metric: "water_level_m", value: 112.4, unit: "m", consistent_with_imagery: true },
        { source: "grace-fo", metric: "storage_anomaly_cm", value: -2.1, consistent_with_imagery: false, note: "regional" },
        "junk",
        { source: "swot" },
      ],
    });
    expect(readings).toHaveLength(2);
    expect(readings[0]).toMatchObject({ source: "swot", value: 112.4, consistentWithImagery: true });
    expect(readings[1].consistentWithImagery).toBe(false);
    expect(geodeticReadings(null)).toEqual([]);
    expect(geodeticReadings({})).toEqual([]);
  });
});

describe("geodetic overlays are labelled as geodetic data", () => {
  it("offers the satellite gravity model alongside the other geodetic missions", () => {
    const gravity = overlayById("goco06s");
    expect(gravity).not.toBeNull();
    expect(gravity?.provider).toContain("GFZ");
    expect(gravity?.crossChecks).toBe("minerals");
    // Honest about what a ~60 km model can say about a site-sized AOI.
    expect(gravity?.resolution).toContain("regional trend");
  });

  it("carries the datum and the geoid that was removed", () => {
    const [elevation] = geodeticReadings({
      geodetic: [
        {
          kind: "geodetic",
          source: "icesat2",
          metric: "land_surface_elevation_m",
          value: 1211.4,
          unit: "m",
          datum: "EGM2008 orthometric",
          geoid_m: 25.1,
          geoid_source: "geoid-grid",
          consistent_with_imagery: true,
        },
      ],
    });
    expect(elevation.kind).toBe("geodetic");
    expect(elevation.datum).toBe("EGM2008 orthometric");
    expect(elevation.geoidM).toBeCloseTo(25.1);
    expect(elevation.geoidSource).toBe("geoid-grid");
  });
});

describe("geodeticAgreement", () => {
  it("is null when no reading carries a verdict", () => {
    expect(
      geodeticAgreement([reading({ source: "swot", metric: "m", value: 1, consistentWithImagery: null })]),
    ).toBeNull();
    expect(geodeticAgreement([])).toBeNull();
  });

  it("scores the share of judged readings that agreed", () => {
    const agreement = geodeticAgreement([
      reading({ source: "swot", metric: "a", value: null, consistentWithImagery: true }),
      reading({ source: "swot", metric: "b", value: null, consistentWithImagery: true }),
      reading({ source: "grace-fo", metric: "c", value: null, consistentWithImagery: false }),
      reading({ source: "icesat2", metric: "d", value: null, consistentWithImagery: null }),
    ]);
    expect(agreement).toEqual({ pct: 2 / 3, consistent: 2, total: 3 });
  });
});
