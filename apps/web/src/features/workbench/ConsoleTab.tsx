/**
 * The Python console: code against the real engine environment, run as a job.
 *
 * Same trust model as the QGIS console — the analyst's own machine, their own
 * files. Code runs in a fresh interpreter with the engine importable; stdout
 * streams into the workbench log, and anything written to `cfg.OUT` appears
 * in the layer tree and artifact list when the run finishes.
 */

import { Loader2, Play } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { useWorkbenchStore } from "./workbench-store";

const DEFAULT_SNIPPET = `# The engine environment: import it exactly as the pipelines do.
import src.config as cfg

print(f"AOI {cfg.AOI_SLUG or 'default'} at ({cfg.TARGET_LAT:.5f}, {cfg.TARGET_LON:.5f})")
print(f"Outputs dir: {cfg.OUT}")

# Write rasters, maps or tables to cfg.OUT and they appear in the
# layer tree and the artifact list when this run finishes. For example:
# (cfg.OUT / "my_note.txt").write_text("written from the console")
`;

export default function ConsoleTab() {
  const api = useWorkbenchStore((s) => s.api);
  const job = useWorkbenchStore((s) => s.job);
  const startJob = useWorkbenchStore((s) => s.startJob);
  const [code, setCode] = useState(DEFAULT_SNIPPET);
  const [timeoutSeconds, setTimeoutSeconds] = useState(300);

  // A previous console run's outcome, if the active job is an exec.
  const busy = job?.status === "queued" || job?.status === "running";
  const isConsoleJob = job?.kind === "exec";
  const lastStatus = isConsoleJob ? job?.status : undefined;

  const run = async () => {
    if (!api || busy || !code.trim()) return;
    await startJob((client) => client.exec(code, timeoutSeconds), "Console");
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-center gap-2 border-b border-border px-3 py-1.5">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Python console
        </h2>
        <span className="text-[10px] text-muted-foreground">
          runs in the engine environment — <code className="font-mono">import src.config as cfg</code>
        </span>
        <div className="ms-auto flex items-center gap-2">
          <label className="flex items-center gap-1 text-[10px] text-muted-foreground">
            timeout
            <input
              type="number"
              min={1}
              max={3600}
              value={timeoutSeconds}
              onChange={(event) => setTimeoutSeconds(Number(event.target.value) || 300)}
              className="w-16 rounded border border-border bg-background px-1 py-0.5 font-mono text-[10px]"
              aria-label="Console timeout in seconds"
            />
            s
          </label>
          <button
            type="button"
            disabled={busy || !api}
            onClick={() => void run()}
            className="flex items-center gap-1.5 rounded bg-primary px-2.5 py-1 text-[11px] font-semibold text-primary-foreground disabled:opacity-50"
          >
            {busy && isConsoleJob ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Play className="h-3 w-3" />
            )}
            Run
          </button>
        </div>
      </div>

      <textarea
        value={code}
        onChange={(event) => setCode(event.target.value)}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
            event.preventDefault();
            void run();
          }
        }}
        spellCheck={false}
        aria-label="Python code to run in the engine"
        className="min-h-0 flex-1 resize-none bg-muted/30 px-3 py-2 font-mono text-[12px] leading-relaxed outline-none"
        placeholder="# Write Python — Ctrl+Enter runs it"
      />

      {lastStatus && (
        <p
          className={cn(
            "border-t border-border px-3 py-1 text-[10px]",
            lastStatus === "error" && "text-red-600 dark:text-red-400",
            lastStatus === "done" && "text-green-600 dark:text-green-400",
            lastStatus === "running" && "text-muted-foreground",
          )}
        >
          {lastStatus === "running" && "running — output streams in the Log tab"}
          {lastStatus === "done" && "finished — new artifacts are in the layer tree and Artifacts tab"}
          {lastStatus === "error" && "failed — see the Log tab for the traceback"}
        </p>
      )}
    </div>
  );
}
