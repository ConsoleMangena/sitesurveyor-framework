/**
 * The Sandbox page: an editor's window over an Earth Observation engine.
 *
 * Desktop only. The shell loads this route in its own window and runs the
 * engine (`apps/engine-rs`) in a local Docker container, so the page talks to
 * 127.0.0.1 and nothing leaves the machine. A browser never renders it: the
 * route redirects, and no button in the web app opens it.
 *
 * The page is laid out the way an editor's window is: an activity bar, one
 * sidebar, an editor group whose tabs hold the map and every open script, a
 * panel under it for the log and the job list, and a status bar across the
 * foot. There is no second rail — the tools arrive one view at a time.
 */
import { ArrowLeft, Crosshair, FilePlus2, FolderOpen, Loader2, PenTool, RefreshCw, Ruler, Save, Search, SquareDashed, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { cn } from "@/lib/utils";
import { isTauri, loadWindow } from "@/lib/desktop/tauri";
import { canSaveNatively, saveBlobNatively } from "@/lib/desktop/saveFile";
import ActivityBar from "./ActivityBar";
import CommandPalette from "./CommandPalette";
import EditorGroup from "./EditorGroup";
import FileManager from "./FileManager";
import { buildScriptCommands, buildViewCommands } from "./paletteCommands";
import RustLogo from "./RustLogo";
import SandboxStatusBar from "./SandboxStatusBar";
import { useScriptStore } from "./scriptStore";
import SidebarPanel from "./SidebarPanel";
import SidebarSplitter from "./SidebarSplitter";
import { useWorkbenchShortcuts } from "./useWorkbenchShortcuts";
import WorkbenchMap from "./WorkbenchMap";
import { useWorkspaceLayout } from "./workspaceLayout";
import { ringAreaKm2, type LatLon } from "./measure";
import {
  SIDEBAR_LIMITS,
  clampSidebarWidth,
  readSidebarWidth,
  saveSidebarWidth,
} from "./sandboxSidebar";
import { HANDOFF_PROJECT_KEY } from "./openSandbox";
import { getProject } from "@/lib/repositories/projects";
import { sandboxSessionKey, useWorkbenchStore } from "./workbench-store";
import { desktopEngineStats, type EngineStats } from "./engineApi";
import { clampHalfDeg } from "./vectors";
import { finiteCoordinate } from "./aoiTarget";

import { AOI_FILE, aoiLogLine, aoiVariableText } from "./aoiVariable";
/** A hairline between tool clusters — grouping without drawing boxes. */
function Divider() {
  return <span aria-hidden="true" className="mx-0.5 h-5 w-px shrink-0 bg-border" />;
}
/**
 * One canvas tool. The pressed state is the armed one, and the name shows on
 * wide windows only: the icon carries the identity, the label is a reminder.
 */
function ToolButton({
  icon: Icon,
  label,
  title,
  active,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  title: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={title}
      className={cn(
        "flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px]",
        active ? "border-primary/40 bg-primary/10 text-primary" : "hover:bg-accent",
      )}
    >
      <Icon className="h-3 w-3" aria-hidden="true" />
      <span className="hidden xl:inline">{label}</span>
    </button>
  );
}
/**
 * The engine is not running.
 *
 * The Sandbox is a desktop feature and the engine is a container, so the two
 * failures a person actually meets are no container runtime (Kiri or Docker
 * Desktop) being installed and one being installed but not running. Both are
 * answered here, with the shell's own words underneath so the next step is
 * not a guess.
 */
function Offline({ refused = false }: { refused?: boolean }) {
  const connect = useWorkbenchStore((s) => s.connect);
  const connectionError = useWorkbenchStore((s) => s.connectionError);
  const [retrying, setRetrying] = useState(false);
  const needsRuntime = /runtime|docker|kiri/i.test(connectionError ?? "");

  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 overflow-y-auto p-8 text-center">
      <RustLogo className="h-10 w-10 text-muted-foreground" label="The Sandbox engine is Rust" />
      <div className="flex max-w-md flex-col items-center gap-3">
        <h2 className="text-lg font-semibold">
          {refused
            ? "This session was not accepted"
            : needsRuntime
              ? "A container runtime is required"
              : "The engine is not running"}
        </h2>
        <p className="text-sm text-muted-foreground">
          {refused
            ? "The engine answered, but it would not take this session. Signing in again usually settles it."
            : needsRuntime
              ? "The Sandbox runs the Earth Observation engine in one capped container on this machine. Install Kiri (runkiri.com — the lightweight runtime) or Docker Desktop, start it, then try again — nothing is uploaded."
              : "The engine container is not answering yet. The first start can take a minute while the image downloads."}
        </p>
        {connectionError ? (
          <p className="max-w-md break-words rounded border border-border bg-muted/40 px-2 py-1 font-mono text-[11px] text-muted-foreground">
            {connectionError}
          </p>
        ) : null}
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={retrying}
            onClick={() => {
              setRetrying(true);
              void connect().finally(() => setRetrying(false));
            }}
            className="flex items-center gap-1.5 rounded border border-border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50"
          >
            {retrying ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="size-3.5" aria-hidden="true" />
            )}
            Try again
          </button>
          {needsRuntime ? (
            <a
              href="https://runkiri.com/"
              target="_blank"
              rel="noreferrer"
              className="rounded border border-border px-3 py-1.5 text-sm hover:bg-accent"
            >
              Get Kiri
            </a>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default function WorkbenchPage() {
  const navigate = useNavigate();
  const connection = useWorkbenchStore((s) => s.connection);
  const api = useWorkbenchStore((s) => s.api);
  const connect = useWorkbenchStore((s) => s.connect);
  const refresh = useWorkbenchStore((s) => s.refresh);
  const health = useWorkbenchStore((s) => s.health);
  const job = useWorkbenchStore((s) => s.job);
  const applyTarget = useWorkbenchStore((s) => s.applyTarget);
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const projectId = useWorkbenchStore((s) => s.projectId);
  const setProject = useWorkbenchStore((s) => s.setProject);
  const [loadedProject, setLoadedProject] = useState<{ id: string; name: string } | null>(null);
  // The header names the project instead of leaving the analyst to guess which
  // job this Sandbox belongs to. The id travels with the name so a slow answer
  // for the previous project cannot label this one.
  const projectName = loadedProject && loadedProject.id === projectId ? loadedProject.name : null;
  // Live CPU/memory of the engine container, polled while the Sandbox is up:
  // the shell reports it from the daemon, so the analyst sees what a heavy
  // run costs the machine without opening a separate monitor.
  const [engineStats, setEngineStats] = useState<EngineStats | null>(null);
  useEffect(() => {
    if (connection !== "ready") return;
    let cancelled = false;
    const poll = async () => {
      const stats = await desktopEngineStats();
      if (!cancelled) setEngineStats(stats);
    };
    void poll();
    const timer = setInterval(() => void poll(), 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [connection]);
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    void (async () => {
      try {
        const project = await getProject(projectId);
        if (!cancelled && project?.name) setLoadedProject({ id: projectId, name: project.name });
      } catch {
        // An unreadable project leaves the chip reading "project"; the header
        // must not fail because a name could not be fetched.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId]);
  const exportSession = useWorkbenchStore((s) => s.exportSession);
  const importSession = useWorkbenchStore((s) => s.importSession);
  const resetSandbox = useWorkbenchStore((s) => s.resetSandbox);
  const sessionSource = useWorkbenchStore((s) => s.runSources);
  const sessionComposite = useWorkbenchStore((s) => s.runComposite);
  const sessionStyles = useWorkbenchStore((s) => s.styles);
  const sessionVectors = useWorkbenchStore((s) => s.vectors);
  const sessionPolygon = useWorkbenchStore((s) => s.aoiPolygon);
  const aoiDefined = useWorkbenchStore((s) => s.aoiDefined);
  const layers = useWorkbenchStore((s) => s.layers);
  const styleFor = useWorkbenchStore((s) => s.styleFor);
  const fileManagerOpen = useWorkbenchStore((s) => s.fileManagerOpen);
  // The status bar's two counts, and the drawn AOI's geodesic area -- the
  // store keeps polygons as [lon, lat], the geometry helpers take [lat, lon].
  const layerCount = layers.length;
  const visibleLayerCount = layers.filter((layer) => styleFor(layer.id).visible).length;
  const aoiAreaKm2 =
    sessionPolygon && sessionPolygon.length >= 3
      ? ringAreaKm2(sessionPolygon.map(([lon, lat]) => [lat, lon] as LatLon))
      : null;
  const [identifyMode, setIdentifyMode] = useState(true);
  // Where things sit is the layout store's business; the page only draws it.
  const sidebarOpen = useWorkspaceLayout((s) => s.sidebarOpen);
  const paletteOpen = useWorkspaceLayout((s) => s.paletteOpen);
  const setPaletteOpen = useWorkspaceLayout((s) => s.setPaletteOpen);
  const toggleSidebar = useWorkspaceLayout((s) => s.toggleSidebar);
  const togglePanel = useWorkspaceLayout((s) => s.togglePanel);
  const showView = useWorkspaceLayout((s) => s.showView);
  const setScreen = useWorkspaceLayout((s) => s.setScreen);
  const scripts = useScriptStore((s) => s.scripts);
  const activePath = useScriptStore((s) => s.activePath);
  const openScript = useScriptStore((s) => s.openScript);
  const refreshScripts = useScriptStore((s) => s.refreshScripts);
  const runScript = useScriptStore((s) => s.runScript);
  const saveActive = useScriptStore((s) => s.saveActive);
  const [armReset, setArmReset] = useState(false);
  const armTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (armTimer.current) window.clearTimeout(armTimer.current);
    },
    [],
  );
  const [drawMode, setDrawMode] = useState(false);
  /** Which measure tool is armed; the readout itself lives in the status bar. */
  const [measureMode, setMeasureMode] = useState<"distance" | "area" | null>(null);
  const [measure, setMeasure] = useState<{ distanceKm: number | null; areaKm2: number | null }>({
    distanceKm: null,
    areaKm2: null,
  });
  const [cursor, setCursor] = useState<LatLon | null>(null);
  // The sidebar's width is the operator's, remembered like an editor's.
  const [sidebarWidth, setSidebarWidth] = useState(() => readSidebarWidth("left"));
  // Whatever the sidebar takes, the editor group keeps enough to read a line of
  // Rust in: the floor here is the group's, not the sidebar's.
  const clampWithBudget = (width: number) =>
    Math.min(
      clampSidebarWidth("left", width),
      Math.max(SIDEBAR_LIMITS.left.min, window.innerWidth - 360),
    );
  const resizeSidebar = (width: number) => setSidebarWidth(clampWithBudget(width));
  // A width that fit a wider window stops fitting when the window shrinks, and
  // a `shrink-0` sidebar would then leave the editor group nothing.
  useEffect(() => {
    const onResize = () => {
      setSidebarWidth((width) => clampWithBudget(width));
      const layout = useWorkspaceLayout.getState();
      layout.setPanelHeight(layout.panelHeight);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // Persisted only when the drag ends, not on every pointermove pixel.
  const commitSidebarWidth = (width: number) => saveSidebarWidth("left", clampWithBudget(width));
  const [zoom, setZoom] = useState(12);
  // Callbacks handed to the map must be stable: the map re-subscribes on
  // identity change, and a fresh function every render would thrash that.
  const handleMeasure = useCallback(
    (readout: { distanceKm: number | null; areaKm2: number | null }) => setMeasure(readout),
    [],
  );
  const handleCursor = useCallback((next: LatLon | null) => setCursor(next), []);
  const handleZoom = useCallback((next: number) => setZoom(next), []);
  const armMeasure = (mode: "distance" | "area") => {
    setDrawMode(false);
    setMeasure({ distanceKm: null, areaKm2: null });
    setMeasureMode((current) => (current === mode ? null : mode));
  };
  useEffect(() => {
    void connect();
  }, [connect]);
  // The open scripts and their unsaved buffers belong to the page now: the
  // editor only mounts on its own screen, so a sandbox that opened on the
  // canvas would otherwise list no scripts and offer the palette nothing.
  // Restored once: a reconnect must not replace the tabs opened since.
  const sessionRestored = useRef(false);
  useEffect(() => {
    if (connection !== "ready" || sessionRestored.current) return;
    sessionRestored.current = true;
    void useScriptStore.getState().restoreSession();
  }, [connection]);
  // Escape returns the canvas to panning: the GIS reflex for leaving a tool.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setDrawMode(false);
      setMeasureMode(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // The project this Sandbox is a view of. A project-scoped URL (and the
  // desktop window's one-shot key) say which one; the store keeps it so the
  // run the operator promotes from here lands in that project, and so the
  // session below is saved per project instead of globally.
  const projectParam = new URLSearchParams(window.location.search).get("projectId");
  useEffect(() => {
    let projectId = projectParam;
    if (!projectId) {
      try {
        projectId = localStorage.getItem(HANDOFF_PROJECT_KEY);
        if (projectId) localStorage.removeItem(HANDOFF_PROJECT_KEY);
      } catch { /* storage unavailable: a Sandbox without a project is allowed */ }
    }
    setProject(projectId);
  }, [projectParam, setProject]);
  // Place handoff from the guided EO form: the browser passes lat/lon as
  // query params on the new-window URL; the desktop shell (whose window
  // navigates by path only) passes them via a one-shot localStorage key
  // written just before `workbench_open`. Applied once, the first time the
  // engine is ready -- the sandbox still starts afresh, just at your place.
  const handoffApplied = useRef(false);
  useEffect(() => {
    if (connection !== "ready" || handoffApplied.current) return;
    handoffApplied.current = true;
    const params = new URLSearchParams(window.location.search);
    // finiteCoordinate, not Number(...): Number(null) is 0, which is
    // finite, so absent params used to target 0°, 0° and the localStorage
    // handoff below (the desktop shell's only channel) never ran at all.
    let lat = finiteCoordinate(params.get("lat"));
    let lon = finiteCoordinate(params.get("lon"));
    let halfDeg = finiteCoordinate(params.get("halfDeg"));
    let client = params.get("client") ?? "";
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      try {
        const raw = localStorage.getItem("wb:handoff-aoi");
        if (raw) {
          localStorage.removeItem("wb:handoff-aoi");
          const parsed = JSON.parse(raw) as { lat?: unknown; lon?: unknown; halfDeg?: unknown; client?: unknown };
          lat = finiteCoordinate(parsed.lat);
          lon = finiteCoordinate(parsed.lon);
          halfDeg = finiteCoordinate(parsed.halfDeg);
          client = typeof parsed.client === "string" ? parsed.client : "";
        }
      } catch { /* no handoff -- start at the engine's current AOI */ }
    }
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      void applyTarget({
        lat,
        lon,
        // A handoff carries the place the operator came from; keep its box
        // inside the range the engine accepts instead of failing the jump.
        half_deg: Number.isFinite(halfDeg) ? clampHalfDeg(halfDeg) : 0.12,
        client,
      }).catch((error) => {
        appendLog(`!! place handoff failed: ${error instanceof Error ? error.message : String(error)}`);
      });
      return;
    }
    // No handoff: restore the session saved for this project, if any.
    try {
      const raw = localStorage.getItem(sandboxSessionKey(projectId));
      if (raw) {
        void importSession(JSON.parse(raw)).catch((error) => {
          appendLog(`!! session restore failed: ${error instanceof Error ? error.message : String(error)}`);
        });
      }
    } catch { /* no saved session -- start at the engine's current AOI */ }
  }, [connection, projectId, applyTarget, appendLog, importSession]);
  // Auto-save the session (debounced) so a reload/reopen lands where you left off.
  useEffect(() => {
    if (connection !== "ready") return;
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(sandboxSessionKey(projectId), JSON.stringify(exportSession()));
      } catch { /* storage full/unavailable -- sessions are a convenience */ }
    }, 600);
    return () => window.clearTimeout(timer);
  }, [connection, projectId, exportSession, sessionSource, sessionComposite, sessionStyles, sessionVectors, sessionPolygon, health?.aoi]);
  // The AOI as a workspace variable (Earth-Engine style): whenever a place is
  // set or redrawn, upsert aoi.geojson in the workspace so scripts read it
  // instead of hardcoding coordinates. The ref guard means a health refresh
  // that re-renders the same AOI does not rewrite the file.
  const lastAoiText = useRef<string | null>(null);
  useEffect(() => {
    const box = health?.aoi;
    if (!api || !aoiDefined || !box) {
      lastAoiText.current = null;
      return;
    }
    const text = aoiVariableText(sessionPolygon, box);
    if (text === lastAoiText.current) return;
    lastAoiText.current = text;
    void (async () => {
      try {
        // Upsert: POST /ws/text creates the file and refuses one that exists,
        // PUT /ws/text saves over one — so try create, then save.
        try {
          await api.createWorkspaceText(AOI_FILE, text);
        } catch {
          await api.saveWorkspaceText(AOI_FILE, text);
        }
        appendLog(aoiLogLine(sessionPolygon, box));
      } catch (error) {
        // Never throw into the UI; leave the guard cleared so the next AOI
        // change retries the write.
        lastAoiText.current = null;
        appendLog(`!! could not write ${AOI_FILE}: ${error instanceof Error ? error.message : String(error)}`);
      }
    })();
  }, [api, aoiDefined, sessionPolygon, health?.aoi, appendLog]);
  const saveSessionFile = async () => {
    const blob = new Blob([JSON.stringify(exportSession(), null, 2)], { type: "application/json" });
    try {
      if (canSaveNatively()) {
        await saveBlobNatively(blob, "sandbox-session.json");
      } else {
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = "sandbox-session.json";
        anchor.click();
        URL.revokeObjectURL(url);
      }
      appendLog("sandbox session saved (sandbox-session.json)");
    } catch (error) {
      appendLog(`!! session save failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const loadSessionFile = async (file: File | null) => {
    if (!file) return;
    try {
      const data = JSON.parse(await file.text()) as unknown;
      await importSession(data);
    } catch (error) {
      appendLog(`!! session load failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const onNewSandbox = () => {
    if (!armReset) {
      setArmReset(true);
      if (armTimer.current) window.clearTimeout(armTimer.current);
      armTimer.current = window.setTimeout(() => setArmReset(false), 4000);
      return;
    }
    setArmReset(false);
    if (armTimer.current) window.clearTimeout(armTimer.current);
    void resetSandbox();
  };
  const closeWindow = async () => {
    if (!isTauri()) return;
    const { getCurrentWindow } = await loadWindow();
    await getCurrentWindow().close();
  };
  // A run or a save started from here has no status line of its own: when it
  // fails, the panel opens on the console, which is where the reason is.
  const revealOutput = useCallback(() => {
    const layout = useWorkspaceLayout.getState();
    layout.setPanelTab("output");
    layout.setPanelOpen(true);
  }, []);
  const runActive = useCallback(() => {
    void runScript().then((result) => {
      if (!result.ok) revealOutput();
    });
  }, [revealOutput, runScript]);
  const saveAndReport = useCallback(() => {
    void saveActive().then((ok) => {
      if (!ok) revealOutput();
    });
  }, [revealOutput, saveActive]);

  // Rebuilt when what the commands act on changes, not on every keystroke: a
  // command closes over the screen and the script that were current when the
  // palette was opened.
  const paletteCommands = useMemo(
    () => [
      ...buildViewCommands({ toggleSidebar, togglePanel, showView, setScreen }),
      ...buildScriptCommands({
        hasActiveScript: activePath !== null,
        scripts,
        runActive,
        saveActive: saveAndReport,
        refreshScripts: () => void refreshScripts(),
        openScript: (path) => {
          void openScript(path);
          setScreen("editor");
        },
      }),
    ],
    [
      activePath,
      openScript,
      refreshScripts,
      runActive,
      saveAndReport,
      scripts,
      setScreen,
      showView,
      toggleSidebar,
      togglePanel,
    ],
  );
  useWorkbenchShortcuts({
    onPalette: () => setPaletteOpen(true),
    onToggleSidebar: toggleSidebar,
    onTogglePanel: togglePanel,
    onRun: runActive,
    onSave: saveAndReport,
  });

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      {fileManagerOpen ? <FileManager /> : null}
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        commands={paletteCommands}
      />
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
        {/* The mark is the language the engine is written in, not a satellite:
            nothing in this window talks to one. */}
        <RustLogo className="size-4 shrink-0 text-primary" label="The Sandbox engine is Rust" />
        <h1 className="text-sm font-semibold">Sandbox</h1>
        {projectId ? (
          <button
            type="button"
            onClick={() => navigate(`/workspace?view=projects&projectId=${projectId}&tab=earthObservation`)}
            title="Back to the project this Sandbox belongs to"
            className="max-w-[16rem] truncate rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent"
          >
            {projectName ?? "project"}
          </button>
        ) : null}
        <span className="truncate text-xs text-muted-foreground">
          {health
            ? `${health.aoi.slug} · UTM ${health.aoi.utm_zone} · ${health.aoi.cell_m.toFixed(0)} m · ${health.runtime}`
            : connection === "connecting"
              ? "connecting to engine…"
              : "engine offline"}
          {connection === "ready" && engineStats
            ? ` · cpu ${engineStats.cpu_percent.toFixed(1)}% · mem ${(engineStats.memory_bytes / 1048576).toFixed(0)}/${(engineStats.memory_limit / 1048576).toFixed(0)} MB`
            : ""}
        </span>
        <div className="ms-auto flex shrink-0 items-center gap-1.5">
          {/* Canvas tools: each one changes what a click on the map does, so
              they sit together and only one may be armed at a time. */}
          <div role="group" aria-label="Canvas tools" className="flex items-center gap-1">
            <ToolButton
              icon={Crosshair}
              label="Identify"
              title="Click the map to read the layers' values at that pixel"
              active={identifyMode}
              onClick={() => {
                const next = !identifyMode;
                setIdentifyMode(next);
                if (next) {
                  setDrawMode(false);
                  setMeasureMode(null);
                }
              }}
            />
            <ToolButton
              icon={PenTool}
              label="Draw AOI"
              title="Draw a polygon AOI on the map"
              active={drawMode}
              onClick={() => {
                setDrawMode((value) => !value);
                setMeasureMode(null);
              }}
            />
            <ToolButton
              icon={Ruler}
              label="Line"
              title="Measure distance: click points along a line"
              active={measureMode === "distance"}
              onClick={() => armMeasure("distance")}
            />
            <ToolButton
              icon={SquareDashed}
              label="Area"
              title="Measure area: click an outline, double-click to close it"
              active={measureMode === "area"}
              onClick={() => armMeasure("area")}
            />
          </div>
          <Divider />
          {/* Session: the document this sandbox is working on. */}
          <div role="group" aria-label="Session" className="flex items-center gap-1">
            <button
              type="button"
              onClick={onNewSandbox}
              title={armReset ? "Click again to confirm: clears place, layers and outputs" : "New Sandbox — start afresh (clears place, layers and outputs)"}
              className={cn(
                "flex items-center gap-1 rounded border px-2 py-1 text-[11px]",
                armReset
                  ? "border-red-500/60 bg-red-500/10 font-semibold text-red-600 dark:text-red-400"
                  : "border-border hover:bg-accent",
              )}
            >
              <FilePlus2 className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">{armReset ? "Confirm reset" : "New"}</span>
            </button>
            <button
              type="button"
              onClick={() => void saveSessionFile()}
              title="Save session (.sandbox.json)"
              aria-label="Save session"
              className="rounded border border-border p-1.5 hover:bg-accent"
            >
              <Save className="h-3.5 w-3.5" />
            </button>
            <label
              title="Load a saved session (.sandbox.json)"
              aria-label="Load session"
              className="cursor-pointer rounded border border-border p-1.5 hover:bg-accent"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <input
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(event) => {
                  void loadSessionFile(event.target.files?.[0] ?? null);
                  // Reset so picking the same file twice still fires.
                  event.target.value = "";
                }}
              />
            </label>
            <button
              type="button"
              onClick={() => void refresh()}
              title="Reload the engine's layers, sites and artifacts"
              className="flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] hover:bg-accent"
            >
              <RefreshCw className="h-3 w-3" />
              <span className="hidden xl:inline">Refresh</span>
            </button>
          </div>
          <Divider />
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            aria-label="Command palette"
            title="Command palette (Ctrl+K) — every action, by name"
            className="flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] hover:bg-accent"
          >
            <Search className="h-3 w-3" aria-hidden="true" />
            <span className="hidden xl:inline">Commands</span>
          </button>
          <Divider />
          {isTauri() ? (
            <button
              type="button"
              onClick={() => void closeWindow()}
              aria-label="Close sandbox"
              title="Close the Sandbox window"
              className="rounded p-1.5 hover:bg-accent"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : (
            /* The browser has no window to close: the sandbox is a route, so
               the same corner offers the way back to the workspace. */
            <button
              type="button"
              onClick={() => navigate("/workspace")}
              aria-label="Back to the workspace"
              title="Back to the workspace"
              className="rounded p-1.5 hover:bg-accent"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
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
      {(connection === "offline" || connection === "refused") && (
        <Offline refused={connection === "refused"} />
      )}
      {connection === "ready" && (
        <div className="relative flex min-h-0 w-full min-w-0 flex-1 overflow-hidden">
          <ActivityBar />
          {sidebarOpen ? (
            <>
              <div
                style={{ width: sidebarWidth }}
                className="flex min-h-0 shrink-0 flex-col overflow-hidden border-e border-border"
              >
                <SidebarPanel />
              </div>
              <SidebarSplitter
                side="left"
                width={sidebarWidth}
                onResize={resizeSidebar}
                onCommit={commitSidebarWidth}
              />
            </>
          ) : null}
          <EditorGroup
            canvas={
              <WorkbenchMap
                identifyMode={identifyMode}
                drawMode={drawMode}
                measureMode={measureMode}
                onDrawDone={() => setDrawMode(false)}
                onMeasure={handleMeasure}
                onCursor={handleCursor}
                onZoom={handleZoom}
                onOpenRunPanel={() => showView("run")}
              />
            }
          />
        </div>
      )}
      <SandboxStatusBar
        cursor={cursor}
        zoom={zoom}
        aoi={health?.aoi ?? null}
        visibleLayers={visibleLayerCount}
        totalLayers={layerCount}
        measure={measureMode ? { mode: measureMode, ...measure } : null}
        aoiAreaKm2={aoiAreaKm2}
        job={job}
        runtime={health?.runtime ?? null}
        connection={connection}
        engineUrl={api?.baseUrl ?? null}
      />
    </div>
  );
}
