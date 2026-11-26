/**
 * Basemaps for the public maps (market globe, transport map).
 *
 * The base layer carries land/water shading and the reference layer adds quiet
 * labels — the same restrained look as CARTO Positron without an API key.
 * Shared by both public surfaces so they sit on exactly the same ground.
 *
 * On top of the keyless Esri canvas default, the catalog adds named street,
 * dark and satellite styles (CARTO when VITE_CARTO_API_KEY is set, Esri
 * otherwise). `defaultPublicBasemapId` follows the app theme so the maps go
 * dark with the page until the visitor picks a style themselves.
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
