import { describe, expect, it } from "vitest";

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

describe("geodeticAgreement", () => {
  it("is null when no reading carries a verdict", () => {
    expect(
      geodeticAgreement([{ source: "swot", metric: "m", value: 1, unit: null, consistentWithImagery: null, note: null }]),
    ).toBeNull();
    expect(geodeticAgreement([])).toBeNull();
  });

  it("scores the share of judged readings that agreed", () => {
    const agreement = geodeticAgreement([
      { source: "swot", metric: "a", value: null, unit: null, consistentWithImagery: true, note: null },
      { source: "swot", metric: "b", value: null, unit: null, consistentWithImagery: true, note: null },
      { source: "grace-fo", metric: "c", value: null, unit: null, consistentWithImagery: false, note: null },
      { source: "icesat2", metric: "d", value: null, unit: null, consistentWithImagery: null, note: null },
    ]);
    expect(agreement).toEqual({ pct: 2 / 3, consistent: 2, total: 3 });
  });
});
