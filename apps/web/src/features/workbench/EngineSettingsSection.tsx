import { useCallback, useEffect, useState } from "react";
import { FlaskConical, Loader2, Play, RefreshCw, Square } from "lucide-react";

import { cn } from "@/lib/utils";

import {
  desktopEngineStats,
  desktopEngineStatus,
  startEngineContainer,
  stopEngineContainer,
  type EngineHostStatus,
  type EngineStats,
} from "./engineApi";
import { canOpenSandbox, openSandbox, sandboxIsOpen } from "./openSandbox";

/** One label/value line: the label says what, the value is the reading itself. */
function Reading({
  label,
  value,
  hint,
  mono = true,
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  mono?: boolean;
}) {
  return (
    <div className="min-w-0 px-3 py-2">
      <dt className="text-[9px] font-medium tracking-wider text-muted-foreground uppercase">
        {label}
      </dt>
      <dd
        className={cn(
          "mt-0.5 min-w-0 text-[11px] leading-snug break-words text-foreground",
          mono && "font-mono",
        )}
      >
        {value}
        {hint ? (
          <span className="mt-0.5 block font-sans text-[10px] leading-snug text-muted-foreground">
            {hint}
          </span>
        ) : null}
      </dd>
    </div>
  );
}

/** A slim bar for a percentage, drawn beside the number rather than instead of it. */
function Meter({ fraction, tone }: { fraction: number; tone: "accent" | "warn" }) {
  const width = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0)) * 100;
  return (
    <span
      aria-hidden="true"
      className="mt-1.5 block h-1 w-full overflow-hidden rounded-full bg-muted"
    >
      <span
        className={cn("block h-full rounded-full transition-[width]", {
          "bg-emerald-500": tone === "accent" && width < 85,
          "bg-amber-500": tone === "warn" || width >= 85,
        })}
        style={{ width: `${width}%` }}
      />
    </span>
  );
}

/**
 * The Sandbox engine's controls, in the sidebar where the other views live.
 *
 * Desktop only — the engine runs in a container on this machine, so a browser
 * has nothing to control. Shows which container runtime the shell found (Kiri
 * preferred, Docker Desktop accepted), whether the engine container is up, live
 * CPU and memory of that one container, and start/stop plus a jump into the
 * Sandbox window.
 *
 * Two rules shape the layout. It is a narrow rail, so every reading stacks —
 * label over value — instead of a label/value row that has to truncate. And it
 * only states what it can read: the old fixed line of caps ("1 GB · 2 CPU · 512
 * pids") was a claim about the container that no call verified, and this
 * runtime was seen ignoring it, so the memory cap shown is the one the daemon
 * reports.
 */
export default function EngineSettingsSection() {
  const [status, setStatus] = useState<EngineHostStatus | null>(null);
  const [stats, setStats] = useState<EngineStats | null>(null);
  const [busy, setBusy] = useState<"start" | "stop" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  // null means "this shell cannot say", which keeps the button: hiding the one
  // way in because the answer was missing would be worse than a spare button.
  const [sandboxOpen, setSandboxOpen] = useState<boolean | null>(null);

  // One read of everything: who answered, what the container is doing, and —
  // only when it is up — the live snapshot. Keeping the stats here rather than
  // in an effect body means a start that just turned "running" has its numbers
  // in the same breath, instead of "reading…" until the next tick.
  const refresh = useCallback(async () => {
    const next = await desktopEngineStatus();
    setStatus(next);
    setStats(next?.running ? await desktopEngineStats() : null);
    setSandboxOpen(await sandboxIsOpen());
    setCheckedAt(new Date().toLocaleTimeString());
  }, []);

  // Kicked off on a task rather than in the effect body: the first read ends in
  // setState, and doing that synchronously here is what the lint rule (rightly)
  // calls a cascading render.
  useEffect(() => {
    const first = setTimeout(() => void refresh(), 0);
    return () => clearTimeout(first);
  }, [refresh]);

  // Live readout while the container is up — one daemon snapshot per poll — and
  // a slower status poll while it is down, so a start from another window shows
  // here instead of leaving a stale "stopped" badge on screen.
  useEffect(() => {
    const period = status?.running === true ? 5000 : 15000;
    const timer = setInterval(() => {
      if (status?.running === true) {
        void desktopEngineStats().then(setStats);
      } else {
        void refresh();
      }
    }, period);
    return () => clearInterval(timer);
  }, [status?.running, refresh]);

  const start = async () => {
    setBusy("start");
    setError(null);
    try {
      const next = await startEngineContainer();
      setStatus(next);
      setStats(next?.running ? await desktopEngineStats() : null);
      if (!next?.running) setError(next?.error ?? "the engine container did not start");
    } catch (err) {
      setError(err instanceof Error ? err.message : "the engine container did not start");
    } finally {
      setBusy(null);
    }
  };

  const stop = async () => {
    setBusy("stop");
    setError(null);
    try {
      await stopEngineContainer();
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "the engine container did not stop");
    } finally {
      setBusy(null);
    }
  };

  if (!canOpenSandbox()) return null;

  const running = status?.running === true;
  const runtime = status?.runtime && status.runtime !== "none" ? status.runtime : null;
  const memoryPct = stats?.memory_limit
    ? (stats.memory_bytes / stats.memory_limit) * 100
    : null;
  const message = error ?? status?.error ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
        {/* State first: what is true right now, and what is being talked to. */}
        <section className="rounded border border-border">
          <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
            <span className="flex min-w-0 items-center gap-1.5">
              <span
                aria-hidden="true"
                className={cn("size-1.5 shrink-0 rounded-full", {
                  "bg-emerald-500": running,
                  "bg-muted-foreground/50": !running,
                })}
              />
              <span
                className="truncate text-[11px] font-medium text-foreground"
                aria-live="polite"
              >
                {running ? "engine running" : "engine stopped"}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1">
              <span
                className="rounded border border-border px-1.5 py-0.5 text-[9px] tracking-wider text-muted-foreground uppercase"
                title="Container runtime the shell connected to"
              >
                {runtime ?? "no runtime"}
              </span>
              <button
                type="button"
                aria-label="Refresh engine status"
                title="Refresh engine status"
                disabled={busy !== null}
                onClick={() => void refresh()}
                className="grid size-5 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
              >
                <RefreshCw className="size-3" aria-hidden="true" />
              </button>
            </span>
          </div>

          <dl className="divide-y divide-border">
            <Reading
              label="Image"
              value={status?.image ?? "—"}
              hint="Pulled on first start; the tag is the shell's own version."
            />
            <Reading
              label="Loopback port"
              value={status?.port ?? "—"}
              hint={status?.port ? "The page and the engine share this one address." : undefined}
            />
            <Reading
              label="Live use"
              mono={false}
              value={
                stats ? (
                  <span className="block font-mono text-[11px]">
                    {`cpu ${stats.cpu_percent.toFixed(1)}% · mem ${(stats.memory_bytes / 1048576).toFixed(0)}/${(stats.memory_limit / 1048576).toFixed(0)} MB`}
                    <Meter
                      fraction={(stats.memory_limit ? stats.memory_bytes / stats.memory_limit : 0)}
                      tone={memoryPct !== null && memoryPct > 70 ? "warn" : "accent"}
                    />
                  </span>
                ) : running ? (
                  <span className="text-muted-foreground">reading…</span>
                ) : (
                  <span className="text-muted-foreground">— the container is stopped</span>
                )
              }
            />
          </dl>
        </section>

        {message ? (
          <p
            role="alert"
            className="rounded border border-destructive/20 bg-destructive/10 px-2.5 py-2 text-[10px] leading-relaxed text-destructive"
          >
            {message}
          </p>
        ) : null}

        <div className="flex flex-col gap-1.5">
          {running ? (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void stop()}
              className="flex w-full items-center justify-center gap-1.5 rounded border border-border px-2 py-1.5 text-[11px] hover:bg-accent disabled:opacity-50"
            >
              {busy === "stop" ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Square className="size-3.5" aria-hidden="true" />
              )}
              Stop engine
            </button>
          ) : (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void start()}
              className="flex w-full items-center justify-center gap-1.5 rounded bg-primary px-2 py-1.5 text-[11px] font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {busy === "start" ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Play className="size-3.5" aria-hidden="true" />
              )}
              Start engine
            </button>
          )}
          {/* An open Sandbox makes this button a no-op that looks like a
              control: the window is already focused, and `workbench_open` would
              only refocus it. So it goes, and the line says where the window
              is. Unknown (a browser, an older shell) keeps the button. */}
          {sandboxOpen === true ? (
            <p className="flex items-center justify-center gap-1.5 rounded border border-dashed border-border px-2 py-1.5 text-[10px] text-muted-foreground">
              <FlaskConical className="size-3.5" aria-hidden="true" />
              Sandbox open in its own window
            </p>
          ) : (
            <button
              type="button"
              onClick={() => {
                // Optimistic: the window is up by the time this returns, and a
                // button that lingers for a poll interval invites a second click.
                setSandboxOpen(true);
                void openSandbox();
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded border border-border px-2 py-1.5 text-[11px] hover:bg-accent"
            >
              <FlaskConical className="size-3.5" aria-hidden="true" /> Open Sandbox
            </button>
          )}
        </div>

        <p className="text-[10px] leading-relaxed text-muted-foreground">
          {runtime
            ? "One container on this machine, started on demand and stopped when the app quits. Nothing is uploaded."
            : "No container runtime answered. Start Kiri (runkiri.com) or Docker Desktop; the shell talks to the daemon directly, so no docker CLI is needed."}
          {checkedAt ? (
            <span className="mt-1 block text-muted-foreground/70">checked {checkedAt}</span>
          ) : null}
        </p>
      </div>
    </div>
  );
}
