/**
 * The editor group's tab row: the map, plus every script the operator has open.
 *
 * An editor's tabs are documents, not panels — which is why the map is one of
 * them. That is what makes the canvas and the code siblings instead of two
 * regions competing for the window's width.
 *
 * The row is a real tablist: one tab stop, arrows move between tabs and select
 * as they go, and each tab names the pane it controls.
 */

import { useMemo } from "react";
import { FileCode2, Map as MapIcon, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { isTabDirty, scriptBaseName } from "./scriptEditorModel";
import { useScriptStore } from "./scriptStore";
import { useWorkspaceLayout } from "./workspaceLayout";

/** The pane ids the tablist controls, so `aria-controls` can name them. */
export const CANVAS_PANE_ID = "document-pane-canvas";
export const EDITOR_PANE_ID = "document-pane-editor";

const tabId = (key: string) => `document-tab-${key}`;

export default function DocumentTabs() {
  const screen = useWorkspaceLayout((s) => s.screen);
  const setScreen = useWorkspaceLayout((s) => s.setScreen);
  const tabs = useScriptStore((s) => s.tabs);
  const activePath = useScriptStore((s) => s.activePath);
  const activateScript = useScriptStore((s) => s.activateScript);
  const closeScript = useScriptStore((s) => s.closeScript);

  const showScript = (path: string) => {
    activateScript(path);
    setScreen("editor");
  };

  const show = (key: string) => {
    if (key === "canvas") setScreen("canvas");
    else showScript(key);
  };

  // Closing a tab throws its buffer away, so a dirty one asks first — the same
  // question the editor's own tab strip used to put before this row existed.
  const closeTab = (path: string, dirty: boolean) => {
    if (dirty && !window.confirm(`Discard unsaved changes to ${scriptBaseName(path)}?`)) return;
    closeScript(path);
  };

  const order = useMemo(() => ["canvas", ...tabs.map((tab) => tab.path)], [tabs]);
  const current = screen === "canvas" || activePath === null ? "canvas" : activePath;

  // Arrows walk the row and select as they go, which is what an editor does:
  // the tab under the focus is the document on screen.
  const walk = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const index = Math.max(0, order.indexOf(current));
    const next = order[(index + step + order.length) % order.length];
    show(next);
    requestAnimationFrame(() => document.getElementById(tabId(next))?.focus());
  };

  return (
    <div
      role="tablist"
      aria-label="Open editors"
      onKeyDown={walk}
      className="flex h-8 shrink-0 items-stretch overflow-x-auto border-b border-border bg-muted/30"
    >
      {/* The canvas is pinned: it cannot be closed, only switched away from. */}
      <button
        type="button"
        role="tab"
        id={tabId("canvas")}
        aria-controls={CANVAS_PANE_ID}
        aria-selected={current === "canvas"}
        aria-label="Canvas"
        title="The map canvas"
        tabIndex={current === "canvas" ? 0 : -1}
        onClick={() => show("canvas")}
        className={cn(
          "flex shrink-0 items-center gap-1.5 border-e border-border px-2.5 text-[11px]",
          current === "canvas"
            ? "border-t-2 border-t-primary bg-background font-medium"
            : "text-muted-foreground hover:bg-accent/50",
        )}
      >
        <MapIcon className="size-3.5" aria-hidden="true" />
        Canvas
      </button>

      {tabs.map((tab) => {
        const active = current === tab.path;
        const dirty = isTabDirty(tab);
        return (
          <div
            key={tab.path}
            // The close control sits outside the tab button: a button inside a
            // button is not markup a browser will keep.
            className={cn(
              "group flex shrink-0 items-stretch border-e border-border",
              active ? "border-t-2 border-t-primary bg-background" : "text-muted-foreground hover:bg-accent/50",
            )}
          >
            <button
              type="button"
              role="tab"
              id={tabId(tab.path)}
              aria-controls={EDITOR_PANE_ID}
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              title={tab.path}
              onClick={() => show(tab.path)}
              className="flex items-center gap-1.5 py-1.5 pe-1 ps-2.5 text-[11px]"
            >
              <FileCode2 className="size-3.5" aria-hidden="true" />
              <span className={cn("truncate", active && "font-medium text-foreground")}>
                {scriptBaseName(tab.path)}
              </span>
              {dirty ? (
                <span className="size-1.5 rounded-full bg-amber-500" title="Unsaved changes" />
              ) : null}
            </button>
            <button
              type="button"
              aria-label={`Close ${scriptBaseName(tab.path)}`}
              title={`Close ${tab.path}`}
              onClick={() => closeTab(tab.path, dirty)}
              className="grid w-6 place-items-center text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        );
      })}

      {/* The rest of the strip stays empty: it is the window's drag margin. */}
      <div className="min-w-2 flex-1" />
    </div>
  );
}
