import { describe, expect, it } from "vitest";

import { targetsToGeoJson, targetsToGeoJsonText } from "./geojson.ts";

describe("targetsToGeoJson", () => {
  const targets = [
    { category: "water", rank: 2, latitude: -17.825, longitude: 31.052, score: 0.7, distanceKm: 1.2, readout: "spring" },
    { category: "minerals", rank: 1, latitude: -17.82, longitude: 31.05, score: 0.9, distanceKm: 0.4, readout: null },
  ];

  it("builds a WGS84 FeatureCollection sorted by rank with [lng, lat] coordinates", () => {
    const geojson = targetsToGeoJson(targets, { runId: "run-1", clientName: "Acme" });
    expect(geojson.type).toBe("FeatureCollection");
    expect(geojson.features).toHaveLength(2);
    const first = geojson.features[0] as {
      geometry: { coordinates: [number, number] };
      properties: Record<string, unknown>;
    };
    expect(first.properties.category).toBe("minerals"); // rank 1 first
    expect(first.geometry.coordinates).toEqual([31.05, -17.82]); // [lng, lat]
    expect(first.properties.run_id).toBe("run-1");
    expect(first.properties.client).toBe("Acme");
  });

  it("serializes as parseable pretty JSON ending with a newline", () => {
    const text = targetsToGeoJsonText(targets, { runId: "run-1" });
    expect(text.endsWith("\n")).toBe(true);
    expect(JSON.parse(text).type).toBe("FeatureCollection");
  });

  it("handles an empty target list", () => {
    expect(targetsToGeoJson([]).features).toHaveLength(0);
  });
});
