/**
 * The Python console: code against the real engine environment, run as a job.
 *
 * Same trust model as the QGIS console — the analyst's own machine, their own
 * files. Code runs in a fresh interpreter with the engine importable; its
 * stdout streams into the workbench log and — here — into an output pane
 * beside the editor, so a run's result never hides in another tab.
 */

import { ArrowDown, ChevronDown, ChevronUp, Copy, Eraser, FileDown, Loader2, Maximize2, Minimize2, Play, RotateCcw, WrapText, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useWorkbenchStore } from "./workbench-store";
import { backspaceIndent, completePythonToken, highlightPython, indentForNextLine } from "./pythonHighlight";
import { canSaveNatively, saveBlobNatively } from "@/lib/desktop/saveFile";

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
    label: "Run an engine (example)",
    code: `# The sandbox has no preset categories -- run whichever engine your
# analysis needs, with your own weights if you set them first:
#   import src.config as cfg
#   cfg.set_weights({"water": {"lineament_density": 0.4}})
from src.engines.water import run_water_survey

run_water_survey()`,
  },
  {
    label: "Write an artifact",
    code: `import src.config as cfg

out = cfg.OUT / "console_note.txt"
out.write_text(f"written from the console at {cfg.TARGET_LAT}, {cfg.TARGET_LON}\\n", encoding="utf-8")
print("wrote", out)`,
  },
  {
    label: "Sensitivity of the last run",
    code: `import json
import src.config as cfg

# weighted_overlay stashes its +/-50% perturbation report; the engines also
# publish it in their summaries. Read the newest summary that has one.
for name in ("summary.json", "mineral_summary.json", "soil_summary.json", "hazard_summary.json"):
    path = cfg.OUT / name
    if not path.exists():
        continue
    data = json.loads(path.read_text(encoding="utf-8"))
    sens = data.get("sensitivity")
    if sens:
        print(name, "rank stability min/mean:",
              sens.get("rank_stability_min"), sens.get("rank_stability_mean"))
        for key, entry in sens.get("rank_stability", {}).items():
            print(f"  {key}: up {entry.get('up')} down {entry.get('down')}")
        break
else:
    print("no sensitivity recorded yet -- run a survey first")`,
  },
  {
    label: "Record a field outcome",
    code: `from src.utils.ledger import record_outcome, validation_summary

# After a field visit: was the predicted feature actually there?
record = record_outcome(
    "water", -19.5, 29.85, True,
    kind="borehole_yield", predicted=True, source="console",
)
print("recorded", record["id"])
print(validation_summary("water"))`,
  },
  {
    label: "NDVI trend",
    code: `from src.utils.timeseries import run_ndvi_timeseries

result = run_ndvi_timeseries([2019, 2021, 2023, 2025])
print(result["target"])`,
  },
  {
    label: "Coverage check (DEA vs STAC)",
    code: `import src.config as cfg
from src.providers.stac import check_coverage

print(check_coverage(cfg.TARGET_LAT, cfg.TARGET_LON, cfg.HALF_DEG))`,
  },
];

const SCRIPTS_KEY = "wb:console-scripts";
const HISTORY_KEY = "wb:console-history";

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

type OutputLine = { text: string; stream: "out" | "error" | "info" };

const FONT_KEY = "wb:console-font";
const WRAP_KEY = "wb:console-wrap";
const SPLIT_KEY = "wb:console-split";

function loadNumber(key: string, fallback: number): number {
  try {
    const parsed = Number(localStorage.getItem(key));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function elapsed(
  job: { started: number | null; finished: number | null } | null,
  nowMs: number = Date.now(),
): string | null {
  if (!job?.started) return null;
  const end = job.finished ?? nowMs / 1000;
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
  const [scripts, setScripts] = useState<Record<string, string>>(() => loadScripts());
  const [scriptName, setScriptName] = useState("");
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
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const [caretLine, setCaretLine] = useState(0);
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState("");
  const [stickBottom, setStickBottom] = useState(true);
  const [nowTick, setNowTick] = useState(() => Date.now());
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
  }, [output, stickBottom]);

  const onOutputScroll = () => {
    const node = outputRef.current;
    if (!node) return;
    setStickBottom(node.scrollHeight - node.scrollTop - node.clientHeight < 48);
  };

  const run = useCallback(async () => {
    if (!api || !code.trim()) return;
    if (busy && !isConsoleJob) {
      appendLog("!! another job is running — the console waits for it (jobs run one at a time)");
      return;
    }
    if (busy) return;
    setStickBottom(true);
    setRunStart(useWorkbenchStore.getState().log.length);
    setHistory((current) => {
      const next = [code, ...current.filter((entry) => entry !== code)].slice(0, 20);
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
      } catch { /* storage full/unavailable -- history is a convenience */ }
      return next;
    });
    await startJob((client) => client.exec(code, timeoutSeconds, stateful), "Console");
  }, [api, busy, isConsoleJob, appendLog, code, startJob, timeoutSeconds, stateful]);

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
      appendLog(`!! kernel restart failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const saveOutput = async () => {
    if (output.length === 0) return;
    const blob = new Blob([output.map((line) => line.text).join("\n") + "\n"], { type: "text/plain" });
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

  const saveScript = () => {
    const name = scriptName.trim();
    if (!name) return;
    setScripts((current) => {
      const next = { ...current, [name]: code };
      try {
        localStorage.setItem(SCRIPTS_KEY, JSON.stringify(next));
      } catch { /* convenience only */ }
      return next;
    });
  };

  const deleteScript = (name: string) => {
    setScripts((current) => {
      const next = { ...current };
      delete next[name];
      try {
        localStorage.setItem(SCRIPTS_KEY, JSON.stringify(next));
      } catch { /* convenience only */ }
      return next;
    });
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
      scriptNameRef.current?.focus();
      scriptNameRef.current?.select();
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

  const copyOutput = async () => {
    if (output.length === 0) return;
    await navigator.clipboard.writeText(output.map((line) => line.text).join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <>
      {focused ? (
        <button
          type="button"
          aria-label="Exit console focus mode"
          onClick={() => setFocused(false)}
          className="fixed inset-0 z-40 cursor-default bg-black/50"
        />
      ) : null}
    <div
      className={cn(
        "flex min-w-0 flex-col overflow-hidden",
        focused
          ? "fixed inset-3 z-50 rounded-lg border border-border bg-background shadow-2xl"
          : "h-full",
      )}
    >
      <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-1">
        <h2 className="flex items-center" aria-label="Python console" title="Python console">
          <img src="/python-logo.svg" alt="" aria-hidden="true" className="h-5 w-5" />
          <span className="sr-only">Python console</span>
        </h2>
        <span className="hidden min-w-0 truncate text-[10px] text-muted-foreground md:inline">
          engine env · <code className="font-mono">import src.config as cfg</code> · Ctrl+Enter run · Ctrl+F find · Ctrl+S save
        </span>

        <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">
          <span className="flex items-center gap-0.5" aria-label="Editor font size">
            <button
              type="button"
              aria-label="Decrease font size"
              onClick={() => persistFont(fontSize - 1)}
              className="rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent"
            >
              A−
            </button>
            <span className="min-w-7 text-center font-mono text-[10px] tabular-nums text-muted-foreground">{fontSize}px</span>
            <button
              type="button"
              aria-label="Increase font size"
              onClick={() => persistFont(fontSize + 1)}
              className="rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent"
            >
              A+
            </button>
          </span>
          <button
            type="button"
            onClick={toggleWrap}
            aria-pressed={wrap}
            title={wrap ? "Long lines wrap" : "Long lines scroll horizontally"}
            className={cn(
              "flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent",
              wrap && "bg-primary/10 border-primary/40 font-semibold text-primary",
            )}
          >
            <WrapText className="h-3 w-3" /> Wrap
          </button>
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
        <input
          ref={scriptNameRef}
          aria-label="Script name to save"
          value={scriptName}
          onChange={(event) => setScriptName(event.target.value)}
          placeholder="save as…"
          className="w-28 rounded border border-border bg-background px-1.5 py-0.5 text-[11px]"
        />
        <button
          type="button"
          disabled={!scriptName.trim()}
          onClick={saveScript}
          className="rounded border border-border px-1.5 py-0.5 text-[11px] hover:bg-accent disabled:opacity-40"
        >
          Save script
        </button>
        <select
          aria-label="Load a saved script"
          value=""
          onChange={(event) => {
            const savedCode = scripts[event.target.value];
            if (savedCode) {
              setCode(savedCode);
              setScriptName(event.target.value);
              editorRef.current?.focus();
            }
          }}
          className="rounded border border-border bg-background px-1.5 py-0.5 text-[11px]"
        >
          <option value="" disabled>Saved scripts…</option>
          {Object.keys(scripts).sort().map((name) => (
            <option key={name} value={name}>{name}</option>
          ))}
        </select>
        {scriptName && scripts[scriptName] ? (
          <button
            type="button"
            onClick={() => deleteScript(scriptName)}
            className="rounded border border-border px-1.5 py-0.5 text-[11px] hover:bg-accent"
          >
            Delete “{scriptName}”
          </button>
        ) : null}
        <select
          aria-label="Reload a recent run"
          value=""
          onChange={(event) => {
            const entry = history[Number(event.target.value)];
            if (entry) setCode(entry);
          }}
          className="rounded border border-border bg-background px-1.5 py-0.5 text-[11px]"
        >
          <option value="" disabled>Recent runs…</option>
          {history.map((entry, i) => (
            <option key={i} value={i}>{entry.split("\n")[0].slice(0, 48) || `run ${i + 1}`}</option>
          ))}
        </select>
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
            disabled={(busy && isConsoleJob) || !api}
            title={busy && !isConsoleJob ? "Another job is running — the console will explain when clicked" : "Run (Ctrl+Enter)"}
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
                {elapsed(job, nowTick) ? ` · ${elapsed(job, nowTick)}` : ""}
              </span>
            )}
            <div className="ms-auto flex flex-wrap items-center justify-end gap-1">
              {!stickBottom && output.length ? (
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
                disabled={output.length === 0}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent disabled:opacity-40"
              >
                <Copy className="h-3 w-3" /> {copied ? "copied" : "copy"}
              </button>
              <button
                type="button"
                onClick={() => void saveOutput()}
                disabled={output.length === 0}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent disabled:opacity-40"
                title="Download this run's output as console-output.log"
              >
                <FileDown className="h-3 w-3" /> save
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
          <div
            ref={outputRef}
            onScroll={onOutputScroll}
            className="min-h-0 flex-1 overflow-auto px-3 py-1.5"
            style={{ fontSize: Math.max(10, fontSize - 1), lineHeight: `${lineHeight}px` }}
          >
            {output.length === 0 ? (
              <p className="py-3 text-center font-mono text-slate-500">
                {busy ? "running…" : "Run something — stdout and tracebacks land here."}
              </p>
            ) : (
              <pre className="whitespace-pre-wrap break-words font-mono text-slate-200">
                {output.map((line, index) => {
                  const lineMatch = line.stream === "error" ? /line (\d+)/.exec(line.text) : null;
                  const className = cn(
                    line.stream === "error" && "text-red-400",
                    line.stream === "info" && "text-slate-500",
                  );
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
              </pre>
            )}
          </div>
        </div>
      </div>
    </div>
    </>
  );
}
