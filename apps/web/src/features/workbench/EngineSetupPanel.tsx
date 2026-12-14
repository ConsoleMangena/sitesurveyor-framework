/**
 * The Sandbox's engine setup: which Python runs the analysis engine.
 *
 * The engine is a real Python pipeline, so the page cannot start without an
 * interpreter that has its stack. Rather than a dead "engine is not reachable"
 * screen, this shows the interpreters the shell found and what each one is
 * missing, and offers the two ways out: install the requirements into one the
 * operator already has, or let the shell build a private environment.
 *
 * Nothing here requires a system GDAL — `rasterio` and `pyproj` carry GDAL and
 * PROJ inside their wheels, which is why the rows read them out as versions
 * rather than looking for binaries.
 */

import { useCallback, useEffect, useState } from "react";
import { Cloud, Laptop } from "lucide-react";
import { useWorkbenchStore } from "./workbench-store";
import { AlertTriangle, Check, Download, Loader2, RefreshCw, TerminalSquare } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  ENGINE_PACKAGES,
  choosePythons,
  describeReport,
  engineSources,
  installCommand,
  installInto,
  interpreterCommand,
  listPythons,
  prepareEnvironment,
  pythonSetupAvailable,
  reportState,
  type EngineSources,
  type PythonReport,
} from "@/lib/desktop/engineSetup";

interface EngineSetupProps {
  /** Called once an interpreter is chosen, so the page can reconnect. */
  onReady?: () => void;
  /** The hosted-engine form, shown as the fallback path. */
  children?: React.ReactNode;
}

function StateBadge({ state }: { state: "ready" | "incomplete" | "unusable" }) {
  return (
    <span
      className={cn(
        "shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
        state === "ready" && "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
        state === "incomplete" && "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400",
        state === "unusable" && "border-border bg-muted text-muted-foreground",
      )}
    >
      {state === "ready" ? "ready" : state === "incomplete" ? "needs packages" : "unusable"}
    </span>
  );
}

function Row({
  report,
  busy,
  onUse,
}: {
  report: PythonReport;
  busy: boolean;
  onUse: (report: PythonReport) => void;
}) {
  const state = reportState(report);
  return (
    <li className="rounded border border-border bg-background p-2">
      <div className="flex items-center gap-2">
        <StateBadge state={state} />
        <span className="min-w-0 flex-1 truncate font-mono text-[11px]" title={interpreterCommand(report)}>
          {interpreterCommand(report)}
        </span>
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
          {report.version || "—"}
          {report.bits ? ` · ${report.bits}-bit` : ""}
          {report.in_venv ? " · venv" : ""}
        </span>
        <button
          type="button"
          disabled={state !== "ready" || busy}
          onClick={() => onUse(report)}
          className="shrink-0 rounded border border-border px-2 py-0.5 text-[11px] hover:bg-accent disabled:opacity-40"
        >
          Use this
        </button>
      </div>
      <p className="mt-1 truncate font-mono text-[10px] text-muted-foreground" title={describeReport(report)}>
        {describeReport(report)}
      </p>
      {state === "incomplete" ? (
        <pre className="mt-1 overflow-x-auto rounded bg-muted/60 px-1.5 py-1 font-mono text-[10px]">{installCommand(report)}</pre>
      ) : null}
    </li>
  );
}

/**
 * Which backend this desktop works against.
 *
 * These are two different products, not two ways of doing the same thing: the
 * cloud one keeps the workspace's folders, its Storage archive and the tokens
 * it saved, and a survey keeps running when the lid closes; this machine runs
 * the Python that is already installed and never sends anything anywhere. The
 * choice is worth a click rather than a guess, so it is a click.
 */
function BackendChoice({ localAvailable = true }: { localAvailable?: boolean }) {
  const mode = useWorkbenchStore((s) => s.engineMode);
  const setEngineMode = useWorkbenchStore((s) => s.setEngineMode);
  const options = [
    {
      value: "cloud" as const,
      icon: Cloud,
      title: "Cloud workspace",
      detail: "The deployed engine: workspace folders, the Storage archive, a survey that outlives this laptop.",
    },
    {
      value: "local" as const,
      icon: Laptop,
      title: "This machine",
      detail: "The Python installed here. Nothing is uploaded, and nothing survives losing the disk.",
    },
  ];

  return (
    <div className="rounded border border-border bg-background p-2">
      <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        Where the Sandbox works
      </p>
      <div className="grid gap-1.5 sm:grid-cols-2">
        {options.map((option) => {
          const Icon = option.icon;
          const active = mode === option.value;
          // An install with no engine sources cannot run this machine's Python,
          // so offering it is a trap: pressing it stores a choice that fails on
          // every restart afterwards.
          const unavailable = option.value === "local" && !localAvailable;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              disabled={unavailable}
              title={unavailable ? "This install carries no engine sources, so only the cloud workspace can run here." : undefined}
              onClick={() => void setEngineMode(option.value)}
              className={cn(
                "rounded border p-2 text-start transition-colors",
                active
                  ? "border-primary bg-primary/5"
                  : "border-border hover:bg-accent/50",
                unavailable && "cursor-not-allowed opacity-50 hover:bg-transparent",
              )}
            >
              <span className="flex items-center gap-1.5 text-[12px] font-semibold">
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                {option.title}
                {active ? <Check className="h-3 w-3 text-primary" aria-hidden="true" /> : null}
              </span>
              <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
                {unavailable ? "Not in this install: it ships the shell, not the Python pipeline." : option.detail}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function EngineSetupPanel({ onReady, children }: EngineSetupProps) {
  const available = pythonSetupAvailable();
  const [reports, setReports] = useState<PythonReport[] | null>(null);
  const [sources, setSources] = useState<EngineSources | null>(null);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Why the last connection failed, when the store knows: "the engine refused
  // this session" is a credential problem and no amount of Python fixes it.
  const connectionError = useWorkbenchStore((s) => s.connectionError);
  const connection = useWorkbenchStore((s) => s.connection);

  const refresh = useCallback(async () => {
    if (!available) return;
    try {
      setReports(await listPythons());
    } catch (cause) {
      setReports([]);
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [available]);

  useEffect(() => {
    if (!available) return;
    void (async () => setSources(await engineSources()))();
  }, [available]);

  useEffect(() => {
    // The report is remote data: this effect exists to fetch it, and the
    // state it sets arrives after the await -- not on the synchronous path.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);

  const use = async (report: PythonReport) => {
    setBusy(true);
    setError(null);
    try {
      await choosePythons(report.program, report.args);
      onReady?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const installIntoFirst = async () => {
    const target = reports?.find((report) => reportState(report) === "incomplete");
    if (!target) return;
    setBusy(true);
    setError(null);
    setLog("");
    try {
      const result = await installInto(interpreterCommand(target));
      setLog(result.log.trim() || "(no output)");
      if (result.ok) {
        await refresh();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const prepare = async () => {
    setBusy(true);
    setError(null);
    setLog("");
    try {
      const result = await prepareEnvironment();
      setLog(result.log.trim() || "(no output)");
      if (result.ok) {
        await refresh();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const incomplete = reports?.find((report) => reportState(report) === "incomplete");
  const ready = reports?.some((report) => reportState(report) === "ready") ?? false;

  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 overflow-y-auto p-6">
      <div className="w-full max-w-2xl space-y-3">
        <BackendChoice localAvailable={sources === null || sources.dir !== null} />
        <div className="flex items-center gap-2">
          <TerminalSquare className="h-5 w-5 text-primary" aria-hidden="true" />
          <h2 className="text-base font-semibold">Choose the Python that runs the engine</h2>
        </div>
        <p className="text-xs text-muted-foreground">
          The Sandbox runs <code className="rounded bg-muted px-1">apps/engine</code> as a real Python
          process. Any CPython 3.11–3.14 with {ENGINE_PACKAGES.length} packages will do — there is no
          GDAL to install separately: the rasterio and pyproj wheels carry their own.
        </p>

        {connectionError ? (
          <p className="flex items-start gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] text-amber-700 dark:text-amber-400">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
            {connection === "refused"
              ? `The engine answered but refused this session: ${connectionError}. Sign in again, then reconnect.`
              : `The Sandbox could not reach an engine: ${connectionError}.`}
          </p>
        ) : null}

        {sources && sources.dir === null ? (
          <div className="space-y-1.5 rounded border border-border bg-muted/40 p-2 text-xs text-muted-foreground">
            <p>
              This install does not carry the engine sources, so{" "}
              <span className="font-semibold">This machine</span> has nothing to run here. That is
              how the installer is built: it ships the shell, not the Python pipeline.
            </p>
            <p>
              Use the cloud workspace below; it needs no Python at all. To run the pipeline locally,
              point <code className="rounded bg-muted px-1">SITESURVEYOR_ENGINE_DIR</code> at an{" "}
              <code className="rounded bg-muted px-1">apps/engine</code> checkout and reopen the app.
            </p>
          </div>
        ) : !available ? (
          <p className="rounded border border-border bg-muted/40 p-2 text-xs text-muted-foreground">
            The desktop shell is what finds interpreters. In a browser, connect to a hosted engine below.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void refresh()}
                disabled={busy}
                className="flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] hover:bg-accent disabled:opacity-50"
              >
                <RefreshCw className="h-3 w-3" /> Check again
              </button>
              <button
                type="button"
                onClick={() => void prepare()}
                disabled={busy}
                className="flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] hover:bg-accent disabled:opacity-50"
                title="Let the shell build a private environment in app data — uv when it is available, otherwise venv"
              >
                {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
                Build a private environment
              </button>
              {incomplete ? (
                <button
                  type="button"
                  onClick={() => void installIntoFirst()}
                  disabled={busy}
                  className="flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] hover:bg-accent disabled:opacity-50"
                  title="Run pip install -r requirements.txt -r requirements-workbench.txt into the interpreter above"
                >
                  <Download className="h-3 w-3" /> Install into {incomplete.program.split(/[\\/]/).pop()}
                </button>
              ) : null}
              {ready ? (
                <span className="flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
                  <Check className="h-3 w-3" /> an interpreter is ready — press Use this
                </span>
              ) : null}
            </div>

            {reports === null ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Asking the interpreters on this machine…
              </div>
            ) : reports.length === 0 ? (
              <p className="rounded border border-border bg-muted/40 p-2 text-xs text-muted-foreground">
                No Python was found. Install Python 3.11–3.14 from python.org, then press Check again.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {reports.map((report) => (
                  <Row
                    key={`${report.program}-${report.args.join(" ")}`}
                    report={report}
                    busy={busy}
                    onUse={(picked) => void use(picked)}
                  />
                ))}
              </ul>
            )}
          </>
        )}

        {error ? (
          <p className="flex items-start gap-1.5 rounded border border-red-500/40 bg-red-500/10 p-2 text-[11px] text-red-600 dark:text-red-400">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> {error}
          </p>
        ) : null}

        {log ? (
          <pre className="max-h-48 overflow-auto rounded border border-border bg-muted/50 p-2 font-mono text-[10px] leading-snug">
            {log}
          </pre>
        ) : null}

        {children ? (
          <div className="border-t border-border pt-3">
            <p className="pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Or use a hosted engine
            </p>
            {children}
          </div>
        ) : null}
      </div>
    </div>
  );
}
