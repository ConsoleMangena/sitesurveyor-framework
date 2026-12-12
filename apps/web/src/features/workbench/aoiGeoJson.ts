/**
 * The AOI as GeoJSON, and back.
 *
 * The sandbox shows one field instead of a latitude/longitude pair: whatever is
 * on the map — a ring the operator drew, a file they uploaded, or the box the
 * engine is currently on — is written out as a GeoJSON geometry. Pasting a
 * different geometry in moves the target, so a place can still be typed rather
 * than drawn.
 *
 *   Polygon / MultiPolygon   the AOI ring (longitude/latitude, closed)
 *   Point                    the target centre; the box keeps its size
 */

import { ringAoi } from "./vectors";

type Position = [number, number];

export interface AoiBox {
  lat: number;
  lon: number;
  half_deg: number;
}

export interface ParsedAoi {
  /** The ring when the geometry is a polygon; `null` for a Point. */
  ring: Position[] | null;
  lat: number;
  lon: number;
  /** Only a box has one; a ring's is derived from the ring's own extent. */
  halfDeg: number | null;
}

/** Close a ring so the geometry is valid GeoJSON, without duplicating a point. */
export function closeRing(ring: Position[]): Position[] {
  if (ring.length === 0) return ring;
  const [firstLon, firstLat] = ring[0];
  const [lastLon, lastLat] = ring[ring.length - 1];
  return firstLon === lastLon && firstLat === lastLat ? ring : [...ring, ring[0]];
}

/** The square AOI as a closed ring, south-west first. */
export function boxRing(box: AoiBox): Position[] {
  const west = box.lon - box.half_deg;
  const east = box.lon + box.half_deg;
  const south = box.lat - box.half_deg;
  const north = box.lat + box.half_deg;
  return [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
  ];
}

function round(value: number): number {
  return Number.isFinite(value) ? Number(value.toFixed(6)) : 0;
}

/**
 * The geometry to show: the ring when there is one, otherwise the box.
 *
 * Formatted for reading — one corner per line — because this is also the place
 * someone lifts the AOI out of.
 */
export function aoiGeoJson(ring: Position[] | null, box: AoiBox): string {
  const positions = (ring && ring.length >= 3 ? closeRing(ring) : boxRing(box)).map(
    ([lon, lat]) => `[${round(lon)}, ${round(lat)}]`,
  );
  return [
    "{",
    '  "type": "Polygon",',
    '  "coordinates": [',
    "    [",
    positions.map((position) => `      ${position}`).join(",\n"),
    "    ]",
    "  ]",
    "}",
  ].join("\n");
}

function point(position: unknown): Position {
  if (!Array.isArray(position) || position.length < 2) {
    throw new Error("A position needs a longitude and a latitude.");
  }
  const lon = Number(position[0]);
  const lat = Number(position[1]);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
    throw new Error("Every position needs numeric longitude and latitude.");
  }
  if (Math.abs(lon) > 180 || Math.abs(lat) > 84) {
    throw new Error("Every position must be a longitude/latitude on the map.");
  }
  return [lon, lat];
}

function firstGeometry(node: unknown): Record<string, unknown> {
  if (!node || typeof node !== "object") {
    throw new Error("That is not GeoJSON — paste a Point or Polygon geometry.");
  }
  const record = node as Record<string, unknown>;
  if (record.type === "Feature" && record.geometry) return firstGeometry(record.geometry);
  if (record.type === "FeatureCollection" && Array.isArray(record.features)) {
    for (const feature of record.features) {
      try {
        return firstGeometry(feature);
      } catch {
        // Try the next feature: a collection may mix a point and a polygon.
      }
    }
    throw new Error("That FeatureCollection has no Point or Polygon to use.");
  }
  if (typeof record.type !== "string") {
    throw new Error("That is not GeoJSON — it has no geometry type.");
  }
  return record;
}

/**
 * Read the AOI out of the GeoJSON field.
 *
 * Throws with a sentence the panel can show; never returns a half-parsed AOI.
 */
export function aoiFromGeoJson(text: string): ParsedAoi {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("That is not valid JSON — paste a GeoJSON geometry.");
  }

  const geometry = firstGeometry(parsed);
  const coordinates = geometry.coordinates;

  if (geometry.type === "Point") {
    const [lon, lat] = point(coordinates);
    return { ring: null, lat, lon, halfDeg: null };
  }

  if (geometry.type === "Polygon" || geometry.type === "MultiPolygon") {
    const rings = Array.isArray(coordinates) ? (coordinates as unknown[]) : [];
    const outer = geometry.type === "Polygon" ? rings[0] : (rings[0] as unknown[] | undefined)?.[0];
    if (!Array.isArray(outer)) {
      throw new Error("That geometry has no outer ring to use as an AOI.");
    }
    const ring = outer.map(point);
    if (new Set(ring.map(([lon, lat]) => `${lon},${lat}`)).size < 3) {
      throw new Error("A polygon AOI needs at least three distinct corners.");
    }
    const fitted = ringAoi(ring);
    return { ring: closeRing(ring), lat: fitted.lat, lon: fitted.lon, halfDeg: fitted.halfDeg };
  }

  throw new Error(`A ${geometry.type} cannot be an AOI — use a Point or a Polygon.`);
}
