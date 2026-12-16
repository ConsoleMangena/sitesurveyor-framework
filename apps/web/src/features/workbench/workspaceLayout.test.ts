import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DOCUMENT_MIN_HEIGHT,
  PANEL_INITIAL_HEIGHT,
  PANEL_MIN_HEIGHT,
  SIDEBAR_TITLES,
  SIDEBAR_VIEWS,
  clampPanelHeight,
  useWorkspaceLayout,
} from "./workspaceLayout";

const pristine = useWorkspaceLayout.getState();

beforeEach(() => {
  localStorage.clear();
  useWorkspaceLayout.setState(pristine, true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** A store as a fresh window would build it, from whatever storage holds. */
async function boot(stored: Record<string, string>, viewport = 800) {
  vi.resetModules();
  localStorage.clear();
  for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value);
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(viewport);
  return import("./workspaceLayout");
}

describe("the sandbox's window layout", () => {
  it("opens with the sidebar folded, the panel out and the map showing", () => {
    // Literals, not a second read of the store: a changed default has to fail
    // here rather than agree with itself.
    const state = useWorkspaceLayout.getState();
    expect(state.sidebarOpen).toBe(false);
    expect(state.sidebarView).toBe("explorer");
    expect(state.panelOpen).toBe(true);
    expect(state.panelTab).toBe("output");
    expect(state.screen).toBe("canvas");
    expect(state.paletteOpen).toBe(false);
    expect(state.panelHeight).toBe(PANEL_INITIAL_HEIGHT);
  });

  it("opens on the placement the last session left", async () => {
    const { useWorkspaceLayout: fresh } = await boot({
      "wb:layout:sidebar-view": "layers",
      "wb:layout:sidebar-open": "1",
      "wb:layout:panel-open": "0",
      "wb:layout:panel-tab": "jobs",
      "wb:layout:screen": "editor",
    });

    const state = fresh.getState();
    expect(state.sidebarView).toBe("layers");
    expect(state.sidebarOpen).toBe(true);
    expect(state.panelOpen).toBe(false);
    expect(state.panelTab).toBe("jobs");
    expect(state.screen).toBe("editor");
  });

  it("falls back when storage names a view this build does not have", async () => {
    const { useWorkspaceLayout: fresh } = await boot({
      "wb:layout:sidebar-view": "extensions",
      "wb:layout:panel-tab": "problems",
      "wb:layout:screen": "terminal",
    });

    const state = fresh.getState();
    expect(state.sidebarView).toBe("explorer");
    expect(state.panelTab).toBe("output");
    expect(state.screen).toBe("canvas");
  });

  it("shows a view and opens the sidebar for it", () => {
    useWorkspaceLayout.getState().showView("layers");
    expect(useWorkspaceLayout.getState().sidebarView).toBe("layers");
    expect(useWorkspaceLayout.getState().sidebarOpen).toBe(true);
  });

  it("keeps the history views after Prepare and leaves every other view where it was", () => {
    // The views that were there before history arrived keep their places: a
    // renumbered bar moves an icon an operator has learned.
    expect(SIDEBAR_VIEWS.slice(0, 5)).toEqual(["explorer", "methods", "layers", "run", "prepare"]);
    expect(SIDEBAR_VIEWS.slice(5)).toEqual(["runs", "outcomes", "timeseries", "settings"]);
    expect(SIDEBAR_TITLES.runs).toBe("Runs");
    expect(SIDEBAR_TITLES.outcomes).toBe("Outcomes");
    // Time series reads the same kind of history, so it sits with the other two
    // rather than above Prepare.
    expect(SIDEBAR_VIEWS.indexOf("timeseries")).toBe(SIDEBAR_VIEWS.indexOf("outcomes") + 1);
    expect(SIDEBAR_TITLES.timeseries).toBe("Time series");
  });

  it("reopens on the time series view it was left in", async () => {
    const { useWorkspaceLayout: fresh } = await boot({
      "wb:layout:sidebar-view": "timeseries",
      "wb:layout:sidebar-open": "1",
    });

    expect(fresh.getState().sidebarView).toBe("timeseries");
    expect(fresh.getState().sidebarOpen).toBe(true);
  });

  it("reopens on the runs view it was left in", async () => {
    const { useWorkspaceLayout: fresh } = await boot({
      "wb:layout:sidebar-view": "runs",
      "wb:layout:sidebar-open": "1",
    });

    expect(fresh.getState().sidebarView).toBe("runs");
    expect(fresh.getState().sidebarOpen).toBe(true);
  });

  it("folds the sidebar when the icon of the view already showing is clicked", () => {
    useWorkspaceLayout.getState().showView("run");
    expect(useWorkspaceLayout.getState().sidebarOpen).toBe(true);
    // The same icon again is the only way to close it from the activity bar.
    useWorkspaceLayout.getState().showView("run");
    expect(useWorkspaceLayout.getState().sidebarOpen).toBe(false);
    // And the view it was on survives, so reopening returns to it.
    expect(useWorkspaceLayout.getState().sidebarView).toBe("run");
  });

  it("switches views without folding when a different icon is clicked", () => {
    useWorkspaceLayout.getState().showView("run");
    useWorkspaceLayout.getState().showView("settings");
    expect(useWorkspaceLayout.getState().sidebarOpen).toBe(true);
    expect(useWorkspaceLayout.getState().sidebarView).toBe("settings");
  });

  it("toggles the sidebar and the panel", () => {
    useWorkspaceLayout.getState().toggleSidebar();
    expect(useWorkspaceLayout.getState().sidebarOpen).toBe(true);
    useWorkspaceLayout.getState().toggleSidebar();
    expect(useWorkspaceLayout.getState().sidebarOpen).toBe(false);
    useWorkspaceLayout.getState().togglePanel();
    expect(useWorkspaceLayout.getState().panelOpen).toBe(false);
  });

  it("opens the panel when one of its tabs is chosen, and remembers that", () => {
    useWorkspaceLayout.getState().setPanelOpen(false);
    useWorkspaceLayout.getState().setPanelTab("jobs");
    expect(useWorkspaceLayout.getState().panelTab).toBe("jobs");
    expect(useWorkspaceLayout.getState().panelOpen).toBe(true);
    // The fold control's state is persisted like every other one: a reload
    // must not reopen the panel shut.
    expect(localStorage.getItem("wb:layout:panel-open")).toBe("1");
  });

  it("remembers the placement it was left in", () => {
    const layout = useWorkspaceLayout.getState();
    layout.showView("run");
    layout.setPanelTab("jobs");
    layout.setScreen("editor");
    layout.setPanelHeight(300);

    expect(localStorage.getItem("wb:layout:sidebar-view")).toBe("run");
    expect(localStorage.getItem("wb:layout:sidebar-open")).toBe("1");
    expect(localStorage.getItem("wb:layout:panel-tab")).toBe("jobs");
    expect(localStorage.getItem("wb:layout:screen")).toBe("editor");
    expect(localStorage.getItem("wb:layout:panel-height")).toBe("300");
  });

  it("survives storage that refuses to be written", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(() => useWorkspaceLayout.getState().showView("layers")).not.toThrow();
    expect(useWorkspaceLayout.getState().sidebarView).toBe("layers");
    setItem.mockRestore();
  });
});

describe("the panel's height", () => {
  it("opens at the default height on a fresh window", async () => {
    const { useWorkspaceLayout: fresh } = await boot({});
    expect(fresh.getState().panelHeight).toBe(PANEL_INITIAL_HEIGHT);
  });

  it("never takes room the document is owed", () => {
    // A short column cannot hold a tall panel and a document at the same time.
    expect(clampPanelHeight(4000, 480)).toBe(480 - DOCUMENT_MIN_HEIGHT);
    expect(clampPanelHeight(4000, 800)).toBe(800 - DOCUMENT_MIN_HEIGHT);
    // Below the floor the panel keeps its minimum: the console stays readable.
    expect(clampPanelHeight(4000, 200)).toBe(PANEL_MIN_HEIGHT);
    expect(clampPanelHeight(10, 800)).toBe(PANEL_MIN_HEIGHT);
    // An unset height is the default one, not the minimum.
    expect(clampPanelHeight(Number.NaN, 800)).toBe(PANEL_INITIAL_HEIGHT);
  });

  it("clamps a height stored in a taller window when the window shrinks", async () => {
    // Dragged to 560 in a 900 px window, then reopened in a 480 px one.
    const { useWorkspaceLayout: fresh } = await boot({ "wb:layout:panel-height": "560" }, 480);
    expect(fresh.getState().panelHeight).toBe(240);
    // And the document above it is still a real box, which is the whole point.
    expect(480 - fresh.getState().panelHeight).toBeGreaterThanOrEqual(DOCUMENT_MIN_HEIGHT);
  });

  it("writes a clamped height, so a bad drag cannot be persisted", () => {
    useWorkspaceLayout.getState().setPanelHeight(5000);
    const stored = Number(localStorage.getItem("wb:layout:panel-height"));
    expect(stored).toBeLessThanOrEqual(Math.max(PANEL_MIN_HEIGHT, window.innerHeight - DOCUMENT_MIN_HEIGHT));
    expect(stored).toBe(useWorkspaceLayout.getState().panelHeight);
  });
});
