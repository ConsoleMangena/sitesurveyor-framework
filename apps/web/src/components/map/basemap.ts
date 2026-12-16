/**
 * Basemaps for the public maps (market globe) and the sandbox workbench.
 *
 * The base layer carries land/water shading and the reference layer adds quiet
 * labels — the same restrained look as CARTO Positron without an API key.
 * Shared by both public surfaces so they sit on exactly the same ground.
 *
 * On top of the keyless Esri canvas default, the catalog adds named street,
 * dark and satellite styles (CARTO when VITE_CARTO_API_KEY is set, Esri
 * otherwise). `defaultPublicBasemapId` follows the app theme so the maps go
 * dark with the page until the visitor picks a style themselves.
 *
 * The workbench has a fifth ground the public maps do not: the workspace's own
 * DEM, drawn as shaded relief by the engine (`localReliefFor`, below). It needs
 * no network at all, which is what makes it the field option.
 */

import { cartoApiKey, cartoTileUrl } from "../../lib/surveys/workbench.ts";

export const BASEMAP_BASE_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}";
export const BASEMAP_LABELS_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}";
export const BASEMAP_ATTRIBUTION =
  'Tiles &copy; <a href="https://www.esri.com/">Esri</a> &mdash; Esri, HERE, Garmin, &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
export const BASEMAP_MAX_NATIVE_ZOOM = 16;

const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services";
// Esri canvas tiles are addressed {z}/{y}/{x}, not Leaflet's usual {z}/{x}/{y}.
const esri = (service: string) => `${ESRI}/${service}/MapServer/tile/{z}/{y}/{x}`;

export interface PublicBasemap {
  id: string;
  label: string;
  short: string;
  url: string;
  labelsUrl?: string;
  attribution: string;
  maxNativeZoom: number;
  /** Small gradient swatch shown in the switcher. */
  swatch: string;
}

export const PUBLIC_BASEMAPS: PublicBasemap[] = [
  {
    id: "light",
    label: "Light canvas",
    short: "Light",
    url: BASEMAP_BASE_URL,
    labelsUrl: BASEMAP_LABELS_URL,
    attribution: BASEMAP_ATTRIBUTION,
    maxNativeZoom: BASEMAP_MAX_NATIVE_ZOOM,
    swatch: "linear-gradient(135deg,#f4f4f0,#d8d8d2)",
  },
  {
    id: "street",
    label: cartoApiKey() ? "Street map (CARTO Voyager)" : "Street map (Esri)",
    short: "Street",
    url: cartoApiKey()
      ? cartoTileUrl("rastertiles/voyager")
      : esri("World_Street_Map"),
    attribution: cartoApiKey()
      ? "&copy; <a href=\"https://www.openstreetmap.org/copyright\">OpenStreetMap</a> contributors &copy; <a href=\"https://carto.com/\">CARTO</a>"
      : BASEMAP_ATTRIBUTION,
    maxNativeZoom: 19,
    swatch: "linear-gradient(135deg,#c8bfa8,#8f9bb0)",
  },
  {
    id: "dark",
    label: cartoApiKey() ? "Dark canvas (CARTO)" : "Dark canvas (Esri)",
    short: "Dark",
    url: cartoApiKey()
      ? cartoTileUrl("dark_all")
      : esri("Canvas/World_Dark_Gray_Base"),
    labelsUrl: cartoApiKey()
      ? undefined
      : esri("Canvas/World_Dark_Gray_Reference"),
    attribution: cartoApiKey()
      ? "&copy; <a href=\"https://www.openstreetmap.org/copyright\">OpenStreetMap</a> contributors &copy; <a href=\"https://carto.com/\">CARTO</a>"
      : BASEMAP_ATTRIBUTION,
    maxNativeZoom: 16,
    swatch: "linear-gradient(135deg,#0d0d0f,#2a2a2e)",
  },
  {
    id: "satellite",
    label: "Satellite imagery (Esri)",
    short: "Satellite",
    url: esri("World_Imagery"),
    attribution:
      'Imagery &copy; <a href="https://www.esri.com/">Esri</a>, Maxar, Earthstar Geographics, and the GIS User Community',
    maxNativeZoom: 19,
    swatch: "linear-gradient(135deg,#1f4735,#2f6b4f)",
  },
];

export function publicBasemapById(id: string): PublicBasemap {
  return PUBLIC_BASEMAPS.find((basemap) => basemap.id === id) ?? PUBLIC_BASEMAPS[0];
}

/** The basemap that matches the app theme until the visitor chooses one. */
export function defaultPublicBasemapId(theme: string): string {
  return theme === "dark" ? "dark" : "light";
}

/**
 * The workbench's own ground: the workspace DEM, drawn by the engine.
 *
 * Its id is stored where the tile styles are stored, so the operator's choice
 * survives a reload the same way — a field session that opens on tiles that
 * cannot load is a map with nothing on it.
 */
export const LOCAL_RELIEF_ID = "local-relief";

/** What the switch says, and what the map's attribution line says while it is on. */
export const LOCAL_RELIEF_LABEL = "Local relief";
export const LOCAL_RELIEF_ATTRIBUTION =
  "Local relief — this workspace's own DEM, drawn from disk. No tiles, no network.";

/** What the relief needs of the engine: the PNG of one layer as shaded relief. */
export interface ReliefEngine {
  basemapUrl(id?: string): string;
}

/** What the relief needs of the DEM layer: which raster, and the box it covers. */
export interface ReliefLayer {
  id: string;
  /** `[west, south, east, north]`, as every layer and AOI bbox in this app is. */
  bounds_wgs84: [number, number, number, number];
}

/** The relief image, and the box that places it on the map. */
export interface LocalRelief {
  url: string;
  /** Leaflet's corner order, not the bbox's: `[[south, west], [north, east]]`. */
  bounds: [[number, number], [number, number]];
}

/**
 * The relief image for this workspace, or null when it cannot be drawn.
 *
 * The image carries no georeferencing — the engine draws it for one layer and
 * leaves placing it to the map — so a layer whose box is missing or empty has
 * nothing to place: better the tile fallback than a relief stretched over the
 * wrong ground.
 */
export function localReliefFor(
  engine: ReliefEngine | null | undefined,
  dem: ReliefLayer | null | undefined,
): LocalRelief | null {
  if (!engine || !dem) return null;
  const [west, south, east, north] = dem.bounds_wgs84;
  if (![west, south, east, north].every((value) => Number.isFinite(value))) return null;
  if (east <= west || north <= south) return null;
  return { url: engine.basemapUrl(dem.id), bounds: [[south, west], [north, east]] };
}

/** What the workbench map draws underneath its layers. */
export interface WorkbenchGround {
  /** The tile style; null while the workspace's own relief is drawn instead. */
  basemap: PublicBasemap | null;
  /** The workspace relief; null while tiles are drawn. */
  relief: LocalRelief | null;
  /** True when relief was asked for and the workspace could not supply it. */
  fallback: boolean;
}

/**
 * The ground the workbench map draws: tiles, or the workspace's own relief.
 *
 * A relief asked for and unavailable falls back to the light canvas rather than
 * to a blank map — no DEM fetched yet, no engine connected, or a layer with no
 * extent. The `fallback` flag is what lets the map say so instead of pretending
 * the operator got what they chose.
 */
export function workbenchGround(id: string, relief: LocalRelief | null): WorkbenchGround {
  if (id !== LOCAL_RELIEF_ID) {
    return { basemap: publicBasemapById(id), relief: null, fallback: false };
  }
  return relief
    ? { basemap: null, relief, fallback: false }
    : { basemap: publicBasemapById("light"), relief: null, fallback: true };
}
