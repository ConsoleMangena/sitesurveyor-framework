import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

import EditorGroup from "./EditorGroup";
import { useScriptStore } from "./scriptStore";
import { useWorkspaceLayout } from "./workspaceLayout";

/**
 * jsdom has no ResizeObserver. This one lets a test say how big a box became,
 * which is what the group measures itself by.
 */
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly targets: Element[] = [];
  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.instances.push(this);
  }

  observe(target: Element) {
    this.targets.push(target);
  }

  unobserve() {}

  disconnect() {
    this.targets.length = 0;
  }

  fire(height: number) {
    this.callback(
      [{ contentRect: { height } } as unknown as ResizeObserverEntry],
      this as unknown as ResizeObserver,
    );
  }

  /** The observer watching the canvas pane, or the group's own column. */
  static of(paneId: string | null): FakeResizeObserver {
    const found = FakeResizeObserver.instances.find((observer) => {
      const target = observer.targets[0];
      if (!target) return false;
      return paneId === null
        ? target.querySelector('[role="tablist"]') !== null
        : target.id === paneId;
    });
    if (!found) throw new Error(paneId === null ? "no group observer" : `no observer for ${paneId}`);
    return found;
  }
}

const layout = useWorkspaceLayout.getState();

beforeEach(() => {
  localStorage.clear();
  FakeResizeObserver.instances = [];
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  useWorkspaceLayout.setState(layout, true);
  useScriptStore.setState({ tabs: [], activePath: null, scripts: [] }, false);
});

/** The group is a dock: the documents in it are supplied by the page. */
function renderGroup() {
  return render(
    <EditorGroup
      canvas={<div>the map</div>}
      editor={<div>the editor</div>}
    />,
  );
}

describe("the editor group", () => {
/** The box a document is drawn in: the pane, not the document. */
function paneOf(text: string): HTMLElement {
  const pane = screen.getByText(text).closest("[aria-hidden]");
  if (!(pane instanceof HTMLElement)) throw new Error(`no pane for ${text}`);
  return pane;
}

  it("keeps the map mounted and hides the editor while the canvas shows", () => {
    renderGroup();
    // Both documents stay alive: the map would lose its pan and zoom, the
    // editor its caret, if a tab switch tore either of them down.
    expect(paneOf("the map").className).toContain("flex");
    expect(paneOf("the editor").className).toContain("hidden");
    expect(paneOf("the editor").getAttribute("aria-hidden")).toBe("true");
  });

  it("hides the map and shows the editor when the layout says so", () => {
    useWorkspaceLayout.getState().setScreen("editor");
    renderGroup();
    expect(paneOf("the editor").className).toContain("flex");
    expect(paneOf("the editor").getAttribute("aria-hidden")).toBe("false");
    expect(paneOf("the map").className).toContain("hidden");
  });

  it("asks the map to measure itself when its box changes", () => {
    const resize = vi.fn();
    window.addEventListener("resize", resize);
    renderGroup();

    // Leaflet listens for exactly this event; a panel fold or a drag changes
    // the canvas box without a window resize, so the box itself is watched.
    const observer = FakeResizeObserver.of("document-pane-canvas");
    act(() => observer.fire(320));

    expect(resize).toHaveBeenCalled();
    window.removeEventListener("resize", resize);
  });

  it("keeps the document a usable box however tall the panel is dragged", () => {
    useWorkspaceLayout.getState().setPanelOpen(true);
    renderGroup();

    // A 400 px column: the panel may take 160 of it, not the 900 it was asked
    // for, because the map above it is owed the rest.
    act(() => FakeResizeObserver.of(null).fire(400));

    const handle = screen.getByRole("separator", { name: "Resize the panel" });
    expect(handle.getAttribute("aria-valuemax")).toBe("160");
    expect(Number(handle.getAttribute("aria-valuenow"))).toBeLessThanOrEqual(160);
  });

  it("resizes the panel from the keyboard, and resets it", () => {
    useWorkspaceLayout.getState().setPanelOpen(true);
    useWorkspaceLayout.getState().setPanelHeight(200);
    renderGroup();

    const handle = screen.getByRole("separator", { name: "Resize the panel" });
    expect(handle.getAttribute("tabindex")).toBe("0");

    fireEvent.keyDown(handle, { key: "ArrowUp" });
    expect(useWorkspaceLayout.getState().panelHeight).toBeGreaterThan(200);

    fireEvent.keyDown(handle, { key: "ArrowDown", shiftKey: true });
    fireEvent.keyDown(handle, { key: "Home" });
    expect(useWorkspaceLayout.getState().panelHeight).toBe(220);
  });
  it("keeps the panel out of the way when it is folded, without unmounting it", () => {
    useWorkspaceLayout.getState().setPanelOpen(false);
    renderGroup();
    // The console is folded rather than destroyed: it holds the job
    // notification it has already posted, and a remount would post it again.
    expect(screen.queryByRole("separator", { name: "Resize the panel" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Output" }).closest("[class*='hidden']")).toBeTruthy();
  });

  it("docks the panel with a resize handle when it is open", () => {
    useWorkspaceLayout.getState().setPanelOpen(true);
    renderGroup();
    expect(screen.getByRole("separator", { name: "Resize the panel" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Output" })).toBeTruthy();
    // Open, the panel carries its own fold control; the strip would be a second.
    expect(screen.queryByRole("toolbar", { name: "Panel, folded" })).toBeNull();
  });

  it("leaves a control to unfold the panel when it is folded", () => {
    useWorkspaceLayout.getState().setPanelOpen(false);
    renderGroup();

    // The strip is the mouse's way back: it names the panel's tabs, and
    // clicking one both unfolds the panel and selects that tab.
    expect(screen.getByRole("toolbar", { name: "Panel, folded" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show the Jobs panel" }));

    const layoutState = useWorkspaceLayout.getState();
    expect(layoutState.panelOpen).toBe(true);
    expect(layoutState.panelTab).toBe("jobs");
    expect(screen.getByRole("separator", { name: "Resize the panel" })).toBeTruthy();
  });

  it("drags the panel open taller", () => {
    useWorkspaceLayout.getState().setPanelOpen(true);
    renderGroup();
    const handle = screen.getByRole("separator", { name: "Resize the panel" });
    const before = useWorkspaceLayout.getState().panelHeight;
    // Dragging up grows a panel docked at the foot of the window.
    fireEvent.pointerDown(handle, { clientY: 400, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 320, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientY: 320, pointerId: 1 });
    expect(useWorkspaceLayout.getState().panelHeight).toBeGreaterThan(before);
  });
});
