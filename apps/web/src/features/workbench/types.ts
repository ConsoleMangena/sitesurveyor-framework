/**
 * Types for the Earth Observation workbench: the local Python engine as a
 * QGIS-style desktop experience. Mirrors `apps/engine/src/api` — this file is
 * the contract, keep both sides in step.
 */

export interface EngineAoi {
  lat: number;
  lon: number;
  half_deg: number;
  bbox_wgs84: [number, number, number, number];
  slug: string;
  utm_zone: number;
  epsg: number;
  cell_m: number;
}

export interface EngineHealth {
  status: string;
  python: string;
  aoi: EngineAoi;
  client: string;
  has_api_key: boolean;
  dirs: { raw: string; external: string; out: string };
}

export interface LayerInfo {
  id: string;
  name: string;
  group: "raw" | "external" | "output";
  path: string;
  crs: string;
  bounds_wgs84: [number, number, number, number];
  width: number;
  height: number;
  count: number;
  dtype: string;
  nodata: number | null;
  suggested_cmap: string;
  size_bytes: number;
  mtime: number;
}

export interface CategoryStatus {
  category: string;
  required: number;
  missing: string[];
  ready: boolean;
}

export interface EngineStatus {
  categories: CategoryStatus[];
  has_api_key: boolean;
  outputs: string[];
}

export type WeightSets = Record<string, Record<string, number>>;

export interface JobInfo {
  id: string;
  kind: string;
  title: string;
  status: "queued" | "running" | "done" | "error";
  error: string | null;
  started: number | null;
  finished: number | null;
  events: number;
  dropped: number;
}

export type JobEvent =
  | { type: "job" } & JobInfo
  | { type: "status"; status: JobInfo["status"]; error?: string }
  | { type: "log"; line: string }
  | { type: "end"; status: JobInfo["status"]; error: string | null };

export interface SiteTable {
  name: string;
  columns: string[];
  rows: Record<string, string>[];
  count: number;
}

export interface FileArtifact {
  name: string;
  kind: "document" | "image" | "table" | "gis" | "raster" | "other";
  size_bytes: number;
  mtime: number;
}

export interface IdentifyResult {
  id: string;
  name: string;
  value: number;
}

/** Per-layer display state the operator controls from the layer tree. */
export interface LayerStyle {
  visible: boolean;
  opacity: number;
  cmap: string;
}

export const COLORMAPS = [
  "viridis",
  "terrain",
  "turbo",
  "RdYlGn",
  "RdBu",
  "gray",
  "magma",
  "YlOrBr",
  "OrRd",
  "Blues",
];

export const GROUP_LABELS: Record<LayerInfo["group"], string> = {
  output: "Survey outputs",
  external: "Regional context",
  raw: "Satellite layers",
};

export const CATEGORY_LABELS: Record<string, string> = {
  water: "Water — groundwater potential & precision siting",
  minerals: "Minerals — multi-commodity prospectivity screening",
  soil: "Soil — land capability & erosion risk",
  hazard: "Hazard — multi-hazard screening & safety siting",
};
