/**
 * The GeoJSON field: what the map holds, written out, and what comes back when
 * something else is pasted in.
 */

import { describe, expect, it } from "vitest";

import { aoiFromGeoJson, aoiGeoJson, boxRing, closeRing } from "./aoiGeoJson";

const box = { lat: -19.5, lon: 29.85, half_deg: 0.12 };

describe("aoiGeoJson", () => {
  it("writes the box as a closed polygon, south-west first", () => {
    const json = aoiGeoJson(null, box);
    const parsed = JSON.parse(json) as { type: string; coordinates: number[][][] };
    expect(parsed.type).toBe("Polygon");
    expect(parsed.coordinates).toHaveLength(1);
    expect(parsed.coordinates[0]).toEqual([
      [29.73, -19.62],
      [29.97, -19.62],
      [29.97, -19.38],
      [29.73, -19.38],
      [29.73, -19.62],
    ]);
  });

  it("writes the ring the operator drew, closing it", () => {
    const ring: Array<[number, number]> = [[29.3, -20], [30.35, -20], [30.35, -18.95], [29.3, -18.95]];
    const parsed = JSON.parse(aoiGeoJson(ring, box)) as { coordinates: number[][][] };
    expect(parsed.coordinates[0]).toHaveLength(5);
    expect(parsed.coordinates[0][0]).toEqual([29.3, -20]);
    expect(parsed.coordinates[0][4]).toEqual([29.3, -20]);
  });

  it("keeps a ring that is already closed as it is", () => {
    const ring: Array<[number, number]> = [[29.3, -20], [30, -20], [30, -19], [29.3, -20]];
    expect(closeRing(ring)).toBe(ring);
    expect(boxRing(box)).toHaveLength(5);
  });
});

describe("aoiFromGeoJson", () => {
  it("reads a polygon back into a ring, centre and box", () => {
    const parsed = aoiFromGeoJson(aoiGeoJson(null, box));
    expect(parsed.ring).toHaveLength(5);
    expect(parsed.lat).toBeCloseTo(-19.5, 6);
    expect(parsed.lon).toBeCloseTo(29.85, 6);
    expect(parsed.halfDeg).toBeCloseTo(0.12, 6);
  });

  it("reads a Point as the centre and leaves the box alone", () => {
    const parsed = aoiFromGeoJson('{"type":"Point","coordinates":[29.9,-19.4]}');
    expect(parsed.ring).toBeNull();
    expect(parsed.lat).toBeCloseTo(-19.4, 6);
    expect(parsed.lon).toBeCloseTo(29.9, 6);
    expect(parsed.halfDeg).toBeNull();
  });

  it("unwraps Feature and FeatureCollection", () => {
    const feature = '{"type":"Feature","properties":{},"geometry":{"type":"Point","coordinates":[29.9,-19.4]}}';
    expect(aoiFromGeoJson(feature).lat).toBeCloseTo(-19.4, 6);
    const collection = JSON.stringify({
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [30, -19] } }],
    });
    expect(aoiFromGeoJson(collection).lon).toBeCloseTo(30, 6);
  });

  it("takes the first ring of a MultiPolygon", () => {
    const multi = JSON.stringify({
      type: "MultiPolygon",
      coordinates: [[[[29.7, -19.6], [30, -19.6], [30, -19.4], [29.7, -19.6]]]],
    });
    const parsed = aoiFromGeoJson(multi);
    expect(parsed.ring).toHaveLength(4);
    expect(parsed.halfDeg).toBeCloseTo(0.15, 6);
  });

  it("explains what is wrong instead of half-reading it", () => {
    expect(() => aoiFromGeoJson("not json")).toThrow(/not valid JSON/);
    expect(() => aoiFromGeoJson('{"type":"LineString","coordinates":[]}')).toThrow(/cannot be an AOI/);
    expect(() =>
      aoiFromGeoJson('{"type":"Polygon","coordinates":[[[29.7,-19.6],[29.7,-19.6],[30,-19.4],[29.7,-19.6]]]}'),
    ).toThrow(/three distinct corners/);
    expect(() => aoiFromGeoJson('{"type":"Point","coordinates":[500,-19]}')).toThrow(/longitude\/latitude/);
    expect(() => aoiFromGeoJson("{}")).toThrow(/no geometry type/);
  });
});
