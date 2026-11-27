import { isTauri } from "../desktop/tauri.ts";
import { readGnssFix } from "../desktop/gnss.ts";
/**
 * Device location: one place that asks the browser for a GPS fix and keeps it.
 *
 * Both public surfaces need the same behaviour — grab the device position
 * without the user ever typing coordinates, then fall back gracefully when
 * permission is denied or the hardware is missing. Keeping it here means the
 * transport page and the marketplace share one prompt, one cached fix and one
 * error vocabulary.
 */

export interface DeviceLocation {
  lat: number;
  lng: number;
  /** Radius of the fix in meters (95% confidence), as reported by the browser.
   *  Null when the browser did not provide one — treat as unverifiable. */
  accuracy: number | null;
  /** Milliseconds since the fix was taken — callers can label it "just now". */
  takenAt: number;
  /** Where the fix came from: an external GNSS receiver in the desktop shell,
   *  else the browser. */
  source?: "gnss" | "browser";
}

/** A cached fix older than this is stale: shown as "from last visit" and never
 *  auto-applied as a pickup point. */
export const DEVICE_LOCATION_STALE_MS = 5 * 60_000;

/** Fixes with a radius larger than this (or no radius) are low precision —
 *  typically Wi-Fi/IP positioning on a desktop, which can be km off. */
export const LOW_PRECISION_ACCURACY_M = 500;

export function isStaleDeviceLocation(location: DeviceLocation, now = Date.now()): boolean {
  return now - location.takenAt > DEVICE_LOCATION_STALE_MS;
}

export function isLowPrecisionFix(location: DeviceLocation): boolean {
  return location.accuracy === null || location.accuracy > LOW_PRECISION_ACCURACY_M;
}

/** "±35 m" / "±1.2 km" — null when the browser gave no radius. */
export function formatAccuracyRadius(accuracy: number | null): string | null {
  if (accuracy === null || !(accuracy > 0)) return null;
  if (accuracy < 1000) return `±${Math.round(accuracy)} m`;
  return `±${(accuracy / 1000).toFixed(1)} km`;
}

export type DeviceLocationStatus =
  | "idle"
  | "locating"
  | "granted"
  | "denied"
  | "unavailable";

export interface DeviceLocationState {
  location: DeviceLocation | null;
  status: DeviceLocationStatus;
  /** Human-readable reason, set when status is `denied` or `unavailable`. */
  error: string | null;
}

/** Key for the cached last-known fix — survives reloads so a returning visitor
 *  sees nearby results immediately, before the next GPS prompt resolves. */
const CACHE_KEY = "sitesurveyor:device-location";

export function readCachedDeviceLocation(): DeviceLocation | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DeviceLocation;
    if (typeof parsed?.lat !== "number" || typeof parsed?.lng !== "number") return null;
    if (typeof parsed?.takenAt !== "number") return null;
    // Fixes cached before accuracy tracking existed are unverifiable — drop
    // them rather than trust a point we cannot vouch for.
    if (parsed.accuracy !== null && typeof parsed.accuracy !== "number") return null;
    return { ...parsed, accuracy: parsed.accuracy ?? null };
  } catch {
    return null;
  }
}

export function cacheDeviceLocation(location: DeviceLocation): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(location));
  } catch {
    // Storage is a convenience, never a requirement.
  }
}

export function clearDeviceLocationCache(): void {
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch {
    // Storage is a convenience, never a requirement.
  }
}

/** Rounds to 5 decimals (~1 m) so cached and live fixes compare stably. */
function roundCoord(value: number): number {
  return Math.round(value * 100_000) / 100_000;
}

function describeGeolocationError(error: GeolocationPositionError): {
  status: DeviceLocationStatus;
  message: string;
} {
  // The codes are numeric on the error object; the `GeolocationPositionError`
  // constants live on the constructor, not the instance.
  switch (error.code) {
    case 1: // PERMISSION_DENIED
      return {
        status: "denied",
        message: "Location permission was declined. Allow it in your browser to see what is near you.",
      };
    case 2: // POSITION_UNAVAILABLE
      return {
        status: "unavailable",
        message: "Your device could not get a GPS fix. Try again outdoors or set the point on the map.",
      };
    default: // TIMEOUT
      return {
        status: "unavailable",
        message: "Timed out waiting for a GPS fix. Try again in a moment.",
      };
  }
}

export interface DeviceLocationRequestOptions {
  /** How old a browser-cached position may be before it is re-read. The
   *  default of 0 forces a fresh fix, so a user-initiated "find my location"
   *  never silently reuses a stale point. */
  maximumAge?: number;
  timeout?: number;
}

/**
 * Resolve the device position exactly once per call. Returns the fix or throws
 * a `{ status, message }` shaped failure so every caller renders the same copy.
 * By default a fresh fix is demanded (`maximumAge: 0`) — pass a larger
 * `maximumAge` only for silent background refreshes.
 */
export function requestDeviceLocation(
  options: DeviceLocationRequestOptions = {},
): Promise<DeviceLocation> {
  const { maximumAge = 0, timeout = 20_000 } = options;
  return new Promise((resolve, reject) => {
    // Desktop shell: prefer an external GNSS receiver over Wi-Fi/IP geolocation.
    if (isTauri()) {
      void readGnssFix().then((fix) => {
        if (fix) {
          const location: DeviceLocation = {
            lat: fix.lat,
            lng: fix.lng,
            accuracy: fix.accuracy,
            takenAt: fix.takenAt,
            source: "gnss",
          };
          cacheDeviceLocation(location);
          resolve(location);
        }
      });
    }
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      reject({
        status: "unavailable" as const,
        message: "This browser cannot share a location. Set the point on the map instead.",
      });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const rawAccuracy = position.coords.accuracy;
        const location: DeviceLocation = {
          lat: roundCoord(position.coords.latitude),
          lng: roundCoord(position.coords.longitude),
          accuracy:
            typeof rawAccuracy === "number" && Number.isFinite(rawAccuracy) && rawAccuracy > 0
              ? Math.round(rawAccuracy)
              : null,
          takenAt: Date.now(),
          source: "browser",
        };
        cacheDeviceLocation(location);
        resolve(location);
      },
      (error) => {
        const described = describeGeolocationError(error);
        reject({ status: described.status, message: described.message });
      },
      { enableHighAccuracy: true, timeout, maximumAge },
    );
  });
}
