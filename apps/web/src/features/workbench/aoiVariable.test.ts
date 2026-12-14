/**
 * The AOI variable's text, console line and paste-ready snippet — the pieces
 * that make a drawn AOI referenceable from a workspace script.
 */

import { describe, expect, it } from "vitest";

import { aoiGeoJson } from "./aoiGeoJson";
import { AOI_FILE, AOI_SNIPPET_RUST, aoiLogLine, aoiVariableText } from "./aoiVariable";

const box = { lat: -19.5, lon: 29.85, half_deg: 0.12 };
const ring: Array<[number, number]> = [
  [29.3, -20],
  [30.35, -20],
  [30.35, -18.95],
  [29.3, -18.95],
];

describe("aoiVariableText", () => {
  it("is the AOI geometry as GeoJSON, identical to aoiGeoJson", () => {
    expect(aoiVariableText(ring, box)).toBe(aoiGeoJson(ring, box));
    const parsed = JSON.parse(aoiVariableText(ring, box)) as {
      type: string;
      coordinates: number[][][];
    };
    expect(parsed.type).toBe("Polygon");
    expect(parsed.coordinates[0]).toHaveLength(5); // the ring, closed
  });

  it("falls back to the box when no ring was drawn", () => {
    const parsed = JSON.parse(aoiVariableText(null, box)) as { coordinates: number[][][] };
    expect(parsed.coordinates[0][0]).toEqual([29.73, -19.62]);
    expect(parsed.coordinates[0]).toHaveLength(5);
  });
});

describe("aoiLogLine", () => {
  it("names the file, the point count and the bbox of a drawn ring", () => {
    const line = aoiLogLine(ring, box);
    expect(line).toContain(`aoi set: ${AOI_FILE}`);
    expect(line).toContain("5-point polygon"); // 4 corners, closed
    expect(line).toContain("bbox [29.3, -20, 30.35, -18.95]");
  });

  it("describes the box as a 5-point polygon when no ring was drawn", () => {
    const line = aoiLogLine(null, box);
    expect(line).toContain(`aoi set: ${AOI_FILE}`);
    expect(line).toContain("5-point polygon");
    expect(line).toContain("bbox [29.73, -19.62, 29.97, -19.38]");
  });
});

describe("AOI_SNIPPET_RUST", () => {
  it("reads aoi.geojson with std::fs and prints it, std-only safe", () => {
    expect(AOI_SNIPPET_RUST).toContain("fn main()");
    expect(AOI_SNIPPET_RUST).toContain('std::fs::read_to_string("aoi.geojson")');
    expect(AOI_SNIPPET_RUST).not.toContain("use serde_json"); // comment only
    // points at the seeded Cargo dependency for bins that want to parse it
    expect(AOI_SNIPPET_RUST).toContain("serde_json");
    expect(AOI_SNIPPET_RUST).toContain("scripts/Cargo.toml");
  });
});
