/**
 * Client for the Earth Observation engine.
 *
 * The engine is a service over HTTP (`apps/engine-rs`), and it runs in a Docker
 * container on the analyst's own machine: the desktop shell starts that
 * container and tells this client which loopback port it answers on and what
 * token it was given. A browser has no container and no shell, which is why the
 * Sandbox page does not exist there.
 *
 * Credentials, in the order the class applies them:
 *  - the container's token, handed over by the shell (the Sandbox's own case);
 *  - otherwise the caller's session (`tokenSource`), which is a Supabase access
 *    token the engine verifies against the project's published keys.
 *
 * With neither, everything reports `null` and the workbench says the engine is
 * unavailable instead of pretending.
 */

import { engineWorkspaceId } from "@/lib/activeWorkspace";
import { invokeShell, isTauri, loadEvent } from "@/lib/desktop/tauri";
import type {
  AlignRequest,
  CompositeRequest,
  CoverageInfo,
  DeltaRequest,
  DeriveRequest,
  EngineHealth,
  FileDirectory,
  EngineStatus,
  FileArtifact,
  JobInfo,
  LayerInfo,
  LayerStats,
  MosaicRequest,
  OutcomeRecord,
  OutcomeSummary,
  FetchOptions,
  ReportRequest,
  RunOptions,
  RunSummary,
  SiteTable,
  SourceRegistry,
  TimeSeries,
  WeightPreset,
  WeightSets,
} from "./types";

/** One entry of FastAPI's 422 `detail` list. */
interface ValidationDetail {
  loc?: unknown[];
  msg?: string;
}

/**
 * A sentence for whatever the engine put in `detail`.
 *
 * FastAPI answers a rejected body with `{"detail": [{"loc": [...], "msg":
 * "..."}]}` — a list of objects, which interpolating straight into a message
 * printed as "[object Object]". The field path and the message are what the
 * operator needs, so both are kept and the rest is dropped.
 */
export function describeEngineError(detail: unknown): string {
  if (typeof detail === "string") return detail.trim();
  if (!Array.isArray(detail)) return "";

  const parts = detail
    .map((item) => {
      if (typeof item === "string") return item;
      if (!item || typeof item !== "object") return "";
      const { loc, msg } = item as ValidationDetail;
      const field = Array.isArray(loc)
        ? loc
            .filter(
              (part) =>
                typeof part !== "string" ||
                !["body", "query", "path"].includes(part),
            )
            .join(".")
        : "";
      const message =
        typeof msg === "string" ? msg.replace(/^Input /, "") : "is invalid";
      return field ? `${field}: ${message}` : message;
    })
    .filter(Boolean);

  return parts.join("; ");
}

export interface WaterRunResult {
  category: string;
  output: string;
  width: number;
  height: number;
  valid_pixels: number;
  min: number;
  mean: number;
  max: number;
  weights: Record<string, number>;
  limitations: string;
}

export interface EngineConnection {
  port?: number;
  baseUrl?: string;
  token?: string;
}

/**
 * Where a request's credential comes from when the caller did not supply one.
 *
 * The web app passes the signed-in user's Supabase access token, so the engine
 * sees who is asking rather than sharing one password. It is a function because
 * the token expires: supabase-js refreshes it, and reading it per request is
 * what keeps a long survey from failing mid-run.
 */
export type EngineTokenSource = () => Promise<string | null>;

/**
 * What the desktop shell says about the engine it runs.
 *
 * The Sandbox is a desktop feature: the shell pulls the image, starts the
 * container on this machine and hands the page a port and a token. There is no
 * hosted engine and no fallback to one.
 */
export interface EngineHostStatus {
  docker: boolean;
  /** Which container runtime the shell drives: "kiri", "docker", or "none". */
  runtime?: string | null;
  running: boolean;
  port: number | null;
  token: string | null;
  image: string;
  error: string | null;
}

/** What the shell knows, without starting anything. Null outside the shell. */
export async function desktopEngineStatus(): Promise<EngineHostStatus | null> {
  if (!isTauri()) return null;
  return invokeShell<EngineHostStatus>("engine_status").catch(() => null);
}

/**
 * Compile and run a workspace script through the desktop shell.
 *
 * The shell builds `scripts/<name>.rs` with the host's rustc and runs the
 * binary with the workspace as cwd (the engine container stays toolchain-
 * free), streaming output as `sandbox://script-log` events — forwarded here
 * to the console log.
 */
export async function runScript(
  path: string,
  onLog: (line: string) => void,
): Promise<string> {
  if (!isTauri()) throw new Error("scripts run in the desktop app, which has the Rust toolchain host");
  const { listen } = await loadEvent();
  const unlisten = await listen<string>("sandbox://script-log", (event) => onLog(event.payload));
  try {
    const summary = await invokeShell<string>("sandbox_run_script", {
      path,
      // The editor saves into the active workspace (X-Workspace-Id); the shell
      // must compile/run from that same workspace root, not always "default".
      workspace: engineWorkspaceId(),
    });
    return summary ?? `${path} ran`;
  } finally {
    void unlisten();
  }
}

/** Ask the shell to start (or reuse) the engine container, without connecting. */
export async function startEngineContainer(): Promise<EngineHostStatus | null> {
  if (!isTauri()) return null;
  return invokeShell<EngineHostStatus>("engine_start");
}

/** Ask the shell to stop the engine container. False when the call failed. */
export async function stopEngineContainer(): Promise<boolean> {
  if (!isTauri()) return false;
  return invokeShell<void>("engine_stop").then(() => true).catch(() => false);
}

/** One CPU/memory snapshot of the engine container. Null when it is down. */
export interface EngineStats {
  cpu_percent: number;
  memory_bytes: number;
  memory_limit: number;
}

export async function desktopEngineStats(): Promise<EngineStats | null> {
  if (!isTauri()) return null;
  return invokeShell<EngineStats | null>("engine_stats").catch(() => null);
}

/**
 * Ask the shell to have the engine running, and return where it answers.
 *
 * The shell pulls the image when it is missing, starts the container on a free
 * loopback port with a token kept beside its workspace, and waits for `/health`
 * — so the first call is slow (a pull) and later ones are quick. A shell
 * without Docker throws with the sentence the page shows; a browser has no
 * shell and no engine, and returns null rather than pretending.
 */
export async function connectEngine(
  onLog: (line: string) => void,
): Promise<EngineConnection | null> {
  if (!isTauri()) return null;
  // The shell streams image-pull progress as events while it works; forward
  // them to the console log so a first start shows live lines, not a freeze.
  const { listen } = await loadEvent();
  const unlisten = await listen<{ image: string; status: string }>(
    "engine://pull-progress",
    (event) => {
      const { image, status } = event.payload;
      if (status) onLog(`pull ${image}: ${status}`);
    },
  );
  try {
    return await startEngine(onLog);
  } finally {
    void unlisten();
  }
}

async function startEngine(
  onLog: (line: string) => void,
): Promise<EngineConnection | null> {
  const status = await invokeShell<EngineHostStatus>("engine_start");
  if (!status) {
    throw new Error(
      "the desktop shell did not answer; restart the app and try again",
    );
  }
  if (!status.running || !status.port) {
    throw new Error(status.error ?? "the engine container did not start");
  }
  onLog(
    `engine: ${status.image} · 127.0.0.1:${status.port} · one capped container on this machine via ${status.runtime ?? "docker"}`,
  );
  return { port: status.port, token: status.token ?? undefined };
}

export interface TileOptions {
  band?: string;
  vmin?: number | null;
  vmax?: number | null;
}

/** Configured-or-not for one engine secret; the value never leaves the engine. */
export interface SecretStatus {
  configured: boolean;
  source: "none" | "saved" | "environment";
}

/** The engine secrets a workspace can set from Settings → Secrets. */
export type EngineSecretKey = "sliderule_api_key" | "earthdata_token";

export interface SecretsReport {
  secrets: Record<string, SecretStatus>;
}

/** A geodetic source the engine implements (satellite measurement, not imagery). */
export interface GeodeticSource {
  id: string;
  label: string;
  provider: string;
  resolution: string;
  revisit: string;
  cross_checks: string;
}

/** `/geodetic` — satellite readings for the engine's current AOI. */
export interface GeodeticResponse {
  aoi: { lat: number; lon: number; half_deg: number };
  /** The overlays the engine recognised in the request. */
  overlays: GeodeticSource[];
  /** Requested ids the engine does not implement. */
  unknown: string[];
  readings: Record<string, unknown>[];
}

/** The four domains a ready-made method can belong to. */
export type MethodDomain = "minerals" | "water" | "soil" | "hazard";

/**
 * What a method needs before it can run.
 *
 * `dem`, `landcover` and `composite` name the catalogue product the method
 * wants — not merely "a DEM" — while `optical` lists products any one of which
 * will do. `requires` is everything that is not a layer at all (an AOI, a cell
 * size), because those are the checks no filename can answer.
 */
export interface MethodNeeds {
  dem?: string;
  landcover?: string;
  optical?: string[];
  composite?: string;
  requires?: { label: string; key: string }[];
}

/** One row of `GET /methods`: enough to list a method, not to run it. */
export interface MethodSummary {
  id: string;
  title: string;
  summary: string;
  needs: MethodNeeds;
  limitations: string;
  /** How many criteria carry a weight — the row's one number. */
  criterionCount: number;
}

export interface MethodDomainGroup {
  domain: MethodDomain;
  label: string;
  methods: MethodSummary[];
}

/** `GET /methods` — the engine's roster, grouped by domain. */
export interface MethodCatalogue {
  version: string;
  domains: MethodDomainGroup[];
}

/**
 * One criterion: how one layer becomes the 0-1 surface its weight multiplies.
 *
 * `keep` holds the class values a `class` criterion keeps, and is empty for the
 * functions that do not threshold by class; `params` are that function's own
 * scalars, already number-checked by the engine at load.
 */
export interface MethodCriterion {
  key: string;
  source: string;
  fn: string;
  direction: "benefit" | "cost";
  params: Record<string, number>;
  /** The class values a `class` criterion keeps. */
  keep: number[];
  /** The class values it cuts — how a constraint is written. */
  exclude?: number[];
  /** `"key"` means only a layer naming this criterion will do. */
  match?: "key" | "source";
}

/** A condition the method imposes on the run. The operator cannot choose it. */
export interface MethodConstraint {
  name: string;
  source: string;
  /** The mask's own function and parameters, when the engine spells them out. */
  fn?: string;
  params?: Record<string, number>;
  keep?: number[];
  /** The class values this mask cuts — the list the card shows. */
  exclude?: number[];
}

/** `GET /methods/{id}` — the method's whole card, arithmetic included. */
export interface MethodDetail {
  id: string;
  version: string;
  domain: MethodDomain;
  title: string;
  summary: string;
  criteria: MethodCriterion[];
  constraints: MethodConstraint[];
  weights: Record<string, number>;
  needs: MethodNeeds;
  limitations: string;
  /** The reviewer's note: who checked this calibration, and when. */
  review: string;
}

/** One input row of the plan: is there a layer for it in this workspace? */
export interface MethodPlanInput {
  key: string;
  source: string;
  present: boolean;
  layer: string | null;
}

export interface MethodPlanConstraint {
  name: string;
  source: string;
  present: boolean;
  layer: string | null;
}

/**
 * Evidence the engine cannot derive: a prepared raster (lineament density, a
 * rainfall mean, an NDVI) or something that is not a layer at all.
 *
 * These are read from `data/external`, so `present` turns true once the operator
 * has put the file there — or once the card has produced it and copied it across.
 */
export interface MethodPlanRequirement {
  label: string;
  key: string;
  present: boolean;
  /** The `data/external` file that answers it, when one does. */
  layer: string | null;
}

/**
 * `GET /methods/{id}/plan` — what this workspace already holds for the method.
 *
 * The match is made on filenames, so a plan can say "there is a DEM here"; it
 * cannot say the DEM is in the right projection. That is why a plan being ready
 * is a necessary condition for a run, not a guarantee of one.
 */
export interface MethodPlan {
  ready: boolean;
  /** Input keys with no layer behind them, in the method's own order. */
  missing: string[];
  inputs: MethodPlanInput[];
  constraints: MethodPlanConstraint[];
  requires: MethodPlanRequirement[];
}

/** The surface's own score distribution: what was scored, and what was not. */
export interface MethodScoreSummary {
  min: number;
  max: number;
  mean: number;
  scored: number;
  /** Pixels a constraint cut out of the surface. */
  excluded: number;
  /** Pixels with a hole in at least one criterion, so they carry no score.
   * Scored, excluded and absent always add up to the grid. */
  absent: number;
}

export interface MethodCriterionScore {
  key: string;
  /** How the criterion turned its layer into a surface, e.g. `sigmoid`. */
  function?: string;
  params?: Record<string, number>;
  weight: number;
  min: number;
  mean: number;
  max: number;
}

/** `POST /methods/{id}/run` — the surface, and everything needed to read it. */
export interface MethodRunResult {
  output: string;
  methodId: string;
  methodVersion: string;
  /** The JSON written beside the raster: this run's weights, inputs, versions. */
  sidecar: string;
  scores: MethodScoreSummary;
  criteria: MethodCriterionScore[];
  constraints: string[];
  limitations: string;
  /** Present when the run was asked for a weights-sensitivity band. */
  spreadOutput?: string | null;
  spread?: MethodSpreadSummary | null;
}

/**
 * `POST /methods/{id}/run` with `spread: true` — how far the surface moves when
 * the calibrated weights are nudged by a tenth, per pixel.
 */
export interface MethodSpreadSummary {
  min: number;
  max: number;
  mean: number;
  /** How many weight sets were compared. */
  perturbed: number;
}

export class EngineApi {
  readonly baseUrl: string;
  private readonly token?: string;
  private readonly tokenSource?: EngineTokenSource;
  /** The credential last sent, for the URL builders that cannot be async. */
  private lastToken?: string;

  constructor(
    port?: number,
    options: {
      baseUrl?: string;
      token?: string;
      tokenSource?: EngineTokenSource;
    } = {},
  ) {
    this.baseUrl = (options.baseUrl ?? `http://127.0.0.1:${port ?? 0}`).replace(
      /\/$/,
      "",
    );
    this.token = options.token || undefined;
    this.tokenSource = options.tokenSource;
  }

  private async credential(): Promise<string | undefined> {
    // An explicit token wins: on the desktop somebody typed it deliberately.
    if (this.token) return this.token;
    if (!this.tokenSource) return undefined;
    try {
      const fresh = await this.tokenSource();
      if (fresh) this.lastToken = fresh;
      return fresh ?? this.lastToken;
    } catch {
      // Storage unreadable: the last token we saw is still the best guess, and
      // a 401 says so honestly instead of the request never leaving.
      return this.lastToken;
    }
  }

  /**
   * The credential for URLs something else fetches (`<img>`, EventSource,
   * `<a download>`) -- those cannot set a header, so it travels in the query.
   * Synchronous by necessity, hence the remembered value.
   */
  private urlToken(): string | undefined {
    return this.token ?? this.lastToken;
  }

  private async _fetch(url: string, init?: RequestInit): Promise<Response> {
    const headers = new Headers(init?.headers);
    const token = await this.credential();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    // Which workspace's folders this request is about. The engine checks the
    // membership itself; sending it keeps a multi-workspace account from
    // fetching into one workspace and reading from another.
    const workspaceId = engineWorkspaceId();
    if (workspaceId && !headers.has("X-Workspace-Id")) {
      headers.set("X-Workspace-Id", workspaceId);
    }
    return fetch(url, { ...init, headers });
  }

  /** Read the engine's own reason out of a failed response, if it gave one. */
  private async failure(path: string, response: Response): Promise<Error> {
    let detail = "";
    try {
      const payload = (await response.json()) as { detail?: unknown };
      detail = describeEngineError(payload?.detail);
    } catch {
      // A body that is not JSON says nothing more than the status does.
    }
    const reason = detail || response.statusText;
    return new Error(
      `${path} → HTTP ${response.status}${reason ? ` — ${reason}` : ""}`,
    );
  }

  private async get<T>(path: string): Promise<T> {
    const response = await this._fetch(`${this.baseUrl}${path}`);
    if (!response.ok) throw await this.failure(path, response);
    return (await response.json()) as T;
  }

  private async post<T>(path: string, body?: unknown): Promise<T> {
    const response = await this._fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    if (!response.ok) throw await this.failure(path, response);
    return (await response.json()) as T;
  }

  health(): Promise<EngineHealth> {
    return this.get<EngineHealth>("/health");
  }

  layers(): Promise<LayerInfo[]> {
    return this.get<LayerInfo[]>("/layers");
  }

  sources(): Promise<SourceRegistry> {
    return this.get<SourceRegistry>("/sources");
  }

  presets(): Promise<WeightPreset[]> {
    return this.get<WeightPreset[]>("/presets");
  }

  coverage(lat: number, lon: number, halfDeg = 0.12): Promise<CoverageInfo> {
    return this.get<CoverageInfo>(
      `/coverage?lat=${lat}&lon=${lon}&half_deg=${halfDeg}`,
    );
  }

  constraints(): Promise<{
    options: Record<string, string[]>;
    active: Record<string, string[]>;
  }> {
    return this.get("/constraints");
  }

  status(): Promise<EngineStatus> {
    return this.get<EngineStatus>("/status");
  }

  weights(): Promise<WeightSets> {
    return this.get<WeightSets>("/weights");
  }

  setWeights(weights: WeightSets): Promise<WeightSets> {
    return this.post<WeightSets>("/weights", { weights });
  }

  stats(layerId: string, band?: string): Promise<LayerStats> {
    return this.layerStats(layerId, band ? { band } : undefined);
  }

  /**
   * Statistics for one layer: `band` picks the band, `cmap` asks for a stretch
   * suited to that colormap, and `aoi: true` restricts the stats to the current
   * AOI. The query carries `aoi=true` only when it is set, never `aoi=false`.
   */
  layerStats(
    id: string,
    options?: { cmap?: string; band?: string; aoi?: boolean },
  ): Promise<LayerStats> {
    const query = new URLSearchParams();
    if (options?.cmap) query.set("cmap", options.cmap);
    if (options?.band) query.set("band", options.band);
    if (options?.aoi === true) query.set("aoi", "true");
    const suffix = query.toString();
    return this.get<LayerStats>(
      `/layers/${encodeURIComponent(id)}/stats${suffix ? `?${suffix}` : ""}`,
    );
  }

  sites(): Promise<SiteTable[]> {
    return this.get<SiteTable[]>("/sites");
  }

  /**
   * The files in one engine folder. `out` is what the workbench produced,
   * `raw` is what a fetch downloaded — the inputs a survey actually read.
   */
  files(directory: FileDirectory = "out"): Promise<FileArtifact[]> {
    return this.get<FileArtifact[]>(
      `/files?dir=${encodeURIComponent(directory)}`,
    );
  }

  /** Bring one archived file back into the folder the engine reads. */
  restoreArtifact(
    path: string,
  ): Promise<{ name: string; path: string; bytes: number }> {
    return this.post<{ name: string; path: string; bytes: number }>(
      "/artifacts/restore",
      { path },
    );
  }

  async identify(
    layerIds: string[],
    lat: number,
    lon: number,
  ): Promise<import("./types").IdentifyResult[]> {
    const query = `layers=${encodeURIComponent(layerIds.join(","))}&lat=${lat}&lon=${lon}`;
    return this.get<import("./types").IdentifyResult[]>(`/identify?${query}`);
  }

  /**
   * The overpasses this AOI has in a season, clearest first.
   *
   * The one route that makes a date picker honest: it returns dates that exist.
   */
  scenes(year: number, window: string): Promise<import("./types").SceneList> {
    return this.get<import("./types").SceneList>(
      `/scenes?year=${year}&window=${encodeURIComponent(window)}`,
    );
  }

  /**
   * Bring in exactly the layers named, and nothing else.
   *
   * The engine rejects a request that names no layer, so there is no "fetch
   * everything" shape to fall into by accident.
   */
  fetch(layers: string[], options: FetchOptions = {}): Promise<JobInfo> {
    return this.post<JobInfo>("/fetch", {
      mode: options.mode ?? "missing",
      force: options.force ?? false,
      layers,
      ...(options.sources ? { sources: options.sources } : {}),
      ...(options.composite ? { composite: options.composite } : {}),
      ...(options.date ? { date: options.date } : {}),
      ...(options.maxCloud === undefined || options.maxCloud === null
        ? {}
        : { maxCloud: options.maxCloud }),
      ...(options.bands && options.bands.length ? { bands: options.bands } : {}),
    });
  }

  /** One prepared-raster weighted overlay (any catalogue category). */
  runOverlay(
    category: string,
    inputs: Record<string, string>,
    weights: Record<string, number>,
  ): Promise<WaterRunResult> {
    return this.post<WaterRunResult>("/run", { category, inputs, weights });
  }

  runWater(inputs: Record<string, string>, weights: Record<string, number>): Promise<WaterRunResult> {
    return this.runOverlay("water", inputs, weights);
  }

  run(
    categories: string[],
    weights: WeightSets,
    options?: RunOptions,
  ): Promise<JobInfo> {
    return this.post<JobInfo>("/run", { categories, weights, ...options });
  }

  dossier(): Promise<JobInfo> {
    return this.post<JobInfo>("/dossier");
  }

  /** Compute a spectral index (NDVI, NDWI, NDBI) over the current AOI. */
  /**
   * Compute one index. `mask` (default true) drops the pixels the Sentinel-2
   * scene classification marks as cloud, shadow or snow: an index through a
   * cloud is a number about the cloud.
   */
  indices(index: "ndvi" | "ndwi" | "ndbi", out?: string, mask = true): Promise<JobInfo> {
    return this.post<JobInfo>("/indices", { index, out: out ?? null, mask });
  }

  /**
   * POST /delta — the difference between two layers, `a − b`, written as a
   * GeoTIFF. The pixels either layer did not measure stay NoData.
   */
  delta(body: DeltaRequest): Promise<JobInfo> {
    return this.post<JobInfo>("/delta", body);
  }

  /**
   * POST /composite — a per-pixel median over the overpasses already fetched,
   * written into `data/raw/sentinel-2/<label>/`.
   */
  composite(body: CompositeRequest): Promise<JobInfo> {
    return this.post<JobInfo>("/composite", body);
  }

  /**
   * GET /timeseries — one point, every overpass the workspace holds. `band` is
   * `ndvi` (the default) or a fetched band file name.
   */
  timeseries(
    lat: number,
    lon: number,
    band = "ndvi",
  ): Promise<TimeSeries> {
    const query = `lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}&band=${encodeURIComponent(band)}`;
    return this.get<TimeSeries>(`/timeseries?${query}`);
  }

  /** GET /runs — the runs this workspace has made, newest first. */
  runs(): Promise<{ runs: RunSummary[] }> {
    return this.get<{ runs: RunSummary[] }>("/runs");
  }

  /**
   * GET /basemap.png — the workspace DEM as shaded relief, so the map still has
   * a picture of the ground when the tile services are unreachable.
   */
  basemapUrl(id?: string): string {
    const query = id ? `?id=${encodeURIComponent(id)}` : "";
    return this.withUrlCredentials(`${this.baseUrl}/basemap.png${query}`);
  }

  /** Clip one layer to the current AOI; `out` names the output file. */
  clipLayer(id: string, out?: string): Promise<JobInfo> {
    return this.post<JobInfo>("/layers/clip", { id, out: out ?? null });
  }

  /**
   * Put one layer on another's grid — or on the AOI grid.
   *
   * A fetch brings each coverage back at what it publishes at, so two rasters
   * of one AOI are rarely the same grid. Everything else here reads one grid;
   * this is how the operator makes that true, and the job log says exactly what
   * was resampled and how.
   */
  align(body: AlignRequest): Promise<JobInfo> {
    return this.post<JobInfo>("/align", body);
  }

  /** Merge at least two tiles of one product onto a single grid. */
  mosaic(body: MosaicRequest): Promise<JobInfo> {
    return this.post<JobInfo>("/mosaic", body);
  }

  /**
   * Derive the evidence a method reads: slope, aspect, hillshade, TPI or NDVI.
   *
   * The engine's default target is `data/external`, which is the folder a
   * method's plan looks in — that is the point of the tool.
   */
  derive(body: DeriveRequest): Promise<JobInfo> {
    return this.post<JobInfo>("/derive", body);
  }

  /** Write the print-ready field report; the engine stamps its name. */
  report(body: ReportRequest = {}): Promise<JobInfo> {
    return this.post<JobInfo>("/report", body);
  }

  /** The engine's job history, newest first. */
  listJobs(): Promise<JobInfo[]> {
    return this.get<JobInfo[]>("/jobs");
  }

  /**
   * Which geodetic credentials this engine holds.
   *
   * Configured/source only: the engine never returns a secret value, so this is
   * safe to call from the workbench on connect.
   */
  secrets(): Promise<SecretsReport> {
    return this.get<SecretsReport>("/settings/secrets");
  }

  /** Save (or clear, with an empty string) one or both geodetic credentials. */
  setSecrets(
    payload: Partial<Record<EngineSecretKey, string>>,
  ): Promise<SecretsReport> {
    return this.post<SecretsReport>("/settings/secrets", payload);
  }

  /**
   * Satellite geodetic readings for the current AOI.
   *
   * Same engine code path as a survey run's overlays, so the sandbox sidebar and the
   * report cannot show different numbers for one AOI.
   */
  geodetic(overlays: readonly string[]): Promise<GeodeticResponse> {
    const query = overlays.length
      ? `?overlays=${encodeURIComponent(overlays.join(","))}`
      : "";
    return this.get<GeodeticResponse>(`/geodetic${query}`);
  }

  /**
   * The ready-made analyses this engine provides, grouped by domain.
   *
   * A method is data the engine ships, not a code path: its criteria, weights
   * and constraints are all in the reply, which is why the catalogue is read
   * once and the detail once per selection rather than guessed at here.
   */
  methods(): Promise<MethodCatalogue> {
    return this.get<MethodCatalogue>("/methods");
  }

  /** One method's whole card: criteria, weights, constraints, limitations. */
  method(id: string): Promise<MethodDetail> {
    return this.get<MethodDetail>(`/methods/${encodeURIComponent(id)}`);
  }

  /** What this workspace already holds for the method, and what it is short of. */
  planMethod(id: string): Promise<MethodPlan> {
    return this.get<MethodPlan>(`/methods/${encodeURIComponent(id)}/plan`);
  }

  /**
   * Run the method over the current AOI.
   *
   * `weights` re-calibrates the run from the operator's edits; omitted, the
   * engine uses the method's own calibration and exactly the inputs the plan
   * found. The engine refuses a set that does not add up to 1 — a method whose
   * weights do not is a different method — so the panel checks the total before
   * sending rather than reading the refusal back as an error.
   */
  runMethod(
    id: string,
    weights?: Record<string, number>,
    spread = false,
  ): Promise<MethodRunResult> {
    const body: Record<string, unknown> = {};
    if (weights) body.weights = weights;
    if (spread) body.spread = true;
    return this.post<MethodRunResult>(
      `/methods/${encodeURIComponent(id)}/run`,
      body,
    );
  }

  /** `/ws` — one folder of the sandbox workspace, as the file manager browses it. */
  workspace(path = ""): Promise<import("./types").WorkspaceListing> {
    return this.get<import("./types").WorkspaceListing>(
      `/ws?path=${encodeURIComponent(path)}`,
    );
  }

  /**
   * The download URL for an entry in the workspace. Token in the query, the
   * way the tile URLs do it: a plain `<a download>` cannot send a header.
   */
  workspaceDownloadUrl(path: string): string {
    const query = new URLSearchParams({ path });
    const token = this.urlToken();
    if (token) query.set("token", token);
    const workspace = engineWorkspaceId();
    if (workspace && workspace !== "default") query.set("workspace", workspace);
    return `${this.baseUrl}/ws/download?${query.toString()}`;
  }

  /**
   * The whole workspace — or one folder of it — as a ZIP.
   *
   * Built the same way the other URLs something else fetches are: the
   * credential travels in the query, because an `<a href>` cannot set a header,
   * and the engine sets the file name with `Content-Disposition`.
   */
  archiveUrl(path = ""): string {
    return this.withUrlCredentials(
      `${this.baseUrl}/ws/archive?path=${encodeURIComponent(path)}`,
    );
  }

  newWorkspaceFolder(path: string): Promise<unknown> {
    return this.post("/ws/folder", { path });
  }

  renameWorkspaceEntry(path: string, name: string): Promise<unknown> {
    return this.post("/ws/rename", { path, name });
  }

  async deleteWorkspaceEntry(
    path: string,
    recursive = false,
  ): Promise<unknown> {
    const query = new URLSearchParams({ path });
    if (recursive) query.set("recursive", "true");
    const target = `/ws?${query.toString()}`;
    const response = await this._fetch(`${this.baseUrl}${target}`, {
      method: "DELETE",
    });
    if (!response.ok) throw await this.failure(target, response);
    return response.json();
  }

  async uploadWorkspaceFile(path: string, file: File): Promise<unknown> {
    const form = new FormData();
    form.append("file", file);
    const target = `/ws/upload?path=${encodeURIComponent(path)}`;
    const response = await this._fetch(`${this.baseUrl}${target}`, {
      method: "POST",
      body: form,
    });
    if (!response.ok) throw await this.failure(target, response);
    return response.json();
  }

  /** Move an entry into another workspace folder; it keeps its name. */
  moveWorkspaceEntry(path: string, to: string): Promise<unknown> {
    return this.post("/ws/move", { path, to });
  }

  /** Copy an entry, or a folder with its tree, into another workspace folder. */
  copyWorkspaceEntry(path: string, to: string): Promise<unknown> {
    return this.post("/ws/copy", { path, to });
  }

  /** One workspace folder's entries, POSIX paths, dirs first. */
  listWorkspaceDir(dir: string): Promise<import("./types").WorkspaceListing> {
    return this.get<import("./types").WorkspaceListing>(
      `/ws?path=${encodeURIComponent(dir)}`,
    );
  }

  /** A file's text, for the editor and the preview pane. */
  readWorkspaceText(path: string): Promise<import("./types").WorkspaceText> {
    return this.get<import("./types").WorkspaceText>(
      `/ws/text?path=${encodeURIComponent(path)}`,
    );
  }

  /** Make a new text file in the folder named by its path. */
  createWorkspaceText(path: string, text = ""): Promise<unknown> {
    return this.post("/ws/text", { path, text });
  }

  /** Save over an existing text file — never creates one. */
  async saveWorkspaceText(path: string, text: string): Promise<unknown> {
    const response = await this._fetch(`${this.baseUrl}/ws/text`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, text }),
    });
    if (!response.ok) throw await this.failure("/ws/text", response);
    return response.json();
  }

  async uploadRaster(file: File): Promise<unknown> {
    const form = new FormData();
    form.append("file", file);
    const response = await this._fetch(`${this.baseUrl}/layers/upload`, {
      method: "POST",
      body: form,
    });
    if (!response.ok) throw await this.failure("/layers/upload", response);
    return response.json();
  }

  async deleteLayer(layerId: string): Promise<unknown> {
    const response = await this._fetch(
      `${this.baseUrl}/layers/${encodeURIComponent(layerId)}`,
      {
        method: "DELETE",
      },
    );
    if (!response.ok) throw await this.failure("DELETE layer", response);
    return response.json();
  }

  setTarget(payload: {
    lat: number;
    lon: number;
    half_deg: number;
    client: string;
    polygon?: Array<[number, number]> | null;
  }): Promise<unknown> {
    return this.post("/target", payload);
  }

  clearCache(
    target: "raw" | "outputs",
  ): Promise<{ target: string; files_removed: number; bytes_freed: number }> {
    return this.post("/cache/clear", { target });
  }

  recordOutcome(outcome: OutcomeRecord): Promise<unknown> {
    return this.post("/outcomes", outcome);
  }

  outcomes(
    category?: string,
  ): Promise<{ records: OutcomeRecord[]; summary: OutcomeSummary }> {
    const query = category ? `?category=${encodeURIComponent(category)}` : "";
    return this.get(`/outcomes${query}`);
  }

  fileUrl(name: string, directory: FileDirectory = "out"): string {
    const folder =
      directory === "out" ? "" : `?dir=${encodeURIComponent(directory)}`;
    return this.withUrlCredentials(
      `${this.baseUrl}/files/${encodeURIComponent(name)}${folder}`,
    );
  }

  /**
   * Append the credentials to a URL something else fetches for us.
   *
   * Tiles and downloads are loaded by `<img>`/`fetch`, and job events by
   * EventSource — none can set headers, so a hosted engine would answer 401
   * and the sandbox would show a blank raster or a dead job stream. The engine
   * accepts `?token=` and `?workspace=` for exactly this reason. In a browser the
   * token is a session token that expires within the hour, not a permanent
   * secret; on the desktop sidecar there is no token and the URL only gains
   * the active workspace id.
   */
  private withUrlCredentials(url: string): string {
    const params: string[] = [];
    const token = this.urlToken();
    if (token) params.push(`token=${encodeURIComponent(token)}`);
    const workspace = engineWorkspaceId();
    if (workspace && workspace !== "default") {
      params.push(`workspace=${encodeURIComponent(workspace)}`);
    }
    if (params.length === 0) return url;
    return `${url}${url.includes("?") ? "&" : "?"}${params.join("&")}`;
  }

  tileUrl(
    layerId: string,
    cmap: string,
    clip: string,
    options: TileOptions = {},
  ): string {
    const params = new URLSearchParams({ cmap, clip });
    if (options.band) params.set("band", options.band);
    if (options.vmin != null) params.set("vmin", String(options.vmin));
    if (options.vmax != null) params.set("vmax", String(options.vmax));
    return this.withUrlCredentials(
      `${this.baseUrl}/tiles/${encodeURIComponent(layerId)}/{z}/{x}/{y}.png?${params.toString()}`,
    );
  }

  rgbTileUrl(
    layerId: string,
    bands: string[] = ["red", "green", "blue"],
  ): string {
    return this.withUrlCredentials(
      `${this.baseUrl}/tiles-rgb/${encodeURIComponent(layerId)}/{z}/{x}/{y}.png?bands=${encodeURIComponent(bands.join(","))}`,
    );
  }

  /** Fetch a saved artifact through the authenticated transport. */
  async downloadFile(name: string): Promise<Blob> {
    const response = await this._fetch(this.fileUrl(name));
    if (!response.ok) {
      let detail = "";
      try {
        const payload = (await response.json()) as { detail?: string };
        detail = payload.detail ? ` — ${payload.detail}` : "";
      } catch {
        detail = ` ${response.statusText}`;
      }
      throw new Error(`/files/${name} → HTTP ${response.status}${detail}`);
    }
    return response.blob();
  }

  /**
   * Watch a job's event stream. Returns a cancel function: the re-subscribe
   * chain (2 s retry on a dropped stream) otherwise outlives the caller.
   * `onDone` fires only on a terminal status (done/error) or when the engine
   * is unreachable — a still-running job is never reported as finished.
   */
  subscribeJob(
    jobId: string,
    handlers: {
      onEvent: (event: import("./types").JobEvent) => void;
      onDone: (error: string | null) => void;
    },
  ): () => void {
    let source: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const open = () => {
      if (cancelled) return;
      const query = new URLSearchParams();
      const token = this.urlToken();
      // URLSearchParams encodes once; encoding by hand would double it.
      if (token) query.set("token", token);
      const workspace = engineWorkspaceId();
      if (workspace && workspace !== "default") query.set("workspace", workspace);
      const queryString = query.toString();
      source = new EventSource(
        `${this.baseUrl}/jobs/${jobId}/events${queryString ? `?${queryString}` : ""}`,
      );
      source.onmessage = (message) => {
        try {
          handlers.onEvent(
            JSON.parse(message.data) as import("./types").JobEvent,
          );
        } catch {
          // Keep the stream alive on a malformed frame.
        }
      };
      source.onerror = () => {
        source?.close();
        source = null;
        void this.get<JobInfo>(`/jobs/${jobId}`)
          .then((job) => {
            if (cancelled) return;
            if (job.status === "done" || job.status === "error") {
              handlers.onDone(job.status === "error" ? job.error : null);
            } else {
              // Transient drop mid-job: keep watching instead of reporting a
              // false finish.
              timer = setTimeout(open, 2000);
            }
          })
          .catch(() => {
            if (!cancelled) handlers.onDone("connection lost");
          });
      };
    };
    open();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      source?.close();
    };
  }
}
