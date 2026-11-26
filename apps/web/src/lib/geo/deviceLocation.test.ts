import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cacheDeviceLocation,
  clearDeviceLocationCache,
  DEVICE_LOCATION_STALE_MS,
  formatAccuracyRadius,
  isLowPrecisionFix,
  isStaleDeviceLocation,
  readCachedDeviceLocation,
  requestDeviceLocation,
} from "./deviceLocation.ts";

let lastOptions: PositionOptions | undefined;

function mockGeolocation(impl: (success: PositionCallback, failure: PositionErrorCallback) => void) {
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: {
      getCurrentPosition: (
        success: PositionCallback,
        failure: PositionErrorCallback,
        options?: PositionOptions,
      ) => {
        lastOptions = options;
        impl(success, failure);
      },
    },
  });
}

afterEach(() => {
  clearDeviceLocationCache();
  lastOptions = undefined;
  vi.restoreAllMocks();
});

describe("device location cache", () => {
  it("round-trips a fix through localStorage", () => {
    cacheDeviceLocation({ lat: -17.83, lng: 31.05, accuracy: 12, takenAt: 123 });
    expect(readCachedDeviceLocation()).toEqual({ lat: -17.83, lng: 31.05, accuracy: 12, takenAt: 123 });
  });

  it("rejects malformed cache entries", () => {
    localStorage.setItem("sitesurveyor:device-location", '{"lat":"nope"}');
    expect(readCachedDeviceLocation()).toBeNull();
    localStorage.setItem("sitesurveyor:device-location", "not json");
    expect(readCachedDeviceLocation()).toBeNull();
    // Missing takenAt means the fix cannot be aged — drop it.
    localStorage.setItem(
      "sitesurveyor:device-location",
      '{"lat":-17.8,"lng":31.0,"accuracy":5}',
    );
    expect(readCachedDeviceLocation()).toBeNull();
  });
});

describe("requestDeviceLocation", () => {
  it("resolves a rounded fix with its accuracy radius and caches it", async () => {
    mockGeolocation((success) =>
      success({
        coords: { latitude: -17.829219, longitude: 31.052241, accuracy: 5 },
        timestamp: Date.now(),
      } as GeolocationPosition),
    );
    const fix = await requestDeviceLocation();
    expect(fix.lat).toBe(-17.82922);
    expect(fix.lng).toBe(31.05224);
    expect(fix.accuracy).toBe(5);
    expect(readCachedDeviceLocation()).toEqual(fix);
  });

  it("demands a fresh fix by default (maximumAge 0) so stale points are never reused", async () => {
    mockGeolocation((success) =>
      success({
        coords: { latitude: 1, longitude: 2, accuracy: 20 },
        timestamp: Date.now(),
      } as GeolocationPosition),
    );
    await requestDeviceLocation();
    expect(lastOptions?.maximumAge).toBe(0);
    expect(lastOptions?.enableHighAccuracy).toBe(true);
  });

  it("treats a missing accuracy radius as null (unverifiable)", async () => {
    mockGeolocation((success) =>
      success({
        coords: { latitude: 1, longitude: 2, accuracy: 0 },
        timestamp: Date.now(),
      } as unknown as GeolocationPosition),
    );
    const fix = await requestDeviceLocation();
    expect(fix.accuracy).toBeNull();
  });

  it("reports a declined permission as 'denied' with calm copy", async () => {
    mockGeolocation((_success, failure) =>
      failure({ code: 1, message: "denied" } as GeolocationPositionError),
    );
    await expect(requestDeviceLocation()).rejects.toMatchObject({
      status: "denied",
      message: expect.stringContaining("Location permission"),
    });
  });

  it("reports missing hardware as 'unavailable'", async () => {
    Object.defineProperty(navigator, "geolocation", { configurable: true, value: undefined });
    await expect(requestDeviceLocation()).rejects.toMatchObject({
      status: "unavailable",
      message: expect.stringContaining("browser cannot share"),
    });
  });
});

describe("accuracy and staleness helpers", () => {
  it("formats the radius in meters below 1 km and in km above", () => {
    expect(formatAccuracyRadius(null)).toBeNull();
    expect(formatAccuracyRadius(0)).toBeNull();
    expect(formatAccuracyRadius(35)).toBe("±35 m");
    expect(formatAccuracyRadius(1200)).toBe("±1.2 km");
  });

  it("flags fixes wider than the low-precision threshold, or with no radius", () => {
    expect(isLowPrecisionFix({ lat: 0, lng: 0, accuracy: 30, takenAt: 1 })).toBe(false);
    expect(isLowPrecisionFix({ lat: 0, lng: 0, accuracy: 2000, takenAt: 1 })).toBe(true);
    expect(isLowPrecisionFix({ lat: 0, lng: 0, accuracy: null, takenAt: 1 })).toBe(true);
  });

  it("marks fixes older than the stale window as stale", () => {
    const now = 1_000_000;
    const fresh = { lat: 0, lng: 0, accuracy: 10, takenAt: now - DEVICE_LOCATION_STALE_MS + 1 };
    const old = { lat: 0, lng: 0, accuracy: 10, takenAt: now - DEVICE_LOCATION_STALE_MS - 1 };
    expect(isStaleDeviceLocation(fresh, now)).toBe(false);
    expect(isStaleDeviceLocation(old, now)).toBe(true);
  });
});
