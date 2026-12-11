/**
 * The Python console: code against the real engine environment, run as a job.
 *
 * Same trust model as the QGIS console — the analyst's own machine, their own
 * files. Code runs in a fresh interpreter with the engine importable; its
 * stdout streams into the workbench log and — here — into an output pane
 * beside the editor, so a run's result never hides in another tab.
 */

import { Copy, Eraser, Loader2, Play, TerminalSquare } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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

const SNIPPETS: { label: string; code: string }[] = [
  {
    label: "Inspect the AOI",
    code: `import src.config as cfg

print(f"AOI {cfg.AOI_SLUG or 'default'}")
print(f"centre   {cfg.TARGET_LAT:.5f}, {cfg.TARGET_LON:.5f}")
print(f"half     {cfg.HALF_DEG} deg (~{cfg.HALF_DEG * 111:.1f} km)")
print(f"crs      EPSG:{cfg.EPSG} (UTM {cfg.UTM_ZONE}, {cfg.CELL:.0f} m cell)")
print(f"raw       {cfg.RAW}")
print(f"outputs   {cfg.OUT}")`,
  },
  {
    label: "Raster statistics",
    code: `import numpy as np
import rasterio
import src.config as cfg

for path in sorted(cfg.RAW.glob("*.tif"))[:6]:
    with rasterio.open(path) as src:
        band = src.read(1, masked=True)
    values = band.compressed()
    print(
        f"{path.name:24s} min {values.min():>10.3f}  "
        f"max {values.max():>10.3f}  mean {values.mean():>10.3f}"
    )`,
  },
  {
    label: "Run the water survey",
    code: `from src.engines.water import run_water_survey

run_water_survey()`,
  },
  {
    label: "Write an artifact",
    code: `import src.config as cfg

out = cfg.OUT / "console_note.txt"
out.write_text(f"written from the console at {cfg.TARGET_LAT}, {cfg.TARGET_LON}\\n", encoding="utf-8")
print("wrote", out)`,
  },
];

type OutputLine = { text: string; stream: "out" | "error" | "info" };

function elapsed(job: { started: number | null; finished: number | null } | null): string | null {
  if (!job?.started) return null;
  const end = job.finished ?? Date.now() / 1000;
  const seconds = Math.max(0, end - job.started);
  return seconds < 1 ? `${Math.round(seconds * 1000)} ms` : `${seconds.toFixed(1)} s`;
}

export default function ConsoleTab() {
  const api = useWorkbenchStore((s) => s.api);
  const job = useWorkbenchStore((s) => s.job);
  const log = useWorkbenchStore((s) => s.log);
  const startJob = useWorkbenchStore((s) => s.startJob);

  const [code, setCode] = useState(DEFAULT_SNIPPET);
  const [timeoutSeconds, setTimeoutSeconds] = useState(300);
  const [runStart, setRunStart] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const outputRef = useRef<HTMLDivElement>(null);

  const busy = job?.status === "queued" || job?.status === "running";
  const isConsoleJob = job?.kind === "exec";
  const jobStatus = isConsoleJob ? job?.status : undefined;

  // The run's own output: everything the shared log gained since Run was
  // pressed. Jobs are serialised, so nothing else writes to it mid-run.
  const output: OutputLine[] = useMemo(() => {
    if (runStart === null) return [];
    return log.slice(runStart).map((text) => ({
      text,
      stream: text.startsWith("!!") || text.startsWith("Traceback") || /^\s+File "/.test(text)
        ? "error"
        : text.startsWith("engine") || text.startsWith("console")
          ? "info"
          : "out",
    }));
  }, [log, runStart]);

  useEffect(() => {
    const node = outputRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [output]);

  const run = useCallback(async () => {
    if (!api || busy || !code.trim()) return;
    setRunStart(useWorkbenchStore.getState().log.length);
    await startJob((client) => client.exec(code, timeoutSeconds), "Console");
  }, [api, busy, code, startJob, timeoutSeconds]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      void run();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      const { selectionStart, selectionEnd, value } = event.currentTarget;
      const next = `${value.slice(0, selectionStart)}    ${value.slice(selectionEnd)}`;
      setCode(next);
      requestAnimationFrame(() => {
        const editor = editorRef.current;
        if (editor) editor.selectionStart = editor.selectionEnd = selectionStart + 4;
      });
      return;
    }
    if (event.key === "Enter") {
      // Keep the current line's indentation — the engine code is Python.
      const { selectionStart, value } = event.currentTarget;
      const lineStart = value.lastIndexOf("\n", selectionStart - 1) + 1;
      const indent = value.slice(lineStart, selectionStart).match(/^[ \t]*/)?.[0] ?? "";
      if (indent) {
        event.preventDefault();
        const next = `${value.slice(0, selectionStart)}\n${indent}${value.slice(selectionStart)}`;
        setCode(next);
        requestAnimationFrame(() => {
          const editor = editorRef.current;
          if (editor) editor.selectionStart = editor.selectionEnd = selectionStart + 1 + indent.length;
        });
      }
    }
  };

  const copyOutput = async () => {
    if (output.length === 0) return;
    await navigator.clipboard.writeText(output.map((line) => line.text).join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1">
        <TerminalSquare className="h-3.5 w-3.5 text-muted-foreground" />
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Python console
        </h2>
        <span className="hidden text-[10px] text-muted-foreground md:inline">
          engine env · <code className="font-mono">import src.config as cfg</code> · Ctrl+Enter runs
        </span>

        <div className="ms-auto flex items-center gap-1.5">
          <select
            aria-label="Insert a snippet"
            value=""
            onChange={(event) => {
              const snippet = SNIPPETS.find((item) => item.label === event.target.value);
              if (snippet) {
                setCode(snippet.code);
                editorRef.current?.focus();
              }
            }}
            className="max-w-36 rounded border border-border bg-background px-1.5 py-0.5 text-[11px]"
          >
            <option value="" disabled>
              Insert snippet…
            </option>
            {SNIPPETS.map((snippet) => (
              <option key={snippet.label} value={snippet.label}>
                {snippet.label}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-1 text-[10px] text-muted-foreground">
            timeout
            <input
              type="number"
              min={1}
              max={3600}
              value={timeoutSeconds}
              onChange={(event) => setTimeoutSeconds(Number(event.target.value) || 300)}
              className="w-14 rounded border border-border bg-background px-1 py-0.5 font-mono text-[10px]"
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

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <textarea
          ref={editorRef}
          value={code}
          onChange={(event) => setCode(event.target.value)}
          onKeyDown={onKeyDown}
          spellCheck={false}
          aria-label="Python code to run in the engine"
          className="min-h-0 flex-1 resize-none bg-muted/20 px-3 py-2 font-mono text-[12px] leading-relaxed outline-none"
          placeholder="# Write Python — Ctrl+Enter runs it"
        />

        <div className="flex min-h-0 flex-1 flex-col border-t border-border lg:border-s lg:border-t-0">
          <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-2 py-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Output
            </span>
            {jobStatus && (
              <span
                className={cn(
                  "rounded px-1.5 py-0.5 text-[10px] font-medium",
                  jobStatus === "running" && "bg-blue-500/10 text-blue-600 dark:text-blue-400",
                  jobStatus === "done" && "bg-green-500/10 text-green-600 dark:text-green-400",
                  jobStatus === "error" && "bg-red-500/10 text-red-600 dark:text-red-400",
                )}
              >
                {jobStatus}
                {elapsed(job) ? ` · ${elapsed(job)}` : ""}
              </span>
            )}
            <div className="ms-auto flex items-center gap-1">
              <button
                type="button"
                onClick={() => void copyOutput()}
                disabled={output.length === 0}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent disabled:opacity-40"
              >
                <Copy className="h-3 w-3" /> {copied ? "copied" : "copy"}
              </button>
              <button
                type="button"
                onClick={() => setRunStart(useWorkbenchStore.getState().log.length)}
                disabled={output.length === 0 && runStart === null}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent disabled:opacity-40"
              >
                <Eraser className="h-3 w-3" /> clear
              </button>
            </div>
          </div>
          <div ref={outputRef} className="min-h-0 flex-1 overflow-auto bg-muted/40 px-3 py-1.5">
            {output.length === 0 ? (
              <p className="py-3 text-center text-[11px] text-muted-foreground">
                {busy ? "running…" : "Run something — stdout and tracebacks land here."}
              </p>
            ) : (
              <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed">
                {output.map((line, index) => (
                  <div
                    key={index}
                    className={cn(
                      line.stream === "error" && "text-red-600 dark:text-red-400",
                      line.stream === "info" && "text-muted-foreground",
                    )}
                  >
                    {line.text}
                  </div>
                ))}
              </pre>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
