/**
 * The Python console: code against the real engine environment, run as a job.
 *
 * Same trust model as the QGIS console — the analyst's own machine, their own
 * files. Code runs in a fresh interpreter with the engine importable; its
 * stdout streams into the workbench log and — here — into a run history
 * beside the editor, so a run's result never hides in another tab and an
 * earlier attempt is not erased by the next one.
 */

import {
  ArrowDown,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  Eraser,
  FileCode2,
  FileDown,
  Loader2,
  Maximize2,
  Minimize2,
  Play,
  RotateCcw,
  Save,
  Trash2,
  Type,
  Upload,
  WrapText,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useWorkbenchStore } from "./workbench-store";
import { backspaceIndent, completePythonToken, highlightPython, indentForNextLine } from "./pythonHighlight";
import { canSaveNatively, saveBlobNatively } from "@/lib/desktop/saveFile";
import { ringAoi } from "./vectors";
import type { ConsoleSite, ScriptFile } from "./engineApi";
import type { FileArtifact } from "./types";

const SCRIPTS_KEY = "wb:console-scripts";
const SCRIPTS_MIGRATED_KEY = "wb:console-scripts-migrated";
const HISTORY_KEY = "wb:console-history";
const FONT_KEY = "wb:console-font";
const WRAP_KEY = "wb:console-wrap";
const SPLIT_KEY = "wb:console-split";

/** Browser-side copies, kept for engines without a scripts folder. */
function loadScripts(): Record<string, string> {
  try {
    const raw = localStorage.getItem(SCRIPTS_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function loadHistory(): string[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

function loadNumber(key: string, fallback: number): number {
  try {
    const parsed = Number(localStorage.getItem(key));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  } catch {
    return fallback;
  }
}

/** A script name as the engine will accept it: one flat, safe file name. */
function scriptFileName(raw: string): string {
  const base = raw.trim().replace(/\.py$/i, "").replace(/[^A-Za-z0-9._-]+/g, "_");
  const trimmed = base.replace(/^[^A-Za-z0-9]+/, "").slice(0, 60);
  return `${trimmed || "console_script"}.py`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type Stream = "out" | "error" | "info";

type OutputLine = { text: string; stream: Stream };

type ConsoleRun = {
  id: string;
  /** "Console" or "selection · 4 lines" — what was actually sent. */
  label: string;
  lines: OutputLine[];
  /** Log index this run started at: a running block reads the log from here. */
  startIndex: number;
  status: "running" | "done" | "error";
  startedAt: number;
  finishedAt: number | null;
  collapsed: boolean;
  error: string | null;
};

function streamFor(text: string): Stream {
  if (text.startsWith("!!") || text.startsWith("Traceback") || /^\s+File "/.test(text)) return "error";
  if (text.startsWith("engine") || text.startsWith("console")) return "info";
  return "out";
}

/** Paths a run printed that point at an image it wrote. */
const IMAGE_PATH = /[\w.:/\\-]+\.(?:png|jpe?g|webp|gif)\b/gi;

function imageBaseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? "";
}

function elapsedLabel(startedAt: number, finishedAt: number | null, nowMs = Date.now()): string {
  const seconds = Math.max(0, (finishedAt ?? nowMs / 1000) - startedAt);
  return seconds < 1 ? `${Math.round(seconds * 1000)} ms` : `${seconds.toFixed(1)} s`;
}

/** One dropdown in the console header: a button and a role=menu panel. */
function Menu({
  label,
  title,
  icon,
  children,
}: {
  label: string;
  title: string;
  icon: React.ReactNode;
  children: (close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        title={title}
        onClick={() => setOpen((current) => !current)}
        className={cn(
          "flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent",
          open && "bg-accent",
        )}
      >
        {icon}
        {label}
        <ChevronDown className="h-3 w-3" />
      </button>
      {open ? (
        <div
          role="menu"
          aria-label={`${label} menu`}
          className="absolute end-0 top-full z-30 mt-1 max-h-72 min-w-56 overflow-auto rounded-md border border-border bg-background p-1 shadow-lg"
        >
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </div>
  );
}

function MenuItem({
  children,
  onSelect,
  icon,
  disabled,
  name,
}: {
  children: React.ReactNode;
  onSelect: () => void;
  icon?: React.ReactNode;
  disabled?: boolean;
  name?: string;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      aria-label={name}
      disabled={disabled}
      onClick={onSelect}
      className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[11px] hover:bg-accent disabled:opacity-40"
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </button>
  );
}

export default function ConsoleTab() {
  const api = useWorkbenchStore((s) => s.api);
  const job = useWorkbenchStore((s) => s.job);
  const log = useWorkbenchStore((s) => s.log);
  const health = useWorkbenchStore((s) => s.health);
  const aoiPolygon = useWorkbenchStore((s) => s.aoiPolygon);
  const applyTarget = useWorkbenchStore((s) => s.applyTarget);
  const startJob = useWorkbenchStore((s) => s.startJob);
  const appendLog = useWorkbenchStore((s) => s.appendLog);

  /**
   * The AOI every run processes: what the workbench has applied to the engine.
   *
   * The engine binds it as `aoi` (alias `geometry`) before the snippet's first
   * line, so drawing the area is the whole setup step -- the same order a
   * desktop GIS or Earth Engine gives you.
   */
  const site = useMemo<ConsoleSite | null>(() => {
    const aoi = health?.aoi;
    if (!aoi) return null;
    return {
      lat: aoi.lat,
      lon: aoi.lon,
      half_deg: aoi.half_deg,
      client: health?.client || null,
      polygon: aoi.polygon ?? null,
    };
  }, [health]);

  /** Corners of the drawn ring (the engine closes it, so drop the repeat). */
  const aoiCorners = useMemo(() => {
    const ring = health?.aoi?.polygon ?? null;
    if (!ring?.length) return 0;
    const [first, last] = [ring[0], ring[ring.length - 1]];
    const closed = ring.length > 1 && first[0] === last[0] && first[1] === last[1];
    return closed ? ring.length - 1 : ring.length;
  }, [health]);

  /**
   * The AOI the next run processes, written out in the strip above the editor.
   *
   * A tooltip is not enough for the one name an analyst is expected to type, so
   * the numbers the snippet will see are always visible -- and a click on the
   * strip drops `aoi` in at the caret.
   */
  const aoiSummary = useMemo(() => {
    const aoi = health?.aoi;
    if (!aoi) return "engine default area";
    const drawn = aoi.drawn ?? aoiCorners > 0;
    const corners = aoi.vertices ?? aoiCorners;
    const shape = drawn ? `ring${corners ? ` · ${corners} corners` : ""}` : `square · ±${aoi.half_deg}°`;
    const area = typeof aoi.area_km2 === "number"
      ? ` · ${aoi.area_km2.toLocaleString(undefined, { maximumFractionDigits: 1 })} km²`
      : "";
    return `${shape}${area} · centre ${aoi.lat.toFixed(5)}, ${aoi.lon.toFixed(5)}`;
  }, [health, aoiCorners]);

  const aoiTitle = useMemo(
    () => `aoi — ${aoiSummary}. Click to insert aoi. In scope: aoi, geometry and site.`,
    [aoiSummary],
  );

  const [code, setCode] = useState("");
  const [timeoutSeconds, setTimeoutSeconds] = useState(300);
  const [runs, setRuns] = useState<ConsoleRun[]>([]);
  const [copied, setCopied] = useState(false);
  const [scripts, setScripts] = useState<Record<string, string>>(() => loadScripts());
  const [scriptFiles, setScriptFiles] = useState<ScriptFile[] | null>(null);
  const [scriptName, setScriptName] = useState("");
  const [saveOpen, setSaveOpen] = useState(false);
  /**
   * A ring on the map the engine has not been pointed at yet.
   *
   * The strip quotes the engine's AOI, because that is what a run processes and
   * where its outputs land. When the map holds a different ring, say so here --
   * silently running the old one is how a result ends up over the wrong place.
   */
  const pendingRing = useMemo<Array<[number, number]> | null>(() => {
    if (!aoiPolygon?.length) return null;
    const applied = health?.aoi?.polygon ?? null;
    const same = applied?.length === aoiPolygon.length
      && applied.every(([lon, lat], index) => lon === aoiPolygon[index][0] && lat === aoiPolygon[index][1]);
    return same ? null : aoiPolygon;
  }, [aoiPolygon, health]);

  /** Point the engine at the drawn ring, so this console runs over it. */
  const applyDrawnRing = useCallback(async () => {
    if (!pendingRing) return;
    const fitted = ringAoi(pendingRing);
    try {
      await applyTarget({
        lat: fitted.lat,
        lon: fitted.lon,
        half_deg: fitted.halfDeg,
        client: health?.client ?? "",
        address: "",
        polygon: pendingRing,
      });
    } catch (error) {
      appendLog(`!! could not apply the drawn AOI: ${message(error)}`);
    }
  }, [pendingRing, applyTarget, health, appendLog]);

  /** Drop `aoi` into the editor: the reason the strip is clickable at all. */
  const insertAoi = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const from = editor.selectionStart ?? code.length;
    const to = editor.selectionEnd ?? from;
    setCode(`${code.slice(0, from)}aoi${code.slice(to)}`);
    requestAnimationFrame(() => {
      editor.focus();
      editor.setSelectionRange(from + 3, from + 3);
    });
  }, [code]);

  const [history, setHistory] = useState<string[]>(() => loadHistory());
  // Visibility state: focus mode (full-screen editor), font size, soft wrap
  // and the editor/output split -- all remembered across sessions.
  const [focused, setFocused] = useState(false);
  const [fontSize, setFontSize] = useState(() => Math.min(18, Math.max(11, loadNumber(FONT_KEY, 13))));
  const [wrap, setWrap] = useState(() => {
    try {
      return localStorage.getItem(WRAP_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [splitPct, setSplitPct] = useState(() => Math.min(75, Math.max(25, loadNumber(SPLIT_KEY, 58))));
  const [stateful, setStateful] = useState(() => {
    try {
      return localStorage.getItem("wb:console-stateful") === "1";
    } catch {
      return false;
    }
  });
  const [caretLine, setCaretLine] = useState(0);
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState("");
  const [stickBottom, setStickBottom] = useState(true);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [artifacts, setArtifacts] = useState<FileArtifact[]>([]);
  const [preview, setPreview] = useState<string | null>(null);

  const editorRef = useRef<HTMLTextAreaElement>(null);
  const outputRef = useRef<HTMLDivElement>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  // Scroll sync for the highlight overlay/gutter goes straight to the DOM:
  // routing it through React state made the colours lag one frame behind
  // the caret, which reads as drunk text while scrolling fast code.
  const highlightInnerRef = useRef<HTMLDivElement>(null);
  const gutterInnerRef = useRef<HTMLDivElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const scriptNameRef = useRef<HTMLInputElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const runSeq = useRef(0);
  // Which run is collecting the log right now, and how much of the log it has
  // already taken. Refs, not state: the log subscription fires every line.
  const activeRunRef = useRef<string | null>(null);

  const lineHeight = Math.round(fontSize * 1.55);

  const syncScroll = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (highlightInnerRef.current) {
      highlightInnerRef.current.style.transform =
        `translate(${-editor.scrollLeft}px, ${-editor.scrollTop}px)`;
    }
    if (gutterInnerRef.current) {
      gutterInnerRef.current.style.transform = `translateY(${-editor.scrollTop}px)`;
    }
  }, []);

  const findMatches = useMemo(() => {
    if (!findText) return [] as number[];
    const haystack = code.toLowerCase();
    const needle = findText.toLowerCase();
    const positions: number[] = [];
    let from = 0;
    for (;;) {
      const hit = haystack.indexOf(needle, from);
      if (hit === -1) break;
      positions.push(hit);
      from = hit + Math.max(1, needle.length);
    }
    return positions;
  }, [code, findText]);

  const findCurrent = useMemo(() => {
    const caret = editorRef.current?.selectionStart ?? 0;
    const index = findMatches.findIndex((pos) => caret >= pos && caret < pos + findText.length);
    return index;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findMatches, findText, caretLine]);

  const goToMatch = useCallback((matchIndex: number) => {
    const editor = editorRef.current;
    const pos = findMatches[matchIndex];
    if (!editor || pos === undefined) return;
    editor.focus();
    editor.setSelectionRange(pos, pos + findText.length);
    const line = editor.value.slice(0, pos).split("\n").length - 1;
    setCaretLine(line);
    requestAnimationFrame(() => {
      editor.scrollTop = Math.max(0, line * lineHeight - editor.clientHeight / 2);
      syncScroll();
    });
  }, [findMatches, findText, lineHeight, syncScroll]);

  const stepFind = useCallback((direction: 1 | -1) => {
    if (!findMatches.length) return;
    const caret = editorRef.current?.selectionStart ?? 0;
    let next: number;
    if (direction === 1) {
      next = findMatches.findIndex((pos) => pos > caret);
      if (next === -1) next = 0;
    } else {
      next = -1;
      for (let i = findMatches.length - 1; i >= 0; i -= 1) {
        if (findMatches[i] < caret) { next = i; break; }
      }
      if (next === -1) next = findMatches.length - 1;
    }
    goToMatch(next);
  }, [findMatches, goToMatch]);

  const lines = useMemo(() => code.split("\n"), [code]);
  const highlighted = useMemo(() => highlightPython(code), [code]);

  useEffect(() => {
    if (!focused) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFocused(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focused]);

  useEffect(() => {
    if (!preview) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPreview(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [preview]);

  const persistFont = (value: number) => {
    const clamped = Math.min(18, Math.max(11, value));
    setFontSize(clamped);
    try {
      localStorage.setItem(FONT_KEY, String(clamped));
    } catch { /* convenience only */ }
  };

  const toggleWrap = () => {
    setWrap((current) => {
      try {
        localStorage.setItem(WRAP_KEY, current ? "0" : "1");
      } catch { /* convenience only */ }
      return !current;
    });
  };

  const updateCaretLine = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const position = editor.selectionStart ?? 0;
    setCaretLine(editor.value.slice(0, position).split("\n").length - 1);
  }, []);

  const jumpToLine = useCallback((lineNumber: number) => {
    const editor = editorRef.current;
    if (!editor) return;
    const allLines = editor.value.split("\n");
    const target = Math.min(Math.max(lineNumber - 1, 0), allLines.length - 1);
    let offset = 0;
    for (let i = 0; i < target; i += 1) offset += allLines[i].length + 1;
    editor.focus();
    editor.setSelectionRange(offset, offset);
    setCaretLine(target);
    requestAnimationFrame(() => {
      editor.scrollTop = Math.max(0, target * lineHeight - editor.clientHeight / 2);
      syncScroll();
    });
  }, [lineHeight, syncScroll]);

  const startSplitDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const container = splitRef.current;
    if (!container) return;
    event.preventDefault();
    const rect = container.getBoundingClientRect();
    const horizontal = window.innerWidth >= 1024;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const move = (moveEvent: PointerEvent) => {
      const raw = horizontal
        ? ((moveEvent.clientX - rect.left) / rect.width) * 100
        : ((moveEvent.clientY - rect.top) / rect.height) * 100;
      const clamped = Math.min(75, Math.max(25, raw));
      setSplitPct(clamped);
      try {
        localStorage.setItem(SPLIT_KEY, String(Math.round(clamped)));
      } catch { /* convenience only */ }
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };

  const busy = job?.status === "queued" || job?.status === "running";
  const isConsoleJob = job?.kind === "exec";
  const jobStatus = isConsoleJob ? job?.status : undefined;

  // A running block reads its lines straight from the shared log, from where
  // it started; a finished one keeps the snapshot it froze when its job ended.
  // Jobs are serialised, so nothing else writes to that slice mid-run.
  const displayRuns = useMemo(() => runs.map((entry) => (
    entry.status === "running"
      ? { ...entry, lines: log.slice(entry.startIndex).map((text) => ({ text, stream: streamFor(text) })) }
      : entry
  )), [runs, log]);

  const refreshArtifacts = useCallback(async () => {
    if (!api) return;
    try {
      setArtifacts(await api.files());
    } catch { /* thumbnails are a bonus, never a blocker */ }
  }, [api]);

  // Close out the running block when its job ends, freezing its lines and
  // picking up whatever files the run wrote so its images can be shown rather
  // than merely named.
  useEffect(() => {
    const active = activeRunRef.current;
    if (!active) return;
    if (!job || job.kind !== "exec") return;
    if (job.status !== "done" && job.status !== "error") return;
    activeRunRef.current = null;
    setRuns((current) => current.map((run) => (
      run.id === active
        ? {
            ...run,
            lines: log.slice(run.startIndex).map((text) => ({ text, stream: streamFor(text) })),
            status: job.status === "done" ? "done" : "error",
            finishedAt: job.finished ?? Date.now() / 1000,
            error: job.error,
          }
        : run
    )));
    void refreshArtifacts();
  }, [job, log, refreshArtifacts]);

  // Live clock for the running elapsed readout + sticky-bottom output:
  // scrolling up to read pauses auto-scroll until the user jumps back down.
  useEffect(() => {
    if (jobStatus !== "running") return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [jobStatus]);

  useEffect(() => {
    const node = outputRef.current;
    if (node && stickBottom) node.scrollTop = node.scrollHeight;
  }, [displayRuns, stickBottom]);

  // Loaded after paint, not in the effect body: the file list is a bonus and
  // must never block the first render of the editor.
  useEffect(() => {
    const timer = window.setTimeout(() => void refreshArtifacts(), 0);
    return () => window.clearTimeout(timer);
  }, [refreshArtifacts]);

  const refreshScripts = useCallback(async () => {
    if (!api) return;
    try {
      const files = await api.scripts();
      const legacy = loadScripts();
      const legacyNames = Object.keys(legacy);
      let migrated = "1";
      try {
        migrated = localStorage.getItem(SCRIPTS_MIGRATED_KEY) ?? "";
      } catch { /* storage unavailable: nothing to migrate */ }
      // One-time hand-over: scripts saved in this browser before they were
      // files become files, so a reinstall stops losing them.
      if (files.length === 0 && legacyNames.length > 0 && !migrated) {
        for (const name of legacyNames) await api.saveScript(scriptFileName(name), legacy[name]);
        const moved = await api.scripts();
        setScriptFiles(moved);
        setScripts({});
        try {
          localStorage.removeItem(SCRIPTS_KEY);
          localStorage.setItem(SCRIPTS_MIGRATED_KEY, "1");
        } catch { /* convenience only */ }
        appendLog(`moved ${legacyNames.length} browser script(s) into the workspace scripts folder`);
        return;
      }
      setScriptFiles(files);
    } catch {
      // An engine without /scripts (older sidecar, hosted build): stay on the
      // browser copy rather than pretending the menu is empty.
      setScriptFiles(null);
    }
  }, [api, appendLog]);

  useEffect(() => {
    const timer = window.setTimeout(() => void refreshScripts(), 0);
    return () => window.clearTimeout(timer);
  }, [refreshScripts]);

  const onOutputScroll = () => {
    const node = outputRef.current;
    if (!node) return;
    setStickBottom(node.scrollHeight - node.scrollTop - node.clientHeight < 48);
  };

  const run = useCallback(async () => {
    if (!api || !code.trim()) return;
    if (busy) {
      appendLog("!! another job is running — wait for it to finish before running console code (jobs run one at a time)");
      return;
    }
    // Run the selection when there is one: trying two lines out must not mean
    // commenting the rest of the buffer out first.
    const editor = editorRef.current;
    const from = editor?.selectionStart ?? 0;
    const to = editor?.selectionEnd ?? 0;
    const selected = to > from ? code.slice(from, to) : "";
    const snippet = selected.trim() ? selected : code;
    if (!snippet.trim()) return;
    const selectedLines = snippet.trimEnd().split("\n").length;
    const label = selected.trim()
      ? `selection · ${selectedLines} line${selectedLines === 1 ? "" : "s"}`
      : "Console";

    setStickBottom(true);
    const id = `run-${(runSeq.current += 1)}`;
    activeRunRef.current = id;
    setRuns((current) => [...current, {
      id,
      label,
      lines: [],
      startIndex: useWorkbenchStore.getState().log.length,
      status: "running",
      startedAt: Date.now() / 1000,
      finishedAt: null,
      collapsed: false,
      error: null,
    }]);
    setHistory((current) => {
      const next = [snippet, ...current.filter((entry) => entry !== snippet)].slice(0, 20);
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
      } catch { /* storage full/unavailable -- history is a convenience */ }
      return next;
    });
    await startJob((client) => client.exec(snippet, timeoutSeconds, stateful, site), "Console");
  }, [api, busy, appendLog, code, site, startJob, timeoutSeconds, stateful]);

  const toggleStateful = () => {
    setStateful((current) => {
      try {
        localStorage.setItem("wb:console-stateful", current ? "0" : "1");
      } catch { /* convenience only */ }
      return !current;
    });
  };

  const restartKernel = async () => {
    if (!api) return;
    try {
      await api.restartConsole();
      appendLog("console kernel restarted — variables cleared");
    } catch (error) {
      appendLog(`!! kernel restart failed: ${message(error)}`);
    }
  };

  const collected = useMemo(() => displayRuns.flatMap((entry) => entry.lines), [displayRuns]);

  const saveOutput = async () => {
    if (collected.length === 0) return;
    const blob = new Blob([collected.map((line) => line.text).join("\n") + "\n"], { type: "text/plain" });
    try {
      if (canSaveNatively()) {
        await saveBlobNatively(blob, "console-output.log");
      } else {
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = "console-output.log";
        anchor.click();
        URL.revokeObjectURL(url);
      }
    } catch { /* download is best-effort; copy still works */ }
  };

  const copyOutput = async () => {
    if (collected.length === 0) return;
    await navigator.clipboard.writeText(collected.map((line) => line.text).join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const saveScriptAs = async () => {
    const name = scriptFileName(scriptName);
    try {
      localStorage.setItem(SCRIPTS_KEY, JSON.stringify({ ...scripts, [name]: code }));
    } catch { /* storage full -- the file copy below is the real one */ }
    setScriptName(name);
    setSaveOpen(false);
    if (!api) {
      setScripts((current) => ({ ...current, [name]: code }));
      return;
    }
    try {
      await api.saveScript(name, code);
      await refreshScripts();
      appendLog(`saved ${name} to the workspace scripts folder`);
    } catch (error) {
      setScriptFiles(null);
      setScripts((current) => ({ ...current, [name]: code }));
      appendLog(`!! could not save ${name} as a file (${message(error)}) — kept it in this browser instead`);
    }
  };

  const openScript = async (name: string) => {
    try {
      const text = scriptFiles && api ? await api.readScript(name) : scripts[name];
      if (typeof text !== "string") return;
      setCode(text);
      setScriptName(name);
      editorRef.current?.focus();
    } catch (error) {
      appendLog(`!! could not open ${name}: ${message(error)}`);
    }
  };

  const removeScript = async (name: string) => {
    try {
      if (api && scriptFiles) await api.deleteScript(name);
    } catch (error) {
      appendLog(`!! could not delete ${name}: ${message(error)}`);
      return;
    }
    setScripts((current) => {
      const next = { ...current };
      delete next[name];
      try {
        localStorage.setItem(SCRIPTS_KEY, JSON.stringify(next));
      } catch { /* convenience only */ }
      return next;
    });
    if (scriptName === name) setScriptName("");
    appendLog(`deleted script ${name}`);
    void refreshScripts();
  };

  const exportScript = async () => {
    const name = scriptFileName(scriptName || "console_script");
    const blob = new Blob([code], { type: "text/x-python" });
    try {
      if (canSaveNatively()) {
        await saveBlobNatively(blob, name);
      } else {
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = name;
        anchor.click();
        URL.revokeObjectURL(url);
      }
    } catch { /* best-effort */ }
  };

  const importScript = async (file: File | undefined) => {
    if (!file) return;
    try {
      setCode(await file.text());
      setScriptName(scriptFileName(file.name));
      setSaveOpen(true);
      editorRef.current?.focus();
    } catch (error) {
      appendLog(`!! could not read ${file.name}: ${message(error)}`);
    }
  };

  const openFind = useCallback(() => {
    setFindOpen(true);
    requestAnimationFrame(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    });
  }, []);

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key === "Enter") {
      event.preventDefault();
      void run();
      return;
    }
    if (mod && event.key.toLowerCase() === "f") {
      event.preventDefault();
      openFind();
      return;
    }
    if (mod && event.key.toLowerCase() === "s") {
      event.preventDefault();
      setSaveOpen(true);
      requestAnimationFrame(() => {
        scriptNameRef.current?.focus();
        scriptNameRef.current?.select();
      });
      return;
    }
    if (event.key === "Escape" && findOpen) {
      event.preventDefault();
      setFindOpen(false);
      editorRef.current?.focus();
      return;
    }
    if (event.key === "Backspace") {
      const { selectionStart, selectionEnd, value } = event.currentTarget;
      if (selectionStart === selectionEnd) {
        const dedented = backspaceIndent(value, selectionStart);
        if (dedented) {
          event.preventDefault();
          setCode(dedented.text);
          requestAnimationFrame(() => {
            const editor = editorRef.current;
            if (editor) {
              editor.selectionStart = editor.selectionEnd = dedented.caret;
              updateCaretLine();
            }
          });
          return;
        }
      }
    }
    if (event.key === "Tab") {
      event.preventDefault();
      const { selectionStart, selectionEnd, value } = event.currentTarget;
      // Tab-completion first when the caret ends a known word prefix.
      if (selectionStart === selectionEnd) {
        const completion = completePythonToken(value, selectionStart);
        if (completion) {
          const next = value.slice(0, completion.start) + completion.word + value.slice(selectionStart);
          setCode(next);
          const caret = completion.start + completion.word.length;
          requestAnimationFrame(() => {
            const editor = editorRef.current;
            if (editor) {
              editor.selectionStart = editor.selectionEnd = caret;
              updateCaretLine();
            }
          });
          return;
        }
      }
      const next = `${value.slice(0, selectionStart)}    ${value.slice(selectionEnd)}`;
      setCode(next);
      requestAnimationFrame(() => {
        const editor = editorRef.current;
        if (editor) editor.selectionStart = editor.selectionEnd = selectionStart + 4;
      });
      return;
    }
    if (event.key === "Enter") {
      // Smart indent: keep the line's indent, add a level after a colon.
      event.preventDefault();
      const { selectionStart, selectionEnd, value } = event.currentTarget;
      const lineStart = value.lastIndexOf("\n", selectionStart - 1) + 1;
      const currentLine = value.slice(lineStart, selectionStart);
      const indent = indentForNextLine(currentLine);
      const next = `${value.slice(0, selectionStart)}\n${indent}${value.slice(selectionEnd)}`;
      setCode(next);
      requestAnimationFrame(() => {
        const editor = editorRef.current;
        if (editor) editor.selectionStart = editor.selectionEnd = selectionStart + 1 + indent.length;
      });
    }
  };

  // Files a run wrote, newest run claims each name first: a picture belongs to
  // the run that produced it, not to every run that mentioned the path later.
  const imagesByRun = useMemo(() => {
    const available = new Set(artifacts.map((file) => file.name));
    const seen = new Set<string>();
    const owned = new Map<string, string[]>();
    for (const entry of [...displayRuns].reverse()) {
      const names: string[] = [];
      for (const line of entry.lines) {
        for (const match of line.text.matchAll(IMAGE_PATH)) {
          const base = imageBaseName(match[0]);
          if (!base || seen.has(base) || !available.has(base)) continue;
          seen.add(base);
          names.push(base);
        }
      }
      if (names.length) owned.set(entry.id, names);
    }
    return owned;
  }, [displayRuns, artifacts]);

  const scriptNames = useMemo(
    () => (scriptFiles ? scriptFiles.map((file) => file.name) : Object.keys(scripts).sort()),
    [scriptFiles, scripts],
  );

  return (
    <>
      {focused ? (
        <button
          type="button"
          aria-label="Exit console focus mode"
          onClick={() => setFocused(false)}
          className="fixed inset-0 z-[2900] cursor-default bg-black/50"
        />
      ) : null}
      {preview ? (
        <div
          className="fixed inset-0 z-[3000] flex flex-col items-center justify-center gap-2 bg-black/80 p-6"
          onClick={() => setPreview(null)}
        >
          <button
            type="button"
            aria-label="Close preview"
            onClick={() => setPreview(null)}
            className="absolute end-4 top-4 rounded border border-white/20 p-1 text-white/80 hover:bg-white/10"
          >
            <X className="h-4 w-4" />
          </button>
          <img
            src={api?.fileUrl(preview)}
            alt={preview}
            className="max-h-[80vh] max-w-full rounded border border-white/15 bg-black/40 object-contain"
          />
          <span className="font-mono text-[11px] text-white/80">{preview}</span>
        </div>
      ) : null}
    <div
      className={cn(
        "flex min-w-0 flex-col overflow-hidden",
        focused
          ? "fixed inset-3 z-[2950] rounded-lg border border-border bg-background shadow-2xl"
          : "h-full",
      )}
    >
      {/* The AOI this console runs against. Visible, because `aoi` is the name a
          snippet is expected to reach for; a click puts it in the editor. */}
      <div className="flex w-full min-w-0 shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-border bg-muted/30 px-3 py-1 text-[10px] text-muted-foreground">
        <button
          type="button"
          onClick={insertAoi}
          title={aoiTitle}
          className="flex min-w-0 items-center gap-x-2 rounded text-left hover:text-foreground"
        >
          <span className="rounded bg-primary/10 px-1 py-px font-mono text-[9px] font-semibold text-primary">
            aoi
          </span>
          <span className="min-w-0 truncate text-foreground/80">{aoiSummary}</span>
        </button>
        {pendingRing ? (
          <button
            type="button"
            onClick={() => void applyDrawnRing()}
            title="The map has a ring the engine is not pointed at yet. Apply it so this run processes that area."
            className="rounded border border-amber-500/40 px-1 py-px text-[9px] text-amber-600 hover:bg-amber-500/10 dark:text-amber-400"
          >
            map ring not applied — apply
          </button>
        ) : null}
        <span className="ms-auto hidden shrink-0 md:inline">in scope: aoi · geometry · site</span>
      </div>
      <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-1">
        <h2 className="flex items-center" aria-label="Python console" title="Python console">
          <img src="/python-logo.svg" alt="" aria-hidden="true" className="h-5 w-5" />
          <span className="sr-only">Python console</span>
        </h2>
        <span className="hidden min-w-0 flex-1 truncate text-[10px] text-muted-foreground md:block">
          engine env · <code className="font-mono">import src.config as cfg</code> · Ctrl+Enter runs the selection
        </span>

        <div className="ms-auto flex min-w-0 shrink-0 flex-wrap items-center justify-end gap-1.5">
          <Menu label="Aa" title="Editor text: font size and wrapping" icon={<Type className="h-3 w-3" />}>
            {(close) => (
              <>
                <div className="flex items-center justify-between gap-2 px-2 py-1">
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Font</span>
                  <span className="flex items-center gap-0.5">
                    <button
                      type="button"
                      role="menuitem"
                      aria-label="Decrease font size"
                      onClick={() => persistFont(fontSize - 1)}
                      className="rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent"
                    >
                      A−
                    </button>
                    <span className="min-w-7 text-center font-mono text-[10px] tabular-nums text-muted-foreground">{fontSize}px</span>
                    <button
                      type="button"
                      role="menuitem"
                      aria-label="Increase font size"
                      onClick={() => persistFont(fontSize + 1)}
                      className="rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent"
                    >
                      A+
                    </button>
                  </span>
                </div>
                <MenuItem
                  icon={<WrapText className="h-3 w-3" />}
                  name="Toggle soft wrap"
                  onSelect={() => {
                    toggleWrap();
                    close();
                  }}
                >
                  {wrap ? "Soft wrap on" : "Soft wrap off"}
                </MenuItem>
              </>
            )}
          </Menu>

          <Menu label="Scripts" title="Save, open, import and export console scripts" icon={<FileCode2 className="h-3 w-3" />}>
            {(close) => (
              <>
                <MenuItem
                  icon={<Save className="h-3 w-3" />}
                  onSelect={() => {
                    setSaveOpen(true);
                    close();
                    requestAnimationFrame(() => {
                      scriptNameRef.current?.focus();
                      scriptNameRef.current?.select();
                    });
                  }}
                >
                  Save as…
                </MenuItem>
                <MenuItem
                  icon={<Upload className="h-3 w-3" />}
                  onSelect={() => {
                    importRef.current?.click();
                    close();
                  }}
                >
                  Import a .py file…
                </MenuItem>
                <MenuItem
                  icon={<Download className="h-3 w-3" />}
                  onSelect={() => {
                    void exportScript();
                    close();
                  }}
                >
                  Export to disk
                </MenuItem>
                <div className="my-1 border-t border-border" />
                <p className="px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground">
                  {scriptFiles ? "In the workspace" : "In this browser"}
                </p>
                {scriptNames.length === 0 ? (
                  <p className="px-2 py-1 text-[11px] text-muted-foreground">No saved scripts yet.</p>
                ) : (
                  scriptNames.map((name) => (
                    <div key={name} className="flex items-center gap-1">
                      <MenuItem
                        onSelect={() => {
                          void openScript(name);
                          close();
                        }}
                      >
                        {name}
                      </MenuItem>
                      <button
                        type="button"
                        role="menuitem"
                        aria-label={`Delete script ${name}`}
                        onClick={() => {
                          void removeScript(name);
                          close();
                        }}
                        className="rounded p-1 text-muted-foreground hover:bg-accent"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))
                )}
                {history.length ? (
                  <>
                    <div className="my-1 border-t border-border" />
                    <p className="px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground">Recent runs</p>
                    {history.slice(0, 8).map((entry, index) => (
                      <MenuItem
                        key={`${index}-${entry.slice(0, 12)}`}
                        onSelect={() => {
                          setCode(entry);
                          close();
                          editorRef.current?.focus();
                        }}
                      >
                        {entry.split("\n")[0].slice(0, 48) || `run ${index + 1}`}
                      </MenuItem>
                    ))}
                  </>
                ) : null}
              </>
            )}
          </Menu>

          <button
            type="button"
            onClick={toggleStateful}
            aria-pressed={stateful}
            title={
              stateful
                ? "Persistent kernel: variables survive between runs. Restart to clear."
                : "Persistent kernel: keep variables/imports alive between runs"
            }
            className={cn(
              "flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent",
              stateful && "bg-primary/10 border-primary/40 font-semibold text-primary",
            )}
          >
            Persistent kernel
          </button>
          {stateful ? (
            <button
              type="button"
              onClick={() => void restartKernel()}
              title="Restart the console kernel (clears all variables)"
              className="flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent"
            >
              <RotateCcw className="h-3 w-3" /> Restart
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setFocused((value) => !value)}
            aria-pressed={focused}
            title={focused ? "Exit focus mode (Esc)" : "Focus mode: editor fills the window (Esc to exit)"}
            className={cn(
              "flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent",
              focused && "bg-primary/10 border-primary/40 font-semibold text-primary",
            )}
          >
            {focused ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
            {focused ? "Exit focus" : "Focus"}
          </button>
          <label className="flex items-center gap-1 text-[10px] text-muted-foreground" title="Console timeout">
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
            title={
              busy
                ? "Another job is running — the console will explain when clicked"
                : "Run Ctrl+Enter: the selection when there is one, otherwise the whole buffer"
            }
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
      <input
        ref={importRef}
        type="file"
        accept=".py,text/x-python"
        aria-label="Import a Python file"
        className="hidden"
        onChange={(event) => {
          void importScript(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      {saveOpen ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border/60 px-3 py-1">
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Save script</span>
          <input
            ref={scriptNameRef}
            aria-label="Script name to save"
            value={scriptName}
            onChange={(event) => setScriptName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void saveScriptAs();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setSaveOpen(false);
                editorRef.current?.focus();
              }
            }}
            placeholder="name.py"
            className="w-44 rounded border border-border bg-background px-2 py-1 font-mono text-[11px] outline-none focus-visible:ring-[2px] focus-visible:ring-ring/60"
          />
          <button
            type="button"
            onClick={() => void saveScriptAs()}
            className="rounded bg-primary px-2 py-1 text-[11px] font-semibold text-primary-foreground"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => {
              setSaveOpen(false);
              editorRef.current?.focus();
            }}
            className="rounded border border-border px-2 py-1 text-[11px] hover:bg-accent"
          >
            Cancel
          </button>
          <span className="text-[10px] text-muted-foreground">
            {scriptFiles ? "Saved as a .py file in the workspace scripts folder." : "Saved in this browser."}
          </span>
        </div>
      ) : null}
      {findOpen ? (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-border/60 px-3 py-1">
          <input
            ref={findInputRef}
            aria-label="Find in code"
            value={findText}
            onChange={(event) => setFindText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                stepFind(event.shiftKey ? -1 : 1);
              } else if (event.key === "Escape") {
                event.preventDefault();
                setFindOpen(false);
                editorRef.current?.focus();
              }
            }}
            placeholder="Find in code…"
            className="w-52 rounded border border-border bg-background px-2 py-1 font-mono text-[11px] outline-none focus-visible:ring-[2px] focus-visible:ring-ring/60"
          />
          <span className="min-w-14 text-[10px] tabular-nums text-muted-foreground">
            {findText
              ? findMatches.length
                ? `${Math.max(0, findCurrent) + 1}/${findMatches.length}`
                : "no results"
              : ""}
          </span>
          <button
            type="button"
            aria-label="Previous match"
            disabled={!findMatches.length}
            onClick={() => stepFind(-1)}
            className="rounded border border-border p-1 hover:bg-accent disabled:opacity-40"
          >
            <ChevronUp className="h-3 w-3" />
          </button>
          <button
            type="button"
            aria-label="Next match"
            disabled={!findMatches.length}
            onClick={() => stepFind(1)}
            className="rounded border border-border p-1 hover:bg-accent disabled:opacity-40"
          >
            <ChevronDown className="h-3 w-3" />
          </button>
          <button
            type="button"
            aria-label="Close find"
            onClick={() => {
              setFindOpen(false);
              editorRef.current?.focus();
            }}
            className="rounded border border-border p-1 hover:bg-accent"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ) : null}

      <div ref={splitRef} className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div
          className="flex min-h-0 min-w-0 bg-[#0d1117]"
          style={{ flexBasis: `${splitPct}%` }}
        >
          <div
            aria-hidden
            className="w-11 shrink-0 select-none overflow-hidden border-r border-white/10 py-2 pr-2 text-right font-mono text-slate-500"
            style={{ fontSize, lineHeight: `${lineHeight}px` }}
          >
            <div ref={gutterInnerRef}>
              {lines.slice(0, 5000).map((_, i) => (
                <div key={i} className={cn(i === caretLine && "font-semibold text-amber-300")}>
                  {i + 1}
                </div>
              ))}
            </div>
          </div>
          <div className="relative min-w-0 flex-1">
            <div aria-hidden className="absolute inset-0 overflow-hidden">
              <div ref={highlightInnerRef} className="relative min-h-full">
                {!wrap ? (
                  <div
                    className="absolute inset-x-0 bg-white/[0.07]"
                    style={{ top: 8 + caretLine * lineHeight, height: lineHeight }}
                  />
                ) : null}
                <pre
                  className="relative px-3 py-2 font-mono text-slate-200"
                  style={{
                    fontSize,
                    lineHeight: `${lineHeight}px`,
                    tabSize: 4,
                    whiteSpace: wrap ? "pre-wrap" : "pre",
                    wordBreak: wrap ? "break-word" : "normal",
                  }}
                  dangerouslySetInnerHTML={{ __html: `${highlighted} ` }}
                />
              </div>
            </div>
            <textarea
              ref={editorRef}
              value={code}
              wrap={wrap ? "soft" : "off"}
              onChange={(event) => {
                setCode(event.target.value);
                updateCaretLine();
              }}
              onKeyDown={onKeyDown}
              onKeyUp={updateCaretLine}
              onClick={updateCaretLine}
              onSelect={updateCaretLine}
              onScroll={syncScroll}
              spellCheck={false}
              aria-label="Python code to run in the engine"
              className="absolute inset-0 resize-none bg-transparent px-3 py-2 font-mono text-transparent caret-amber-300 outline-none selection:bg-blue-500/40 placeholder:text-slate-500"
              style={{ fontSize, lineHeight: `${lineHeight}px`, tabSize: 4 }}
              placeholder="# Write Python — Ctrl+Enter runs it"
            />
          </div>
        </div>
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize editor and output panes"
          onPointerDown={startSplitDrag}
          className="hidden w-1.5 shrink-0 cursor-col-resize bg-border/60 hover:bg-primary/50 lg:block"
        />

        <div
          className="flex min-h-0 min-w-0 flex-col border-t border-border bg-[#0d1117] lg:border-s lg:border-t-0"
          style={{ flexBasis: `${100 - splitPct}%` }}
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-2 py-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-300">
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
                {job?.started ? ` · ${elapsedLabel(job.started, job.finished, nowTick)}` : ""}
              </span>
            )}
            {runs.length ? (
              <span className="text-[10px] tabular-nums text-slate-500">
                {runs.length} run{runs.length === 1 ? "" : "s"}
              </span>
            ) : null}
            <div className="ms-auto flex flex-wrap items-center justify-end gap-1">
              {!stickBottom && collected.length ? (
                <button
                  type="button"
                  onClick={() => {
                    setStickBottom(true);
                    const node = outputRef.current;
                    if (node) node.scrollTop = node.scrollHeight;
                  }}
                  className="flex items-center gap-1 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary hover:bg-primary/25"
                >
                  <ArrowDown className="h-3 w-3" /> Latest
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => void copyOutput()}
                disabled={collected.length === 0}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent disabled:opacity-40"
              >
                <Copy className="h-3 w-3" /> {copied ? "copied" : "copy"}
              </button>
              <button
                type="button"
                onClick={() => void saveOutput()}
                disabled={collected.length === 0}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent disabled:opacity-40"
                title="Download this session's output as console-output.log"
              >
                <FileDown className="h-3 w-3" /> save
              </button>
              <button
                type="button"
                onClick={() => setRuns([])}
                disabled={runs.length === 0}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent disabled:opacity-40"
                title="Clear the pane (the workbench log keeps every line)"
              >
                <Eraser className="h-3 w-3" /> clear
              </button>
            </div>
          </div>
          <div
            ref={outputRef}
            onScroll={onOutputScroll}
            className="min-h-0 flex-1 overflow-auto px-2 py-1.5"
            style={{ fontSize: Math.max(10, fontSize - 1), lineHeight: `${lineHeight}px` }}
          >
            {runs.length === 0 ? (
              <p className="py-3 text-center font-mono text-slate-500">
                {busy ? "running…" : "Run something — stdout and tracebacks land here."}
              </p>
            ) : (
              <div className="space-y-1.5">
                {displayRuns.map((entry) => {
                  const images = imagesByRun.get(entry.id) ?? [];
                  const duration = entry.finishedAt ? elapsedLabel(entry.startedAt, entry.finishedAt) : null;
                  return (
                    <section key={entry.id} className="rounded border border-white/10">
                      <button
                        type="button"
                        aria-expanded={!entry.collapsed}
                        aria-label={`${entry.collapsed ? "Expand" : "Collapse"} ${entry.label} run`}
                        onClick={() => setRuns((current) => current.map((item) => (
                          item.id === entry.id ? { ...item, collapsed: !item.collapsed } : item
                        )))}
                        className="flex w-full items-center gap-1.5 px-2 py-1 text-left hover:bg-white/[0.03]"
                      >
                        <ChevronRight
                          className={cn("h-3 w-3 shrink-0 text-slate-500 transition-transform", !entry.collapsed && "rotate-90")}
                        />
                        <span className="min-w-0 shrink truncate font-mono text-[10px] text-slate-300">{entry.label}</span>
                        <span className="shrink-0 text-[10px] tabular-nums text-slate-500">
                          {entry.lines.length} line{entry.lines.length === 1 ? "" : "s"}
                        </span>
                        <span
                          className={cn(
                            "shrink-0 rounded px-1 py-px text-[9px] font-medium uppercase tracking-wide",
                            entry.status === "running" && "bg-blue-500/10 text-blue-400",
                            entry.status === "done" && "bg-green-500/10 text-green-400",
                            entry.status === "error" && "bg-red-500/10 text-red-400",
                          )}
                        >
                          {entry.status}
                        </span>
                        {duration ? (
                          <span className="shrink-0 text-[10px] tabular-nums text-slate-500">{duration}</span>
                        ) : null}
                        {images.length ? (
                          <span className="ms-auto shrink-0 text-[10px] text-slate-500">
                            {images.length} image{images.length === 1 ? "" : "s"}
                          </span>
                        ) : null}
                      </button>
                      {entry.collapsed ? null : (
                        <div className="border-t border-white/5 px-2 pb-1 pt-0.5">
                          {entry.lines.length === 0 ? (
                            <p className="py-1 font-mono text-slate-500">waiting for output…</p>
                          ) : (
                            <div className="whitespace-pre-wrap break-words font-mono text-slate-200">
                              {entry.lines.map((line, index) => {
                                const className = cn(
                                  line.stream === "error" && "text-red-400",
                                  line.stream === "info" && "text-slate-500",
                                );
                                const lineMatch = line.stream === "error" ? /line (\d+)/.exec(line.text) : null;
                                if (lineMatch) {
                                  const targetLine = Number(lineMatch[1]);
                                  return (
                                    <button
                                      key={index}
                                      type="button"
                                      title={`Jump to line ${targetLine} in the editor`}
                                      onClick={() => jumpToLine(targetLine)}
                                      className={cn("block text-left hover:underline", className)}
                                    >
                                      {line.text}
                                    </button>
                                  );
                                }
                                return (
                                  <div key={index} className={className}>
                                    {line.text}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                          {entry.error ? (
                            <p className="mt-1 font-mono text-red-400">{entry.error}</p>
                          ) : null}
                          {images.length ? (
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {images.map((name) => (
                                <button
                                  key={name}
                                  type="button"
                                  onClick={() => setPreview(name)}
                                  title={`Open ${name}`}
                                  className="group relative h-16 w-16 overflow-hidden rounded border border-white/15 hover:border-primary/60"
                                >
                                  <img
                                    src={api?.fileUrl(name)}
                                    alt={name}
                                    loading="lazy"
                                    className="h-full w-full object-cover"
                                  />
                                </button>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      )}
                    </section>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
    </>
  );
}
