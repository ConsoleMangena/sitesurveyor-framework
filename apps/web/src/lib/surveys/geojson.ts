/**
 * Vector export for survey results: detected targets as a GeoJSON
 * FeatureCollection (WGS84), so GIS tools can ingest what the engine found
 * next to the PDF/KMZ deliverables.
 */

export interface GeoJsonTarget {
  category: string;
  rank: number;
  latitude: number;
  longitude: number;
  score: number | null;
  distanceKm: number | null;
  readout: string | null;
}

export interface GeoJsonExport {
  type: "FeatureCollection";
  features: unknown[];
}

/** Builds a GeoJSON FeatureCollection from detected targets. Pure. */
export function targetsToGeoJson(
  targets: readonly GeoJsonTarget[],
  meta: { runId: string; clientName?: string; createdAt?: string } = { runId: "" },
): GeoJsonExport {
  return {
    type: "FeatureCollection",
    features: [...targets]
      .sort((a, b) => a.rank - b.rank)
      .map((target) => ({
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [Number(target.longitude.toFixed(6)), Number(target.latitude.toFixed(6))],
        },
        properties: {
          category: target.category,
          rank: target.rank,
          score: target.score,
          distance_km: target.distanceKm,
          readout: target.readout,
          run_id: meta.runId,
          client: meta.clientName ?? null,
          exported_at: meta.createdAt ?? null,
        },
      })),
  };
}

/** Serializes the export as pretty-printed GeoJSON text. */
export function targetsToGeoJsonText(
  targets: readonly GeoJsonTarget[],
  meta?: { runId: string; clientName?: string; createdAt?: string },
): string {
  return `${JSON.stringify(targetsToGeoJson(targets, meta), null, 2)}\n`;
}
