/**
 * The activity bar: the window's leftmost strip, one icon per sidebar view.
 *
 * It is the only control that survives the sidebar being folded, so it doubles
 * as the answer to "what can I open?" — which is why the marked icon is the
 * view that is out, and clicking the marked icon again folds it away. The foot
 * of the bar carries the one thing worth seeing without asking: whether a job
 * is running, and the way to its list.
 */

import {
  ChartLine,
  ClipboardList,
  Cpu,
  FileCode2,
  FlaskConical,
  History,
  Layers,
  Loader2,
  Play,
  Target,
  Wrench,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useWorkbenchStore } from "./workbench-store";
import {
  SIDEBAR_TITLES,
  SIDEBAR_VIEWS,
  useWorkspaceLayout,
  type SidebarView,
} from "./workspaceLayout";

const VIEW_ICONS: Record<SidebarView, LucideIcon> = {
  explorer: FileCode2,
  methods: FlaskConical,
  layers: Layers,
  run: Play,
  prepare: Wrench,
  runs: ClipboardList,
  outcomes: Target,
  timeseries: ChartLine,
  settings: Cpu,
};

export default function ActivityBar() {
  const sidebarView = useWorkspaceLayout((s) => s.sidebarView);
  const sidebarOpen = useWorkspaceLayout((s) => s.sidebarOpen);
  const showView = useWorkspaceLayout((s) => s.showView);
  const setPanelTab = useWorkspaceLayout((s) => s.setPanelTab);
  const job = useWorkbenchStore((s) => s.job);

  const running = job?.status === "running";

  return (
    <nav
      aria-label="Activity bar"
      className="flex h-full w-11 shrink-0 flex-col border-e border-border bg-muted/30"
    >
      <div className="flex flex-col">
        {SIDEBAR_VIEWS.map((view) => {
          const Icon = VIEW_ICONS[view];
          // Out is the pair: a view can be remembered while folded, and a
          // folded sidebar means no icon is the current one.
          const active = sidebarOpen && sidebarView === view;
          return (
            <button
              key={view}
              type="button"
              aria-label={SIDEBAR_TITLES[view]}
              title={SIDEBAR_TITLES[view]}
              aria-pressed={active}
              onClick={() => showView(view)}
              className={cn(
                "relative flex h-11 w-full items-center justify-center outline-none",
                "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                active
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
              )}
            >
              {active ? (
                <span
                  aria-hidden="true"
                  className="absolute start-0 top-1 bottom-1 w-0.5 bg-primary"
                />
              ) : null}
              <Icon className="size-3.5" aria-hidden="true" />
            </button>
          );
        })}
      </div>

      <div className="mt-auto flex flex-col pb-1">
        <button
          type="button"
          aria-label={running ? "Show the running job" : "Show the job history"}
          title={job ? `${job.title} · ${job.status}` : "Job history"}
          onClick={() => setPanelTab("jobs")}
          className={cn(
            "flex h-11 w-full items-center justify-center outline-none",
            "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            running && "text-foreground",
          )}
        >
          {running ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <History className="size-3.5" aria-hidden="true" />
          )}
        </button>
      </div>
    </nav>
  );
}
