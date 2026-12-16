/**
 * Zustand store for the Sandbox: engine connection, layer inventory and
 * styles, run/fetch/dossier jobs with a live log, sites and artifacts.
 *
 * The store is the single bridge between the layer tree, map canvas, run
 * panel and tables — the operator's actions in one panel are visible in the
 * others without prop drilling. It also carries the layer-acquisition
 * choices (data sources, composite), the drawn AOI polygon, and uploaded
 * vector layers. The sandbox is deliberately category-free: guided survey
 * categories live in the Earth Observation flow, not here.
 */

import { create } from "zustand";
import { engineAccessToken } from "@/lib/auth/engine-token.ts";
import { EngineApi, connectEngine } from "./engineApi";
import { readMirroredSecret } from "@/lib/secrets/mirror";
import { finiteCoordinate, targetProblem } from "./aoiTarget";
import { clampHalfDeg } from "./vectors";
import { DEFAULT_FETCH_SELECTION } from "./types";
import type {
  EngineHealth,
  FetchSelection,
  FileArtifact,
  JobInfo,
  LayerInfo,
  LayerStyle,
  SandboxSession,
  SiteTable,
  SourceRegistry,
  UploadedVector,
  WeightSets,
} from "./types";

const DEFAULT_AOI = { lat: -19.50487, lon: 29.84598, half_deg: 0.12 };

/**
 * Where a Sandbox's state is saved.
 *
 * One slot per project, so opening the Sandbox for one job does not restore the
 * layers and AOI of another. A Sandbox opened outside a project keeps the old
 * global slot, which is what a browser visitor gets.
 */
export function sandboxSessionKey(
  projectId: string | null | undefined,
): string {
  return projectId
    ? `wb:sandbox-session:${projectId}`
    : "wb:sandbox-session-auto";
}

/** Said once, where a job is refused and where the panel explains itself. */
export const NO_AOI_MESSAGE =
  "No AOI yet — set a place first: draw a box on the map, paste a GeoJSON " +
  "geometry, or type coordinates and press Apply target site.";

/**
 * `refused` is the engine answering "who are you?" rather than not answering at
 * all. The two need different words on screen: one is a deployment that will
 * come back, the other is a credential that never will until it is fixed.
 */
export type Connection = "connecting" | "ready" | "offline" | "refused";

/**
 * Endpoints this engine build has already said 501 for, this connection.
 * An older engine answers 501 on every refresh (sites on a pre-tiles
 * build, for one); announcing it each time is spam, so each is said once
 * and then kept silently. Cleared on (re)connect, when a newer engine may
 * be on the other end of the same port.
 */
const announced501 = new Set<string>();

/// Cancels the previous job's SSE chain when a new job starts.
let activeJobCancel: (() => void) | null = null;

/** Sentinel for "the engine's capabilities say this route does not exist". */
const CAPABILITY_ABSENT = "endpoint absent from engine capabilities";

/** Whether an engine failure was a refusal rather than a dead host. */
function refused(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("HTTP 401") || message.includes("HTTP 403");
}

interface WorkbenchState {
  connection: Connection;
  /** The project this Sandbox is a view of, when it was opened from one. */
  projectId: string | null;
  /** Why the last connect attempt failed, in the engine's own words. */
  connectionError: string | null;
  api: EngineApi | null;
  health: EngineHealth | null;
  layers: LayerInfo[];
  /** Operator's layer stacking order (layer ids); unlisted layers keep inventory order at the end. */
  layerOrder: string[];
  styles: Record<string, LayerStyle>;
  weights: WeightSets;
  sites: SiteTable[];
  files: FileArtifact[];
  log: string[];
  /**
   * Where each `log` line came from, index for index.
   *
   * The console needs to answer "what did the script I just ran print?", and the
   * engine's own job chatter is interleaved with it in the one stream. A
   * parallel array keeps `log` a plain `string[]` for every other reader.
   */
  logSources: LogSource[];
  job: JobInfo | null;
  /** Job history from the engine, newest first. */
  jobs: JobInfo[];
  /** The layer the operator compares the selected layer against, if any. */
  compareWith: string | null;
  /** Set by the sites table; the map flies there and clears it. */
  flyTo: { lat: number; lon: number } | null;
  /** A layer the tree should open, scroll to and mark; clears itself. */
  revealLayerId: string | null;
  /** The workspace file manager, and the folder it opens on. */
  fileManagerOpen: boolean;
  fileManagerPath: string;
  sources: SourceRegistry | null;
  /** Layer-acquisition selections shared by the sandbox panel and promote-to-project. */
  runSources: Record<string, string>;
  runComposite: { year: number; window: string };
  /** What every fetch button in the workbench will ask for. */
  runFetch: FetchSelection;
  /** Drawn/uploaded AOI ring ([lon, lat] pairs), or null for a square AOI. */
  aoiPolygon: Array<[number, number]> | null;
  /**
   * Whether the operator has actually set a place yet.
   *
   * The engine always *has* a target -- it ships with one -- so "no AOI" is not
   * a missing coordinate, it is a thing the person in front of the map has not
   * done. Without this flag the sandbox fetched for whatever the target
   * happened to be, and the only clue was a data provider answering 404 for the
   * Gulf of Guinea.
   */
  aoiDefined: boolean;
  vectors: UploadedVector[];

  setProject: (projectId: string | null) => void;

  connect: () => Promise<void>;
  refresh: () => Promise<void>;
  appendLog: (line: string, source?: LogSource) => void;
  styleFor: (id: string) => LayerStyle;
  setStyle: (id: string, patch: Partial<LayerStyle>) => void;
  toggleLayer: (id: string) => void;
  requestFlyTo: (lat: number, lon: number) => void;
  clearFlyTo: () => void;
  reloadLayers: () => Promise<void>;
  revealLayer: (id: string | null) => void;
  openFileManager: (path?: string) => void;
  closeFileManager: () => void;
  setRunSources: (sources: Record<string, string>) => void;
  setRunComposite: (composite: { year: number; window: string }) => void;
  setRunFetch: (selection: FetchSelection) => void;
  setAoiPolygon: (polygon: Array<[number, number]> | null) => void;
  addVector: (vector: UploadedVector) => void;
  removeVector: (id: string) => void;
  /** Move a layer one step in `layerOrder` — the one stacking order there is. */
  reorderLayer: (id: string, direction: "up" | "down") => void;
  setCompareWith: (id: string | null) => void;
  /** Re-read the engine's job history (GET /jobs). Best-effort. */
  loadJobs: () => Promise<void>;
  exportSession: () => SandboxSession;
  importSession: (data: unknown) => Promise<void>;
  resetSandbox: () => Promise<void>;
  /** True while a job submit is in flight, so overlapping calls cannot double-start. */
  startingJob: boolean;
  /**
   * Start a job and stream it into the log. Resolves to the job that was
   * started, or null when nothing was (no engine, one already running, no AOI):
   * a caller that has to act on the finish needs the id, not just the fact.
   */
  startJob: (
    submit: (api: EngineApi) => Promise<JobInfo>,
    title: string,
    options?: { needsAoi?: boolean },
  ) => Promise<JobInfo | null>;
  applyTarget: (payload: {
    lat: number;
    lon: number;
    half_deg: number;
    client: string;
    polygon?: Array<[number, number]> | null;
  }) => Promise<void>;
}

const LOG_LIMIT = 600;

/**
 * Who put a line in the console: the engine (a connect banner, a job's SSE
 * output), a script the operator ran, or the workspace itself (a file moved, a
 * layer hidden). Only "engine" and "script" ever arrive in bulk.
 */
export type LogSource = "engine" | "script" | "ui";

/**
 * Push what Settings → Secrets saved to this sidecar.
 *
 * The cloud row is the workspace's record; the sidecar has no Supabase session,
 * so it gets the values from their localStorage mirrors when the workbench
 * connects. Best-effort: an older sidecar without /settings/secrets, or an
 * environment-only key on the server, still works.
 */
async function pushStoredSecrets(api: EngineApi): Promise<void> {
  const sliderule = readMirroredSecret("sliderule_api_key");
  const earthdata = readMirroredSecret("earthdata_token");
  if (!sliderule && !earthdata) return;
  try {
    await api.setSecrets({
      ...(sliderule ? { sliderule_api_key: sliderule } : {}),
      ...(earthdata ? { earthdata_token: earthdata } : {}),
    });
  } catch {
    /* best-effort, as above */
  }
}

export const useWorkbenchStore = create<WorkbenchState>((set, get) => ({
  connection: "connecting",
  connectionError: null,
  projectId: null,
  api: null,
  health: null,
  layers: [],
  layerOrder: [],
  styles: {},
  weights: {},
  sites: [],
  files: [],
  log: [],
  logSources: [],
  job: null,
  jobs: [],
  compareWith: null,
  flyTo: null,
  revealLayerId: null,
  fileManagerOpen: false,
  fileManagerPath: "",
  sources: null,
  runSources: {},
  runComposite: { year: 2023, window: "annual" },
  runFetch: DEFAULT_FETCH_SELECTION,
  aoiPolygon: null,
  aoiDefined: false,
  startingJob: false,
  vectors: [],

  appendLog: (line, source = "ui") =>
    set((state) => {
      // `logSources` rides index for index with `log`, but a state seeded with
      // only `log` (a test, a hand-set slice, an older session) leaves it short
      // or stale. Align it to `log` here rather than trusting every caller, so
      // the two can never drift.
      const sources: LogSource[] = state.log.map(
        (_, index) => (state.logSources ?? [])[index] ?? "ui",
      );
      // A refresh can repeat the same note (an endpoint the engine build does
      // not carry yet, say); collapse consecutive duplicates into one line
      // with a repeat count instead of flooding the console.
      const last = state.log[state.log.length - 1];
      if (last !== undefined && last.replace(/ ×\d+$/, "") === line) {
        const count = Number(last.match(/ ×(\d+)$/)?.[1] ?? 1) + 1;
        return {
          log: [...state.log.slice(0, -1).slice(-(LOG_LIMIT - 1)), `${line} ×${count}`],
          logSources: [...sources.slice(0, -1).slice(-(LOG_LIMIT - 1)), source],
        };
      }
      return {
        log: [...state.log.slice(-(LOG_LIMIT - 1)), line],
        logSources: [...sources.slice(-(LOG_LIMIT - 1)), source],
      };
    }),

  styleFor: (id) =>
    get().styles[id] ?? { visible: false, opacity: 1, cmap: "viridis" },

  /**
   * Re-read the layer inventory alone. A file the console or a run just wrote
   * becomes a layer without paying for a full refresh of health, sites and
   * weights.
   */
  reloadLayers: async () => {
    const api = get().api;
    if (!api) return;
    const layers = await api.layers();
    set((state) => {
      const styles = { ...state.styles };
      for (const layer of layers) {
        styles[layer.id] ??= {
          visible: false,
          opacity: 1,
          cmap: layer.suggested_cmap,
        };
      }
      const known = new Set(layers.map((layer) => layer.id));
      const layerOrder = [
        ...state.layerOrder.filter((id) => known.has(id)),
        ...layers
          .map((layer) => layer.id)
          .filter((id) => !state.layerOrder.includes(id)),
      ];
      return { layers, layerOrder, styles };
    });
  },

  openFileManager: (path = "") =>
    set({ fileManagerOpen: true, fileManagerPath: path }),
  closeFileManager: () => set({ fileManagerOpen: false }),

  /** Point the tree at a layer; the mark fades on its own. */
  revealLayer: (id) => {
    set({ revealLayerId: id });
    if (!id) return;
    window.setTimeout(() => {
      if (get().revealLayerId === id) set({ revealLayerId: null });
    }, 2400);
  },

  setStyle: (id, patch) =>
    set((state) => {
      const current = state.styles[id] ?? {
        visible: false,
        opacity: 1,
        cmap: "viridis",
      };
      return { styles: { ...state.styles, [id]: { ...current, ...patch } } };
    }),

  toggleLayer: (id) =>
    set((state) => {
      const current = state.styles[id] ?? {
        visible: false,
        opacity: 1,
        cmap: "viridis",
      };
      return {
        styles: {
          ...state.styles,
          [id]: { ...current, visible: !current.visible },
        },
      };
    }),

  requestFlyTo: (lat, lon) => set({ flyTo: { lat, lon } }),
  clearFlyTo: () => set({ flyTo: null }),
  setRunSources: (sources) => set({ runSources: sources }),
  setRunComposite: (composite) => set({ runComposite: composite }),
  setRunFetch: (selection) => set({ runFetch: selection }),
  setAoiPolygon: (polygon) => set({ aoiPolygon: polygon }),
  addVector: (vector) =>
    set((state) => ({ vectors: [...state.vectors, vector] })),
  removeVector: (id) =>
    set((state) => ({ vectors: state.vectors.filter((v) => v.id !== id) })),

  /**
   * Reorder `layerOrder`, and only `layerOrder`.
   *
   * This array is the stacking order: the map z-orders by it (WorkbenchMap
   * ranks visible layers with it) and the LayerTree lists by it, so the two
   * views cannot drift apart. `layers` is the engine's inventory, in whatever
   * order it last answered in — moving entries there changed the tree and left
   * the canvas untouched, and `refresh` replaces that array wholesale with the
   * engine's listing, so an order kept there would not have survived anyway.
   */
  reorderLayer: (id, direction) =>
    set((state) => {
      const order = state.layerOrder.length
        ? [...state.layerOrder]
        : state.layers.map((l) => l.id);
      const index = order.indexOf(id);
      if (index < 0) return state;
      const swap = direction === "up" ? index - 1 : index + 1;
      if (swap < 0 || swap >= order.length) return state;
      [order[index], order[swap]] = [order[swap], order[index]];
      return { layerOrder: order };
    }),

  setCompareWith: (id) => set({ compareWith: id }),

  loadJobs: async () => {
    const api = get().api;
    if (!api) return;
    try {
      const jobs = await api.listJobs();
      set({ jobs });
    } catch (error) {
      // Best-effort: an engine without /jobs keeps the history already held.
      get().appendLog(
        `!! /jobs unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  },

  exportSession: () => {
    const state = get();
    // A health AOI of exactly 0, 0 is the placeholder the old handoff bug
    // wrote into the engine; never persist it as if it were a place.
    const healthAoi = state.health?.aoi;
    const aoi = healthAoi && !(healthAoi.lat === 0 && healthAoi.lon === 0) ? healthAoi : undefined;
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      aoi:
        state.aoiDefined && aoi
          ? {
              lat: aoi.lat,
              lon: aoi.lon,
              half_deg: aoi.half_deg,
              client: state.health?.client,
              polygon: state.aoiPolygon,
            }
          : undefined,
      aoiDefined: state.aoiDefined,
      sources: { ...state.runSources },
      composite: { ...state.runComposite },
      styles: { ...state.styles },
      layerOrder: [...state.layerOrder],
      vectors: state.vectors.map((v) => ({
        name: v.name,
        data: v.data,
        featureCount: v.featureCount,
      })),
    } satisfies SandboxSession;
  },

  importSession: async (data) => {
    const session = data as Partial<SandboxSession> | null;
    if (!session || typeof session !== "object" || session.version !== 1) {
      throw new Error("That file is not a Sandbox session (no version 1 marker).");
    }
    const plainObject = (value: unknown): Record<string, never> =>
      value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, never>)
        : {};
    const aoi = session.aoi;
    const halfOf = (value: unknown): number => {
      const n = finiteCoordinate(value);
      return Number.isFinite(n) && n > 0 ? n : DEFAULT_AOI.half_deg;
    };
    // A poisoned or absent AOI (0, 0 from the old handoff bug, mangled
    // coordinates, or no place set before export) must not move the AOI:
    // import everything else and say the place was skipped.
    const problem = aoi
      ? targetProblem({
          lat: finiteCoordinate(aoi.lat),
          lon: finiteCoordinate(aoi.lon),
          half_deg: halfOf(aoi.half_deg),
          polygon: aoi.polygon ?? null,
        })
      : "the session carries no AOI";
    const accepted = aoi != null && !problem;
    const halfDeg = halfOf(aoi?.half_deg);
    const vectors = Array.isArray(session.vectors) ? session.vectors : [];
    set({
      runSources: plainObject(session.sources),
      runComposite: { year: 2023, window: "annual", ...plainObject(session.composite) },
      // The drawn ring is only adopted when the AOI was accepted.
      aoiPolygon: accepted ? (aoi?.polygon ?? null) : get().aoiPolygon,
      aoiDefined: accepted ? true : get().aoiDefined,
      styles: plainObject(session.styles),
      layerOrder: Array.isArray(session.layerOrder) ? session.layerOrder : [],
      vectors: vectors.map((v, i) => ({
        id: `vec-import-${Date.now()}-${i}`,
        name: v?.name ?? `vector-${i + 1}`,
        data: v?.data,
        featureCount: typeof v?.featureCount === "number" ? v.featureCount : 0,
      })),
    });
    const api = get().api;
    if (api && accepted && aoi) {
      await api.setTarget({
        lat: finiteCoordinate(aoi.lat),
        lon: finiteCoordinate(aoi.lon),
        half_deg: clampHalfDeg(halfDeg),
        client: aoi.client ?? "",
        polygon: aoi.polygon ?? null,
      });
      await get().refresh().catch((error) => {
        get().appendLog(
          `!! refresh after import failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }
    get().appendLog(
      accepted
        ? `session imported: ${finiteCoordinate(aoi!.lat).toFixed(5)}, ${finiteCoordinate(aoi!.lon).toFixed(5)}`
        : `session imported without its AOI (${problem} Keeping the current place.)`,
    );
  },

  resetSandbox: async () => {
    const api = get().api;
    try {
      localStorage.removeItem(sandboxSessionKey(get().projectId));
    } catch {
      /* convenience only */
    }
    set({
      aoiPolygon: null,
      aoiDefined: false,
      vectors: [],
      styles: {},
      layerOrder: [],
      runSources: {},
      runComposite: { year: 2023, window: "annual" },
      log: [],
      logSources: [],
    });
    if (api) {
      try {
        await api.setTarget({
          lat: DEFAULT_AOI.lat,
          lon: DEFAULT_AOI.lon,
          half_deg: DEFAULT_AOI.half_deg,
          client: "",
          polygon: null,
        });
      } catch {
        /* refresh below surfaces engine state as-is */
      }
      try {
        await api.clearCache("outputs");
        await api.clearCache("raw");
      } catch {
        /* cache clear is best-effort on reset */
      }
    }
    await get().refresh();
    get().appendLog(
      "New sandbox — blank canvas at the default AOI (Gweru). Set a place to begin.",
    );
  },

  setProject: (projectId) => {
    if (get().projectId === projectId) return;
    set({ projectId });
  },

  connect: async () => {
    const appendLog = get().appendLog;
    // The shell starts the engine container and reports where it answers. A
    // browser has no shell, so there is nothing here to connect to: the page is
    // desktop-only and this branch is a guard, not a path a visitor walks.
    let connection: Awaited<ReturnType<typeof connectEngine>> = null;
    try {
      connection = await connectEngine((line) => appendLog(line, "engine"));
    } catch (error) {
      set({
        connection: "offline",
        api: null,
        connectionError: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    if (!connection) {
      set({
        connection: "offline",
        api: null,
        connectionError:
          "The Sandbox runs in the desktop app: this browser has no engine container to talk to",
      });
      return;
    }
    // Both credentials travel: an explicit token (desktop) wins, otherwise the
    // engine verifies this session's Supabase token.
    const api = new EngineApi(connection.port, {
      baseUrl: connection.baseUrl,
      token: connection.token,
      tokenSource: engineAccessToken,
    });
    announced501.clear();
    set({ connection: "ready", api, connectionError: null });
    await pushStoredSecrets(api);
    try {
      await get().refresh();
      // The job history rides along with the connection, newest first.
      await get().loadJobs();
    } catch (error) {
      set({
        connection: refused(error) ? "refused" : "offline",
        api: null,
        connectionError: error instanceof Error ? error.message : String(error),
      });
    }
  },

  refresh: async () => {
    const api = get().api;
    if (!api) return;
    // Health is the one call that decides the connection lives. Everything
    // else is best-effort: an engine build that does not carry part of the
    // pipeline yet answers 501 there (survey site tables, raster fetches),
    // and one such answer must not blank the whole workbench — it is logged
    // and the previous value is kept.
    const health = await api.health();
    // An older engine may not serve an endpoint at all; call each through a
    // guard so a missing method is just another tolerated failure.
    const attempt = <T,>(fn: (() => Promise<T>) | undefined): Promise<T> =>
      Promise.resolve().then(() =>
        fn ? fn() : Promise.reject(new Error("this engine build does not serve it")),
      );
    const [layersR, weightsR, sitesR, filesR, sourcesR] = await Promise.allSettled([
      attempt(() => api.layers()),
      attempt(() => api.weights()),
      // An engine advertising capabilities saves the round-trip (and the
      // log line) for routes it does not serve; an older one without the
      // map still gets asked, and its 501 is announced once below.
      attempt(() =>
        health.capabilities?.sites === false
          ? Promise.reject(new Error(CAPABILITY_ABSENT))
          : api.sites(),
      ),
      attempt(() => api.files()),
      attempt(() => api.sources()),
    ]);
    const keep = <T,>(result: PromiseSettledResult<T>, name: string, fallback: T): T => {
      if (result.status === "fulfilled") return result.value;
      const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
      if (reason === CAPABILITY_ABSENT) return fallback;
      // Announce a persistent failure once per endpoint and reason; anything
      // else repeats, since it may be transient.
      const key = `${name}: ${reason}`;
      if (announced501.has(key)) return fallback;
      announced501.add(key);
      get().appendLog(`!! ${name} unavailable: ${reason}`);
      return fallback;
    };
    const state = get();
    const layers = keep(layersR, "/layers", state.layers);
    const weights = keep(weightsR, "/weights", state.weights);
    const sites = keep(sitesR, "/sites", state.sites);
    const files = keep(filesR, "/files", state.files);
    // The source registry is additive: an older engine without it must not
    // blank the workbench.
    const sources = keep(sourcesR, "/sources", state.sources);
    set((prev) => {
      const styles: Record<string, LayerStyle> = {};
      for (const layer of layers) {
        const previous = prev.styles[layer.id];
        styles[layer.id] = previous
          ? {
              ...previous,
              cmap:
                previous.cmap === "viridis"
                  ? layer.suggested_cmap
                  : previous.cmap,
            }
          : { visible: false, opacity: 1, cmap: layer.suggested_cmap };
      }
      const activeSources =
        sources?.active.sources ?? health.sources ?? prev.runSources;
      const activeComposite =
        sources?.active.composite ?? health.composite ?? prev.runComposite;
      const known = new Set(layers.map((l) => l.id));
      const layerOrder = [
        ...prev.layerOrder.filter((id) => known.has(id)),
        ...layers
          .map((l) => l.id)
          .filter((id) => !prev.layerOrder.includes(id)),
      ];
      return {
        health,
        layers,
        layerOrder,
        weights,
        sites,
        files,
        styles,
        sources,
        runSources: Object.keys(prev.runSources).length
          ? prev.runSources
          : activeSources,
        runComposite: prev.runComposite.year
          ? prev.runComposite
          : activeComposite,
        aoiPolygon: health.aoi?.polygon
          ? (health.aoi.polygon as Array<[number, number]>)
          : prev.aoiPolygon,
      };
    });
  },

  startJob: async (submit, title, options = {}) => {
    const api = get().api;
    const currentStatus = get().job?.status;
    if (
      !api ||
      get().startingJob ||
      currentStatus === "running" ||
      currentStatus === "queued"
    )
      return null;
    // Fetching, surveying and dossiers all read the AOI. With none set they
    // would ask the provider about the engine's default place (or, worse, about
    // 0,0), and report its "no data" as a failure. Say the real thing instead.
    if (options.needsAoi && !get().aoiDefined) {
      get().appendLog(`!! could not start ${title}: ${NO_AOI_MESSAGE}`);
      return null;
    }
    set({ startingJob: true });
    try {
      const job = await submit(api);
      // Append the job banner instead of replacing the log: the console
      // slices the log from the length it saw before the run, so truncating
      // it here would hide the run's own output from the console pane.
      get().appendLog(`${title} — job ${job.id}`);
      set({ job });
      activeJobCancel?.();
      activeJobCancel = api.subscribeJob(job.id, {
        onEvent: (event) => {
          if (event.type === "log") get().appendLog(event.line, "engine");
          if (event.type === "status")
            set({ job: { ...job, status: event.status } });
        },
        onDone: (error) => {
          // Only this job's completion may write job state: a stale stream
          // must not clobber a newer, still-running job.
          if (get().job?.id !== job.id) return;
          const finished: JobInfo = {
            ...job,
            status: error ? "error" : "done",
            error,
          };
          // Record the finish in the history (newest first, deduped by id)...
          set((state) => ({
            job: finished,
            jobs: [finished, ...state.jobs.filter((j) => j.id !== finished.id)],
          }));
          get().appendLog(
            error ? `!! ${title} failed: ${error}` : `${title} finished`,
          );
          // ...and re-read the engine's own history, best-effort.
          void get().loadJobs().catch(() => {
            /* the pushed copy above already records the finish */
          });
          void get().refresh().catch(() => {
            /* the engine may be down; the log line above already said the outcome */
          });
        },
      });
      return job;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().appendLog(`!! could not start ${title}: ${message}`);
      return null;
    } finally {
      set({ startingJob: false });
    }
  },

  applyTarget: async (payload) => {
    const api = get().api;
    if (!api) return;
    // The engine answers an out-of-range AOI with HTTP 422 and a list of
    // details; say what is wrong in the panel instead of posting it.
    // With a ring the box comes from the ring and can exceed the payload's 0.5
    // ceiling — the payload still has to send one the engine takes.
    const target =
      (payload.polygon?.length ?? 0) > 0
        ? { ...payload, half_deg: clampHalfDeg(payload.half_deg) }
        : payload;
    const problem = targetProblem(target);
    if (problem) throw new Error(problem);
    await api.setTarget(target);
    set({ aoiDefined: true });
    await get().refresh().catch((error) => {
      get().appendLog(
        `!! refresh after setting the target failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    get().appendLog(
      `target set: ${target.lat.toFixed(5)}, ${target.lon.toFixed(5)} (${target.half_deg}° half)` +
        (target.polygon ? " [polygon AOI]" : ""),
    );
  },
}));
