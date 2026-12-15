/**
 * The live processing log: the engine's own stdout, streamed over SSE while a
 * fetch, survey or dossier job runs, plus whatever a sandbox script printed.
 *
 * It is the editor group's panel, docked under the document the way a terminal
 * is, so the header carries a Script filter for the runs that land in it and
 * the panel's own control for folding it away.
 */

import { ChevronDown } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { postJobNotification } from "./jobNotifications";
import type { JobInfo } from "./types";
import { useWorkbenchStore } from "./workbench-store";

export default function LogConsole({
  onCollapse,
  narrow = false,
}: {
  onCollapse?: () => void;
  /** Too tight for the readouts: keep the title, the filter and the fold. */
  narrow?: boolean;
}) {
  const log = useWorkbenchStore((s) => s.log);
  const logSources = useWorkbenchStore((s) => s.logSources);
  const job = useWorkbenchStore((s) => s.job);
  const [scriptOnly, setScriptOnly] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const prevJobRef = useRef<{ id: string; status: JobInfo["status"] } | null>(null);

  // A line whose source is unknown — a log seeded without one — reads as "ui",
  // so only the two chatty origins are ever filtered on.
  const shown = useMemo(() => {
    if (!scriptOnly) return log;
    return log.filter((_, index) => (logSources?.[index] ?? "ui") === "script");
  }, [log, logSources, scriptOnly]);

  // A job finishing (done or error) is also posted to the app's Notifications.
  // Compare against the previous render's job so an unchanged job -- and a
  // mount with no job -- do not re-notify.
  useEffect(() => {
    const prev = prevJobRef.current;
    prevJobRef.current = job ? { id: job.id, status: job.status } : null;

    if (!job || (job.status !== "done" && job.status !== "error")) return;

    const firstFinish =
      !prev ||
      prev.id !== job.id ||
      (prev.status !== "done" && prev.status !== "error");
    if (firstFinish) {
      void postJobNotification(job);
    }
  }, [job]);

  useEffect(() => {
    // Follow the stream only when the operator is already near the bottom;
    // reading earlier output must not be yanked away.
    const el = scrollRef.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 48) {
      endRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [shown]);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-center justify-between border-b border-border px-3 py-1.5">
        <div className="flex items-center gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Output
          </h2>
          <button
            type="button"
            aria-pressed={scriptOnly}
            onClick={() => setScriptOnly((on) => !on)}
            title="Show only what the scripts you ran printed"
            className={cn(
              "rounded border px-1.5 py-0.5 text-[10px]",
              scriptOnly
                ? "border-primary/40 bg-primary/10 text-primary"
                : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            Script
          </button>
        </div>
        <div className="flex min-w-0 items-center gap-2">
          {job && (
            <span
              className={cn(
                "min-w-0 truncate rounded px-1.5 py-0.5 text-[10px] font-medium",
                narrow && "max-w-24",
                job.status === "queued" && "bg-muted text-muted-foreground",
                job.status === "running" && "bg-blue-500/10 text-blue-600 dark:text-blue-400",
                job.status === "done" && "bg-green-500/10 text-green-600 dark:text-green-400",
                job.status === "error" && "bg-red-500/10 text-red-600 dark:text-red-400",
              )}
              title={`${job.title} · ${job.status}`}
            >
              {job.title} · {job.status}
            </span>
          )}
          {narrow ? null : (
            <span className="text-[10px] text-muted-foreground">{shown.length} lines</span>
          )}
          {onCollapse ? (
            <button
              type="button"
              onClick={onCollapse}
              aria-label="Hide output"
              title="Hide output"
              className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <ChevronDown className="size-3" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>
      <div ref={scrollRef} className="flex-1 overflow-y-auto bg-muted/30 px-3 py-2">
        {shown.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            {scriptOnly
              ? "No script output yet — run a script and what it prints appears here."
              : "Run a fetch, survey or dossier and the engine's output streams here."}
          </p>
        ) : (
          <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed">
            {shown.map((line, index) => (
              <div
                key={index}
                className={cn(
                  line.startsWith("!!") && "text-red-600 dark:text-red-400",
                  line.startsWith("====") && "mt-1 font-semibold",
                )}
              >
                {line}
              </div>
            ))}
            <div ref={endRef} />
          </pre>
        )}
      </div>
    </div>
  );
}
