/**
 * The panel's job list: every engine job the sandbox has started, newest
 * first. Each row says what the job was (title, kind), how it ended (a status
 * chip), when it finished, and the engine's own error line when it failed.
 *
 * The list is a view of the engine's history, not a cache of it: it is read on
 * mount and again whenever the operator asks, so a job started from the Run
 * panel appears on the next read.
 */

import { RotateCw } from "lucide-react";
import { useEffect, useMemo } from "react";
import { cn } from "@/lib/utils";
import type { JobInfo } from "./types";
import { useWorkbenchStore } from "./workbench-store";

/**
 * How long ago a job finished, from the epoch milliseconds the engine reports.
 * A job that ended a moment ago reads "just now" rather than a date the
 * operator has to subtract from today.
 */
function formatFinished(finished: number | null): string | null {
  if (!finished) return null;
  // A machine clock that disagrees with the engine's would otherwise read
  // "finished in 3 seconds".
  const seconds = Math.max(0, Math.round((Date.now() - finished) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} day${days === 1 ? "" : "s"} ago`;
  return new Date(finished).toLocaleDateString();
}

const STATUS_CHIP: Record<JobInfo["status"], string> = {
  queued: "bg-muted text-muted-foreground",
  running: "bg-blue-500/10 text-blue-600 dark:text-blue-400",
  done: "bg-green-500/10 text-green-600 dark:text-green-400",
  error: "bg-red-500/10 text-red-600 dark:text-red-400",
};

export default function JobsPanel() {
  const jobs = useWorkbenchStore((s) => s.jobs);
  const loadJobs = useWorkbenchStore((s) => s.loadJobs);

  // Read the engine's list on mount: a job started elsewhere in the window is
  // already history by the time this tab is first opened.
  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  // The engine lists newest first, but a store seeded from an older payload
  // need not: order the rows here, so the newest job is always at the top.
  const ordered = useMemo(
    () => [...jobs].sort((a, b) => (b.started ?? 0) - (a.started ?? 0)),
    [jobs],
  );

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between border-b border-border px-3 py-1.5">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          Job history
        </h2>
        <button
          type="button"
          aria-label="Refresh the job list"
          title="Re-read the engine's job list"
          onClick={() => void loadJobs()}
          className="flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        >
          <RotateCw className="size-3" aria-hidden="true" />
          Refresh
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-3 py-2">
        {ordered.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            No jobs yet — start a fetch, index or dossier and it lands here.
          </p>
        ) : (
          <ul className="space-y-2">
            {ordered.map((job) => {
              const finished = formatFinished(job.finished);
              return (
                <li key={job.id} className="rounded border border-border px-2 py-1.5">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[11px] font-medium">{job.title}</span>
                    <span
                      className={cn(
                        "ms-auto shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium",
                        STATUS_CHIP[job.status],
                      )}
                    >
                      {job.status}
                    </span>
                  </div>
                  <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                    {job.kind}
                    {finished ? ` · finished ${finished}` : ""}
                  </p>
                  {job.error ? (
                    <p
                      role="alert"
                      className="mt-0.5 rounded bg-red-500/10 px-1.5 py-0.5 text-[10px] text-red-600 dark:text-red-400"
                    >
                      {job.error}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
