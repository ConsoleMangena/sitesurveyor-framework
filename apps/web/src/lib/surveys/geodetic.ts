/**
 * Geodetic overlay sources for Earth Observation runs.
 *
 * Geodetic satellites do not take pictures: they measure shape, gravity and water
 * height (SWOT, ICESat-2, Sentinel-6, GRACE-FO) or produce high-resolution elevation
 * (Copernicus DEM). Selected overlays are recorded on the run under
 * `data_sources.geodetic` as a comma-separated id list, printed in the survey report,
 * and — when the engine publishes `result.geodetic` readings for them — turned into a
 * cross-check agreement score against the imagery-derived detections.
 *
 * All of these are free public data (NASA, ESA, CNES and partners), so overlays add
 * compute but no extra credit line: the per-area category pricing already covers it.
 */

export interface GeodeticOverlay {
  id: string;
  label: string;
  provider: string;
  /** What the mission physically measures. */
  measures: string;
  /** Native resolution, stated honestly — geodetic sources are never site-grade pixels. */
  resolution: string;
  revisit: string;
  /** The survey category this overlay cross-checks. */
  crossChecks: string;
}

export const GEODETIC_OVERLAYS: GeodeticOverlay[] = [
  {
    id: "swot",
    label: "SWOT surface water height & extent",
    provider: "NASA · CNES · UKSA · CSA",
    measures: "River and lake surface-water height and inundation extent from Ka-band radar interferometry",
    resolution: "~50 m at nadir, rivers ≥ 100 m wide",
    revisit: "21 days",
    crossChecks: "water",
  },
  {
    id: "grace-fo",
    label: "GRACE-FO groundwater storage anomaly",
    provider: "NASA · GFZ",
    measures: "Terrestrial water-storage change from Earth's gravity field — regional groundwater trend",
    resolution: "~300 km (regional context only)",
    revisit: "monthly",
    crossChecks: "water",
  },
  {
    id: "goco06s",
    label: "GOCO06s satellite free-air gravity (regional trend)",
    provider: "ESA · GFZ · TU Graz",
    measures:
      "Free-air gravity anomaly from the GOCE/GRACE combined model — a regional level and tilt over the AOI, not a density contact",
    resolution: "~60 km half-wavelength (regional trend only)",
    revisit: "static (multi-year mean field)",
    crossChecks: "minerals",
  },
  {
    id: "icesat2",
    label: "ICESat-2 laser altimetry",
    provider: "NASA",
    measures: "Photon-level elevation: canopy height, terrain under vegetation, water and ice surface height",
    resolution: "~3 m along track, photon cloud",
    revisit: "91 days",
    crossChecks: "terrain & canopy",
  },
  {
    id: "cop-dem-12",
    label: "Copernicus DEM GLO-12 (12 m elevation)",
    provider: "ESA · Airbus",
    measures: "High-resolution elevation — an upgrade over the 30 m default for slope, aspect and drainage",
    resolution: "12 m",
    revisit: "static",
    crossChecks: "all categories",
  },
];

export const GEODETIC_OVERLAY_IDS: readonly string[] = GEODETIC_OVERLAYS.map((overlay) => overlay.id);

export function overlayById(id: string): GeodeticOverlay | null {
  return GEODETIC_OVERLAYS.find((overlay) => overlay.id === id) ?? null;
}

/** Parses the comma-separated `data_sources.geodetic` value into known overlay ids. */
export function parseOverlaySelection(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => GEODETIC_OVERLAY_IDS.includes(part));
}

/** Serializes selected overlay ids back into the `data_sources.geodetic` value. */
export function formatOverlaySelection(ids: readonly string[]): string {
  return ids.filter((id) => GEODETIC_OVERLAY_IDS.includes(id)).join(",");
}

/** The overlays a run requested, as catalogue entries (unknown ids are dropped). */
export function requestedOverlays(
  dataSources: Record<string, string> | null | undefined,
): GeodeticOverlay[] {
  return parseOverlaySelection(dataSources?.geodetic).map(
    (id) => overlayById(id) as GeodeticOverlay,
  );
}

/** One geodetic reading the engine published in `result.geodetic`. */
export interface GeodeticReading {
  source: string;
  metric: string;
  value: number | null;
  unit: string | null;
  /** Always "geodetic" for these: measured by a satellite, not derived from imagery. */
  kind: "geodetic";
  /** The datum the value is in, e.g. "EGM2008 orthometric" or a free-air model. */
  datum: string | null;
  /** Geoid undulation removed from an elevation reading, in metres. */
  geoidM: number | null;
  /** Where that undulation came from: a geoid grid, or the AOI median. */
  geoidSource: string | null;
  /** True when the reading agrees with what the imagery-derived detection showed. */
  consistentWithImagery: boolean | null;
  note: string | null;
}

/** Coerces `result.geodetic` (engine-owned JSON) into typed readings. */
export function geodeticReadings(result: { geodetic?: unknown } | null | undefined): GeodeticReading[] {
  const raw = result?.geodetic;
  if (!Array.isArray(raw)) return [];
  const readings: GeodeticReading[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const source = typeof row.source === "string" ? row.source : "";
    const metric = typeof row.metric === "string" ? row.metric : "";
    if (!source || !metric) continue;
    const value = typeof row.value === "number" && Number.isFinite(row.value) ? row.value : null;
    readings.push({
      source,
      metric,
      value,
      unit: typeof row.unit === "string" ? row.unit : null,
      kind: "geodetic",
      datum: typeof row.datum === "string" ? row.datum : null,
      geoidM: typeof row.geoid_m === "number" && Number.isFinite(row.geoid_m) ? row.geoid_m : null,
      geoidSource: typeof row.geoid_source === "string" ? row.geoid_source : null,
      consistentWithImagery:
        typeof row.consistent_with_imagery === "boolean" ? row.consistent_with_imagery : null,
      note: typeof row.note === "string" ? row.note : null,
    });
  }
  return readings;
}

export interface GeodeticAgreement {
  /** Share of readings that carried a verdict and agreed with the imagery, 0..1. */
  pct: number;
  consistent: number;
  total: number;
}

/**
 * Cross-check agreement between the geodetic readings and the imagery-derived
 * detections: the share of readings with a verdict that agreed. Null when no reading
 * carries a verdict — absence of a cross-check is not a zero score.
 */
export function geodeticAgreement(readings: readonly GeodeticReading[]): GeodeticAgreement | null {
  const judged = readings.filter((reading) => reading.consistentWithImagery !== null);
  if (judged.length === 0) return null;
  const consistent = judged.filter((reading) => reading.consistentWithImagery === true).length;
  return { pct: consistent / judged.length, consistent, total: judged.length };
}
