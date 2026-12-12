import { describe, expect, it } from "vitest";

import {
  formatArea,
  formatDistance,
  formatLatLon,
  formatLatLonHemispheres,
  formatScale,
  formatUtm,
  groundResolutionM,
  haversineKm,
  lineLengthKm,
  ringAreaKm2,
  utmFromLatLon,
} from "./measure.ts";

describe("measure geometry", () => {
  it("measures a degree of longitude at the equator as ~111.2 km", () => {
    expect(haversineKm([0, 0], [0, 1])).toBeCloseTo(111.19, 1);
  });

  it("measures a line as the sum of its legs", () => {
    const total = lineLengthKm([
      [0, 0],
      [0, 1],
      [0, 2],
    ]);
    expect(total).toBeCloseTo(222.39, 1);
  });

  it("measures a 1° x 1° equatorial box as ~12 308 km²", () => {
    // Chamberlain–Duquette on the sphere, not a Web Mercator planar estimate.
    const area = ringAreaKm2([
      [0, 0],
      [0, 1],
      [1, 1],
      [1, 0],
    ]);
    expect(area).toBeGreaterThan(12200);
    expect(area).toBeLessThan(12400);
  });

  it("closes the ring implicitly and ignores degenerate rings", () => {
    const open = ringAreaKm2([
      [0, 0],
      [0, 1],
      [1, 1],
    ]);
    const closed = ringAreaKm2([
      [0, 0],
      [0, 1],
      [1, 1],
      [0, 0],
    ]);
    expect(open).toBeCloseTo(closed, 6);
    expect(ringAreaKm2([[0, 0], [0, 1]])).toBe(0);
  });
});

describe("readout formatting", () => {
  it("switches units the way a scale bar does", () => {
    expect(formatDistance(1.234)).toBe("1.23 km");
    expect(formatDistance(0.84)).toBe("840 m");
    expect(formatDistance(null)).toBe("—");
  });

  it("reports hectares under a square kilometre", () => {
    expect(formatArea(12.44)).toBe("12.44 km²");
    expect(formatArea(0.482)).toBe("48.2 ha");
    expect(formatArea(250.2)).toBe("250 km²");
    expect(formatArea(0)).toBe("0.0 ha");
  });

  it("writes degrees with hemispheres and a script-ready pair", () => {
    expect(formatLatLonHemispheres(-19.50487, 29.84598)).toBe("19.50487° S, 29.84598° E");
    expect(formatLatLon(-19.50487, 29.84598)).toBe("-19.50487, 29.84598");
    expect(formatLatLonHemispheres(51.5, -0.12, 2)).toBe("51.50° N, 0.12° W");
  });

  it("gives the ground resolution of the tile grid", () => {
    expect(groundResolutionM(0, 0)).toBeCloseTo(156543.03, 1);
    expect(groundResolutionM(0, 12)).toBeCloseTo(38.22, 1);
    // A degree of longitude is shorter away from the equator.
    expect(groundResolutionM(60, 12)).toBeCloseTo(19.11, 1);
    expect(formatScale(38.2)).toMatch(/^1 : \d/);
    expect(formatScale(38.2)).not.toContain(",");
    expect(formatScale(0)).toBe("1 : —");
  });
});

describe("UTM grid", () => {
  it("puts a point on the central meridian at 500 000 E", () => {
    const utm = utmFromLatLon(0, 3);
    expect(utm).toMatchObject({ zone: 31, hemisphere: "N" });
    expect(utm.easting).toBeCloseTo(500000, 0);
    expect(utm.northing).toBeCloseTo(0, 0);
  });

  it("adds the southern false northing", () => {
    const utm = utmFromLatLon(-19.50487, 29.84598);
    // Gweru sits at 29.85E: inside zone 35 (24E-30E), not zone 36.
    expect(utm.zone).toBe(35);
    expect(utm.hemisphere).toBe("S");
    expect(utm.northing).toBeGreaterThan(7800000);
    expect(utm.northing).toBeLessThan(7900000);
    // Two degrees east of the zone's central meridian: easting well over 500 km.
    expect(utm.easting).toBeGreaterThan(790000);
    expect(utm.easting).toBeLessThan(810000);
  });

  it("keeps longitude 180 in the last zone", () => {
    expect(utmFromLatLon(10, 180).zone).toBe(60);
    expect(utmFromLatLon(10, -180).zone).toBe(1);
  });

  it("groups grid metres like a map collar", () => {
    expect(formatUtm({ zone: 36, hemisphere: "S", easting: 397123.4, northing: 7841456.2 })).toBe(
      "36S 397 123 E, 7 841 456 N",
    );
  });
});
