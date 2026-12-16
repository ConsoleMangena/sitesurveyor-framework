/**
 * The editor group: tab row, the documents, and the panel at the foot of them.
 *
 * This is the middle of the window, and the only place a document is drawn. Both
 * of its documents stay mounted and the hidden one is hidden: the map would lose
 * the operator's pan and zoom if it were torn down and rebuilt on every switch,
 * and the editor would lose its caret and its scroll. That is affordable because
 * the script buffers themselves live in `scriptStore`, above both.
 *
 * The panel's height is a wish; the height it is given here is a budget. It is
 * measured against the column the group actually occupies, so a panel dragged in
 * a tall window cannot leave the document nothing in a short one.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import ScriptEditor from "./ScriptEditor";
import DocumentTabs, { CANVAS_PANE_ID, EDITOR_PANE_ID } from "./DocumentTabs";
import WorkbenchPanel, { CollapsedPanelBar } from "./WorkbenchPanel";
import {
  DOCUMENT_MIN_HEIGHT,
  PANEL_MIN_HEIGHT,
  clampPanelHeight,
  useWorkspaceLayout,
} from "./workspaceLayout";

export default function EditorGroup({
  canvas,
  editor,
}: {
  /** The map's own element: the page owns its props, the group only docks it. */
  canvas: React.ReactNode;
  /** Overridable so the group can be tested without a real code editor. */
  editor?: React.ReactNode;
}) {
  const screen = useWorkspaceLayout((s) => s.screen);
  const panelOpen = useWorkspaceLayout((s) => s.panelOpen);
  const panelHeight = useWorkspaceLayout((s) => s.panelHeight);
  const setPanelHeight = useWorkspaceLayout((s) => s.setPanelHeight);
  const setPanelTab = useWorkspaceLayout((s) => s.setPanelTab);
  const setPanelOpen = useWorkspaceLayout((s) => s.setPanelOpen);

  const groupRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState<number | null>(null);
  // Mid-drag the panel follows the pointer from local state; the store is
  // written on release, so a drag does not persist every pixel.
  const [dragging, setDragging] = useState<number | null>(null);

  // The column the group has, not the window's height: the header, the tab row,
  // the status bar and the activity bar are not the panel's to spend.
  useEffect(() => {
    const element = groupRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    // A measurement of zero means "not laid out yet", not "no room": taking it
    // literally would pin the panel to its floor the moment the group mounts.
    const measure = (box: number | undefined) => {
      if (typeof box === "number" && box > 0) setAvailable(box);
    };
    measure(element.clientHeight);
    const observer = new ResizeObserver((entries) => measure(entries[0]?.contentRect.height));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  /** The most the panel may take and still leave the document a usable box. */
  const ceiling =
    available === null ? null : Math.max(PANEL_MIN_HEIGHT, Math.floor(available) - DOCUMENT_MIN_HEIGHT);
  const height = ceiling === null ? (dragging ?? panelHeight) : Math.min(dragging ?? panelHeight, ceiling);

  const showOutput = useCallback(() => {
    setPanelTab("output");
    setPanelOpen(true);
  }, [setPanelTab, setPanelOpen]);

  // Held across re-renders so a panel drag, which re-renders this group on every
  // pointer move, does not re-render the editor underneath it.
  const editorPane = useMemo(() => editor ?? <ScriptEditor onShowLog={showOutput} />, [editor, showOutput]);

  // Leaflet measures its container when it is created and on window resize; a
  // hidden container measures 0x0, and folding or dragging the panel changes the
  // box without either event. Watching the box itself covers every one of those
  // transitions — and it is the map's own box, so nothing else on the page has
  // to re-measure.
  useEffect(() => {
    const element = canvasRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => window.dispatchEvent(new Event("resize")));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const clampToCeiling = (value: number) => (ceiling === null ? value : Math.min(value, ceiling));

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = height;
    let last = startHeight;
    setDragging(startHeight);
    const target = event.currentTarget;
    // A pointer capture is a convenience: a browser that refuses it (or a test
    // environment without it) still gets a working drag.
    try {
      target.setPointerCapture(event.pointerId);
    } catch {
      /* the pointer listeners below carry the drag on their own */
    }
    const move = (moveEvent: PointerEvent) => {
      last = clampToCeiling(startHeight - (moveEvent.clientY - startY));
      setDragging(last);
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      // The store is written here, not from a state updater: an updater runs
      // during render, and writing another store from there is a nested update.
      setDragging(null);
      setPanelHeight(clampPanelHeight(last, available ?? window.innerHeight));
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  const setHeight = (value: number) => {
    const next = clampPanelHeight(clampToCeiling(value), available ?? window.innerHeight);
    setPanelHeight(next);
  };

  return (
    <div ref={groupRef} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <DocumentTabs />
      {/* Both documents stay mounted and the one that is not showing is
          hidden. The map is what settles this: unmounting it would drop the
          operator's pan and zoom, and re-creating a Leaflet instance on every
          tab switch is exactly the kind of stall an editor never has. */}
      <div
        ref={canvasRef}
        id={CANVAS_PANE_ID}
        role="tabpanel"
        aria-label="Canvas"
        className={cn(
          "relative min-h-0 flex-1 flex-col overflow-hidden",
          screen === "canvas" ? "flex" : "hidden",
        )}
        aria-hidden={screen !== "canvas"}
      >
        {canvas}
      </div>
      <div
        id={EDITOR_PANE_ID}
        role="tabpanel"
        aria-label="Editor"
        className={cn(
          "relative min-h-0 flex-1 flex-col overflow-hidden",
          screen === "editor" ? "flex" : "hidden",
        )}
        aria-hidden={screen !== "editor"}
      >
        {editorPane}
      </div>
      {panelOpen ? (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize the panel"
          aria-valuenow={height}
          aria-valuemin={PANEL_MIN_HEIGHT}
          aria-valuemax={ceiling ?? Math.max(height, PANEL_MIN_HEIGHT)}
          tabIndex={0}
          title="Drag to resize the panel — double-click to reset"
          onPointerDown={startResize}
          onDoubleClick={() => setHeight(PANEL_MIN_HEIGHT + 124)}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 32 : 12;
            if (event.key === "ArrowUp") {
              event.preventDefault();
              setHeight(height + step);
            }
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setHeight(height - step);
            }
            if (event.key === "Home") {
              event.preventDefault();
              setHeight(PANEL_MIN_HEIGHT + 124);
            }
          }}
          className="h-1.5 shrink-0 cursor-row-resize touch-none border-t border-border hover:bg-primary/40 focus-visible:bg-primary/40 focus-visible:outline-none"
        />
      ) : null}
      {/* Folded, not unmounted: the console keeps its scroll position and the
          job notification it has already posted. Folding it and unfolding it
          would otherwise post the same finished job to Notifications twice. */}
      <div
        className={cn("shrink-0 overflow-hidden", !panelOpen && "hidden")}
        style={{ height }}
      >
        <WorkbenchPanel />
      </div>
      {/* The way back: a folded panel leaves a strip with its tabs on it, so a
          fold made with the mouse can be undone with the mouse. */}
      {panelOpen ? null : <CollapsedPanelBar />}
    </div>
  );
}
