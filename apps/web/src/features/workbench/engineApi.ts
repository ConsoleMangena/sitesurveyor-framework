/**
 * Client for the local Earth Observation engine sidecar.
 *
 * The desktop shell spawns `python -m src.api` from `apps/engine` (127.0.0.1,
 * free port) and reports the port over the `engine://ready` Tauri event — see
 * `apps/desktop/src-tauri/src/engine.rs`. This module resolves that port once
 * and exposes typed fetchers over the FastAPI surface. In a plain browser
 * there is no shell and no engine; everything reports `null` and the
 * workbench renders its offline state instead of pretending.
 */

import { invokeShell, isTauri, loadEvent } from "@/lib/desktop/tauri";
import type {
  CategoryStatus,
  EngineHealth,
  EngineStatus,
  FileArtifact,
  IdentifyResult,
  JobEvent,
  JobInfo,
  LayerInfo,
  SiteTable,
  WeightSets,
} from "./types";

interface ShellEngineStatus {
  running: boolean;
  port: number;
}

export interface EngineConnection {
  port: number;
}

/** Resolve the sidecar port: ask the shell, start if needed, wait for ready. */
export async function connectEngine(onLog: (line: string) => void): Promise<EngineConnection | null> {
  if (!isTauri()) return null;

  const status = await invokeShell<ShellEngineStatus>("engine_status");
  if (status?.running && status.port > 0) {
    return { port: status.port };
  }

  await invokeShell("engine_start");

  return new Promise((resolve) => {
    let settled = false;
    const finish = (port: number | null) => {
      if (settled) return;
      settled = true;
      resolve(port ? { port } : null);
    };

    void (async () => {
      const { listen } = await loadEvent();

      // The ready event fires once, the moment the child binds — which can
      // happen while this window is still booting, before any listener
      // exists. Listening alone would miss it forever, so after attaching
      // the listeners the shell is polled once more: a port that arrived
      // in the gap is caught by the poll instead of being lost.
      const unbindReady = await listen<{ port: number }>("engine://ready", (event) => {
        void unbindReady();
        void unbindExited();
        finish(event.payload.port);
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
        finish(afterAttach.port);
      }
    })().catch(() => finish(null));

    // The sidecar binds in well under a second when healthy; anything past
    // this is a hung import or a broken venv, not a slow boot.
    setTimeout(() => finish(null), 30_000);
  });
}

export class EngineApi {
  private readonly port: number;

  constructor(port: number) {
    this.port = port;
  }

  private url(path: string): string {
    return `http://127.0.0.1:${this.port}${path}`;
  }

  private async get<T>(path: string): Promise<T> {
    const response = await fetch(this.url(path));
    if (!response.ok) throw new Error(`${path} → HTTP ${response.status}`);
    return (await response.json()) as T;
  }

  private async post<T>(path: string, body?: unknown): Promise<T> {
    const response = await fetch(this.url(path), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`${path} → HTTP ${response.status} ${detail.slice(0, 200)}`);
    }
    return (await response.json()) as T;
  }

  health(): Promise<EngineHealth> {
    return this.get<EngineHealth>("/health");
  }

  layers(): Promise<LayerInfo[]> {
    return this.get<LayerInfo[]>("/layers");
  }

  status(): Promise<EngineStatus> {
    return this.get<EngineStatus>("/status");
  }

  weights(): Promise<WeightSets> {
    return this.get<WeightSets>("/weights");
  }

  sites(): Promise<SiteTable[]> {
    return this.get<SiteTable[]>("/sites");
  }

  files(): Promise<FileArtifact[]> {
    return this.get<FileArtifact[]>("/files");
  }

  async identify(layerIds: string[], lat: number, lon: number): Promise<IdentifyResult[]> {
    if (layerIds.length === 0) return [];
    const query = `layers=${encodeURIComponent(layerIds.join(","))}&lat=${lat}&lon=${lon}`;
    return this.get<IdentifyResult[]>(`/identify?${query}`);
  }

  fetch(mode: "missing" | "all", force = false): Promise<JobInfo> {
    return this.post<JobInfo>("/fetch", { mode, force });
  }

  run(categories: string[], weights: WeightSets): Promise<JobInfo> {
    return this.post<JobInfo>("/run", { categories, weights });
  }

  dossier(): Promise<JobInfo> {
    return this.post<JobInfo>("/dossier");
  }

  exec(code: string, timeoutSeconds = 300): Promise<JobInfo> {
    return this.post<JobInfo>("/exec", { code, timeout_seconds: timeoutSeconds });
  }

  setTarget(payload: { lat: number; lon: number; half_deg: number; client: string; address: string }): Promise<unknown> {
    return this.post("/target", payload);
  }

  fileUrl(name: string): string {
    return this.url(`/files/${encodeURIComponent(name)}`);
  }

  tileUrl(layerId: string, cmap: string, clip: string): string {
    return this.url(
      `/tiles/${encodeURIComponent(layerId)}/{z}/{x}/{y}.png?cmap=${encodeURIComponent(cmap)}&clip=${encodeURIComponent(clip)}`,
    );
  }

  /** Subscribe to a job's event stream. Returns a disposer. */
  subscribeJob(jobId: string, handlers: {
    onEvent: (event: JobEvent) => void;
    onDone: (error: string | null) => void;
  }): () => void {
    const source = new EventSource(this.url(`/jobs/${jobId}/events`));
    source.onmessage = (message) => {
      const event = JSON.parse(message.data) as JobEvent;
      handlers.onEvent(event);
      if (event.type === "end") {
        source.close();
        handlers.onDone(event.error);
      }
    };
    source.onerror = () => {
      // The stream closed before the end frame (window closing, engine
      // death). Poll once for the final state so the UI settles either way.
      source.close();
      void this.get<JobInfo>(`/jobs/${jobId}`)
        .then((job) => handlers.onDone(job.status === "error" ? job.error : null))
        .catch(() => handlers.onDone("connection lost"));
    };
    return () => source.close();
  }
}
