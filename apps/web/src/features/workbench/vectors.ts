/**
 * Client-side vector uploads for the workbench canvas: GeoJSON and KML
 * files become Leaflet layers without involving the engine, and a GeoJSON
 * Polygon/MultiPolygon can also become the survey AOI ring.
 */

import type { UploadedVector } from "./types";

type LngLat = [number, number];

/** The AOI half-size the engine accepts (`TargetPayload.half_deg`). */
export const MIN_HALF_DEG = 0.02;
export const MAX_HALF_DEG = 0.5;

/**
 * Drop corners that repeat their neighbour.
 *
 * A double-click on the map ends a ring, but Leaflet also delivers it as a
 * second click: the last corner arrived twice and the AOI carried a zero-length
 * edge, which is what the GeoJSON field shows the operator.
 */
export function dropRepeatedCorners(ring: LngLat[]): LngLat[] {
  return ring.filter(
    ([lon, lat], index) => index === 0 || ring[index - 1][0] !== lon || ring[index - 1][1] !== lat,
  );
}

/** Keep a half-size derived from a ring or a bbox inside the engine's range. */
export function clampHalfDeg(halfDeg: number): number {
  if (!Number.isFinite(halfDeg)) return MIN_HALF_DEG;
  return Math.min(MAX_HALF_DEG, Math.max(MIN_HALF_DEG, halfDeg));
}

function featureCollection(features: unknown[]): UploadedVector["data"] {
  return { type: "FeatureCollection", features };
}

function countFeatures(data: UploadedVector["data"]): number {
  const fc = data as { features?: unknown[] };
  return Array.isArray(fc.features) ? fc.features.length : 0;
}

/** Parse a GeoJSON file's text into an UploadedVector payload. */
export function parseGeoJson(text: string, name: string): UploadedVector {
  const parsed = JSON.parse(text) as Record<string, unknown>;
  let data: UploadedVector["data"];
  if (parsed.type === "FeatureCollection" && Array.isArray(parsed.features)) {
    data = parsed;
  } else if (parsed.type === "Feature") {
    data = featureCollection([parsed]);
  } else if (parsed.geometry) {
    data = featureCollection([{ type: "Feature", geometry: parsed.geometry, properties: {} }]);
  } else if (typeof parsed.type === "string" && parsed.coordinates) {
    data = featureCollection([
      { type: "Feature", geometry: { type: parsed.type, coordinates: parsed.coordinates }, properties: {} },
    ]);
  } else {
    throw new Error("No GeoJSON features found in that file.");
  }
  return { id: `vec-${Date.now()}`, name, data, featureCount: countFeatures(data) };
}

/** Parse KML placemark geometries (Point/LineString/Polygon) into GeoJSON. */
export function parseKml(text: string, name: string): UploadedVector {
  const doc = new DOMParser().parseFromString(text, "text/xml");
  const features: Record<string, unknown>[] = [];
  const placemarks = doc.getElementsByTagName("Placemark");
  const coords = (raw: string): LngLat[] =>
    raw.trim().split(/\s+/).filter(Boolean).map((pair) => {
      const [lng, lat] = pair.split(",").map(Number);
      return [lng, lat] as LngLat;
    }).filter(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat));

  for (let i = 0; i < placemarks.length; i += 1) {
    const pm = placemarks[i];
    const nameEl = pm.getElementsByTagName("name")[0];
    const properties: Record<string, string> = {};
    if (nameEl?.textContent) properties.name = nameEl.textContent;
    const point = pm.getElementsByTagName("Point")[0];
    const line = pm.getElementsByTagName("LineString")[0];
    const polygon = pm.getElementsByTagName("Polygon")[0];
    let geometry: Record<string, unknown> | null = null;
    if (point) {
      const pts = coords(point.getElementsByTagName("coordinates")[0]?.textContent ?? "");
      if (pts.length) geometry = { type: "Point", coordinates: pts[0] };
    } else if (line) {
      const pts = coords(line.getElementsByTagName("coordinates")[0]?.textContent ?? "");
      if (pts.length >= 2) geometry = { type: "LineString", coordinates: pts };
    } else if (polygon) {
      const ring = coords(polygon.getElementsByTagName("coordinates")[0]?.textContent ?? "");
      if (ring.length >= 3) geometry = { type: "Polygon", coordinates: [ring] };
    }
    if (geometry) features.push({ type: "Feature", geometry, properties });
  }
  if (!features.length) throw new Error("No KML placemark geometries found in that file.");
  const data = featureCollection(features);
  return { id: `vec-${Date.now()}`, name, data, featureCount: features.length };
}

/**
 * Parse vector text by file name. The sandbox reaches vectors two ways — a
 * picker on this machine, and a file the engine already holds in the outputs
 * folder — so the parse hangs off the name, not off a `File` object.
 */
export function parseVectorText(text: string, name: string): UploadedVector {
  if (name.toLowerCase().endsWith(".kml")) return parseKml(text, name);
  return parseGeoJson(text, name);
}

export async function parseVectorFile(file: File): Promise<UploadedVector> {
  return parseVectorText(await file.text(), file.name);
}

/** True for the extensions the canvas can draw as a vector layer. */
export function isVectorFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith(".geojson") || lower.endsWith(".kml");
}

/** First Polygon/MultiPolygon ring in a GeoJSON text, as [lon, lat] pairs. */
export function polygonRingFromGeoJson(text: string): LngLat[] | null {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const geometries: Record<string, unknown>[] = [];
    const collect = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      const rec = node as Record<string, unknown>;
      if (rec.type === "Feature" && rec.geometry) geometries.push(rec.geometry as Record<string, unknown>);
      else if (rec.type === "FeatureCollection" && Array.isArray(rec.features)) rec.features.forEach(collect);
      else if (typeof rec.type === "string" && rec.coordinates) geometries.push(rec);
    };
    collect(parsed);
    for (const geom of geometries) {
      if (geom.type === "Polygon" && Array.isArray(geom.coordinates)) {
        const ring = (geom.coordinates[0] as unknown[]).map(
          (pt) => [Number((pt as number[])[0]), Number((pt as number[])[1])] as LngLat,
        );
        if (ring.length >= 3) return ring;
      }
      if (geom.type === "MultiPolygon" && Array.isArray(geom.coordinates)) {
        const first = (geom.coordinates[0] as unknown[])?.[0] as unknown[] | undefined;
        if (Array.isArray(first)) {
          const ring = first.map(
            (pt) => [Number((pt as number[])[0]), Number((pt as number[])[1])] as LngLat,
          );
          if (ring.length >= 3) return ring;
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

/** Bbox centre + half-size from a ring, for the square-AOI fallback. */
export function ringAoi(ring: LngLat[]): { lat: number; lon: number; halfDeg: number } {
  const lons = ring.map(([lon]) => lon);
  const lats = ring.map(([, lat]) => lat);
  const lon = (Math.min(...lons) + Math.max(...lons)) / 2;
  const lat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const halfDeg = Math.max(Math.max(...lons) - Math.min(...lons), Math.max(...lats) - Math.min(...lats)) / 2;
  return { lat, lon, halfDeg: clampHalfDeg(halfDeg) };
}
