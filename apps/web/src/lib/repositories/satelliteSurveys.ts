import { SUPABASE_ANON_KEY, SUPABASE_URL, supabase } from "../supabase/client.ts";
import type { Tables } from "../supabase/types.ts";

export type SurveyRunRow = Tables<"survey_runs">;
export type EoOutcomeRow = Tables<"eo_outcomes">;
export type SurveyTargetRow = Tables<"survey_targets">;
export type SurveyDeliverableRow = Tables<"survey_deliverables">;

const BUCKET = "survey-deliverables";
// Long enough to open every file in one survey sitting, short enough that a link pasted
// into a message tomorrow cannot read someone's deliverables.
const URL_TTL_SECONDS = 60 * 30;

export const SURVEY_CATEGORIES = ["water", "minerals", "soil", "hazard"] as const;
export type SurveyCategory = (typeof SURVEY_CATEGORIES)[number];

export const SURVEY_STATUSES = [
  "queued",
  "acquiring",
  "surveying",
  "publishing",
  "succeeded",
  "failed",
  "cancelled",
] as const;
export type SurveyStatus = (typeof SURVEY_STATUSES)[number];

/** Anything still being worked on, and therefore still worth polling. */
export function isActiveStatus(status: SurveyStatus): boolean {
  return status === "queued" || status === "acquiring" || status === "surveying" || status === "publishing";
}

/** The engine's four score keys, in the order a dossier presents them.
 *
 * `category` is the dossier key -- the same value `survey_targets.category` stores -- so
 * a score tile and its ranked targets join on one word instead of a translation table.
 */
const SCORE_KEYS = [
  { category: "water", key: "groundwater", label: "Groundwater" },
  { category: "minerals", key: "minerals", label: "Mineral prospectivity" },
  { category: "soil_land", key: "soil_land", label: "Soil & land capability" },
  { category: "hazard_safety", key: "hazard_safety", label: "Hazard & site safety" },
] as const;

export interface SurveyScore {
  category: string;
  label: string;
  /** 0-100, or null when this category was not part of the run. */
  score: number | null;
  klass: string | null;
}

export interface SurveyTargetArea {
  /** The grid the engine scored, in metres. */
  cellM: number | null;
  utmZone: string | null;
  crs: string | null;
}

/** One layer's provenance, as the worker records the coverage that fed the score.
 *
 * `coverage` is the registry id the raster came from and `label` the words a reader can
 * act on; they differ when a cached layer predates a switch, which is exactly the case a
 * report must not paper over.
 */
export interface SurveySourceEntry {
  coverage: string;
  label: string;
  credit: string | null;
}

export interface SurveyProvenance {
  /** Keyed by layer: `dem`, `landcover`, `optical`. */
  selectable: Record<string, SurveySourceEntry>;
  /** Inputs the caller cannot choose, named once per survey for the same reason. */
  fixed: Record<string, string>;
}

export interface SurveyResult {
  summary: string | null;
  scores: SurveyScore[];
  /** Restated on every result: a score here ranks investigation priority inside one
   *  AOI, and a reader who does not see it will compare two sites that cannot be compared. */
  claimCeiling: string | null;
  scoreBasis: string | null;
  dataSources: SurveyProvenance;
  target: SurveyTargetArea | null;
  /** The engine's depth-to-water at the survey centre, when the run included water.
   *  Null on runs that skipped water or were published by an engine predating the field. */
  waterDepth: SurveyWaterDepth | null;
  /** Mineral systems the run screened, strongest first. Empty on non-mineral runs and
   *  on results published before the commodity screen existed. */
  commodities: SurveyCommodity[];
  unscreenableCommodities: SurveyUnscreenedCommodity[];
  /** Geodetic overlay readings the engine published for the run (result.geodetic),
   *  present only when geodetic overlays were requested and the engine supports them. */
  geodetic: unknown;
}

export interface SurveyWaterDepth {
  wetM: number | null;
  dryM: number | null;
  read: string | null;
}

/** One mineral system the engine screened for, from `categories.minerals.
 *  mineral_commodities`. A commodity the pipeline cannot see from orbit is not listed here;
 *  see `unscreenableCommodities`, which exists so absence is never read as "not there". */
export interface SurveyCommodity {
  key: string;
  name: string;
  group: string;
  /** True when the top decile cleared the moderate band and the index has real contrast. */
  indicated: boolean;
  /** How well Earth Observation can discriminate this deposit style at all. */
  confidence: string;
  /** Percentile of evidence strength within this survey area, not a grade. */
  areaTopDecile: number | null;
  areaBand: string;
  targetScore: number | null;
  /** Map symbol and colour from the engine catalogue; empty on results predating it. */
  symbol: string;
  color: string;
  /** Ground this system owns on the dominant-mineral map; null when not recorded. */
  mapAreaKm2: number | null;
  mapSharePct: number | null;
}

/** A commodity the engine deliberately does not score, and what would be needed. */
export interface SurveyUnscreenedCommodity {
  name: string;
  reason: string;
  needs: string;
}

export interface SurveyRun {
  id: string;
  workspaceId: string;
  projectId: string | null;
  jobId: string | null;
  status: SurveyStatus;
  stage: string | null;
  progress: number;
  latitude: number;
  longitude: number;
  halfDeg: number;
  categories: string[];
  clientName: string;
  address: string | null;
  estimatedMinutes: number | null;
  /** The ground the run analysed, in square kilometres. */
  surfaceAreaKm2: number | null;
  errorMessage: string | null;
  /** Queue/worker log lines for the run history view. */
  logs: string[];
  /** Public share token; null when the run is private. */
  shareToken: string | null;
  /** Field ground-truth points attached to the run. */
  groundTruth: unknown[];
  /** The data-source selections the run was queued with (including `geodetic` overlays). */
  dataSources: Record<string, string>;
  /** Caller-tuned overlay weights the run was queued with; {} = engine defaults. */
  weights: Record<string, Record<string, number>>;
  /** Hard exclusion constraints the run was queued with; {} = none. */
  constraints: Record<string, string[]>;
  /** Optional WGS84 AOI ring [[lon, lat], ...]; null = square AOI. */
  aoiPolygon: Array<[number, number]> | null;
  /** Sandbox session snapshot attached at promote time; null for form runs. */
  sandboxSession: Record<string, unknown> | null;
  createdAt: string;
  completedAt: string | null;
  result: SurveyResult | null;
  active: boolean;
  /** Runs queued together in one multi-AOI batch share this id. */
  batchId: string | null;
  /** How the run repeats: none, weekly or monthly. */
  recurrence: string;
}

export interface SurveyTarget {
  id: string;
  runId: string;
  category: string;
  rank: number;
  latitude: number;
  longitude: number;
  score: number | null;
  distanceKm: number | null;
  readout: string | null;
  payload?: Record<string, unknown> | null;
}

export interface SurveyDeliverable {
  id: string;
  runId: string;
  kind: string;
  storagePath: string;
  contentType: string;
  sizeBytes: number | null;
}

export interface SurveyRunDetail {
  run: SurveyRun;
  targets: SurveyTarget[];
  deliverables: SurveyDeliverable[];
}

export interface StartSurveyInput {
  workspaceId: string;
  projectId?: string | null;
  jobId?: string | null;
  latitude: number;
  longitude: number;
  halfDeg: number;
  categories: SurveyCategory[];
  clientName: string;
  address: string;
  dataSources?: Record<string, string>;
  composite?: Record<string, unknown>;
  /** Caller-tuned overlay weights (sandbox weight lab). Layer names are
   *  validated by the worker against its registry before scoring. */
  weights?: Record<string, Record<string, number>>;
  /** Hard exclusion constraints per category. */
  constraints?: Record<string, string[]>;
  /** Optional WGS84 AOI ring [[lon, lat], ...]. */
  aoiPolygon?: Array<[number, number]> | null;
  /** Sandbox session snapshot (promote-to-project); capped at 1 MB server-side. */
  sandboxSession?: Record<string, unknown> | null;
  /** Runs queued together in one multi-AOI batch share this id. */
  batchId?: string | null;
  /** How the run repeats: none, weekly or monthly — the next occurrence is queued on completion. */
  recurrence?: "none" | "weekly" | "monthly";
  /** Extra AOIs queued in the same batch as the primary target (client-side; each becomes its own run). */
  extraTargets?: Array<{ latitude: number; longitude: number }>;
  /** Queue priority: higher claims first, ties stay FIFO. -100..100, 0 = normal. */
  priority: number;
}

function num(value: unknown): number {
  // PostgREST renders `numeric` columns as strings, and a latitude read as "false" or
  // "NaN" would render a survey of nowhere rather than fail loudly.
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function statusOf(value: string): SurveyStatus {
  return (SURVEY_STATUSES as readonly string[]).includes(value)
    ? (value as SurveyStatus)
    : "failed";
}

/**
 * Read the provenance block the worker writes into `result.data_sources`.
 *
 * The engine's shape is `{ selectable: { dem: { coverage, label } }, fixed: {...} }`, and
 * an entry that is only a string is read as the coverage id itself: `used_sources()` has
 * always carried a label, but a layer named without one should still say what it was.
 */
function provenanceOf(raw: unknown): SurveyProvenance {
  const empty: SurveyProvenance = { selectable: {}, fixed: {} };
  if (!raw || typeof raw !== "object") return empty;
  const doc = raw as Record<string, unknown>;

  const selectable: Record<string, SurveySourceEntry> = {};
  for (const [layer, value] of entriesOf(doc.selectable)) {
    if (typeof value === "string") {
      selectable[layer] = { coverage: value, label: value, credit: null };
      continue;
    }
    if (!value || typeof value !== "object") continue;
    const entry = value as Record<string, unknown>;
    const coverage = asText(entry.coverage) ?? layer;
    selectable[layer] = {
      coverage,
      label: asText(entry.label) ?? coverage,
      credit: asText(entry.credit),
    };
  }

  const fixed: Record<string, string> = {};
  for (const [layer, value] of entriesOf(doc.fixed)) {
    if (typeof value === "string" && value.trim()) fixed[layer] = value;
  }

  return { selectable, fixed };
}

function entriesOf(value: unknown): [string, unknown][] {
  return value && typeof value === "object"
    ? Object.entries(value as Record<string, unknown>)
    : [];
}

/**
 * Read the engine's result blob into what the page renders.
 *
 * Everything here is defensive on purpose: the result is a JSON document the engine owns
 * and versions on its side, so a renamed key must cost the reader one missing line, not
 * a white screen on a survey they paid for.
 */
export function parseSurveyResult(raw: unknown): SurveyResult | null {
  if (!raw || typeof raw !== "object") return null;
  const result = raw as Record<string, unknown>;
  const scores = (result.scores ?? {}) as Record<string, unknown>;
  const block = (result.target ?? null) as Record<string, unknown> | null;
  const waterDepth = waterDepthOf(result.categories);
  const { commodities, unscreenableCommodities } = commoditiesOf(result.categories);

  return {
    summary: asText(result.executive_summary),
    claimCeiling: asText(result.claim_ceiling),
    scoreBasis: asText(result.score_basis),
    dataSources: provenanceOf(result.data_sources),
    geodetic: result.geodetic ?? null,
    commodities,
    unscreenableCommodities,
    scores: SCORE_KEYS.map(({ category, key, label }) => {
      const entry = (scores[key] ?? {}) as Record<string, unknown>;
      // Hazard is scored the other way round by the engine: a higher index is worse, and
      // the safety score is what a reader acts on.
      const value = key === "hazard_safety" ? entry.safety_score : entry.cell_score;
      const klass = asText(entry.cell_class ?? entry.hazard_class);
      return {
        category,
        label,
        score: value === null || value === undefined ? null : num(value),
        klass,
      };
    }),
    target: block
      ? {
          cellM:
            block.cell_m === null || block.cell_m === undefined
              ? null
              : num(block.cell_m),
          utmZone: asText(block.utm_zone),
          crs: asText(block.crs),
        }
      : null,
    waterDepth,
  };
}

/** The commodity screen, read from `categories.minerals` on a mineral run. */
function commoditiesOf(categories: unknown): {
  commodities: SurveyCommodity[];
  unscreenableCommodities: SurveyUnscreenedCommodity[];
} {
  const empty = { commodities: [], unscreenableCommodities: [] };
  if (!categories || typeof categories !== "object") return empty;
  const minerals = (categories as Record<string, unknown>).minerals;
  if (!minerals || typeof minerals !== "object") return empty;
  const doc = minerals as Record<string, unknown>;

  const areaByKey = new Map<string, Record<string, unknown>>();
  for (const entry of Array.isArray(doc.commodity_area_distribution)
    ? doc.commodity_area_distribution
    : []) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const key = asText(row.key);
    if (key) areaByKey.set(key, row);
  }

  const commodities = (Array.isArray(doc.mineral_commodities) ? doc.mineral_commodities : [])
    .map((entry): SurveyCommodity | null => {
      if (!entry || typeof entry !== "object") return null;
      const item = entry as Record<string, unknown>;
      const key = asText(item.key);
      const name = asText(item.name);
      if (!key || !name) return null;
      const owned = areaByKey.get(key);
      return {
        key,
        name,
        group: asText(item.group) ?? "",
        indicated: item.indicated === true,
        confidence: asText(item.confidence) ?? "",
        areaTopDecile: item.area_top_decile === undefined ? null : num(item.area_top_decile),
        areaBand: asText(item.area_band) ?? "Not indicated",
        targetScore: item.target_score === undefined ? null : num(item.target_score),
        symbol: asText(item.symbol) ?? "",
        color: asText(item.color) ?? "",
        mapAreaKm2: owned?.area_km2 === undefined ? null : num(owned.area_km2),
        mapSharePct: owned?.share_pct === undefined ? null : num(owned.share_pct),
      };
    })
    .filter((item): item is SurveyCommodity => item !== null);

  const unscreenableCommodities = (
    Array.isArray(doc.unscreenable_commodities) ? doc.unscreenable_commodities : []
  )
    .map((entry): SurveyUnscreenedCommodity | null => {
      if (!entry || typeof entry !== "object") return null;
      const item = entry as Record<string, unknown>;
      const name = asText(item.name);
      if (!name) return null;
      return { name, reason: asText(item.reason) ?? "", needs: asText(item.needs) ?? "" };
    })
    .filter((item): item is SurveyUnscreenedCommodity => item !== null);

  return { commodities, unscreenableCommodities };
}

/**
 * The engine's depth-to-water at the survey centre, from
 * `categories.water.target_assessment`. The result blob is the engine's own document, so
 * every key is read defensively: an older engine or a water-less survey costs one null,
 * not a broken parse.
 */
function waterDepthOf(categories: unknown): SurveyWaterDepth | null {
  if (!categories || typeof categories !== "object") return null;
  const water = (categories as Record<string, unknown>).water;
  if (!water || typeof water !== "object") return null;
  const assessment = (water as Record<string, unknown>).target_assessment;
  if (!assessment || typeof assessment !== "object") return null;
  const doc = assessment as Record<string, unknown>;

  const asDepth = (value: unknown): number | null => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const wetM = asDepth(doc.depth_to_water_wet_m);
  const dryM = asDepth(doc.depth_to_water_dry_m);
  const read = asText(doc.borehole_read);
  if (wetM === null && dryM === null && read === null) return null;
  return { wetM, dryM, read };
}

export function toSurveyRun(row: SurveyRunRow): SurveyRun {
  const status = statusOf(row.status);
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    projectId: row.project_id ?? null,
    jobId: row.job_id ?? null,
    status,
    stage: row.stage,
    progress: num(row.progress),
    latitude: num(row.latitude),
    longitude: num(row.longitude),
    halfDeg: num(row.half_deg),
    categories: row.categories ?? [],
    clientName: row.client_name,
    address: row.address,
    estimatedMinutes: row.estimated_minutes,
    surfaceAreaKm2: row.surface_area_km2 === null ? null : num(row.surface_area_km2),
    errorMessage: row.error_message,
    logs: Array.isArray(row.logs) ? (row.logs as string[]) : [],
    shareToken: row.share_token ?? null,
    groundTruth: Array.isArray(row.ground_truth) ? row.ground_truth : [],
    dataSources: (row.data_sources && typeof row.data_sources === "object"
      ? (row.data_sources as Record<string, unknown>)
      : {}) as Record<string, string>,
    weights: (row.weights && typeof row.weights === "object" && !Array.isArray(row.weights)
      ? (row.weights as Record<string, Record<string, number>>)
      : {}),
    constraints: (row.constraints && typeof row.constraints === "object" && !Array.isArray(row.constraints)
      ? (row.constraints as Record<string, string[]>)
      : {}),
    aoiPolygon: Array.isArray(row.aoi_polygon)
      ? (row.aoi_polygon as unknown[]).filter(
          (pt): pt is [number, number] =>
            Array.isArray(pt) && pt.length === 2 && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1])),
        ).map((pt) => [Number(pt[0]), Number(pt[1])] as [number, number])
      : null,
    sandboxSession: (row.sandbox_session && typeof row.sandbox_session === "object" && !Array.isArray(row.sandbox_session)
      ? (row.sandbox_session as Record<string, unknown>)
      : null),
    createdAt: row.created_at,
    completedAt: row.completed_at,
    result: parseSurveyResult(row.result),
    active: isActiveStatus(status),
    batchId: row.batch_id ?? null,
    recurrence: row.recurrence ?? "none",
  };
}

function toSurveyTarget(row: SurveyTargetRow): SurveyTarget {
  return {
    id: row.id,
    runId: row.run_id,
    category: row.category,
    rank: row.rank,
    latitude: num(row.latitude),
    longitude: num(row.longitude),
    score: row.score === null ? null : num(row.score),
    distanceKm: row.distance_km === null ? null : num(row.distance_km),
    readout: row.readout,
    payload: (row.payload as Record<string, unknown>) ?? null,
  };
}

function toSurveyDeliverable(row: SurveyDeliverableRow): SurveyDeliverable {
  return {
    id: row.id,
    runId: row.run_id,
    kind: row.kind,
    storagePath: row.storage_path,
    contentType: row.content_type,
    sizeBytes: row.size_bytes === null ? null : num(row.size_bytes),
  };
}

export async function listSurveyRuns(
  workspaceId: string,
  limit = 20,
): Promise<SurveyRun[]> {
  const { data, error } = await supabase
    .from("survey_runs")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []).map(toSurveyRun);
}

/** One run with its targets and files.
 *
 * Three queries rather than two embeds: PostgREST would return the children of a
 * `select(*)` join untyped here, and the page needs each of them separately anyway --
 * targets grouped by category, files listed as downloads.
 */
export async function getSurveyRunDetail(runId: string): Promise<SurveyRunDetail | null> {
  const { data, error } = await supabase
    .from("survey_runs")
    .select("*")
    .eq("id", runId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;

  const [{ data: targetRows }, { data: fileRows }] = await Promise.all([
    supabase
      .from("survey_targets")
      .select("*")
      .eq("run_id", runId)
      .order("category")
      .order("rank"),
    supabase.from("survey_deliverables").select("*").eq("run_id", runId).order("kind"),
  ]);

  return {
    run: toSurveyRun(data),
    targets: (targetRows ?? []).map(toSurveyTarget),
    deliverables: (fileRows ?? []).map(toSurveyDeliverable),
  };
}

export interface StartSurveyOutcome {
  run: SurveyRun;
}

export interface SurveyFootprintRequest {
  halfDeg: number;
  latitude: number;
}

/**
 * How much ground a survey covers, without queueing it.
 *
 * Measured by the platform with the same box the engine labels its own extents with, so
 * the form describes the survey the worker will actually run. A measurement that cannot
 * be read comes back as null: the form then says it cannot say how much ground is
 * covered rather than inventing a number. Surveying is free, so there is nothing to
 * price here.
 */
export async function surveySurfaceAreaKm2(
  request: SurveyFootprintRequest,
): Promise<number | null> {
  const { data, error } = await supabase.rpc("survey_surface_area_km2", {
    p_half_deg: request.halfDeg,
    p_latitude: request.latitude,
  });
  if (error) return null;
  const area = Number(data);
  return Number.isFinite(area) && area > 0 ? area : null;
}

/** Queue a survey through the platform, never against the engine.
 *
 * Queueing is the privileged step, so it goes through the edge function and the refusal
 * arrives with every problem the form caused at once. Nothing is charged: Earth
 * Observation analysis is free.
 */
export async function startSurvey(input: StartSurveyInput): Promise<StartSurveyOutcome> {
  const { data, error } = await supabase.functions.invoke("satellite-survey", {
    body: {
      workspaceId: input.workspaceId,
      projectId: input.projectId ?? null,
      jobId: input.jobId ?? null,
      latitude: input.latitude,
      longitude: input.longitude,
      halfDeg: input.halfDeg,
      categories: input.categories,
      clientName: input.clientName,
      address: input.address,
      dataSources: input.dataSources ?? {},
      composite: input.composite ?? {},
      weights: input.weights ?? {},
      constraints: input.constraints ?? {},
      aoiPolygon: input.aoiPolygon ?? null,
      sandboxSession: input.sandboxSession ?? null,
      priority: input.priority,
      batchId: input.batchId ?? null,
      recurrence: input.recurrence ?? "none",
    },
  });

  if (error) {
    const response = (error as { context?: Response }).context;
    let payload: { error?: string; problems?: string[] } | null = null;
    try {
      payload = response ? (await response.json() as { error?: string; problems?: string[] }) : null;
    } catch {
      payload = null;
    }
    throw new Error(payload?.error ?? error.message);
  }

  const outcome = data as { run: SurveyRunRow };
  return { run: toSurveyRun(outcome.run) };
}

/**
 * Withdraw a survey that has not started.
 *
 * Called straight against the RPC rather than through the edge function: the rule is
 * "the person who queued it, or a workspace admin", which Postgres can check from the
 * caller's own token, and routing it through a service-role call would erase exactly the
 * identity the rule needs.
 */
export async function cancelSurveyRun(runId: string): Promise<void> {
  const { error } = await supabase.rpc("cancel_survey_run", { p_run_id: runId });
  if (error) throw error;
}

/** A time-limited link to one deliverable, minted for this member only.
 *
 * The bucket is private and its policy reads the workspace out of the object path, so a
 * survey's maps and KMZ files cannot be enumerated by another tenant -- which is the
 * property the engine's public `/outputs/` directory never had.
 */
export async function deliverableUrl(deliverable: SurveyDeliverable): Promise<string | null> {
  const { data, error } = await supabase.storage
    .from(BUCKET)
    .createSignedUrl(deliverable.storagePath, URL_TTL_SECONDS, {
      transform: undefined,
    });
  if (error) return null;
  return data.signedUrl;
}

/** The two-method slice of the `pmtiles` package's Source interface its reader needs. */
export interface SurveyTilesSource {
  getKey: () => string;
  getBytes(
    offset: number,
    length: number,
    signal?: AbortSignal,
    etag?: string,
  ): Promise<{ data: ArrayBuffer }>;
}

/** A PMTiles reader source for a deliverable, served by our edge function.
 *
 * The archive is read as byte ranges, and a signed storage URL is not a
 * guarantee for arbitrary range requests, so every slice goes through the
 * `deliverable-file` edge function instead: it carries this session's token on
 * each request -- supabase-js keeps that token fresh -- the function re-proves
 * the caller's workspace through the table's RLS before streaming bytes, and
 * the reader needs no long-lived link minted for the archive.
 */
export function surveyTilesSource(deliverable: SurveyDeliverable): SurveyTilesSource {
  const path = deliverable.storagePath;
  const endpoint = `${SUPABASE_URL}/functions/v1/deliverable-file?path=${encodeURIComponent(path)}`;
  return {
    getKey: () => `${BUCKET}/${path}`,
    getBytes: async (offset, length, signal) => {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new Error("Sign in to open survey maps.");

      const res = await fetch(endpoint, {
        headers: {
          Authorization: `Bearer ${token}`,
          ...(SUPABASE_ANON_KEY ? { apikey: SUPABASE_ANON_KEY } : {}),
          Range: `bytes=${offset}-${offset + length - 1}`,
        },
        // Range requests and browser caches mix badly -- a stored ranged entry
        // surfaces later as ERR_CACHE_OPERATION_NOT_SUPPORTED -- and every
        // read already carries this session's own token, so skip the cache
        // entirely on both ends of the request.
        cache: "no-store",
        signal,
      });
      if (!res.ok) {
        throw new Error(`The tile proxy answered ${res.status}.`);
      }
      let buffer = await res.arrayBuffer();
      // Storage serves back the requested slice; a middle layer that ignored
      // the Range header hands over the whole archive, which the reader would
      // misread as a giant directory blob -- slice to the asked-for bytes.
      if (buffer.byteLength !== length && offset + length <= buffer.byteLength) {
        buffer = buffer.slice(offset, offset + length);
      }
      return { data: buffer };
    },
  };
}

/**
 * The delete-cleanup RPCs (`delete_survey_run`, `delete_survey_runs_for_job`)
 * are intentionally absent from the generated Database types, so the client is
 * narrowed through this structural shape instead of an `any` cast.
 */
type RpcCapableClient = {
  rpc: (
    fn: string,
    args?: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string } | null }>;
};

/**
 * Delete a single survey run, all its database child rows, and all its deliverables from storage.
 */
/** Re-queues a failed or cancelled run: clears the error and lets the worker claim it again. */
export async function retrySurveyRun(runId: string): Promise<void> {
  const { error } = await supabase
    .from("survey_runs")
    .update({
      status: "queued",
      stage: null,
      progress: 0,
      error_message: null,
      worker_id: null,
      claimed_at: null,
    })
    .eq("id", runId);
  if (error) throw error;
}

/** Makes a run publicly readable through /survey/:token (or revokes with null). */
export async function setSurveyRunShareToken(runId: string, token: string | null): Promise<void> {
  const { error } = await supabase
    .from("survey_runs")
    .update({ share_token: token })
    .eq("id", runId);
  if (error) throw error;
}

/** Saves the run's ground-truth points (parsed field observations). */
export async function setSurveyRunGroundTruth(runId: string, points: unknown[]): Promise<void> {
  const { error } = await supabase
    .from("survey_runs")
    .update({ ground_truth: points as never })
    .eq("id", runId);
  if (error) throw error;
}


/** Reads one run anonymously through its share token — for the public /survey/:token page. */
export async function getSharedSurveyRun(token: string): Promise<SurveyRun | null> {
  const { data, error } = await supabase
    .from("survey_runs")
    .select("*")
    .eq("share_token", token)
    .maybeSingle();
  if (error) throw error;
  return data ? toSurveyRun(data) : null;
}

export interface SharedSurveyRunDetail {
  run: SurveyRun;
  targets: SurveyTarget[];
  deliverableKinds: string[];
}

/**
 * The public view of a shared run: the run row plus its targets and the kinds of
 * files it published. All three tables allow anon reads for share-token runs
 * (see migration 20261213000000), so no session is needed.
 */
export async function getSharedSurveyRunDetail(token: string): Promise<SharedSurveyRunDetail | null> {
  const run = await getSharedSurveyRun(token);
  if (!run) return null;
  const { data: targetRows, error: targetsError } = await supabase
    .from("survey_targets")
    .select("*")
    .eq("run_id", run.id)
    .order("rank", { ascending: true });
  if (targetsError) throw targetsError;
  const { data: deliverableRows, error: deliverablesError } = await supabase
    .from("survey_deliverables")
    .select("kind")
    .eq("run_id", run.id);
  if (deliverablesError) throw deliverablesError;
  return {
    run,
    targets: (targetRows ?? []).map(toSurveyTarget),
    deliverableKinds: (deliverableRows ?? []).map((row) => row.kind),
  };
}

export async function deleteSurveyRun(
  runId: string,
  workspaceId?: string,
): Promise<void> {
  if (!runId) return;

  try {
    // 1. First attempt to call the RPC function
    const { data: rpcPaths, error: rpcErr } = await (supabase as unknown as RpcCapableClient).rpc(
      "delete_survey_run",
      { p_run_id: runId },
    );

    let storagePaths: string[] = [];
    if (!rpcErr && Array.isArray(rpcPaths)) {
      storagePaths = rpcPaths
        .map((r) => (typeof r === "string" ? r : (r as { storage_path?: string } | null)?.storage_path))
        .filter((path): path is string => Boolean(path));
    } else {
      // Fallback: query deliverables directly
      const { data: deliverables } = await supabase
        .from("survey_deliverables")
        .select("storage_path")
        .eq("run_id", runId);

      if (deliverables && deliverables.length > 0) {
        storagePaths = deliverables.map((d) => d.storage_path).filter(Boolean);
      }

      // Delete the run from database
      await supabase.from("survey_runs").delete().eq("id", runId);
    }

    // 2. Remove files from storage
    if (storagePaths.length > 0) {
      await supabase.storage.from(BUCKET).remove(storagePaths);
    }

    // 3. Clean up the folder in case any unindexed files were uploaded
    if (workspaceId) {
      try {
        const folderPrefix = `${workspaceId}/${runId}`;
        const { data: files } = await supabase.storage.from(BUCKET).list(folderPrefix);
        if (files && files.length > 0) {
          const filePaths = files
            .filter((f) => f.name && f.id !== null)
            .map((f) => `${folderPrefix}/${f.name}`);
          if (filePaths.length > 0) {
            await supabase.storage.from(BUCKET).remove(filePaths);
          }
        }
      } catch {
        // Ignore folder listing errors
      }
    }
  } catch (err) {
    console.warn("Failed to delete survey run and files:", err);
  }
}

/**
 * Delete all survey runs, targets, deliverables, and storage files associated with a job.
 */
export async function deleteSurveyRunsForJob(
  workspaceId: string,
  jobId: string,
  jobTitle?: string | null,
): Promise<void> {
  if (!workspaceId || !jobId) return;

  try {
    // 1. Call RPC function delete_survey_runs_for_job
    const { data: rpcPaths, error: rpcErr } = await (supabase as unknown as RpcCapableClient).rpc(
      "delete_survey_runs_for_job",
      {
        p_workspace_id: workspaceId,
        p_job_id: jobId,
        p_client_name: jobTitle?.trim() || null,
      },
    );

    let storagePaths: string[] = [];
    let runIds: string[] = [];

    if (!rpcErr && Array.isArray(rpcPaths)) {
      storagePaths = rpcPaths
        .map((r) => (typeof r === "string" ? r : (r as { storage_path?: string } | null)?.storage_path))
        .filter((path): path is string => Boolean(path));
    } else {
      // Fallback: directly find runs matching job_id, project_id, or client_name
      let query = supabase
        .from("survey_runs")
        .select("id")
        .eq("workspace_id", workspaceId);

      if (jobTitle && jobTitle.trim()) {
        query = query.or(
          `job_id.eq.${jobId},project_id.eq.${jobId},client_name.eq.${jobTitle.trim()}`,
        );
      } else {
        query = query.or(`job_id.eq.${jobId},project_id.eq.${jobId}`);
      }

      const { data: matchedRuns } = await query;
      if (matchedRuns && matchedRuns.length > 0) {
        runIds = matchedRuns.map((r) => r.id);

        const { data: deliverables } = await supabase
          .from("survey_deliverables")
          .select("storage_path")
          .in("run_id", runIds);

        if (deliverables) {
          storagePaths = deliverables
            .map((d) => d.storage_path)
            .filter(Boolean);
        }

        // Delete survey runs
        await supabase.from("survey_runs").delete().in("id", runIds);
      }
    }

    // 2. Remove deliverables files from bucket
    if (storagePaths.length > 0) {
      await supabase.storage.from(BUCKET).remove(storagePaths);
    }

    // 3. For any matched runs, ensure their folder is completely empty
    for (const runId of runIds) {
      try {
        const folderPrefix = `${workspaceId}/${runId}`;
        const { data: extraFiles } = await supabase.storage.from(BUCKET).list(folderPrefix);
        if (extraFiles && extraFiles.length > 0) {
          const extraPaths = extraFiles
            .filter((f) => f.name && f.id !== null)
            .map((f) => `${folderPrefix}/${f.name}`);
          if (extraPaths.length > 0) {
            await supabase.storage.from(BUCKET).remove(extraPaths);
          }
        }
      } catch {
        // Ignore folder listing errors
      }
    }
  } catch (err) {
    console.warn("Failed to delete survey runs for job:", err);
  }
}


/** One field-verified outcome in the validation ledger (see eo_outcomes). */
export interface SurveyOutcomeInput {
  workspaceId: string;
  category: SurveyCategory;
  latitude: number;
  longitude: number;
  observed: boolean;
  kind?: string;
  predictedPositive?: boolean | null;
  predicted?: Record<string, unknown> | null;
  source?: string;
  surveyRunId?: string | null;
  notes?: string | null;
}

/**
 * Record one field outcome against a screening prediction.
 *
 * This is the calibration loop: aggregated hit-rates per category are what
 * eventually let a score carry a measured accuracy. Rows are inserted by
 * the signed-in member (RLS requires created_by = auth.uid()) and are
 * immutable by policy once written.
 */
export async function recordSurveyOutcome(input: SurveyOutcomeInput): Promise<EoOutcomeRow> {
  const { data: userData } = await supabase.auth.getUser();
  const userId = userData?.user?.id;
  if (!userId) throw new Error("Sign in to record a field outcome.");
  const { data, error } = await supabase
    .from("eo_outcomes")
    .insert({
      workspace_id: input.workspaceId,
      survey_run_id: input.surveyRunId ?? null,
      created_by: userId,
      category: input.category,
      kind: input.kind ?? "field_outcome",
      latitude: input.latitude,
      longitude: input.longitude,
      observed: input.observed,
      predicted_positive: input.predictedPositive ?? null,
      predicted: (input.predicted ?? null) as never,
      source: input.source ?? "field",
      notes: input.notes ?? null,
    })
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

export async function listSurveyOutcomes(
  workspaceId: string,
  category?: SurveyCategory,
  limit = 200,
): Promise<EoOutcomeRow[]> {
  let query = supabase
    .from("eo_outcomes")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (category) query = query.eq("category", category);
  const { data, error } = await query;
  if (error) throw error;
  return data ?? [];
}
