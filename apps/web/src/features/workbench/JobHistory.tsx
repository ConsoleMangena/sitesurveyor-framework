/**
 * Job history: every engine job the sandbox has started, as the store holds
 * them. Each row says what the job was (title, kind), how it ended (a status
 * chip), when it finished, and the engine's own error line when it failed.
 * The list is read once on mount and on demand with Refresh; a job started
 * from the Run panel appears on the next load.
 */

import { RotateCw } from "lucide-react";

import { useEffect } from "react";

import { cn } from "@/lib/utils";

import type { JobInfo } from "./types";

import { useWorkbenchStore } from "./workbench-store";

/** `finished` is epoch milliseconds, as the engine's job list reports them. */
function formatFinished(finished: number | null): string | null {
  if (!finished) return null;
  return new Date(finished).toLocaleString();
}

const STATUS_CHIP: Record<JobInfo["status"], string> = {
  queued: "bg-muted text-muted-foreground",
  running: "bg-blue-500/10 text-blue-600 dark:text-blue-400",
  done: "bg-green-500/10 text-green-600 dark:text-green-400",
  error: "bg-red-500/10 text-red-600 dark:text-red-400",
};

export default function JobHistory() {
  const jobs = useWorkbenchStore((s) => s.jobs);
  const loadJobs = useWorkbenchStore((s) => s.loadJobs);

  // The panel is a view of the engine's job list, not a cache of it: read it
  // on mount, and again whenever the operator asks.
  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-center justify-between border-b border-border px-3 py-1.5">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Job history
        </h2>
        <button
          type="button"
          onClick={() => void loadJobs()}
          title="Re-read the engine's job list"
          className="flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent"
        >
          <RotateCw className="h-3 w-3" /> Refresh
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-3 py-2">
        {jobs.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            No jobs yet — start a fetch, index or dossier and it lands here.
          </p>
        ) : (
          <ul className="space-y-2">
            {jobs.map((job) => {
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
                    <p role="alert" className="mt-0.5 rounded bg-red-500/10 px-1.5 py-0.5 text-[10px] text-red-600 dark:text-red-400">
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
