/**
 * The EO workbench page: a QGIS-style window over the local Python engine.
 *
 * Loaded at `/workbench` by the desktop shell's workbench window (see
 * `apps/desktop/src-tauri/src/engine.rs`). The shell spawns the engine sidecar;
 * this page connects to it and lays out the layer tree, map canvas, run panel
 * and the log/sites/artifacts tabs.
 */

import { Crosshair, Loader2, RefreshCw, Satellite, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { invokeShell, isTauri, loadWindow } from "@/lib/desktop/tauri";
import ConsoleTab from "./ConsoleTab";
import LayerTree from "./LayerTree";
import LogConsole from "./LogConsole";
import RunPanel from "./RunPanel";
import SitesTable from "./SitesTable";
import FilesPanel from "./FilesPanel";
import WorkbenchMap from "./WorkbenchMap";
import { useWorkbenchStore } from "./workbench-store";

type BottomTab = "log" | "sites" | "files" | "console";

function Offline() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
      <Satellite className="h-10 w-10 text-muted-foreground" />
      <div className="max-w-md space-y-2">
        <h2 className="text-lg font-semibold">The engine is not reachable</h2>
        <p className="text-sm text-muted-foreground">
          The workbench drives the Earth Observation engine that lives in{" "}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">apps/engine</code> on
          this machine. It needs the desktop shell (Tauri) to spawn it, and the
          engine's <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">.venv</code>{" "}
          built with <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">requirements.txt</code>{" "}
          and <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">requirements-workbench.txt</code>.
        </p>
        {!isTauri() && (
          <p className="text-sm text-muted-foreground">
            You are in a browser: the local engine only ships with the desktop app.
          </p>
        )}
      </div>
    </div>
  );
}

export default function WorkbenchPage() {
  const connection = useWorkbenchStore((s) => s.connection);
  const connect = useWorkbenchStore((s) => s.connect);
  const refresh = useWorkbenchStore((s) => s.refresh);
  const health = useWorkbenchStore((s) => s.health);

  const [identifyMode, setIdentifyMode] = useState(true);
  const [tab, setTab] = useState<BottomTab>("log");

  // The bottom panel is the console's home; it must be able to grow into a
  // real editor. Height is the operator's, remembered across sessions.
  const [bottomHeight, setBottomHeight] = useState<number>(() => {
    const saved = Number(localStorage.getItem("wb:bottom-height"));
    return Number.isFinite(saved) && saved >= 160 ? saved : 288;
  });
  const dragRef = useRef<{ startY: number; startHeight: number } | null>(null);

  const clampHeight = (height: number) =>
    Math.min(Math.max(height, 160), Math.max(240, window.innerHeight * 0.72));

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragRef.current = { startY: event.clientY, startHeight: bottomHeight };
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);

    const move = (moveEvent: PointerEvent) => {
      if (!dragRef.current) return;
      const delta = dragRef.current.startY - moveEvent.clientY;
      setBottomHeight(clampHeight(dragRef.current.startHeight + delta));
    };
    const up = () => {
      dragRef.current = null;
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      setBottomHeight((height) => {
        localStorage.setItem("wb:bottom-height", String(height));
        return height;
      });
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };

  const toggleBottomPanel = () =>
    setBottomHeight((height) => {
      const next = height > 48 ? 40 : 288;
      localStorage.setItem("wb:bottom-height", String(next));
      return next;
    });

  useEffect(() => {
    void connect();
  }, [connect]);

  const closeWindow = async () => {
    if (!isTauri()) return;
    const { getCurrentWindow } = await loadWindow();
    await getCurrentWindow().close();
  };

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
        <Satellite className="h-4 w-4 text-primary" />
        <h1 className="text-sm font-semibold">Earth Observation Workbench</h1>
        <span className="text-xs text-muted-foreground">
          {health
            ? `${health.aoi.slug} · UTM ${health.aoi.utm_zone} · ${health.aoi.cell_m.toFixed(0)} m · Python ${health.python}`
            : connection === "connecting"
              ? "connecting to engine…"
              : "engine offline"}
        </span>
        <div className="ms-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => void refresh()}
            className="flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] hover:bg-accent"
          >
            <RefreshCw className="h-3 w-3" /> Refresh
          </button>
          <button
            type="button"
            onClick={() => setIdentifyMode((value) => !value)}
            className={cn(
              "flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px]",
              identifyMode ? "bg-primary/10 border-primary/40 text-primary" : "hover:bg-accent",
            )}
            aria-pressed={identifyMode}
          >
            <Crosshair className="h-3 w-3" /> Identify
          </button>
          {isTauri() && (
            <button
              type="button"
              onClick={() => void closeWindow()}
              aria-label="Close workbench"
              className="rounded p-1.5 hover:bg-accent"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </header>

      {connection === "connecting" && (
        <div className="flex flex-1 items-center justify-center">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Starting the engine…
          </div>
        </div>
      )}

      {connection === "offline" && <Offline />}

      {connection === "ready" && (
        <div className="flex min-h-0 flex-1">
          <aside className="w-60 shrink-0 border-e border-border">
            <LayerTree />
          </aside>

          <main className="flex min-w-0 flex-1 flex-col">
            <div className="min-h-0 flex-1">
              <WorkbenchMap identifyMode={identifyMode} />
            </div>
            <div
              className="relative flex shrink-0 flex-col border-t border-border"
              style={{ height: bottomHeight }}
            >
              <div
                role="separator"
                aria-orientation="horizontal"
                aria-label="Resize the bottom panel"
                onPointerDown={startResize}
                className="group absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize"
              >
                <div className="mx-auto h-1 w-16 rounded-full bg-transparent transition-colors group-hover:bg-border" />
              </div>
              <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border px-2">
                {(
                  [
                    ["log", "Log"],
                    ["console", "Console"],
                    ["sites", "Sites"],
                    ["files", "Artifacts"],
                  ] as [BottomTab, string][]
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setTab(value)}
                    className={cn(
                      "rounded px-2.5 py-1 text-[11px]",
                      tab === value
                        ? "bg-accent font-semibold"
                        : "text-muted-foreground hover:bg-accent/50",
                    )}
                  >
                    {label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={toggleBottomPanel}
                  className="ms-auto rounded px-2 py-1 text-[10px] text-muted-foreground hover:bg-accent"
                  title={bottomHeight > 48 ? "Collapse the panel" : "Expand the panel"}
                >
                  {bottomHeight > 48 ? "Collapse" : "Expand"}
                </button>
              </div>
              <div className="min-h-0 flex-1">
                {tab === "log" && <LogConsole />}
                {tab === "console" && <ConsoleTab />}
                {tab === "sites" && <SitesTable />}
                {tab === "files" && <FilesPanel />}
              </div>
            </div>
          </main>

          <aside className="w-80 shrink-0 border-s border-border">
            <RunPanel />
          </aside>
        </div>
      )}
    </div>
  );
}
