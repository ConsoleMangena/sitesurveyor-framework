/**
 * The judgements the Prepare view makes without asking.
 *
 * Every rule here outlives the control that shows it: which layer is the DEM,
 * whether NDVI has the bands it reads, how a raster wants to be resampled, what
 * a tool's output is called, how many overpasses a median has to read, and
 * which two layers a change starts from. They are kept out of the panel because
 * each one is a reading of the layer list rather than a piece of layout — the
 * panel is the controls, this is what they mean.
 *
 * Nothing here is fetched: every answer comes from the `/layers` reply the
 * store already holds, which is the same list the layer tree draws.
 */

import type {
  CompositeRequest,
  DeltaRequest,
  DeriveProduct,
  DeriveRequest,
  LayerInfo,
  TargetFolder,
} from "./types";

/** What these helpers read of a layer; the whole `LayerInfo` satisfies it. */
export type LayerLike = Pick<
  LayerInfo,
  "id" | "name" | "group" | "dtype" | "suggested_cmap" | "bands"
> & {
  /** `/layers` sends the file's mtime; a change surface starts from the newest. */
  mtime?: number;
};

/** The words a name is made of: `data/raw/dem_north.tif` → dem, north, tif. */
export function nameWords(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** The file stem without a folder or an extension: `data/raw/dem.tif` → dem. */
function stem(value: string): string {
  const base = value.split(/[\\/]/).pop() ?? value;
  return base.replace(/\.tiff?$/i, "");
}

/** Every word the layer can be named by: its id, its name, its band labels. */
function layerWords(layer: LayerLike): Set<string> {
  const words = new Set<string>();
  for (const source of [layer.id, layer.name, ...(layer.bands ?? [])]) {
    for (const word of nameWords(source)) words.add(word);
  }
  return words;
}

/** Words that name an elevation raster, which is the source terrain reads. */
const DEM_WORDS = new Set(["dem", "elevation", "srtm", "nasadem", "copdem"]);

/** Words that name a class raster: one value per category, never a surface. */
const CLASS_WORDS = new Set([
  "landcover",
  "land_cover",
  "lulc",
  "lc",
  "class",
  "classes",
  "classified",
  "categorical",
  "category",
  "zone",
  "zones",
  "mask",
  "masks",
  "label",
  "labels",
  "segment",
  "segments",
  "buildings",
  "builtup",
  "roads",
]);

/** Words that name a continuous measurement, whatever its storage type. */
const SURFACE_WORDS = new Set([
  "dem",
  "elevation",
  "slope",
  "aspect",
  "hillshade",
  "tpi",
  "ndvi",
  "ndwi",
  "ndbi",
  "rain",
  "rainfall",
  "temperature",
  "depth",
  "twi",
  // Imagery is a measurement too: a reflectance band smooths, it does not
  // stair-step. The words are the bands a fetch files its scene under.
  "optical",
  "scene",
  "s2",
  "sentinel",
  "nir",
  "red",
  "green",
  "blue",
  "swir",
  "composite",
]);

/**
 * The workspace's DEM, if it has one.
 *
 * A raw layer wins: `data/raw` is where a fetch puts elevation, and an
 * `outputs/dem_clip.tif` is something an operator made rather than the source
 * a slope should be read from. Without a raw candidate, anything that names
 * itself elevation will do.
 */
export function demLayer<T extends LayerLike>(layers: readonly T[]): T | null {
  const dems = layers.filter((layer) =>
    [...layerWords(layer)].some((word) => DEM_WORDS.has(word)),
  );
  return dems.find((layer) => layer.group === "raw") ?? dems[0] ?? null;
}

/**
 * Whether NDVI has the two bands it divides.
 *
 * The engine looks for `optical_nir.tif` and `optical_red.tif` under
 * `data/raw` itself; asking the layer list the same question here is what keeps
 * the button disabled instead of a job that dies a second after it started.
 */
export function hasOpticalBands(layers: readonly LayerLike[]): boolean {
  const words = new Set<string>();
  for (const layer of layers) {
    for (const word of layerWords(layer)) words.add(word);
  }
  return words.has("nir") && words.has("red");
}

/**
 * Whether resampling this layer must not invent values between classes.
 *
 * A class raster has to be resampled `nearest`: bilinear would blend zone 3
 * into zone 7 and produce a value that is neither. A surface — elevation, a
 * slope, an index — is the opposite case, and shrinking a 30 m DEM onto a 10 m
 * grid with nearest would stair-step it. Words settle it first, because a
 * `landcover` copied into float storage is still classes; then the colormap
 * the engine suggested, because it reads names the same way; and an integer
 * raster with nothing else to say counts classes, since that is what the
 * engine's own products are stored as.
 */
export function isCategoricalLayer(layer: LayerLike): boolean {
  const words = layerWords(layer);
  if ([...words].some((word) => CLASS_WORDS.has(word))) return true;
  if (layer.suggested_cmap === "terrain" || layer.suggested_cmap === "RdYlGn") {
    return false;
  }
  if ([...words].some((word) => SURFACE_WORDS.has(word))) return false;
  return !/float|double/i.test(layer.dtype);
}

/** The resampling a layer wants; the engine's own default when there is none. */
export function defaultKnob(layer?: LayerLike | null): "nearest" | "bilinear" {
  if (!layer) return "nearest";
  return isCategoricalLayer(layer) ? "nearest" : "bilinear";
}

/**
 * Where the cloud-mask choice is remembered.
 *
 * It is a viewing decision, not part of the session: the mask a sentinel scene
 * arrived with is a property of the scene, so the flag lives beside the
 * operator's other per-machine choices (the basemap, the sidebar width) rather
 * than inside the workspace.
 */
export const CLOUD_MASK_KEY = "wb:mask-clouds";

/**
 * Masked until the operator says otherwise.
 *
 * The engine masks by default and the default is the honest one: a pixel under
 * a cloud is a measurement of the cloud, so an index computed through it is a
 * number about the atmosphere rather than about the ground.
 */
export const DEFAULT_CLOUD_MASK = true;

/** The remembered cloud-mask choice, or the default when nothing usable is stored. */
export function readCloudMask(
  storage: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined"
    ? null
    : localStorage,
): boolean {
  if (!storage) return DEFAULT_CLOUD_MASK;
  try {
    const raw = storage.getItem(CLOUD_MASK_KEY);
    // Only an explicit "0" unmasks: a value half-written or hand-edited into
    // something else leaves the safe choice standing.
    return raw === null ? DEFAULT_CLOUD_MASK : raw !== "0";
  } catch {
    // Private mode, a blocked store: the default still works.
    return DEFAULT_CLOUD_MASK;
  }
}

export function saveCloudMask(
  masked: boolean,
  storage: Pick<Storage, "setItem"> | null = typeof localStorage === "undefined"
    ? null
    : localStorage,
): void {
  if (!storage) return;
  try {
    storage.setItem(CLOUD_MASK_KEY, masked ? "1" : "0");
  } catch {
    // Convenience only: this window keeps the choice it was given.
  }
}

/** `dem_north` aligned to another grid: `<stem>_aligned`, the engine's name. */
export function defaultAlignOut(layer: LayerLike | string): string {
  const name = typeof layer === "string" ? layer : layer.name;
  return `${stem(name)}_aligned`;
}

/** A derived product keeps its own name, which is what a method looks for. */
export function defaultDeriveOut(product: DeriveProduct): string {
  return product;
}

/** The name a merged mosaic gets before the operator renames it. */
export function defaultMosaicOut(): string {
  return "mosaic";
}

/** Where a tool's output lands, as the workspace shows the path. */
const TARGET_PATHS: Record<TargetFolder, string> = {
  raw: "data/raw",
  external: "data/external",
  outputs: "outputs",
};

export function targetFolderPath(to: TargetFolder): string {
  return TARGET_PATHS[to];
}

/** The five products as the buttons read them: an acronym where one exists. */
export const DERIVE_LABELS: Record<DeriveProduct, string> = {
  slope: "Slope",
  aspect: "Aspect",
  hillshade: "Hillshade",
  tpi: "TPI",
  ndvi: "NDVI",
};

/**
 * What a terrain or index button posts.
 *
 * `to: "external"` is said out loud rather than left to the engine: prepared
 * evidence is the folder a method's plan looks in, and a button whose output
 * lands somewhere else is a button that did nothing the operator can see.
 * Hillshade gets the conventional light (315°, 45°) and TPI the 300 m radius a
 * landform reads at; the engine's own defaults, sent so the panel's caption can
 * name them.
 *
 * NDVI carries the operator's cloud-mask choice, always said out loud: the flag
 * decides whether the scene classification's cloud, shadow and snow pixels
 * survive into the ratio, and a flag left to the engine is one the caption
 * cannot describe.
 */
export function deriveRequest(
  product: DeriveProduct,
  options: { mask?: boolean } = {},
): DeriveRequest {
  const request: DeriveRequest = { product, to: "external" };
  if (product === "ndvi") request.mask = options.mask ?? DEFAULT_CLOUD_MASK;
  if (product === "hillshade") {
    request.azimuth = 315;
    request.altitude = 45;
  }
  if (product === "tpi") request.radius_m = 300;
  return request;
}

/** Why a product cannot run here, in a sentence the button can carry. */
export interface Availability {
  enabled: boolean;
  reason: string | null;
}

/**
 * Whether one product can run against this workspace.
 *
 * The terrain products read the DEM; NDVI divides the red and near-infrared
 * bands. Both absences are the same finding — the fetch that would have brought
 * the input has not run — and both are said before the engine has to say them.
 */
export function deriveAvailability(
  product: DeriveProduct,
  layers: readonly LayerLike[],
): Availability {
  if (product === "ndvi") {
    return hasOpticalBands(layers)
      ? { enabled: true, reason: null }
      : {
          enabled: false,
          reason:
            "NDVI needs the red and near-infrared bands — fetch optical imagery first",
        };
  }
  return demLayer(layers)
    ? { enabled: true, reason: null }
    : {
        enabled: false,
        reason: "No DEM in this workspace — fetch elevation first",
      };
}

/**
 * The overpasses the workspace holds, by the date a fetch files them under.
 *
 * A fetched single scene lands in `data/raw/sentinel-2/<date>/`, one folder per
 * acquisition, so the layer ids alone answer "how many overpasses can a median
 * read?" — no request, and nothing the layer list has not already said. Only a
 * `YYYY-MM-DD` label counts: a provider's annual composite sits in the same
 * folder under a label such as `2023-annual`, and it is not an overpass.
 */
export function sceneDates(layers: readonly LayerLike[]): string[] {
  const dates = new Set<string>();
  for (const layer of layers) {
    const match = /(?:^|\/)sentinel-2\/(\d{4}-\d{2}-\d{2})(?:\/|$)/.exec(layer.id);
    if (match) dates.add(match[1]);
  }
  // The labels are dates, so lexicographic order is calendar order.
  return [...dates].sort();
}

/**
 * The label the engine gives a median it was not asked to name.
 *
 * Both bounds make the label say which window the median read, which is the
 * only thing that tells one season's composite from another's in a folder
 * listing; one bound, or none, leaves the engine's plain `median`.
 */
export function defaultCompositeOut(from?: string, to?: string): string {
  return from && to ? `${from}_${to}-median` : "median";
}

/** What a median can read here: the dates held, and the ones the bounds keep. */
export interface CompositeAvailability extends Availability {
  /** Every dated overpass folder the workspace holds, oldest first. */
  dates: string[];
  /** Those the from/to bounds keep, oldest first — what the median reads. */
  chosen: string[];
}

/**
 * Whether a median composite can run, and why not when it cannot.
 *
 * The engine's floor is two overpasses — a median of one scene is that scene,
 * and the job would cost a pass over the folders to reproduce an image the
 * workspace already holds. Counting the folders the layer list shows keeps the
 * button disabled instead of the job failing a second after it started.
 */
export function compositeAvailability(
  layers: readonly LayerLike[],
  bounds: { from?: string; to?: string } = {},
): CompositeAvailability {
  const dates = sceneDates(layers);
  const from = bounds.from?.trim();
  const to = bounds.to?.trim();
  const chosen = dates.filter(
    (date) => (!from || date >= from) && (!to || date <= to),
  );
  if (chosen.length >= 2) return { enabled: true, reason: null, dates, chosen };
  const reason =
    dates.length < 2
      ? `A median needs two overpasses — this workspace holds ${
          dates.length === 1 ? `${dates[0]} only` : "none"
        }`
      : `No two overpasses between those dates — this workspace holds ${dates.join(", ")}`;
  return { enabled: false, reason, dates, chosen };
}

/**
 * What a median composite posts.
 *
 * `min_scenes: 2` is the engine's own floor, sent so the button's caption and
 * the request cannot drift apart. `out` is the label the folder is filed under,
 * and it falls back to the label the engine would have chosen: when nothing is
 * typed the panel should post what its field is showing.
 */
export function compositeRequest(options: {
  from?: string;
  to?: string;
  out?: string;
}): CompositeRequest {
  const from = options.from?.trim() || undefined;
  const to = options.to?.trim() || undefined;
  const request: CompositeRequest = {
    out: options.out?.trim() || defaultCompositeOut(from, to),
    min_scenes: 2,
  };
  // A bound that was not given is left out rather than sent empty: the engine
  // reads an absent end as open, and an empty string as a label.
  if (from) request.from = from;
  if (to) request.to = to;
  return request;
}

/** The words that name a spectral index: the layers a change most often compares. */
const INDEX_WORDS = new Set(["ndvi", "ndwi", "ndbi"]);

/** Whether a layer is one of the indices `/indices` writes. */
export function isIndexLayer(layer: LayerLike): boolean {
  return [...layerWords(layer)].some((word) => INDEX_WORDS.has(word));
}

/** Newest first, by the mtime `/layers` reports; a layer without one keeps its place. */
function newestFirst(a: LayerLike, b: LayerLike): number {
  return (b.mtime ?? 0) - (a.mtime ?? 0);
}

/**
 * The pair a change surface starts from.
 *
 * The newest two outputs first, because a difference between two finished
 * deliverables is the change an operator wants to show. With fewer than two
 * outputs, the newest two indices: two dates of NDVI over one AOI differ only
 * where the ground did, which is the surface the map's swipe compare invites.
 * `null` leaves the pair to the operator's own two picks.
 */
export function deltaPair(
  layers: readonly LayerLike[],
): { a: LayerLike; b: LayerLike } | null {
  const outputs = layers.filter((layer) => layer.group === "output").sort(newestFirst);
  const candidates = outputs.length >= 2 ? outputs : layers.filter(isIndexLayer).sort(newestFirst);
  if (candidates.length < 2) return null;
  return { a: candidates[0], b: candidates[1] };
}

/**
 * The name the engine gives a difference it was not asked to name:
 * `ndvi_2024_minus_ndvi_2023`, its own stems joined.
 */
export function defaultDeltaOut(a: LayerLike, b: LayerLike): string {
  return `${stem(a.name)}_minus_${stem(b.name)}`;
}

/**
 * What a Difference posts: `a` minus `b`, written where a method reads it.
 *
 * `a` is the newer side of the pair by default, so a positive result is ground
 * that gained and a negative one is ground that lost — the reading the panel's
 * caption gives the surface.
 */
export function deltaRequest(a: LayerLike, b: LayerLike): DeltaRequest {
  return { a: a.id, b: b.id, to: "external" };
}

/** One group of tiles that share a name prefix, in the prefix's own words. */
export interface TileGroup {
  /** The prefix and its separator, as the names carry it: `dem_`. */
  prefix: string;
  layers: LayerLike[];
}

/** The prefix a tile's name shares with its siblings: `dem_north` → `dem_`. */
export function tilePrefix(layer: LayerLike): string {
  const words = nameWords(layer.name);
  return words.length > 1 ? `${words[0]}_` : "";
}

/**
 * The layers that are tiles of one product.
 *
 * A fetch that crossed a tile boundary leaves `dem_north`, `dem_south` and so
 * on — several files that are one raster. Only a prefix with at least two
 * members is a group, because a file whose name starts with nothing, or with a
 * word only it carries, has no sibling to be merged with.
 */
export function tileGroups(layers: readonly LayerLike[]): TileGroup[] {
  const buckets = new Map<string, LayerLike[]>();
  for (const layer of layers) {
    const prefix = tilePrefix(layer);
    if (!prefix) continue;
    const members = buckets.get(prefix) ?? [];
    members.push(layer);
    buckets.set(prefix, members);
  }
  return [...buckets.entries()]
    .filter(([, members]) => members.length > 1)
    .map(([prefix, members]) => ({ prefix, layers: members }))
    .sort((a, b) => a.prefix.localeCompare(b.prefix));
}
