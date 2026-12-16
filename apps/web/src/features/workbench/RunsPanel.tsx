/**
 * The RUNS view: every method run the engine has written a sidecar for.
 *
 * A run leaves two files in `outputs/` — the surface, and the sidecar that says
 * how it was made. Until this view existed the sidecars were history nobody
 * listed: a screening result sat on the map with no way back to the run that
 * produced it, its scores, its grid, or the inputs it read before it resampled
 * them. Each row is that way back, and nothing more: what the method was, when
 * it ran, what it scored over the pixels it actually scored, the grid it was
 * written on, and a line naming what had to be resampled to get there.
 *
 * Three things shape it. The list is a read, never a run: this panel starts no
 * job and fetches no coverage. It is re-read when a job finishes, through the
 * store's job state — the same signal the folder view uses — so a run that just
 * landed is in the list without a timer. And every row's actions reuse a route
 * the workbench already has: the output path goes to the clipboard, the layer
 * to the store's own add-layer/refresh path, the sidecar to the editor that
 * already opens workspace text.
 *
 * Like every other sidebar view it takes no props and reads the workbench store
 * directly, so the sidebar can mount it without threading engine state through.
 */

import { ClipboardCheck, Copy, Eye, FileJson, Loader2, RotateCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { isRasterFileName } from "./fileList";
import { useScriptStore } from "./scriptStore";
import type { RunSummary } from "./types";
import { useWorkbenchStore } from "./workbench-store";
import { useWorkspaceLayout } from "./workspaceLayout";

/** The engine is not connected, in the voice the other panels refuse in. */
const NOT_CONNECTED = "The engine is not connected — start it from the Engine view";

const captionClass = "text-[10px] leading-snug text-muted-foreground";

const actionClass =
  "inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

/** The file name of a run's output, for the copy that names it in a sentence. */
function baseName(path: string): string {
  return path.split("/").pop() ?? path;
}

/** The file name without its extension — what `/layers` calls the layer. */
function stem(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * A run's `created` as the reader's own "when".
 *
 * The engine writes RFC 3339, which is a stamp to sort by and a poor thing to
 * read. A run that landed a moment ago reads "just now" rather than a date the
 * operator has to subtract from today; an old one falls back to its date.
 */
function formatWhen(created: string | undefined): string | null {
  if (!created) return null;
  const at = Date.parse(created);
  // A sidecar whose stamp is not a time is named by its output instead: the
  // row drops this line rather than printing "Invalid Date".
  if (Number.isNaN(at)) return null;
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} day${days === 1 ? "" : "s"} ago`;
  return new Date(at).toLocaleDateString();
}

/**
 * Newest first, always.
 *
 * The engine already orders its list, but the order is derived here too, so a
 * payload that arrives in any other order cannot make the panel say a newer run
 * came first. A sidecar without a `created` is not comparable and goes last,
 * keeping the order the engine sent it in.
 */
function orderRuns(runs: RunSummary[]): RunSummary[] {
  const at = (run: RunSummary): number => {
    const parsed = run.created ? Date.parse(run.created) : Number.NaN;
    return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
  };
  return [...runs].sort((left, right) => at(right) - at(left));
}

/** A score to two places: a suitability surface is read at that resolution. */
function scoreValue(value: number): string {
  return value.toFixed(2);
}

/**
 * What the surface scored, over the pixels it scored.
 *
 * `scored` is the denominator that matters: a mean over a surface that was
 * blank in most of its pixels says nothing about the ground. `excluded` is the
 * pixels a mask thinned out, named only when there were some.
 */
function scoreLine(run: RunSummary): string | null {
  const scores = run.scores;
  if (!scores) return null;
  const parts = [
    `min ${scoreValue(scores.min)}`,
    `mean ${scoreValue(scores.mean)}`,
    `max ${scoreValue(scores.max)}`,
    `${scores.scored} px scored`,
  ];
  if (scores.excluded > 0) parts.push(`${scores.excluded} masked`);
  if (scores.absent > 0) parts.push(`${scores.absent} blank`);
  return parts.join(" · ");
}

/** The grid the run was written on: two axes and the ground it covers. */
function gridLine(run: RunSummary): string | null {
  const grid = run.grid;
  if (!grid) return null;
  // 30 m, 10 m, 12.5 m: a cell size is not always a whole number of metres, and
  // printing 12.500000000000002 would be worse than printing 12.5.
  const cell = Math.round(grid.cell_m * 100) / 100;
  return `${grid.width} × ${grid.height} grid · ${cell} m cells`;
}

/**
 * What the run had to move onto its grid, in one line.
 *
 * The distinction the sidecar makes matters: a coverage resampled to a new
 * resolution smooths the data, while a class mask moved by nearest-neighbour
 * keeps its classes. Both are named because both change how a score is read.
 * A sidecar that predates the fields says nothing here rather than "nothing".
 */
function resampledLine(run: RunSummary): string | null {
  const resampled = run.resampled ?? [];
  const masks = run.resampled_masks ?? [];
  if (run.resampled === undefined && run.resampled_masks === undefined) return null;
  const parts: string[] = [];
  if (resampled.length) parts.push(`resampled ${resampled.join(", ")}`);
  if (masks.length) parts.push(`masks ${masks.join(", ")}`);
  return parts.length ? parts.join(" · ") : "nothing resampled";
}

/** The row's heading: the method's title, or its id when it has none. */
function titleOf(run: RunSummary): string {
  return run.title ?? run.method;
}

export default function RunsPanel() {
  const api = useWorkbenchStore((s) => s.api);
  const job = useWorkbenchStore((s) => s.job);
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const reloadLayers = useWorkbenchStore((s) => s.reloadLayers);
  const setStyle = useWorkbenchStore((s) => s.setStyle);
  const revealLayer = useWorkbenchStore((s) => s.revealLayer);

  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The row whose path is on the clipboard, and for how long it says so. */
  const [copied, setCopied] = useState<string | null>(null);
  const [revealing, setRevealing] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const previousJob = useRef<string | null>(null);

  const load = useCallback(async () => {
    if (!api) return;
    setBusy(true);
    setError(null);
    try {
      const listed = await api.runs();
      setRuns(listed.runs ?? []);
    } catch (failure) {
      // The engine's own sentence ("/runs → HTTP 500 — …"), not a status code:
      // the operator can act on what it says and not on what it numbers.
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }, [api]);

  // A run that just finished has a sidecar this list does not have yet. The job
  // state is the signal — the same one the folder view reads — so a finished
  // run lands in the list without polling anything.
  const jobStatus = job?.status ?? null;
  useEffect(() => {
    const finished = jobStatus === "done" || jobStatus === "error";
    const wasRunning = previousJob.current === "running" || previousJob.current === "queued";
    previousJob.current = jobStatus;
    if (!finished || !wasRunning) return;
    // Deferred like the folder view's reload: the finish arrives inside the
    // stream's own frame, and the engine's list is written after the job ends.
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [jobStatus, load]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const copyPath = async (run: RunSummary) => {
    try {
      await navigator.clipboard.writeText(run.output);
      setCopied(run.output);
      window.setTimeout(() => setCopied((current) => (current === run.output ? null : current)), 1500);
      appendLog(`copied ${run.output}`);
    } catch (failure) {
      appendLog(
        `!! could not copy ${run.output}: ${failure instanceof Error ? failure.message : String(failure)}`,
      );
    }
  };

  /**
   * The output is already a layer — the engine discovers `outputs/` on every
   * `/layers` call — so this re-reads that list, puts the layer on the map and
   * points the tree at its row. The same path the folder view takes, because
   * one run must not become two layers depending on where it was opened.
   */
  const showInLayers = async (run: RunSummary) => {
    const name = baseName(run.output);
    setRevealing(run.output);
    try {
      await reloadLayers();
      const layer = useWorkbenchStore
        .getState()
        .layers.find(
          (candidate) =>
            candidate.group === "output" &&
            (candidate.id === run.output || candidate.name === stem(run.output)),
        );
      if (!layer) {
        appendLog(`!! ${name} is not a raster the engine can read as a layer`);
        return;
      }
      setStyle(layer.id, { visible: true });
      revealLayer(layer.id);
      appendLog(`layer shown: ${name}`);
    } catch (failure) {
      appendLog(
        `!! could not reload the layer list: ${failure instanceof Error ? failure.message : String(failure)}`,
      );
    } finally {
      setRevealing(null);
    }
  };

  /**
   * The sidecar, as text, in the editor the workbench already has.
   *
   * `openScript` reads any workspace text (`/ws/text`), not only a `.rs`, so the
   * sidecar opens as a tab without a new editor route. It reports failure by
   * leaving no tab behind, which is what this checks.
   */
  const openSidecar = async (run: RunSummary) => {
    setOpening(run.sidecar);
    try {
      await useScriptStore.getState().openScript(run.sidecar);
      const opened = useScriptStore.getState().tabs.some((tab) => tab.path === run.sidecar);
      if (!opened) {
        appendLog(`!! could not open ${run.sidecar} — the engine did not send its text`);
        return;
      }
      useWorkspaceLayout.getState().setScreen("editor");
      appendLog(`opened ${run.sidecar}`);
    } finally {
      setOpening(null);
    }
  };

  const ordered = orderRuns(runs);
  const countLabel =
    ordered.length === 0 ? "no runs yet" : `${ordered.length} run${ordered.length === 1 ? "" : "s"} · newest first`;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border px-3 py-1.5">
        <p className="min-w-0 flex-1 truncate text-[10px] text-muted-foreground">{countLabel}</p>
        <button
          type="button"
          aria-label="Refresh the run list"
          title="Re-read the engine's run history"
          onClick={() => void load()}
          className={actionClass}
        >
          <RotateCw className={cn("size-3", busy && "animate-spin")} aria-hidden="true" />
          Refresh
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {error ? (
          <p
            role="alert"
            className="mb-2 rounded bg-red-500/10 px-2 py-1 font-mono text-[10px] leading-snug break-words text-red-600 dark:text-red-400"
          >
            {error}
          </p>
        ) : null}

        {api === null ? (
          <p className={cn("py-6 text-center text-xs", captionClass)}>{NOT_CONNECTED}.</p>
        ) : ordered.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            No runs yet — run a method in Methods.
          </p>
        ) : (
          <ul className="space-y-2">
            {ordered.map((run) => {
              const when = formatWhen(run.created);
              const scores = scoreLine(run);
              const grid = gridLine(run);
              const resampled = resampledLine(run);
              const title = titleOf(run);
              const drawable = isRasterFileName(run.output);
              return (
                <li key={run.sidecar} className="rounded border border-border px-2 py-1.5">
                  <div className="flex items-baseline gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-[11px] font-medium" title={title}>
                      {title}
                    </span>
                    {when ? (
                      <span className="ms-auto shrink-0 text-[10px] text-muted-foreground">{when}</span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground" title={run.output}>
                    {run.title ? `${run.method} · ` : ""}
                    {run.output}
                  </p>
                  {scores ? (
                    <p className="mt-0.5 text-[10px] tabular-nums text-foreground/80">{scores}</p>
                  ) : null}
                  {grid ? <p className="text-[10px] text-muted-foreground">{grid}</p> : null}
                  {resampled ? <p className="text-[10px] text-muted-foreground">{resampled}</p> : null}

                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      aria-label={`Copy the output path of ${title}`}
                      title={`Copy ${run.output}`}
                      onClick={() => void copyPath(run)}
                      className={actionClass}
                    >
                      {copied === run.output ? (
                        <ClipboardCheck className="size-3" aria-hidden="true" />
                      ) : (
                        <Copy className="size-3" aria-hidden="true" />
                      )}
                      {copied === run.output ? "Copied" : "Copy path"}
                    </button>
                    <button
                      type="button"
                      aria-label={`Show ${title} in the map layers`}
                      disabled={!drawable || revealing === run.output}
                      title={
                        drawable
                          ? `Reload the layer list and show ${baseName(run.output)}`
                          : `${baseName(run.output)} is not a GeoTIFF — the map cannot draw it`
                      }
                      onClick={() => void showInLayers(run)}
                      className={actionClass}
                    >
                      {revealing === run.output ? (
                        <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <Eye className="size-3" aria-hidden="true" />
                      )}
                      Map
                    </button>
                    <button
                      type="button"
                      aria-label={`Open the sidecar of ${title}`}
                      title={`Open ${run.sidecar} in the editor`}
                      disabled={opening === run.sidecar}
                      onClick={() => void openSidecar(run)}
                      className={actionClass}
                    >
                      {opening === run.sidecar ? (
                        <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <FileJson className="size-3" aria-hidden="true" />
                      )}
                      Sidecar
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {ordered.length === 0 || api === null ? null : (
          <p className={cn("mt-2", captionClass)}>
            Every method run writes its sidecar beside its output in{" "}
            <span className="font-mono">outputs/</span>; this is that list, not a cache of it.
          </p>
        )}
      </div>
    </div>
  );
}
