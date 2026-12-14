import { useCallback, useEffect, useState } from "react";
import { FlaskConical, Loader2, Play, RefreshCw, Square } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

import {
  desktopEngineStats,
  desktopEngineStatus,
  startEngineContainer,
  stopEngineContainer,
  type EngineHostStatus,
  type EngineStats,
} from "./engineApi";
import { canOpenSandbox, openSandbox } from "./openSandbox";

/**
 * The Sandbox engine's controls on the settings page.
 *
 * Desktop only — the engine runs in a container on this machine, so a browser
 * has nothing to control. Shows which container runtime the shell found (Kiri
 * preferred, Docker Desktop accepted), whether the engine container is up,
 * live CPU/memory of that one capped container, and start/stop plus a jump
 * into the Sandbox window.
 */
export default function EngineSettingsSection() {
  const [status, setStatus] = useState<EngineHostStatus | null>(null);
  const [stats, setStats] = useState<EngineStats | null>(null);
  const [busy, setBusy] = useState<"start" | "stop" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const next = await desktopEngineStatus();
    setStatus(next);
    if (!next?.running) setStats(null);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Live resource readout while the container is up: the shell takes one
  // daemon stats snapshot per poll, so the caps stay visible without a
  // separate monitor.
  useEffect(() => {
    if (status?.running !== true) return;
    let cancelled = false;
    const poll = async () => {
      const snapshot = await desktopEngineStats();
      if (!cancelled) setStats(snapshot);
    };
    void poll();
    const timer = setInterval(() => void poll(), 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [status?.running]);

  const start = async () => {
    setBusy("start");
    setError(null);
    try {
      const next = await startEngineContainer();
      setStatus(next);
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

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="text-base">Earth Observation Sandbox</CardTitle>
          <CardDescription>
            The engine the Sandbox window runs: one capped container on this machine, started
            on demand and stopped when the app quits. Nothing is uploaded.
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {runtime ? (
            <Badge variant="outline" className="capitalize" title="Container runtime the shell connected to">
              {runtime}
            </Badge>
          ) : (
            <Badge variant="secondary">no runtime</Badge>
          )}
          <Badge variant={running ? "default" : "secondary"}>
            {running ? "engine running" : "engine stopped"}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Image</dt>
            <dd className="truncate font-mono text-xs" title={status?.image}>
              {status?.image ?? "—"}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Loopback port</dt>
            <dd className="font-mono text-xs">{status?.port ?? "—"}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Container</dt>
            <dd className="font-mono text-xs">sitesurveyor-engine · 1 GB · 2 CPU · 512 pids · logs 10 MB × 3</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Live use</dt>
            <dd className="font-mono text-xs">
              {stats
                ? `cpu ${stats.cpu_percent.toFixed(1)}% · mem ${(stats.memory_bytes / 1048576).toFixed(0)}/${(stats.memory_limit / 1048576).toFixed(0)} MB`
                : running
                  ? "reading…"
                  : "—"}
            </dd>
          </div>
        </dl>

        {error ?? status?.error ? (
          <p role="alert" className="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error ?? status?.error}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          {running ? (
            <Button size="sm" variant="outline" className="gap-1.5" disabled={busy !== null} onClick={() => void stop()}>
              {busy === "stop" ? <Loader2 className="size-3.5 animate-spin" /> : <Square className="size-3.5" />}
              Stop engine
            </Button>
          ) : (
            <Button size="sm" className="gap-1.5" disabled={busy !== null} onClick={() => void start()}>
              {busy === "start" ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
              Start engine
            </Button>
          )}
          <Button size="sm" variant="outline" className="gap-1.5" onClick={() => void openSandbox()}>
            <FlaskConical className="size-3.5" /> Open Sandbox
          </Button>
          <Button size="sm" variant="ghost" className="gap-1.5" disabled={busy !== null} onClick={() => void refresh()}>
            <RefreshCw className="size-3.5" /> Refresh
          </Button>
        </div>

        <p className="text-xs leading-relaxed text-muted-foreground">
          First start pulls the image, and progress streams into the Sandbox console. Needs Kiri
          (runkiri.com) or Docker Desktop running; the shell talks to the daemon directly, so no
          docker CLI is required.
        </p>
      </CardContent>
    </Card>
  );
}
