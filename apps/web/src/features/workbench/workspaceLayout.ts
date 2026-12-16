/**
 * Where things sit on the Sandbox's screen, kept apart from what they show.
 *
 * An editor's window is five regions: an activity bar, one sidebar, an editor
 * group with tabs on top and a panel at its foot, and a status bar. What that
 * layout needs to remember is small and entirely about placement — which
 * activity view the sidebar is showing, whether the sidebar and the panel are
 * out, which tab the panel has, and which document the editor group holds.
 *
 * That is deliberately not `workbench-store`'s job: that store is the engine's
 * state (layers, jobs, log), heavy and async. This one is synchronous, tiny,
 * and survives only in `localStorage`, so a layout preference can never drag
 * the engine's state into an import cycle.
 */

import { create } from "zustand";

/** The activity bar's views, in the order the bar shows them. */
export type SidebarView =
  | "explorer"
  | "methods"
  | "layers"
  | "run"
  | "prepare"
  | "runs"
  | "outcomes"
  | "timeseries"
  | "settings";

/** The panel's tabs: the console, and the job history it narrates. */
export type PanelTab = "output" | "jobs";

/** The editor group's documents: the map, or the script editor. */
export type Screen = "canvas" | "editor";

export const SIDEBAR_VIEWS: readonly SidebarView[] = [
  "explorer",
  "methods",
  "layers",
  "run",
  // Prepare sits after Run because that is the order the work happens in: a
  // fetch brings the layers back, and they are aligned, mosaicked and derived
  // before a method reads them.
  "prepare",
  // Runs and Outcomes sit after Prepare because they are what is left once the
  // work is done: every method run wrote a sidecar beside its output, and the
  // ledger is where the field came back and said what was actually there.
  "runs",
  "outcomes",
  // Time series follows them because it is the third view that reads history
  // instead of starting a job: one point's readings, one per overpass the
  // workspace holds, in date order.
  "timeseries",
  "settings",
];

export const SIDEBAR_TITLES: Record<SidebarView, string> = {
  explorer: "Scripts",
  methods: "Methods",
  layers: "Layers",
  run: "Run",
  prepare: "Prepare",
  runs: "Runs",
  outcomes: "Outcomes",
  timeseries: "Time series",
  settings: "Engine",
};

export const PANEL_TABS: readonly PanelTab[] = ["output", "jobs"];

export const PANEL_TITLES: Record<PanelTab, string> = {
  output: "Output",
  jobs: "Jobs",
};

const storageKey = (name: string) => `wb:layout:${name}`;

function readStored(name: string): string | null {
  try {
    return localStorage.getItem(storageKey(name));
  } catch {
    // Private mode, a full quota: the defaults are the answer.
    return null;
  }
}

function writeStored(name: string, value: string): void {
  try {
    localStorage.setItem(storageKey(name), value);
  } catch {
    // Convenience only: this window keeps the layout it was put in.
  }
}

/**
 * A stored value, accepted only when it is one the app still knows. A layout
 * written by an older build — a view since removed — falls back rather than
 * rendering nothing.
 */
function storedOne<T extends string>(name: string, allowed: readonly T[], fallback: T): T {
  const raw = readStored(name);
  return allowed.includes(raw as T) ? (raw as T) : fallback;
}

function storedFlag(name: string, fallback: boolean): boolean {
  const raw = readStored(name);
  if (raw === "1") return true;
  if (raw === "0") return false;
  return fallback;
}

/** Room for a tab row and a couple of log lines, no more. */
export const PANEL_MIN_HEIGHT = 96;
export const PANEL_INITIAL_HEIGHT = 220;
/**
 * What the document above the panel is always left with: a tab row, and a map
 * or a dozen lines of code. The panel is the smaller half by construction, not
 * by the operator's restraint.
 */
export const DOCUMENT_MIN_HEIGHT = 240;

/**
 * The panel's height, inside a column of `availableHeight`.
 *
 * A share of the window is the wrong budget: a panel dragged at 620 px and
 * reopened in a 480 px window would leave the document nothing at all, and a
 * `shrink-0` panel next to a `flex-1` document resolves to exactly that. The
 * budget is therefore the row the panel actually sits in, minus the room the
 * document is owed.
 */
export function clampPanelHeight(height: number, availableHeight: number): number {
  if (!Number.isFinite(height)) return PANEL_INITIAL_HEIGHT;
  const ceiling = Math.max(PANEL_MIN_HEIGHT, Math.round(availableHeight) - DOCUMENT_MIN_HEIGHT);
  return Math.min(Math.max(Math.round(height), PANEL_MIN_HEIGHT), ceiling);
}

/**
 * The panel's remembered height, or the default one. Nothing stored reads as
 * "unset", not as zero, and the value is clamped against the window the store
 * is created in — `EditorGroup` re-clamps it against the row it really lands in.
 */
function storedHeight(): number {
  const raw = readStored("panel-height");
  const viewport = typeof window === "undefined" ? 0 : window.innerHeight;
  return raw === null ? PANEL_INITIAL_HEIGHT : clampPanelHeight(Number(raw), viewport);
}

interface WorkspaceLayoutState {
  /** The activity view the sidebar shows; independent of whether it is open. */
  sidebarView: SidebarView;
  /**
   * The sidebar starts folded: the canvas is what this window is for, and the
   * bar's icons say what can be opened without taking width from the map.
   */
  sidebarOpen: boolean;
  /** The panel starts out: the console under the editor is the shape asked for. */
  panelOpen: boolean;
  panelTab: PanelTab;
  /** The map, until a script is opened. */
  screen: Screen;
  /** The panel's height in px, the operator's for the same reason. */
  panelHeight: number;
  paletteOpen: boolean;

  /**
   * An activity icon's click: showing the view already on screen folds the
   * sidebar, the way an editor's activity bar does. Clicking a different icon
   * swaps the view and leaves the sidebar out.
   */
  showView: (view: SidebarView) => void;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  setPanelOpen: (open: boolean) => void;
  togglePanel: () => void;
  setPanelTab: (tab: PanelTab) => void;
  setScreen: (screen: Screen) => void;
  setPanelHeight: (height: number) => void;
  setPaletteOpen: (open: boolean) => void;
}

export const useWorkspaceLayout = create<WorkspaceLayoutState>()((set, get) => ({
  sidebarView: storedOne<SidebarView>("sidebar-view", SIDEBAR_VIEWS, "explorer"),
  sidebarOpen: storedFlag("sidebar-open", false),
  panelOpen: storedFlag("panel-open", true),
  panelTab: storedOne<PanelTab>("panel-tab", PANEL_TABS, "output"),
  screen: storedOne<Screen>("screen", ["canvas", "editor"] as const, "canvas"),
  panelHeight: storedHeight(),
  paletteOpen: false,

  showView: (view) => {
    const current = get();
    // Same icon, already out: fold. This is the only way to close the sidebar
    // from the activity bar, so it has to be the icon's own click.
    if (current.sidebarOpen && current.sidebarView === view) {
      get().setSidebarOpen(false);
      return;
    }
    writeStored("sidebar-view", view);
    get().setSidebarOpen(true);
    set({ sidebarView: view });
  },

  setSidebarOpen: (open) => {
    writeStored("sidebar-open", open ? "1" : "0");
    set({ sidebarOpen: open });
  },

  toggleSidebar: () => get().setSidebarOpen(!get().sidebarOpen),

  setPanelOpen: (open) => {
    writeStored("panel-open", open ? "1" : "0");
    set({ panelOpen: open });
  },

  togglePanel: () => get().setPanelOpen(!get().panelOpen),

  setPanelTab: (tab) => {
    writeStored("panel-tab", tab);
    set({ panelTab: tab });
    // A tab click in a folded panel opens it: the operator asked to see it, and
    // the choice has to be remembered like every other one.
    get().setPanelOpen(true);
  },

  setScreen: (screen) => {
    writeStored("screen", screen);
    set({ screen });
  },

  // Clamped here so a window resized since the last drag cannot hand the panel
  // more than its share.
  setPanelHeight: (height) => {
    const next = clampPanelHeight(height, window.innerHeight);
    writeStored("panel-height", String(next));
    set({ panelHeight: next });
  },

  setPaletteOpen: (open) => set({ paletteOpen: open }),
}));
