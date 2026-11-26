import { describe, expect, it } from "vitest";

import {
  aoiFromBounds,
  aoiFromShapefile,
  readZipEntry,
  shapefileBounds,
} from "./shapefile.ts";
import { buildZip, syntheticShp } from "../../test-support/shapefileZip.ts";

describe("shapefileBounds", () => {
  it("reads the bbox from the .shp header", () => {
    const bounds = shapefileBounds(syntheticShp({ west: 29.5, south: -19.8, east: 30.2, north: -19.2 }));
    expect(bounds).toEqual({ west: 29.5, south: -19.8, east: 30.2, north: -19.2 });
  });

  it("rejects bad magic, short files and out-of-range boxes", () => {
    const bad = new Uint8Array(100);
    expect(shapefileBounds(bad)).toBeNull();
    expect(shapefileBounds(new Uint8Array(10))).toBeNull();
    expect(shapefileBounds(syntheticShp({ west: 200, south: 0, east: 201, north: 1 }))).toBeNull();
  });
});

describe("aoiFromBounds", () => {
  it("centres on the bbox and clamps the half-extent", () => {
    const aoi = aoiFromBounds({ west: 29.5, south: -19.8, east: 30.2, north: -19.2 });
    expect(aoi.latitude).toBeCloseTo(-19.5);
    expect(aoi.longitude).toBeCloseTo(29.85);
    expect(aoi.halfDeg).toBeCloseTo(0.35); // max(0.6, 0.7)/2
    const huge = aoiFromBounds({ west: -10, south: -40, east: 40, north: 20 });
    expect(huge.halfDeg).toBe(0.5); // clamped to the platform maximum
    const point = aoiFromBounds({ west: 29.8, south: -19.5, east: 29.8, north: -19.5 });
    expect(point.halfDeg).toBeGreaterThan(0); // clamped to the minimum, never zero
  });
});

describe("readZipEntry", () => {
  it("reads a stored entry", async () => {
    const zip = await buildZip("aoi/aoi.shp", syntheticShp({ west: 1, south: 2, east: 3, north: 4 }), 0);
    const entry = await readZipEntry(zip, ".shp");
    expect(entry).not.toBeNull();
    expect(shapefileBounds(entry!)).toEqual({ west: 1, south: 2, east: 3, north: 4 });
  });

  it("reads a deflated entry", async () => {
    const payload = syntheticShp({ west: 29.5, south: -19.8, east: 30.2, north: -19.2 });
    const zip = await buildZip("site.zip.shp", payload, 8);
    const entry = await readZipEntry(zip, ".SHP"); // case-insensitive suffix
    expect(shapefileBounds(entry!)).toEqual({ west: 29.5, south: -19.8, east: 30.2, north: -19.2 });
  });

  it("returns null when the suffix is absent", async () => {
    const zip = await buildZip("readme.txt", new TextEncoder().encode("hi"), 0);
    expect(await readZipEntry(zip, ".shp")).toBeNull();
  });
});

describe("aoiFromShapefile", () => {
  it("reads a zipped shapefile end to end", async () => {
    const zip = await buildZip("aoi.shp", syntheticShp({ west: 29.5, south: -19.8, east: 30.2, north: -19.2 }), 8);
    const aoi = await aoiFromShapefile(new Blob([zip.slice().buffer as ArrayBuffer]), "my-aoi.zip");
    expect(aoi.name).toBe("my-aoi.zip");
    expect(aoi.west).toBe(29.5);
    expect(aoi.latitude).toBeCloseTo(-19.5);
    expect(aoi.halfDeg).toBeCloseTo(0.35);
  });

  it("reads a bare .shp", async () => {
    const aoi = await aoiFromShapefile(new Blob([syntheticShp({ west: 29.5, south: -19.8, east: 30.2, north: -19.2 }).slice().buffer as ArrayBuffer]), "aoi.shp");
    expect(aoi.longitude).toBeCloseTo(29.85);
  });

  it("throws a readable error for a zip without .shp and for junk", async () => {
    const zip = await buildZip("notes.txt", new TextEncoder().encode("x"), 0);
    await expect(aoiFromShapefile(new Blob([zip.slice().buffer as ArrayBuffer]), "no-shp.zip")).rejects.toThrow(/no \.shp/);
    await expect(aoiFromShapefile(new Blob([new Uint8Array(50).buffer as ArrayBuffer]), "junk.shp")).rejects.toThrow(/bounds/);
  });
});
