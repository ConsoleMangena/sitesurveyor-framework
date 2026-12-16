/**
 * The panel at the foot of the editor group: the console, and the job history
 * it narrates, on one tab row with a fold control.
 *
 * Both tab bodies stay mounted and the one not shown is hidden with a class.
 * That is deliberate: the console keeps its scroll position and the job it has
 * already announced — unmounting it would scroll the operator back to the top
 * and let the same finished job notify the app a second time.
 */

import { ChevronDown, ChevronUp } from "lucide-react";
import { cn } from "@/lib/utils";
import JobsPanel from "./JobsPanel";
import LogConsole from "./LogConsole";
import { useWorkbenchStore } from "./workbench-store";
import { PANEL_TABS, PANEL_TITLES, useWorkspaceLayout } from "./workspaceLayout";

/**
 * The strip that stays at the foot of the editor group while the panel is
 * folded: the way back in. Folding the panel used to leave nothing behind but
 * a keyboard chord, so an operator who folded it with the mouse had no visible
 * control to unfold it. Each tab here reopens the panel on that tab.
 */
export function CollapsedPanelBar() {
  const setPanelOpen = useWorkspaceLayout((s) => s.setPanelOpen);
  const setPanelTab = useWorkspaceLayout((s) => s.setPanelTab);
  const jobs = useWorkbenchStore((s) => s.jobs);

  // What the operator folded away to watch: work that is still going.
  const live = jobs.filter((job) => job.status === "running" || job.status === "queued").length;

  const open = (tab?: (typeof PANEL_TABS)[number]) => {
    if (tab) setPanelTab(tab);
    setPanelOpen(true);
  };

  return (
    <div
      role="toolbar"
      aria-label="Panel, folded"
      className="flex h-7 shrink-0 items-center gap-0.5 border-t border-border bg-background px-1.5"
    >
      <button
        type="button"
        aria-label="Show the panel"
        title="Show the panel — Ctrl+J"
        onClick={() => open()}
        className={cn(
          "rounded p-1 text-muted-foreground outline-none",
          "hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
        )}
      >
        <ChevronUp className="size-3.5" aria-hidden="true" />
      </button>
      {PANEL_TABS.map((tab) => (
        <button
          key={tab}
          type="button"
          aria-label={`Show the ${PANEL_TITLES[tab]} panel`}
          title={`Show the ${PANEL_TITLES[tab]} panel — Ctrl+J`}
          onClick={() => open(tab)}
          className={cn(
            "flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-muted-foreground outline-none",
            "hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
          )}
        >
          {PANEL_TITLES[tab]}
          {tab === "jobs" && live > 0 ? (
            <span
              className="rounded bg-blue-500/10 px-1 text-[10px] font-semibold text-blue-600 dark:text-blue-400"
              aria-label={`${live} running`}
            >
              {live}
            </span>
          ) : null}
        </button>
      ))}
      <span className="ms-auto hidden pe-1 text-[10px] text-muted-foreground sm:inline">Ctrl+J</span>
    </div>
  );
}

export default function WorkbenchPanel() {
  const panelTab = useWorkspaceLayout((s) => s.panelTab);
  const setPanelTab = useWorkspaceLayout((s) => s.setPanelTab);
  const togglePanel = useWorkspaceLayout((s) => s.togglePanel);

  return (
    <div className="flex h-full flex-col bg-background">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border px-2">
        <div role="tablist" aria-label="Panel" className="flex items-center gap-1">
          {PANEL_TABS.map((tab) => {
            const active = panelTab === tab;
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setPanelTab(tab)}
                className={cn(
                  "rounded px-2.5 py-1 text-[11px] outline-none",
                  "focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "bg-accent font-semibold text-foreground"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
              >
                {PANEL_TITLES[tab]}
              </button>
            );
          })}
        </div>

        {/*
          A sibling of the tab list, not a child: a tablist is owned by tabs,
          and the fold control is not one of them.
        */}
        <button
          type="button"
          aria-label="Hide the panel"
          title="Hide the panel"
          onClick={togglePanel}
          className={cn(
            "ms-auto rounded p-1 text-muted-foreground outline-none",
            "hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
          )}
        >
          <ChevronDown className="size-3.5" aria-hidden="true" />
        </button>
      </div>

      <div className="min-h-0 flex-1">
        <div
          role="tabpanel"
          aria-label={PANEL_TITLES.output}
          className={cn("h-full", panelTab !== "output" && "hidden")}
        >
          <LogConsole onCollapse={togglePanel} />
        </div>
        <div
          role="tabpanel"
          aria-label={PANEL_TITLES.jobs}
          className={cn("h-full", panelTab !== "jobs" && "hidden")}
        >
          <JobsPanel />
        </div>
      </div>
    </div>
  );
}
