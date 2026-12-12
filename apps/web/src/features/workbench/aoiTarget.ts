/**
 * The engine's `/target` contract, checked before the request leaves the app.
 *
 * `apps/engine` validates the payload with pydantic (`TargetPayload`): a
 * latitude past ±84, a longitude past ±180, a half-size outside 0.02–0.5 or a
 * polygon with a corner that is not a coordinate answers HTTP 422 with a list
 * of details. Checking here turns that round-trip into a sentence beside the
 * field the operator just typed in, and keeps the same bounds the AOI inputs
 * advertise as their `min`/`max`.
 */

import { MAX_HALF_DEG, MIN_HALF_DEG } from "./vectors";

/** `TargetPayload.lat` is bounded to ±84: a grid cell needs a latitude. */
export const MAX_LATITUDE = 84;

/** `TargetPayload.lon` covers the whole globe. */
export const MAX_LONGITUDE = 180;

export interface TargetDraft {
  lat: number;
  lon: number;
  half_deg: number;
  polygon?: Array<[number, number]> | null;
}

/**
 * Why the engine would refuse this target, or `null` when it will take it.
 *
 * The polygon is optional and only read when it carries corners — an empty
 * array means "bbox AOI", which is what the form sends by default.
 */
export function targetProblem(target: TargetDraft): string | null {
  if (!Number.isFinite(target.lat) || Math.abs(target.lat) > MAX_LATITUDE) {
    return `Latitude must be a number between -${MAX_LATITUDE} and ${MAX_LATITUDE}.`;
  }
  if (!Number.isFinite(target.lon) || Math.abs(target.lon) > MAX_LONGITUDE) {
    return `Longitude must be a number between -${MAX_LONGITUDE} and ${MAX_LONGITUDE}.`;
  }
  const polygon = target.polygon ?? [];
  if (polygon.length > 0) {
    if (polygon.length < 3) return "A polygon AOI needs at least three corners.";
    for (const corner of polygon) {
      const [lon, lat] = corner;
      if (
        !Number.isFinite(lon) ||
        !Number.isFinite(lat) ||
        Math.abs(lon) > MAX_LONGITUDE ||
        Math.abs(lat) > MAX_LATITUDE
      ) {
        return "Every polygon corner must be a longitude/latitude pair on the map.";
      }
    }
    return null;
  }

  // A box AOI is the half-size, so it has to be one the engine takes.
  if (
    !Number.isFinite(target.half_deg) ||
    target.half_deg < MIN_HALF_DEG ||
    target.half_deg > MAX_HALF_DEG
  ) {
    return `AOI half-size must be between ${MIN_HALF_DEG}° and ${MAX_HALF_DEG}°.`;
  }
  return null;
}
