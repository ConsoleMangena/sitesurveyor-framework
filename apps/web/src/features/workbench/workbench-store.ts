/**
 * Zustand store for the EO workbench: engine connection, layer inventory and
 * styles, run/fetch/dossier jobs with a live log, sites and artifacts.
 *
 * The store is the single bridge between the layer tree, map canvas, run
 * panel and tables — the operator's actions in one panel are visible in the
 * others without prop drilling.
 */

import { create } from "zustand";
import { EngineApi, connectEngine } from "./engineApi";
import type {
  CategoryStatus,
  EngineHealth,
  FileArtifact,
  JobInfo,
  LayerInfo,
  LayerStyle,
  SiteTable,
  WeightSets,
} from "./types";

export type Connection = "connecting" | "ready" | "offline";

interface WorkbenchState {
  connection: Connection;
  api: EngineApi | null;
  health: EngineHealth | null;
  categories: CategoryStatus[];
  hasApiKey: boolean;
  layers: LayerInfo[];
  styles: Record<string, LayerStyle>;
  weights: WeightSets;
  sites: SiteTable[];
  files: FileArtifact[];
  log: string[];
  job: JobInfo | null;
  /** Set by the sites table; the map flies there and clears it. */
  flyTo: { lat: number; lon: number } | null;

  connect: () => Promise<void>;
  refresh: () => Promise<void>;
  appendLog: (line: string) => void;
  styleFor: (id: string) => LayerStyle;
  setStyle: (id: string, patch: Partial<LayerStyle>) => void;
  toggleLayer: (id: string) => void;
  requestFlyTo: (lat: number, lon: number) => void;
  clearFlyTo: () => void;
  startJob: (
    submit: (api: EngineApi) => Promise<JobInfo>,
    title: string,
  ) => Promise<void>;
  applyTarget: (payload: { lat: number; lon: number; half_deg: number; client: string; address: string }) => Promise<void>;
}

const LOG_LIMIT = 600;

export const useWorkbenchStore = create<WorkbenchState>((set, get) => ({
  connection: "connecting",
  api: null,
  health: null,
  categories: [],
  hasApiKey: false,
  layers: [],
  styles: {},
  weights: {},
  sites: [],
  files: [],
  log: [],
  job: null,
  flyTo: null,

  appendLog: (line) =>
    set((state) => ({ log: [...state.log.slice(-(LOG_LIMIT - 1)), line] })),

  styleFor: (id) => get().styles[id] ?? { visible: false, opacity: 1, cmap: "viridis" },

  setStyle: (id, patch) =>
    set((state) => {
      const current = state.styles[id] ?? { visible: false, opacity: 1, cmap: "viridis" };
      return { styles: { ...state.styles, [id]: { ...current, ...patch } } };
    }),

  toggleLayer: (id) =>
    set((state) => {
      const current = state.styles[id] ?? { visible: false, opacity: 1, cmap: "viridis" };
      return { styles: { ...state.styles, [id]: { ...current, visible: !current.visible } } };
    }),

  requestFlyTo: (lat, lon) => set({ flyTo: { lat, lon } }),
  clearFlyTo: () => set({ flyTo: null }),

  connect: async () => {
    const appendLog = get().appendLog;
    const connection = await connectEngine((line) => appendLog(line));
    if (!connection) {
      set({ connection: "offline", api: null });
      return;
    }
    const api = new EngineApi(connection.port);
    set({ connection: "ready", api });
    await get().refresh();
  },

  refresh: async () => {
    const api = get().api;
    if (!api) return;
    const [health, layers, status, weights, sites, files] = await Promise.all([
      api.health(),
      api.layers(),
      api.status(),
      api.weights(),
      api.sites(),
      api.files(),
    ]);
    set((state) => {
      // Keep styles stable across refreshes: a re-run keeps the operator's
      // choices; new layers start hidden with their suggested colormap.
      const styles: Record<string, LayerStyle> = {};
      for (const layer of layers) {
        const previous = state.styles[layer.id];
        styles[layer.id] = previous
          ? { ...previous, cmap: previous.cmap === "viridis" ? layer.suggested_cmap : previous.cmap }
          : { visible: false, opacity: 1, cmap: layer.suggested_cmap };
      }
      return {
        health,
        layers,
        categories: status.categories,
        hasApiKey: status.has_api_key,
        weights,
        sites,
        files,
        styles,
      };
    });
  },

  startJob: async (submit, title) => {
    const api = get().api;
    if (!api || get().job?.status === "running") return;
    try {
      const job = await submit(api);
      set({ job, log: [`${title} — job ${job.id}`] });
      api.subscribeJob(job.id, {
        onEvent: (event) => {
          if (event.type === "log") get().appendLog(event.line);
          if (event.type === "status") set({ job: { ...job, status: event.status } });
        },
        onDone: (error) => {
          set({ job: { ...job, status: error ? "error" : "done", error } });
          get().appendLog(error ? `!! ${title} failed: ${error}` : `${title} finished`);
          void get().refresh();
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().appendLog(`!! could not start ${title}: ${message}`);
    }
  },

  applyTarget: async (payload) => {
    const api = get().api;
    if (!api) return;
    await api.setTarget(payload);
    await get().refresh();
    get().appendLog(
      `target set: ${payload.lat.toFixed(5)}, ${payload.lon.toFixed(5)} (${payload.half_deg}° half)`,
    );
  },
}));
