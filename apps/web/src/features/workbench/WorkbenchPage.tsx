/**
 * The Sandbox page: a QGIS-style window over an Earth Observation engine.
 *
 * One page, two hosts. The desktop shell loads it at `/workbench` in its own
 * window and spawns the engine sidecar (see
 * `apps/desktop/src-tauri/src/engine.rs`); a browser loads the same route
 * in-app and connects to a hosted engine over HTTPS. Either way the page lays
 * out the layer tree, map canvas, run panel and the log/sites/artifacts tabs.
 */

import { ArrowLeft, Crosshair, FilePlus2, FolderOpen, Loader2, PanelLeft, PanelRight, PenTool, RefreshCw, Ruler, Satellite, Save, SquareDashed, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { cn } from "@/lib/utils";
import { isTauri, loadWindow } from "@/lib/desktop/tauri";
import { canSaveNatively, saveBlobNatively } from "@/lib/desktop/saveFile";
import ConsoleTab from "./ConsoleTab";
import FileManager from "./FileManager";
import FilesSection from "./FilesSection";
import LayerTree from "./LayerTree";
import LogConsole from "./LogConsole";
import RunPanel from "./RunPanel";
import SandboxStatusBar from "./SandboxStatusBar";
import EngineSetupPanel from "./EngineSetupPanel";
import SidebarSplitter from "./SidebarSplitter";
import SitesTable from "./SitesTable";
import FilesPanel from "./FilesPanel";
import WorkbenchMap from "./WorkbenchMap";
import { ringAreaKm2, type LatLon } from "./measure";
import {
  clampSidebarWidth,
  readSidebarWidth,
  saveSidebarWidth,
  type SidebarSide,
} from "./sandboxSidebar";
import { HOSTED_ENGINE_URL_KEY, defaultHostedEngineUrl } from "./engineApi";
import { HANDOFF_PROJECT_KEY } from "./openSandbox";
import { getProject } from "@/lib/repositories/projects";
import { sandboxSessionKey, useWorkbenchStore } from "./workbench-store";
import { clampHalfDeg } from "./vectors";

type BottomTab = "log" | "sites" | "files" | "console";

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

function HostedEngineForm() {
  const connectHosted = useWorkbenchStore((s) => s.connectHosted);
  const connection = useWorkbenchStore((s) => s.connection);
  const [url, setUrl] = useState(() => {
    try {
      return localStorage.getItem(HOSTED_ENGINE_URL_KEY) ?? defaultHostedEngineUrl() ?? "";
    } catch {
      return defaultHostedEngineUrl() ?? "";
    }
  });
  const [token, setToken] = useState("");

  return (
    <form
      className="space-y-1.5 text-left"
      onSubmit={(event) => {
        event.preventDefault();
        void connectHosted(url, token);
      }}
    >
      <input
        aria-label="Hosted engine URL"
        type="url"
        placeholder="https://eo-engine.example.com"
        value={url}
        onChange={(event) => setUrl(event.target.value)}
        className="w-full rounded border border-border bg-background px-2 py-1.5 font-mono text-xs"
      />
      <input
        aria-label="Engine token"
        type="password"
        placeholder="Engine token (if the instance requires one)"
        value={token}
        onChange={(event) => setToken(event.target.value)}
        className="w-full rounded border border-border bg-background px-2 py-1.5 font-mono text-xs"
      />
      <button
        type="submit"
        disabled={!url.trim() || connection === "connecting"}
        className="flex w-full items-center justify-center gap-1.5 rounded bg-primary px-2 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50"
      >
        {connection === "connecting" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Satellite className="h-3.5 w-3.5" />}
        Connect to hosted engine
      </button>
    </form>
  );
}

/**
 * The engine is not reachable, and what that means depends on the host.
 *
 * On the desktop shell it is a setup question ("which Python?"), so the shell's
 * interpreter report takes the screen and the operator can point it at their own
 * engine by hand. In a browser there is nothing to set up and no secret to type:
 * the deployment already names the engine and the session already carries the
 * credential, so all a visitor can do is wait for it or ask again.
 */
function Offline({ refused = false }: { refused?: boolean }) {
  const connect = useWorkbenchStore((s) => s.connect);
  const [retrying, setRetrying] = useState(false);

  if (isTauri()) {
    // Signed-in users should never meet an interpreter screen. When the engine
    // is out of reach the page offers the one action that helps, and keeps the
    // backend and Python machinery behind a disclosure for the rare machine
    // that really does run the pipeline locally.
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 overflow-y-auto p-6">
        <div className="w-full max-w-2xl space-y-3">
          <div className="rounded border border-border bg-background p-3">
            <h2 className="text-sm font-semibold">The Sandbox is not connected</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              It opens against your workspace engine as soon as you are signed in. Nothing here
              needs installing.
            </p>
            <button
              type="button"
              onClick={() => {
                setRetrying(true);
                void connect().finally(() => setRetrying(false));
              }}
              className="mt-2 flex items-center gap-1.5 rounded border border-border px-2 py-1 text-[11px] hover:bg-accent disabled:opacity-50"
              disabled={retrying}
            >
              <RefreshCw className={retrying ? "h-3 w-3 animate-spin" : "h-3 w-3"} />
              Reconnect
            </button>
          </div>
          <details className="rounded border border-border bg-background p-3">
            <summary className="cursor-pointer text-xs font-semibold">Advanced engine setup</summary>
            <div className="mt-2">
              <EngineSetupPanel onReady={() => void connect()}>
                <HostedEngineForm />
              </EngineSetupPanel>
            </div>
          </details>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 overflow-y-auto p-8 text-center">
      <Satellite className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
      <div className="flex max-w-md flex-col items-center gap-3">
        <h2 className="text-lg font-semibold">
          {refused ? "This session was not accepted" : "The engine is not answering"}
        </h2>
        <p className="text-sm text-muted-foreground">
          {refused
            ? "The engine answered, but it would not take this session. Signing in again usually settles it."
            : "The Sandbox runs on our Earth Observation engine, and this browser cannot reach it at the moment. There is nothing to set up on your side — it is usually brief."}
        </p>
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
  // Which engine answered: the deployment or this machine. The status bar says
  // so, because the two behave differently with the same folders on screen.
  const engineBackend: "cloud" | "local" | null = api ? (api.isRemote ? "cloud" : "local") : null;

  const projectId = useWorkbenchStore((s) => s.projectId);
  const setProject = useWorkbenchStore((s) => s.setProject);
  const [loadedProject, setLoadedProject] = useState<{ id: string; name: string } | null>(null);
  // The header names the project instead of leaving the analyst to guess which
  // job this Sandbox belongs to. The id travels with the name so a slow answer
  // for the previous project cannot label this one.
  const projectName = loadedProject && loadedProject.id === projectId ? loadedProject.name : null;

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
  // Collapsible side panels (drawers on small screens), remembered.
  const [leftOpen, setLeftOpen] = useState(() => {
    try {
      return localStorage.getItem("wb:left-open") !== "0";
    } catch {
      return true;
    }
  });
  const [rightOpen, setRightOpen] = useState(() => {
    try {
      return localStorage.getItem("wb:right-open") !== "0";
    } catch {
      return true;
    }
  });
  const [armReset, setArmReset] = useState(false);
  const armTimer = useRef<number | null>(null);
  const [drawMode, setDrawMode] = useState(false);
  /** Which measure tool is armed; the readout itself lives in the status bar. */
  const [measureMode, setMeasureMode] = useState<"distance" | "area" | null>(null);
  const [measure, setMeasure] = useState<{ distanceKm: number | null; areaKm2: number | null }>({
    distanceKm: null,
    areaKm2: null,
  });
  const [cursor, setCursor] = useState<LatLon | null>(null);

  // Panel widths are the operator's: dragged to fit the map, remembered here.
  const [leftWidth, setLeftWidth] = useState(() => readSidebarWidth("left"));
  const [rightWidth, setRightWidth] = useState(() => readSidebarWidth("right"));
  const resizeSidebar = (side: SidebarSide, width: number) => {
    const next = clampSidebarWidth(side, width);
    if (side === "left") setLeftWidth(next);
    else setRightWidth(next);
    saveSidebarWidth(side, next);
  };
  const [zoom, setZoom] = useState(12);
  const [tab, setTab] = useState<BottomTab>("log");

  // Callbacks handed to the map must be stable: the map re-subscribes on
  // identity change, and a fresh function every render would thrash that.
  const handleMeasure = useCallback(
    (readout: { distanceKm: number | null; areaKm2: number | null }) => setMeasure(readout),
    [],
  );
  const handleCursor = useCallback((next: LatLon | null) => setCursor(next), []);
  const handleZoom = useCallback((next: number) => setZoom(next), []);

  /** Below md the panels are drawers over the canvas; this puts them away. */
  const closeDrawers = useCallback(() => {
    setLeftOpen(false);
    setRightOpen(false);
    try {
      localStorage.setItem("wb:left-open", "0");
      localStorage.setItem("wb:right-open", "0");
    } catch { /* convenience only */ }
  }, []);

  const armMeasure = (mode: "distance" | "area") => {
    setDrawMode(false);
    setMeasure({ distanceKm: null, areaKm2: null });
    setMeasureMode((current) => (current === mode ? null : mode));
  };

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

  // The console is a programming surface, not a log line: opening it raises
  // the bottom panel to over half the window so code is actually readable.
  const openConsole = () => {
    setTab("console");
    const target = Math.round(window.innerHeight * 0.55);
    if (bottomHeight < target) {
      setBottomHeight(target);
      try {
        localStorage.setItem("wb:bottom-height", String(target));
      } catch { /* convenience only */ }
    }
  };

  // Ctrl/Cmd+` toggles the console from anywhere in the workbench.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "`") {
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === "INPUT" || target.tagName === "SELECT")) return;
        event.preventDefault();
        if (tab === "console" && bottomHeight > 48) toggleBottomPanel();
        else openConsole();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, bottomHeight]);

  useEffect(() => {
    void connect();
  }, [connect]);

  // Escape returns the canvas to panning: the GIS reflex for leaving a tool.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setDrawMode(false);
      setMeasureMode(null);
      if (window.matchMedia("(max-width: 767px)").matches) closeDrawers();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeDrawers]);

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
    let lat = Number(params.get("lat"));
    let lon = Number(params.get("lon"));
    let halfDeg = Number(params.get("halfDeg"));
    let client = params.get("client") ?? "";
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      try {
        const raw = localStorage.getItem("wb:handoff-aoi");
        if (raw) {
          localStorage.removeItem("wb:handoff-aoi");
          const parsed = JSON.parse(raw) as { lat?: unknown; lon?: unknown; halfDeg?: unknown; client?: unknown };
          lat = Number(parsed.lat);
          lon = Number(parsed.lon);
          halfDeg = Number(parsed.halfDeg);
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
        address: "",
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

  const toggleLeft = () =>
    setLeftOpen((value) => {
      try {
        localStorage.setItem("wb:left-open", value ? "0" : "1");
      } catch { /* convenience only */ }
      return !value;
    });
  const toggleRight = () =>
    setRightOpen((value) => {
      try {
        localStorage.setItem("wb:right-open", value ? "0" : "1");
      } catch { /* convenience only */ }
      return !value;
    });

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

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      {fileManagerOpen ? <FileManager /> : null}
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">

        <Satellite className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />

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

            ? `${health.aoi.slug} · UTM ${health.aoi.utm_zone} · ${health.aoi.cell_m.toFixed(0)} m · Python ${health.python}`

            : connection === "connecting"

              ? "connecting to engine…"

              : "engine offline"}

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

                onChange={(event) => void loadSessionFile(event.target.files?.[0] ?? null)}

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



          {/* Views: which panes are on screen. */}

          <div role="group" aria-label="Panels" className="flex items-center gap-1">

            <button

              type="button"

              onClick={toggleLeft}

              aria-pressed={leftOpen}

              aria-label={leftOpen ? "Hide layer panel" : "Show layer panel"}

              title={leftOpen ? "Hide layer panel" : "Show layer panel"}

              className={cn(

                "rounded border border-border p-1.5 hover:bg-accent",

                !leftOpen && "text-muted-foreground",

              )}

            >

              <PanelLeft className="h-3.5 w-3.5" />

            </button>

            <button

              type="button"

              onClick={openConsole}

              className={cn(

                "flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] font-medium",

                tab === "console" && bottomHeight > 48

                  ? "bg-primary/10 border-primary/40 text-primary"

                  : "hover:bg-accent",

              )}

              title="Python console (Ctrl+`)"

              aria-label="Python console"

            >

              <img src="/python-logo.svg" alt="" aria-hidden="true" className="h-4 w-4" />

              {job?.kind === "exec" && job.status === "running" ? (

                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" aria-label="console running" />

              ) : tab !== "console" && job?.kind === "exec" && job.status === "error" ? (

                <span className="h-1.5 w-1.5 rounded-full bg-red-500" aria-label="console error" />

              ) : null}

            </button>

            <button

              type="button"

              onClick={toggleRight}

              aria-pressed={rightOpen}

              aria-label={rightOpen ? "Hide sandbox panel" : "Show sandbox panel"}

              title={rightOpen ? "Hide sandbox panel" : "Show sandbox panel"}

              className={cn(

                "rounded border border-border p-1.5 hover:bg-accent",

                !rightOpen && "text-muted-foreground",

              )}

            >

              <PanelRight className="h-3.5 w-3.5" />

            </button>

          </div>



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
          {(leftOpen || rightOpen) ? (
            <div
              aria-hidden="true"
              onClick={closeDrawers}
              className="fixed inset-0 z-[2800] bg-black/40 md:hidden"
            />
          ) : null}
          {leftOpen ? (
            <>
              <aside
                style={{ width: leftWidth }}
                className="flex shrink-0 flex-col overflow-hidden border-e border-border bg-background max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-[2850] max-md:shadow-2xl"
              >
                <LayerTree>
                  <FilesSection />
                </LayerTree>
              </aside>
              <SidebarSplitter side="left" width={leftWidth} onResize={(width) => resizeSidebar("left", width)} />
            </>
          ) : null}

          <main className="grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)_auto] overflow-hidden">
            <div className="min-h-0 min-w-0 flex-1">
              <WorkbenchMap
                identifyMode={identifyMode}
                drawMode={drawMode}
                measureMode={measureMode}
                onDrawDone={() => setDrawMode(false)}
                onMeasure={handleMeasure}
                onCursor={handleCursor}
                onZoom={handleZoom}
                onOpenConsole={openConsole}
                onOpenRunPanel={() => setRightOpen(true)}
              />
            </div>
            <div
              className="relative flex min-w-0 shrink-0 flex-col border-t border-border"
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
              <div className="flex h-8 shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-2">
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
                    onClick={() => (value === "console" ? openConsole() : setTab(value))}
                    className={cn(
                      "flex items-center gap-1 rounded px-2.5 py-1 text-[11px]",
                      tab === value
                        ? "bg-accent font-semibold"
                        : "text-muted-foreground hover:bg-accent/50",
                    )}
                  >
                    {value === "console" ? (
                      <img src="/python-logo.svg" alt="" aria-hidden="true" className="h-3.5 w-3.5" />
                    ) : null}
                    {label}
                    {value === "console" && job?.kind === "exec" && job.status === "running" ? (
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" aria-label="console running" />
                    ) : value === "console" && tab !== "console" && job?.kind === "exec" && job.status === "error" ? (
                      <span className="h-1.5 w-1.5 rounded-full bg-red-500" aria-label="console error" />
                    ) : null}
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

          {rightOpen ? (
            <>
              <SidebarSplitter side="right" width={rightWidth} onResize={(width) => resizeSidebar("right", width)} />
              <aside
                style={{ width: rightWidth }}
                className="shrink-0 overflow-hidden border-s border-border bg-background max-md:fixed max-md:inset-y-0 max-md:right-0 max-md:z-[2850] max-md:shadow-2xl"
              >
                <RunPanel />
              </aside>
            </>
          ) : null}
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
        python={health?.python ?? null}
        connected={connection === "ready"}
        backend={engineBackend}
      />
    </div>
  );
}
