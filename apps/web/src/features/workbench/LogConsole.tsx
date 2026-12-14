/**
 * The live processing log: the engine's own stdout, streamed over SSE while a
 * fetch, survey or dossier job runs.
 */

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { postJobNotification } from "./jobNotifications";
import type { JobInfo } from "./types";
import { useWorkbenchStore } from "./workbench-store";

export default function LogConsole() {
  const log = useWorkbenchStore((s) => s.log);
  const job = useWorkbenchStore((s) => s.job);
  const endRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const prevJobRef = useRef<{ id: string; status: JobInfo["status"] } | null>(null);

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
  }, [log]);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-center justify-between border-b border-border px-3 py-1.5">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Engine log
        </h2>
        <div className="flex items-center gap-2">
          {job && (
            <span
              className={cn(
                "rounded px-1.5 py-0.5 text-[10px] font-medium",
                job.status === "queued" && "bg-muted text-muted-foreground",
                job.status === "running" && "bg-blue-500/10 text-blue-600 dark:text-blue-400",
                job.status === "done" && "bg-green-500/10 text-green-600 dark:text-green-400",
                job.status === "error" && "bg-red-500/10 text-red-600 dark:text-red-400",
              )}
            >
              {job.title} · {job.status}
            </span>
          )}
          <span className="text-[10px] text-muted-foreground">{log.length} lines</span>
        </div>
      </div>
      <div ref={scrollRef} className="flex-1 overflow-y-auto bg-muted/30 px-3 py-2">
        {log.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            Run a fetch, survey or dossier and the engine's output streams here.
          </p>
        ) : (
          <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed">
            {log.map((line, index) => (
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
