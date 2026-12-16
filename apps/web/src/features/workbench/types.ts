/**
 * Types for the Earth Observation workbench: the Rust engine (`apps/engine-rs`)
 * as a QGIS-style desktop experience. This file is the contract, keep both
 * sides in step.
 */

export interface EngineAoi {
  lat: number;
  lon: number;
  half_deg: number;
  bbox_wgs84: [number, number, number, number];
  slug: string;
  /** Names this AOI's folder and its archive path; the engine's own hash. */
  cache_key?: string;
  utm_zone: number;
  epsg: number;
  cell_m: number;
  polygon?: Array<[number, number]> | null;
  /** True when the ring was drawn, false for the square AOI (console `aoi.drawn`). */
  drawn?: boolean;
  /** Corners of the ring, as the console's `aoi` counts them. */
  vertices?: number;
  /** Planar area the console's `aoi.area_km2` reports. */
  area_km2?: number;
}

export interface ProviderCoverage {
  id: string;
  label: string;
  available: boolean;
  detail: string;
}

export interface CoverageInfo {
  latitude: number;
  longitude: number;
  bbox_wgs84: number[];
  providers: ProviderCoverage[];
  recommended: string;
  note: string;
}

export interface EngineHealth {
  status: string;
  /** The engine binary's own version line, e.g. `sitesurveyor-engine 0.1.0`. */
  runtime: string;
  aoi: EngineAoi;
  client: string;
  dirs: { raw: string; external: string; out: string };
  cache?: { raw_bytes: number; raw_files: number; out_bytes: number; out_files: number };
  sources?: Record<string, string>;
  composite?: { year: number; window: string };
  coverage?: CoverageInfo;
  auth_required?: boolean;
  workspace_id?: string;
  capabilities?: EngineCapabilities;
}

/** What an engine build serves, from `/health`. Absent on an older engine. */
export interface EngineCapabilities {
  fetch?: boolean;
  run?: boolean;
  run_categories?: string[];
  jobs?: boolean;
  tiles?: boolean;
  identify?: boolean;
  geodetic?: boolean;
  sites?: boolean;
  dossier?: boolean;
  layer_upload?: boolean;
  layer_delete?: boolean;
  cache_clear?: boolean;
  artifact_restore?: boolean;
  workspace_scoping?: boolean;
  workspace_download?: boolean;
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
  /** Band descriptions (or "1".."n" when unnamed) -- the band picker's options. */
  bands?: string[];
  /** True when the file's own GeoTIFF tags supplied its CRS/bounds. */
  georeferenced?: boolean;
  dtype: string;
  nodata: number | null;
  suggested_cmap: string;
  size_bytes: number;
  mtime: number;
}

export interface LayerStats {
  id: string;
  vmin: number;
  vmax: number;
  suggested_cmap: string;
  min: number | null;
  max: number | null;
  mean: number | null;
  std: number | null;
  count: number;
  histogram: number[];
  edges: number[];
}

export interface CategoryStatus {
  category: string;
  required: number;
  missing: string[];
  ready: boolean;
}

export interface EngineStatus {
  categories: CategoryStatus[];
  outputs: string[];
}

export type WeightSets = Record<string, Record<string, number>>;

export interface WeightPreset {
  name: string;
  label: string;
  description: string;
  weights: WeightSets;
}

export interface OpticalProductInfo {
  label: string;
  years: number[];
  years_range: [number, number];
  windows: string[];
  credit: string;
  family: string;
}

export interface SourceRegistry {
  data_sources: Record<string, { label: string; layer: string; default: string; options: Record<string, string> }>;
  optical_products: Record<string, OpticalProductInfo>;
  composite_windows: Record<string, string>;
  active: { sources: Record<string, string>; composite: { year: number; window: string } };
  fixed: Record<string, string>;
  /** What a fetch accepts, from the engine. Absent on an older build. */
  fetch?: { layers: string[]; optical_fields: string[] };
}

export interface RunOptions {
  sources?: Record<string, string>;
  composite?: { year?: number; window?: string };
}

/**
 * One fetch request.
 *
 * `layers` is not optional: the engine refuses a fetch that does not say what
 * it wants, because the alternative is a job that downloads terrain and land
 * cover when the operator asked for imagery.
 */
export interface FetchOptions extends RunOptions {
  mode?: "missing" | "all";
  force?: boolean;
  /** One overpass, `YYYY-MM-DD`, instead of the clearest in the season. */
  date?: string;
  /** Cloud ceiling, in percent, for choosing that overpass. */
  maxCloud?: number;
  /** Which fields of the scene to keep; absent, all of them. */
  bands?: string[];
}

/** The layers a fetch can name, as the engine serves them. */
export const FETCH_LAYERS = ["optical", "dem", "landcover"] as const;
export type FetchLayer = (typeof FETCH_LAYERS)[number];

/** One overpass as `/scenes` reports it. */
export interface SceneRow {
  id: string;
  datetime: string;
  date: string;
  cloud_cover_percent: number;
}

/** The overpasses an AOI has in a season, clearest first. */
export interface SceneList {
  year: number;
  window: string;
  aoi: { bbox_wgs84: [number, number, number, number]; cache_key: string };
  scenes: SceneRow[];
}

/** What the operator has chosen to fetch, shared by every fetch button. */
export interface FetchSelection {
  layers: FetchLayer[];
  bands: string[];
  /** Null means "any cloud cover". */
  maxCloud: number | null;
  /** Empty means "choose the clearest overpass in the season". */
  date: string;
}

/** Every field a Sentinel-2 scene can be narrowed to, in the engine's order. */
export const OPTICAL_FIELDS = [
  "blue",
  "green",
  "red",
  "nir",
  "swir_1",
  "swir_2",
  "mask",
] as const;

export const DEFAULT_FETCH_SELECTION: FetchSelection = {
  // Imagery only: this is a remote-sensing workspace, and the other two
  // coverages are context a method can ask for when it needs it.
  layers: ["optical"],
  bands: [...OPTICAL_FIELDS],
  maxCloud: null,
  date: "",
};

/**
 * The workspace folder a preparation tool writes into.
 *
 * `external` is the folder methods read prepared evidence from, so it is the
 * default for everything these tools produce; `raw` is where a fetch puts its
 * own downloads, and `outputs` is what the operator delivers.
 */
export type TargetFolder = "raw" | "external" | "outputs";

/** The terrain products and the index `POST /derive` computes. */
export const DERIVE_PRODUCTS = [
  "slope",
  "aspect",
  "hillshade",
  "tpi",
  "ndvi",
] as const;

export type DeriveProduct = (typeof DERIVE_PRODUCTS)[number];

/**
 * `POST /align` — resample one layer onto another's grid, or onto the AOI grid.
 *
 * `like` absent means the AOI grid at `cell_m` (the engine's own AOI cell size
 * when `cell_m` is absent too). A categorical raster wants `nearest`; a
 * continuous surface wants `bilinear`.
 */
export interface AlignRequest {
  /** The layer to move, by its `/layers` id. */
  id: string;
  /** The layer whose grid it lands on; absent, the AOI grid. */
  like?: string;
  cell_m?: number;
  knob?: "nearest" | "bilinear";
  out?: string;
  to?: TargetFolder;
}

/**
 * `POST /mosaic` — merge tiles of one product onto a single grid.
 *
 * The grid is `like` when named, otherwise the union of the inputs, so a fetch
 * that crossed a tile boundary lands as one raster.
 */
export interface MosaicRequest {
  /** At least two tiles: one tile is already one raster. */
  inputs: string[];
  like?: string;
  cell_m?: number;
  knob?: "nearest" | "bilinear";
  out?: string;
  to?: TargetFolder;
}

/**
 * `POST /derive` — the terrain products and NDVI a method reads as evidence.
 *
 * `from` names the DEM to read; absent, the engine finds the workspace DEM.
 * `ndvi` ignores `from` and finds the red and near-infrared bands itself.
 */
export interface DeriveRequest {
  product: DeriveProduct;
  from?: string;
  out?: string;
  to?: TargetFolder;
  radius_m?: number;
  azimuth?: number;
  altitude?: number;
  cell_m?: number;
  /** NDVI only: drop the pixels the scene classification marks as cloud. */
  mask?: boolean;
}

/** One date's reading at a point, as `GET /timeseries` returns it. */
export interface TimeSeriesSample {
  label: string;
  date: string;
  value: number | null;
  masked: boolean;
}

/** `GET /timeseries` — one point, every overpass the workspace holds. */
export interface TimeSeries {
  lat: number;
  lon: number;
  band: string;
  samples: TimeSeriesSample[];
  measured: number;
  note: string;
}

/** `POST /delta` — two layers, and the surface between them (`a − b`). */
export interface DeltaRequest {
  a: string;
  b: string;
  out?: string;
  to?: TargetFolder;
}

/**
 * `POST /composite` — a median over the overpasses already on disk. `from`/`to`
 * are folder labels (`YYYY-MM-DD`) and bound which scenes are read.
 */
export interface CompositeRequest {
  bands?: string[];
  from?: string;
  to?: string;
  out?: string;
  min_scenes?: number;
}

/** One row of `GET /runs`: a sidecar the engine wrote beside an output. */
export interface RunSummary {
  method: string;
  title?: string;
  output: string;
  sidecar: string;
  created?: string;
  scores?: {
    min: number;
    max: number;
    mean: number;
    scored: number;
    excluded: number;
    absent: number;
  };
  grid?: { width: number; height: number; cell_m: number };
  resampled?: string[];
  resampled_masks?: string[];
  inputs?: Record<string, string>;
  limitations?: string;
}

/** `POST /report` — the print-ready field report, written to `outputs/`. */
export interface ReportRequest {
  out?: string;
  /** The layer to draw; absent, the newest output raster with pixels. */
  map?: string;
}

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

/**
 * One file in an engine folder, as `/files` lists it.
 *
 * The listing is recursive: a fetched product is filed under what it is and
 * when it was taken (`data/raw/sentinel-2/2023-06-05/optical_red.tif`), so a
 * file is named twice — by its basename, which is what the panel shows, and by
 * the path below the folder, which is what a download or a console expression
 * takes. The engine always sends both.
 */
export interface FileArtifact {
  /** The basename, unchanged from the flat listing: `optical_red.tif`. */
  name: string;
  /** The path below its folder, POSIX style: `sentinel-2/2023-06-05/optical_red.tif`. */
  path: string;
  /** The dirname of `path`: `sentinel-2/2023-06-05`; `""` at the top level. */
  folder: string;
  kind: "document" | "image" | "table" | "gis" | "raster" | "other";
  size_bytes: number;
  mtime: number;
}

/**
 * A file that lives in the workspace's Storage archive.
 *
 * The disk is a cache in front of it: these are the files that survive a
 * redeploy, and the ones the panel can pull back into a folder on demand.
 */
export interface ArchivedFile {
  /** Bucket-relative key: `<workspace>/<kind>/<site>/<key>/<name>`. */
  path: string;
  name: string;
  kind: "raw" | "output" | "deliverable";
  site_slug: string | null;
  cache_key: string | null;
  bytes: number;
  content_type: string | null;
  /** The DE Africa coverage that produced it, when it came from one. */
  coverage: string | null;
  created_at: string | null;
}

export interface ArchiveListing {
  /** False on a desktop sidecar: its disk *is* the archive. */
  enabled: boolean;
  items: ArchivedFile[];
}

/**
 * An engine folder the panel can list.
 *
 * `out` is what the workbench produced; `raw` is what a fetch downloaded — the
 * DEM, land cover, optical and rainfall a survey actually read. Both are worth
 * seeing without opening the file manager.
 */
export type FileDirectory = "out" | "raw" | "external";

/** One row of the workspace file manager: a folder or a file the engine holds. */
export interface WorkspaceEntry {
  name: string;
  /** Workspace-relative, POSIX style: `outputs/2024/ndvi.tif`. */
  path: string;
  type: "dir" | "file";
  kind: "dir" | FileArtifact["kind"];
  size_bytes: number;
  /** Seconds since the epoch, as the filesystem reports it. */
  mtime: number;
}

/** A text file as the editor and the preview pane read it. */
export interface WorkspaceText {
  path: string;
  text: string;
  size_bytes: number;
}

/** One folder of the workspace, with the breadcrumb that leads back to it. */
export interface WorkspaceListing {
  path: string;
  /** The folder above this one; null at the workspace root. */
  parent: string | null;
  parts: { name: string; path: string }[];
  entries: WorkspaceEntry[];
}

export interface IdentifyResult {
  id: string;
  name: string;
  value: number;
}

export interface OutcomeRecord {
  id?: string;
  category: string;
  latitude: number;
  longitude: number;
  observed: boolean;
  kind?: string;
  predicted_positive?: boolean | null;
  source?: string;
  notes?: string | null;
  recorded_at?: string;
}

export interface OutcomeSummary {
  observations: number;
  observed_successes: number;
  observed_failures: number;
  success_rate: number | null;
  judged_predictions: number;
  accuracy: number | null;
  accuracy_ci95: [number, number] | null;
  kinds: string[];
  skipped_corrupt_lines?: number;
  category?: string;
  by_category?: Record<string, OutcomeSummary>;
}

/** A saved sandbox session: everything needed to recreate the canvas. */
export interface SandboxSession {
  version: 1;
  exportedAt: string;
  /** Absent when the session was exported before any AOI was set. */
  aoi?: {
    lat: number;
    lon: number;
    half_deg: number;
    client?: string;
    polygon?: Array<[number, number]> | null;
  };
  aoiDefined?: boolean;
  sources: Record<string, string>;
  composite: { year: number; window: string };
  styles: Record<string, LayerStyle>;
  layerOrder: string[];
  vectors: Array<{ name: string; data: unknown; featureCount: number }>;
}

/** An uploaded vector layer (GeoJSON/KML), held client-side in the canvas. */
export interface UploadedVector {
  id: string;
  name: string;
  /** GeoJSON FeatureCollection (as parsed -- kept untyped-opaque for Leaflet). */
  data: unknown;
  featureCount: number;
}

/** Per-layer display state the operator controls from the layer tree. */
export interface LayerStyle {
  visible: boolean;
  opacity: number;
  cmap: string;
  /** Band index (1-based) or band name; undefined = first band. */
  band?: string;
  /** Explicit stretch bounds; null/undefined = percentile stretch. */
  vmin?: number | null;
  vmax?: number | null;
  /** True-colour composite from the red/green/blue bands. */
  rgb?: boolean;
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

/** Constraint options per category (mirrors CONSTRAINT_OPTIONS in src/config.py). */
export const CONSTRAINT_OPTIONS: Record<string, string[]> = {
  water: ["open_water", "wetland", "very_steep", "builtup"],
  minerals: ["open_water", "builtup"],
  soil: ["open_water", "wetland", "builtup"],
  hazard: ["open_water", "floodway", "very_steep"],
};
