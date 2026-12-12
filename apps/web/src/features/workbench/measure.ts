/**
 * Spherical geometry and readout formatting for the sandbox canvas.
 *
 * The status bar and the measure tools speak the language a GIS operator
 * expects: decimal degrees with hemispheres, metres on the ground, a map
 * scale, and UTM grid metres for the place the engine is actually working in.
 * Everything here is pure so the readouts can be tested without a map.
 */

const EARTH_RADIUS_KM = 6371.0088;
/** WGS84 semi-major axis and flattening, for the UTM grid conversion. */
const WGS84_A = 6378137;
const WGS84_F = 1 / 298.257223563;
const UTM_K0 = 0.9996;

export type LatLon = [number, number];

const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance between two `[lat, lon]` points, in kilometres. */
export function haversineKm(a: LatLon, b: LatLon): number {
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

/** Length of an open polyline, in kilometres. */
export function lineLengthKm(points: LatLon[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += haversineKm(points[i - 1], points[i]);
  return total;
}

/**
 * Area of a ring on the sphere, in square kilometres.
 *
 * Chamberlain & Duquette's spherical excess form: the ring is closed
 * implicitly, so callers pass the vertices they clicked and nothing else. The
 * result is the area the operator would get from a geodesic polygon in QGIS,
 * not the planar area a Web Mercator polygon would report.
 */
export function ringAreaKm2(points: LatLon[]): number {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i += 1) {
    const [lat1, lon1] = points[i];
    const [lat2, lon2] = points[(i + 1) % points.length];
    sum += toRad(lon2 - lon1) * (2 + Math.sin(toRad(lat1)) + Math.sin(toRad(lat2)));
  }
  return Math.abs((sum * EARTH_RADIUS_KM * EARTH_RADIUS_KM) / 2);
}

/** `12.34567, -19.50487` -- the sign-preserving pair a script expects. */
export function formatLatLon(lat: number, lon: number, precision = 5): string {
  return `${lat.toFixed(precision)}, ${lon.toFixed(precision)}`;
}

/** `19.50487° S, 29.84598° E` -- the hemisphere form an operator reads. */
export function formatLatLonHemispheres(lat: number, lon: number, precision = 5): string {
  const ns = lat < 0 ? "S" : "N";
  const ew = lon < 0 ? "W" : "E";
  return `${Math.abs(lat).toFixed(precision)}° ${ns}, ${Math.abs(lon).toFixed(precision)}° ${ew}`;
}

/** `1.24 km` / `840 m` -- switches unit at a kilometre, the way a scale bar does. */
export function formatDistance(km: number | null): string {
  if (km === null || !Number.isFinite(km)) return "—";
  return km >= 1 ? `${km.toFixed(2)} km` : `${Math.round(km * 1000)} m`;
}

/** `12.4 km²` / `48.2 ha` -- hectares under a square kilometre. */
export function formatArea(km2: number | null): string {
  if (km2 === null || !Number.isFinite(km2)) return "—";
  if (km2 >= 1) return `${km2.toFixed(km2 >= 100 ? 0 : 2)} km²`;
  return `${(km2 * 100).toFixed(1)} ha`;
}

/**
 * Ground resolution at a latitude and Leaflet zoom, in metres per pixel.
 *
 * The Web Mercator tile grid gives 156543.03392 m/px at zoom 0 on the equator;
 * a degree of longitude shrinks with the cosine of the latitude, so the same
 * zoom covers less ground further from it.
 */
export function groundResolutionM(lat: number, zoom: number): number {
  return (156543.03392 * Math.cos(toRad(lat))) / 2 ** zoom;
}

/** `1 : 48 000` -- the map scale for an assumed 96 dpi screen. */
export function formatScale(resolutionM: number): string {
  if (!Number.isFinite(resolutionM) || resolutionM <= 0) return "1 : —";
  const denominator = Math.round((resolutionM * 96) / 0.0254);
  return `1 : ${denominator.toLocaleString("en-US").replace(/,/g, " ")}`;
}

export interface UtmCoordinate {
  zone: number;
  hemisphere: "N" | "S";
  easting: number;
  northing: number;
}

/**
 * WGS84 latitude/longitude to UTM grid metres.
 *
 * The engine works in the AOI's UTM zone (see `health.aoi.utm_zone`), so the
 * status bar can show the same grid the rasters and scripts are in. Standard
 * Krüger series to sixth order -- accurate to well under a metre inside a
 * zone, which is all a readout needs.
 */
export function utmFromLatLon(lat: number, lon: number): UtmCoordinate {
  // Longitude 180 belongs to the last zone rather than to a 61st one.
  const zone = lon >= 180 ? 60 : Math.floor((lon + 180) / 6) + 1;
  const lonOrigin = (zone - 1) * 6 - 180 + 3;
  const hemisphere: "N" | "S" = lat < 0 ? "S" : "N";

  const e2 = WGS84_F * (2 - WGS84_F);
  const ep2 = e2 / (1 - e2);
  const latRad = toRad(lat);
  const lonRad = toRad(lon);
  const originRad = toRad(lonOrigin);

  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  const tanLat = Math.tan(latRad);

  const n = WGS84_A / Math.sqrt(1 - e2 * sinLat * sinLat);
  const t = tanLat * tanLat;
  const c = ep2 * cosLat * cosLat;
  const a = cosLat * (lonRad - originRad);

  const m =
    WGS84_A *
    ((1 - e2 / 4 - (3 * e2 ** 2) / 64 - (5 * e2 ** 3) / 256) * latRad -
      ((3 * e2) / 8 + (3 * e2 ** 2) / 32 + (45 * e2 ** 3) / 1024) * Math.sin(2 * latRad) +
      ((15 * e2 ** 2) / 256 + (45 * e2 ** 3) / 1024) * Math.sin(4 * latRad) -
      ((35 * e2 ** 3) / 3072) * Math.sin(6 * latRad));

  const easting =
    UTM_K0 *
      n *
      (a +
        ((1 - t + c) * a ** 3) / 6 +
        ((5 - 18 * t + t * t + 72 * c - 58 * ep2) * a ** 5) / 120) +
    500000;

  let northing =
    UTM_K0 *
    (m +
      n *
        tanLat *
        (a ** 2 / 2 +
          ((5 - t + 9 * c + 4 * c * c) * a ** 4) / 24 +
          ((61 - 58 * t + t * t + 600 * c - 330 * ep2) * a ** 6) / 720));
  if (hemisphere === "S") northing += 10000000;

  return { zone, hemisphere, easting, northing };
}

/** `36S 397 123 E, 7 841 456 N` -- grid metres grouped like a map collar. */
export function formatUtm(utm: UtmCoordinate): string {
  const group = (value: number) =>
    Math.round(value)
      .toString()
      .replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${utm.zone}${utm.hemisphere} ${group(utm.easting)} E, ${group(utm.northing)} N`;
}
