/**
 * Client for the Earth Observation engine sidecar.
 *
 * Two transports:
 *  - Desktop (Tauri): the shell spawns `python -m src.api` on a free
 *    loopback port and reports it over `engine://ready`.
 *  - Hosted: the same FastAPI app deployed behind a URL. This is the browser
 *    sandbox -- no local Python required.
 *
 * Credentials, in the order the class applies them:
 *  - an explicit token, which on the desktop is the operator's shared secret;
 *  - otherwise the shell's own session (`tokenSource`), which is a Supabase
 *    access token the engine verifies itself. That is what a browser uses, so
 *    no visitor is ever asked to hold the operator's secret.
 *
 * In a plain browser with neither, everything reports `null` and the workbench
 * says the engine is unavailable instead of pretending.
 */

import { engineWorkspaceId } from "@/lib/activeWorkspace";
import { invokeShell, isTauri, loadEvent } from "@/lib/desktop/tauri";
import type {
  CoverageInfo,
  EngineHealth,
  FileDirectory,
  EngineStatus,
  FileArtifact,
  JobInfo,
  LayerInfo,
  LayerStats,
  OutcomeRecord,
  OutcomeSummary,
  RunOptions,
  SiteTable,
  SourceRegistry,
  WeightPreset,
  WeightSets,
} from "./types";

interface ShellEngineStatus {
  running: boolean;
  port: number;
}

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
            .filter((part) => typeof part !== "string" || !["body", "query", "path"].includes(part))
            .join(".")
        : "";
      const message = typeof msg === "string" ? msg.replace(/^Input /, "") : "is invalid";
      return field ? `${field}: ${message}` : message;
    })
    .filter(Boolean);

  return parts.join("; ");
}

export interface EngineConnection {
  port?: number;
  baseUrl?: string;
  token?: string;
}

export const HOSTED_ENGINE_URL_KEY = "wb:engine-url";
export const HOSTED_ENGINE_TOKEN_KEY = "wb:engine-token";

/**
 * Which backend the Sandbox works against.
 *
 * `cloud` is the deployed engine: the workspace's folders, its archive in
 * Storage, the tokens the workspace saved, and a survey that keeps running when
 * the laptop closes. `local` is the Python on this machine: no account needed,
 * nothing leaves the disk. `auto` prefers the cloud one when there is a
 * deployment to talk to and a network to reach it, and otherwise falls back to
 * the sidecar — which is what a desktop should do by itself.
 */
export type EngineMode = "auto" | "cloud" | "local";

export const ENGINE_MODE_KEY = "wb:engine-mode";

/**
 * The engine this build talks to when nothing else is configured.
 *
 * The web bundle gets `VITE_ENGINE_URL` at build time. A desktop install is
 * built on the analyst's machine with no deployment variables to read, so it
 * carries the deployed engine here instead — otherwise a signed-in desktop has
 * no way to reach its own workspace at all.
 */
export const DEPLOYED_ENGINE_URL = "https://engine-api-production-2f700d43.up.railway.app";

export function storedEngineMode(): EngineMode {
  try {
    const value = localStorage.getItem(ENGINE_MODE_KEY);
    if (value === "cloud" || value === "local" || value === "auto") return value;
  } catch {
    // Storage unavailable: the default is the right answer anyway.
  }
  return "auto";
}

export function storeEngineMode(mode: EngineMode): void {
  try {
    localStorage.setItem(ENGINE_MODE_KEY, mode);
  } catch {
    // Nothing to persist to; the in-memory choice still applies this session.
  }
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
 * The engine URL the deployment ships with, if the build sets one.
 *
 * A browser has no sidecar to discover, so a web deployment points its users
 * at a hosted engine with `VITE_ENGINE_URL`. The token is never baked into a
 * bundle: it is an operator-typed value kept in this browser.
 */
export function defaultHostedEngineUrl(): string | null {
  const raw = (import.meta.env.VITE_ENGINE_URL as string | undefined)?.trim();
  if (raw) return raw.replace(/\/$/, "");
  return isTauri() ? DEPLOYED_ENGINE_URL : null;
}

function hostedFromStorage(): EngineConnection | null {
  let storedUrl = "";
  let storedToken = "";
  try {
    storedUrl = localStorage.getItem(HOSTED_ENGINE_URL_KEY)?.trim() ?? "";
    // A browser signs in; it does not hold the operator's shared secret. Any
    // token an earlier build left here is dropped rather than sent again.
    if (isTauri()) {
      storedToken = localStorage.getItem(HOSTED_ENGINE_TOKEN_KEY)?.trim() ?? "";
    } else {
      localStorage.removeItem(HOSTED_ENGINE_TOKEN_KEY);
    }
  } catch {
    // Storage unavailable (private mode): the build's default still applies.
  }
  const baseUrl = storedUrl || defaultHostedEngineUrl();
  if (!baseUrl) return null;
  return {
    baseUrl: baseUrl.replace(/\/$/, ""),
    token: storedToken || undefined,
  };
}

/**
 * Where a developer's own engine listens when the app runs on this machine.
 *
 * The engine's default port is 8642; 8771 is the port the project's own dev
 * scripts use, and 8000 is plain uvicorn. Probing them means a local sandbox
 * connects by itself instead of asking for a URL that is the same every time.
 */
export const LOOPBACK_ENGINE_URLS = ["http://127.0.0.1:8642", "http://127.0.0.1:8771", "http://127.0.0.1:8000"] as const;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Whether a hostname means "this machine", where probing is worth doing. */
export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

function browsingFromThisMachine(): boolean {
  try {
    return isLoopbackHost(window.location.hostname);
  } catch {
    return false;
  }
}

/** The first engine answering `/health` on this machine, if any. */
async function loopbackEngine(onLog: (line: string) => void): Promise<EngineConnection | null> {
  if (!browsingFromThisMachine()) return null;

  // A probe must not hold the connect screen: nothing listening answers with a
  // refused connection at once, and a hung port is cut off after 1.5 s.
  const probes = LOOPBACK_ENGINE_URLS.map(async (baseUrl) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    try {
      const response = await fetch(`${baseUrl}/health`, { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return baseUrl;
    } finally {
      clearTimeout(timer);
    }
  });

  const settled = await Promise.allSettled(probes);
  // Keep the documented order: the first candidate that answered wins.
  const found = settled
    .map((result, index) => (result.status === "fulfilled" ? index : -1))
    .filter((index) => index >= 0)
    .sort((a, b) => a - b)[0];
  if (found === undefined) return null;

  const baseUrl = LOOPBACK_ENGINE_URLS[found];
  onLog(`engine: a local engine answered at ${baseUrl}`);
  return { baseUrl };
}

/**
 * Resolve the engine.
 *
 * The order depends on `mode`, because the two backends are not the same
 * product. A signed-in desktop wants the cloud one: its workspace's folders,
 * its archive in Storage, the tokens that workspace saved. A desktop that is
 * offline, or an analyst who chose this machine, wants the sidecar. So a
 * desktop prefers the cloud engine and degrades to the sidecar, while a browser
 * has nothing to degrade to and asks the deployment.
 */
export async function connectEngine(
  onLog: (line: string) => void,
  options: { mode?: EngineMode } = {},
): Promise<EngineConnection | null> {
  const mode = options.mode ?? storedEngineMode();
  const online = typeof navigator === "undefined" || navigator.onLine !== false;

  if (mode !== "local" && online) {
    const hosted = hostedFromStorage();
    if (hosted) {
      onLog(`engine: ${hosted.baseUrl} — online workspace`);
      return hosted;
    }
  }

  if (isTauri()) {
    const connection = await connectShellEngine(onLog);
    if (connection) {
      onLog("engine: this machine — local sidecar");
      return connection;
    }
  }

  const local = await loopbackEngine(onLog);
  if (local) return local;

  // Offline, or the sidecar did not start: the deployment is still the only
  // engine a browser has, and often the one that recovers first on a desktop.
  if (mode !== "local") {
    const hosted = hostedFromStorage();
    if (hosted) {
      onLog(`engine: ${hosted.baseUrl} — online workspace`);
      return hosted;
    }
  }
  return null;
}

async function connectShellEngine(onLog: (line: string) => void): Promise<EngineConnection | null> {
  const connection = await new Promise<EngineConnection | null>((resolve) => {
    let settled = false;
    const finish = (value: EngineConnection | null) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    void (async () => {
      try {
        const { listen } = await loadEvent();
        const unbindReady = await listen<{ port: number }>("engine://ready", (event) => {
          void unbindReady();
          void unbindExited();
          finish({ port: event.payload.port });
        });
        const unbindExited = await listen<{ stderr: string[] }>("engine://exited", (event) => {
          void unbindReady();
          void unbindExited();
          for (const line of event.payload.stderr.slice(-5)) onLog(`engine: ${line}`);
          finish(null);
        });
        const afterAttach = await invokeShell<ShellEngineStatus>("engine_status");
        if (afterAttach?.running && afterAttach.port > 0) {
          void unbindReady();
          void unbindExited();
          finish({ port: afterAttach.port });
        }
      } catch {
        finish(null);
      }
    })();
    setTimeout(() => finish(null), 30_000);
  });
  return connection;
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

/** The AOI on the map, sent with a console run so `aoi` is bound in the snippet. */
export interface ConsoleSite {
  lat: number;
  lon: number;
  half_deg: number;
  client?: string | null;
  address?: string | null;
  polygon?: Array<[number, number]> | null;
}

/** One saved console snippet, as the engine's /scripts list reports it. */
export interface ScriptFile {
  name: string;
  size_bytes: number;
  mtime: number;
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

export class EngineApi {
  private readonly baseUrl: string;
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
    this.baseUrl = (options.baseUrl ?? `http://127.0.0.1:${port ?? 0}`).replace(/\/$/, "");
    this.token = options.token || undefined;
    this.tokenSource = options.tokenSource;
  }

  /**
   * Whether this connection leaves this machine.
   *
   * The two backends look identical on screen and behave nothing alike — one
   * archives into the workspace, one writes to the disk in front of you — so
   * the status bar names which one answered.
   */
  get isRemote(): boolean {
    try {
      return !isLoopbackHost(new URL(this.baseUrl).hostname);
    } catch {
      return true;
    }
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
    return new Error(`${path} → HTTP ${response.status}${reason ? ` — ${reason}` : ""}`);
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
    return this.get<CoverageInfo>(`/coverage?lat=${lat}&lon=${lon}&half_deg=${halfDeg}`);
  }

  constraints(): Promise<{ options: Record<string, string[]>; active: Record<string, string[]> }> {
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
    const query = band ? `?band=${encodeURIComponent(band)}` : "";
    return this.get<LayerStats>(`/layers/${encodeURIComponent(layerId)}/stats${query}`);
  }

  sites(): Promise<SiteTable[]> {
    return this.get<SiteTable[]>("/sites");
  }

  /**
   * The files in one engine folder. `out` is what the workbench produced,
   * `raw` is what a fetch downloaded — the inputs a survey actually read.
   */
  files(directory: FileDirectory = "out"): Promise<FileArtifact[]> {
    return this.get<FileArtifact[]>(`/files?dir=${encodeURIComponent(directory)}`);
  }

  /** Bring one archived file back into the folder the engine reads. */
  restoreArtifact(path: string): Promise<{ name: string; path: string; bytes: number }> {
    return this.post<{ name: string; path: string; bytes: number }>("/artifacts/restore", { path });
  }


  async identify(layerIds: string[], lat: number, lon: number): Promise<import("./types").IdentifyResult[]> {
    const query = `layers=${encodeURIComponent(layerIds.join(","))}&lat=${lat}&lon=${lon}`;
    return this.get<import("./types").IdentifyResult[]>(`/identify?${query}`);
  }

  fetch(mode: "missing" | "all", force = false, options?: RunOptions): Promise<JobInfo> {
    return this.post<JobInfo>("/fetch", { mode, force, ...options });
  }

  run(categories: string[], weights: WeightSets, options?: RunOptions): Promise<JobInfo> {
    return this.post<JobInfo>("/run", { categories, weights, ...options });
  }

  timeseries(years?: number[]): Promise<JobInfo> {
    return this.post<JobInfo>("/timeseries", { years: years ?? null });
  }

  dossier(): Promise<JobInfo> {
    return this.post<JobInfo>("/dossier");
  }

  /**
   * Run a snippet. `site` is the AOI on the map: the engine applies it and binds
   * `aoi`/`geometry` in the snippet, so code processes the drawn area.
   */
  exec(code: string, timeoutSeconds = 300, stateful = false, site: ConsoleSite | null = null): Promise<JobInfo> {
    return this.post<JobInfo>("/exec", {
      code,
      timeout_seconds: timeoutSeconds,
      stateful,
      ...(site ? { site } : {}),
    });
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
  setSecrets(payload: Partial<Record<EngineSecretKey, string>>): Promise<SecretsReport> {
    return this.post<SecretsReport>("/settings/secrets", payload);
  }

  restartConsole(): Promise<{ status: string }> {
    return this.post<{ status: string }>("/console/restart");
  }

  /** Saved console snippets: real .py files in the workspace, not in outputs/. */
  scripts(): Promise<ScriptFile[]> {
    return this.get<ScriptFile[]>("/scripts");
  }

  /**
   * Satellite geodetic readings for the current AOI.
   *
   * Same engine code path as a survey run's overlays, so the sandbox sidebar and the
   * report cannot show different numbers for one AOI.
   */
  geodetic(overlays: readonly string[]): Promise<GeodeticResponse> {
    const query = overlays.length ? `?overlays=${encodeURIComponent(overlays.join(","))}` : "";
    return this.get<GeodeticResponse>(`/geodetic${query}`);
  }

  async readScript(name: string): Promise<string> {
    const payload = await this.get<{ code: string }>(`/scripts/${encodeURIComponent(name)}`);
    return payload.code;
  }

  async saveScript(name: string, code: string): Promise<void> {
    const path = `/scripts/${encodeURIComponent(name)}`;
    const response = await this._fetch(`${this.baseUrl}${path}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    if (!response.ok) throw await this.failure(path, response);
  }

  async deleteScript(name: string): Promise<void> {
    const path = `/scripts/${encodeURIComponent(name)}`;
    const response = await this._fetch(`${this.baseUrl}${path}`, { method: "DELETE" });
    if (!response.ok) throw await this.failure(path, response);
  }

  /** Install the user-set DE Africa token on this engine (never echoed back). */
  setToken(token: string): Promise<{ configured: boolean; source: string }> {
    return this.post<{ configured: boolean; source: string }>("/settings/token", { token });
  }

  /** `/ws` — one folder of the sandbox workspace, as the file manager browses it. */
  workspace(path = ""): Promise<import("./types").WorkspaceListing> {
    return this.get<import("./types").WorkspaceListing>(`/ws?path=${encodeURIComponent(path)}`);
  }

  /**
   * The download URL for an entry in the workspace. Token in the query, the
   * way the tile URLs do it: a plain `<a download>` cannot send a header.
   */
  workspaceDownloadUrl(path: string): string {
    const query = new URLSearchParams({ path });
    const token = this.urlToken();
    if (token) query.set("token", token);
    return `${this.baseUrl}/ws/download?${query.toString()}`;
  }

  newWorkspaceFolder(path: string): Promise<unknown> {
    return this.post("/ws/folder", { path });
  }

  renameWorkspaceEntry(path: string, name: string): Promise<unknown> {
    return this.post("/ws/rename", { path, name });
  }

  async deleteWorkspaceEntry(path: string, recursive = false): Promise<unknown> {
    const query = new URLSearchParams({ path });
    if (recursive) query.set("recursive", "true");
    const target = `/ws?${query.toString()}`;
    const response = await this._fetch(`${this.baseUrl}${target}`, { method: "DELETE" });
    if (!response.ok) throw await this.failure(target, response);
    return response.json();
  }

  async uploadWorkspaceFile(path: string, file: File): Promise<unknown> {
    const form = new FormData();
    form.append("file", file);
    const target = `/ws/upload?path=${encodeURIComponent(path)}`;
    const response = await this._fetch(`${this.baseUrl}${target}`, { method: "POST", body: form });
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

  /** A file's text, for the editor and the preview pane. */
  readWorkspaceText(path: string): Promise<import("./types").WorkspaceText> {
    return this.get<import("./types").WorkspaceText>(`/ws/text?path=${encodeURIComponent(path)}`);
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
    const response = await this._fetch(`${this.baseUrl}/layers/${encodeURIComponent(layerId)}`, {
      method: "DELETE",
    });
    if (!response.ok) throw await this.failure("DELETE layer", response);
    return response.json();
  }

  setTarget(payload: {
    lat: number; lon: number; half_deg: number; client: string; address: string;
    polygon?: Array<[number, number]> | null;
  }): Promise<unknown> {
    return this.post("/target", payload);
  }

  clearCache(target: "raw" | "outputs"): Promise<{ target: string; files_removed: number; bytes_freed: number }> {
    return this.post("/cache/clear", { target });
  }

  recordOutcome(outcome: OutcomeRecord): Promise<unknown> {
    return this.post("/outcomes", outcome);
  }

  outcomes(category?: string): Promise<{ records: OutcomeRecord[]; summary: OutcomeSummary }> {
    const query = category ? `?category=${encodeURIComponent(category)}` : "";
    return this.get(`/outcomes${query}`);
  }

  fileUrl(name: string, directory: FileDirectory = "out"): string {
    const folder = directory === "out" ? "" : `?dir=${encodeURIComponent(directory)}`;
    return this.withToken(`${this.baseUrl}/files/${encodeURIComponent(name)}${folder}`);
  }

  /**
   * Append the credential to a URL something else fetches for us.
   *
   * Tiles and downloads are loaded by `<img>`/`fetch`, which cannot set an
   * Authorization header, so a hosted engine would answer 401 and the sandbox
   * would show a blank raster. The engine accepts `?token=` for exactly this
   * reason. In a browser that value is a session token that expires within the
   * hour, not a permanent secret; on the desktop sidecar there is no token and
   * the URL is unchanged.
   */
  private withToken(url: string): string {
    const token = this.urlToken();
    if (!token) return url;
    return `${url}${url.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;
  }

  tileUrl(layerId: string, cmap: string, clip: string, options: TileOptions = {}): string {
    const params = new URLSearchParams({ cmap, clip });
    if (options.band) params.set("band", options.band);
    if (options.vmin != null) params.set("vmin", String(options.vmin));
    if (options.vmax != null) params.set("vmax", String(options.vmax));
    return this.withToken(`${this.baseUrl}/tiles/${encodeURIComponent(layerId)}/{z}/{x}/{y}.png?${params.toString()}`);
  }

  rgbTileUrl(layerId: string, bands: string[] = ["red", "green", "blue"]): string {
    return this.withToken(`${this.baseUrl}/tiles-rgb/${encodeURIComponent(layerId)}/{z}/{x}/{y}.png?bands=${encodeURIComponent(bands.join(","))}`);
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

  subscribeJob(
    jobId: string,
    handlers: {
      onEvent: (event: import("./types").JobEvent) => void;
      onDone: (error: string | null) => void;
    },
  ): void {
    const token = this.urlToken();
    const tokenQuery = token ? `?token=${encodeURIComponent(token)}` : "";
    const source = new EventSource(`${this.baseUrl}/jobs/${jobId}/events${tokenQuery}`);
    source.onmessage = (message) => {
      try {
        handlers.onEvent(JSON.parse(message.data) as import("./types").JobEvent);
      } catch {
        // Keep the stream alive on a malformed frame.
      }
    };
    source.onerror = () => {
      source.close();
      void this.get<JobInfo>(`/jobs/${jobId}`)
        .then((job) => handlers.onDone(job.status === "error" ? job.error : null))
        .catch(() => handlers.onDone("connection lost"));
    };
  }
}
