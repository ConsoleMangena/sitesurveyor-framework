/**
 * The one sidebar: whichever activity view the bar has selected.
 *
 * It replaces the two rails the sandbox used to carry. A single sidebar is what
 * makes the window work at 1000×620: the map keeps its width, and the tools
 * arrive one view at a time instead of two columns at once.
 */

import { X } from "lucide-react";
import EngineSettingsSection from "./EngineSettingsSection";
import FilesSection from "./FilesSection";
import LayerTree from "./LayerTree";
import MethodsPanel from "./MethodsPanel";
import OutcomesPanel from "./OutcomesPanel";
import PreparePanel from "./PreparePanel";
import RunPanel from "./RunPanel";
import RunsPanel from "./RunsPanel";
import ScriptExplorer from "./ScriptExplorer";
import TimeSeriesPanel from "./TimeSeriesPanel";
import { SIDEBAR_TITLES, useWorkspaceLayout, type SidebarView } from "./workspaceLayout";

/** What each activity view shows. Extracted so the switch stays readable. */
function ViewBody({ view }: { view: SidebarView }) {
  switch (view) {
    case "explorer":
      return <ScriptExplorer />;
    case "methods":
      return <MethodsPanel />;
    case "layers":
      return (
        <LayerTree>
          <FilesSection />
        </LayerTree>
      );
    case "run":
      return <RunPanel />;
    case "prepare":
      return <PreparePanel />;
    case "runs":
      return <RunsPanel />;
    case "outcomes":
      return <OutcomesPanel />;
    case "timeseries":
      return <TimeSeriesPanel />;
    case "settings":
      return (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <EngineSettingsSection />
        </div>
      );
  }
}

export default function SidebarPanel() {
  const view = useWorkspaceLayout((s) => s.sidebarView);
  const setSidebarOpen = useWorkspaceLayout((s) => s.setSidebarOpen);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-border px-2.5">
        <h2 className="truncate text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
          {SIDEBAR_TITLES[view]}
        </h2>
        <button
          type="button"
          aria-label="Hide the sidebar"
          title="Hide the sidebar (Ctrl+B)"
          onClick={() => setSidebarOpen(false)}
          className="grid size-5 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <ViewBody view={view} />
      </div>
    </div>
  );
}
