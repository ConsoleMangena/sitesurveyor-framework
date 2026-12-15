import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  BookOpen,
  FileCode2,
  Loader2,
  MapPin,
  Minus,
  Play,
  Plus,
  Save,
  WrapText,
} from "lucide-react";
import CodeMirror from "@uiw/react-codemirror";
import { rust } from "@codemirror/lang-rust";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";

import { Prec } from "@codemirror/state";

import { Button } from "@/components/ui/button";

import { cn } from "@/lib/utils";
import { useWorkbenchStore } from "./workbench-store";
import { useScriptStore, lastScriptError } from "./scriptStore";
import { useWorkspaceLayout } from "./workspaceLayout";

import { AOI_FILE, AOI_SNIPPET_RUST } from "./aoiVariable";
import { SNIPPETS, canUseSnippet, snippetByName } from "./snippets";
import {
  clampFontSize,
  isTabDirty,
  loadEditorPrefs,
  saveEditorPrefs,
  scriptKind,
  scriptPathFor,
  type EditorPrefs,
} from "./scriptEditorModel";

/**
 * The Rust gear mark as an inline SVG — lucide has no Rust icon, and the
 * editor's status bar brands the language with it.
 */
function RustLogo({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      role="img"
      aria-label="Rust"
      fill="currentColor"
    >
      <circle cx="12" cy="12" r="7.2" />
      {[0, 45, 90, 135, 180, 225, 270, 315].map((angle) => (
        <rect
          key={angle}
          x="11"
          y="0.8"
          width="2"
          height="3.8"
          rx="0.7"
          transform={`rotate(${angle} 12 12)`}
        />
      ))}
      <circle cx="12" cy="12" r="4.7" fill="var(--background)" />
      <path d="M9.5 8.5h2.7a1.95 1.95 0 0 1 .95 3.65l1.95 2.35h-2l-1.75-2.15h-.75v2.15h-1.1V8.5zm1.1 1v1.8h1.5a.9.9 0 0 0 0-1.8h-1.5z" />
    </svg>
  );
}

/** Light chrome that follows the app theme's tokens instead of CM white. */
const lightTheme = EditorView.theme(
  {
    "&": { backgroundColor: "transparent", color: "var(--foreground)" },
    ".cm-content": { caretColor: "var(--foreground)" },
    ".cm-gutters": {
      backgroundColor: "transparent",
      color: "var(--muted-foreground)",
      border: "none",
      borderRight: "1px solid var(--border)",
    },
    ".cm-activeLineGutter": { backgroundColor: "var(--accent)" },
  },
  { dark: false },
);

/**
 * Dark chrome for the dark mode: keeps oneDark's syntax colors (they read
 * fine on the app's near-black ground) but repaints the frame — editor
 * ground, gutters, active line, selection, cursor, tooltips — with the app's
 * own dark tokens, so the editor sits inside the panel instead of showing
 * oneDark's blue-grey (#282c34) next to --background #1a1a1a. CodeMirror mounts
 * style modules in reverse extension order, so the FIRST extension wins a
 * style conflict — darkChrome is listed before oneDark and oneDark then
 * only contributes its syntax colors.
 */
const darkChrome = EditorView.theme(
  {
    "&": { backgroundColor: "var(--background)", color: "var(--foreground)" },
    ".cm-content": { caretColor: "var(--foreground)" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--foreground)" },
    ".cm-gutters": {
      backgroundColor: "var(--muted)",
      color: "var(--muted-foreground)",
      border: "none",
      borderRight: "1px solid var(--border)",
    },
    ".cm-activeLine": { backgroundColor: "var(--accent)" },
    ".cm-activeLineGutter": { backgroundColor: "var(--accent)", color: "var(--foreground)" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
      backgroundColor: "color-mix(in srgb, var(--primary) 30%, transparent)",
    },
    ".cm-selectionMatch": {
      backgroundColor: "color-mix(in srgb, var(--primary) 22%, transparent)",
    },
    ".cm-matchingBracket": {
      backgroundColor: "color-mix(in srgb, var(--primary) 35%, transparent)",
      outline: "none",
    },
    ".cm-tooltip": {
      backgroundColor: "var(--popover)",
      color: "var(--popover-foreground)",
      border: "1px solid var(--border)",
    },
    ".cm-tooltip.cm-tooltip-autocomplete": {
      "& > ul > li[aria-selected]": {
        backgroundColor: "var(--accent)",
        color: "var(--accent-foreground)",
      },
    },
    ".cm-panels": {
      backgroundColor: "var(--popover)",
      color: "var(--popover-foreground)",
    },
    ".cm-searchMatch": {
      backgroundColor: "color-mix(in srgb, var(--primary) 40%, transparent)",
    },
    ".cm-placeholder": { color: "var(--muted-foreground)" },
  },
  { dark: true },
);

/**
 * The code surface of the Sandbox's script editor: the active script in
 * CodeMirror, the toolbar that acts on it, and the status bar that reports on
 * it.
 *
 * The documents themselves — open tabs, buffers, the active path, the created
 * script's draft name — live in `scriptStore`, because the editor group's tab
 * strip sits above this component and draws the same documents. What is left
 * here is per-view: the cursor readout, the font size, what the last action
 * said. Running one is a desktop-shell command: the shell compiles it — bare
 * `rustc` for a single file, Cargo for a bin — and runs it with the workspace
 * as cwd, so the engine container stays toolchain-free. Output streams to the
 * log, which is the panel's, so this surface only asks for it to be shown.
 */
export default function ScriptEditor({ onShowLog }: { onShowLog?: () => void }) {
  const api = useWorkbenchStore((s) => s.api);
  const connection = useWorkbenchStore((s) => s.connection);
  const aoiPolygon = useWorkbenchStore((s) => s.aoiPolygon);
  const aoiDefined = useWorkbenchStore((s) => s.aoiDefined);

  const tabs = useScriptStore((s) => s.tabs);
  const activePath = useScriptStore((s) => s.activePath);
  const editScript = useScriptStore((s) => s.editScript);
  const saveActive = useScriptStore((s) => s.saveActive);
  const runScript = useScriptStore((s) => s.runScript);
  const openScript = useScriptStore((s) => s.openScript);
  const refreshScripts = useScriptStore((s) => s.refreshScripts);
  const setDraft = useScriptStore((s) => s.setDraft);

  // Follow the theme actually painted on <html>, not a stored preference: the
  // Sandbox runs in its own desktop window, and a storage/THEME_EVENT that
  // arrives without applyTheme would leave this window's CSS variables
  // light. A MutationObserver can never disagree with the DOM.
  const [dark, setDark] = useState(
    () => document.documentElement.classList.contains("dark"),
  );
  useEffect(() => {
    const sync = () => setDark(document.documentElement.classList.contains("dark"));
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });
    return () => observer.disconnect();
  }, []);

  const [busy, setBusy] = useState<"save" | "run" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // Set in catch blocks only, so a script merely NAMED "failed.rs" never
  // paints a success message red.
  const [failed, setFailed] = useState(false);
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [prefs, setPrefs] = useState<EditorPrefs>(() => loadEditorPrefs());
  // The live CodeMirror view, so the Insert AOI button can paste at the caret.
  const editorViewRef = useRef<EditorView | null>(null);

  useEffect(() => {
    saveEditorPrefs(prefs);
  }, [prefs]);

  const activeTab = tabs.find((tab) => tab.path === activePath) ?? null;
  const activeDirty = activeTab !== null && isTabDirty(activeTab);
  const lineCount = useMemo(
    () => (activeTab ? activeTab.text.split("\n").length : 0),
    [activeTab],
  );
  // What the toolbar says about the AOI variable next to the Insert button.
  const aoiSummary = aoiDefined
    ? `${aoiPolygon && aoiPolygon.length >= 3 ? `${aoiPolygon.length}-point ring` : "box AOI"} · ${AOI_FILE}`
    : null;

  // The status line reports what the store did; the store owns the doing.
  const save = useCallback(async (): Promise<boolean> => {
    if (!activeTab) return false;
    const path = activeTab.path;
    const wasDirty = isTabDirty(activeTab);
    setBusy("save");
    setMessage(null);
    const ok = await saveActive();
    setBusy(null);
    if (!ok) {
      setFailed(true);
      setMessage(lastScriptError() ?? `could not save ${path}`);
      return false;
    }
    setFailed(false);
    if (wasDirty) setMessage(`saved ${path}`);
    return true;
  }, [activeTab, saveActive]);

  // Run means run what is on screen, so the store saves a dirty buffer before
  // it compiles. The panel is the page's, so reveal it before asking for the
  // run rather than after: a failing compile prints the reason it failed.
  const run = useCallback(async () => {
    if (!activeTab || busy !== null) return;
    setBusy("run");
    setMessage(null);
    onShowLog?.();
    const result = await runScript();
    setBusy(null);
    setFailed(!result.ok);
    setMessage(result.message === "" ? null : result.message);
  }, [activeTab, busy, onShowLog, runScript]);

  // Paste text where the caret is; with no live view (no tab open) append it
  // to the end of the open document instead. The Insert AOI button and the
  // Snippets menu both go through here.
  const insertAtCaret = useCallback(
    (text: string) => {
      const view = editorViewRef.current;
      if (view) {
        const head = view.state.selection.main.head;
        view.dispatch({ changes: { from: head, to: head, insert: text } });
        view.focus();
        return;
      }
      if (!activeTab) return;
      editScript(
        activeTab.path,
        activeTab.text.endsWith("\n") ? activeTab.text + text : `${activeTab.text}\n${text}`,
      );
    },
    [activeTab, editScript],
  );

  // Paste the AOI snippet where the caret is.
  const insertAoiSnippet = useCallback(() => {
    insertAtCaret(AOI_SNIPPET_RUST);
  }, [insertAtCaret]);

  // The Snippets menu's onChange: insert the chosen template at the caret,
  // then reset the select so the same snippet can be picked again. A template
  // that needs the seeded crates (tiff, serde_json) only compiles as a Cargo
  // bin — a bare-rustc single file would fail with "unresolved crate" — so on
  // a single-file tab the snippet becomes a new Cargo bin (named after the
  // snippet) that is created and opened instead of pasting uncompilable code.
  const insertSnippet = useCallback(
    (name: string) => {
      const snippet = snippetByName(name);
      if (!snippet || !activeTab) return;
      if (canUseSnippet(snippet, activeTab.path)) {
        insertAtCaret(snippet.code);
        return;
      }
      if (!api) return;
      const slug = name.toLowerCase().replace(/[^\w-]+/g, "_");
      const path = scriptPathFor("cargo", slug);
      void (async () => {
        let created = false;
        try {
          await api.createWorkspaceText(path, snippet.code);
          created = true;
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          if (!text.includes("already exists")) {
            setFailed(true);
            setMessage(text);
            return;
          }
          // The bin already exists: just open it.
        }
        await refreshScripts();
        await openScript(path);
        // After the open, so the line names the file the operator is now in.
        if (created) {
          setFailed(false);
          setMessage(`created ${path} — a Cargo bin, compiled with the seeded crates`);
        }
      })();
    },
    [activeTab, api, insertAtCaret, openScript, refreshScripts],
  );

  // A new script is named and created in the explorer, which is a sidebar view
  // now: starting a draft means going there. showView folds a view it is
  // already showing, so the open call comes second and has the last word.
  const newScript = useCallback(
    (kind: "single" | "cargo") => {
      setDraft({ kind, name: "" });
      useWorkspaceLayout.getState().showView("explorer");
      useWorkspaceLayout.getState().setSidebarOpen(true);
    },
    [setDraft],
  );

  // Extensions are built inline (fresh closures over the latest save/run)
  // like the editor always did: CodeMirror reconfigures in place and keeps
  // the doc and selection, while a memoised extension would go stale.
  const extensions = [
    rust(),
    ...(prefs.wrap ? [EditorView.lineWrapping] : []),
    EditorView.updateListener.of((view) => {
      if (view.docChanged || view.selectionSet) {
        const pos = view.state.selection.main.head;
        const line = view.state.doc.lineAt(pos);
        const nextLine = line.number;
        const nextCol = pos - line.from + 1;
        setCursor((prev) =>
          prev.line === nextLine && prev.col === nextCol ? prev : { line: nextLine, col: nextCol },
        );
      }
    }),
    // Prec.high: basicSetup's defaultKeymap also binds Mod-Enter (insert a
    // blank line) and would otherwise shadow the run shortcut.
    Prec.high(
      keymap.of([
        indentWithTab,
        {
          key: "Mod-s",
          run: () => {
            void save();
            return true;
          },
        },
        {
          key: "Mod-Enter",
          run: () => {
            void run();
            return true;
          },
        },
      ]),
    ),
  ];
  // The theme goes through the `theme` prop, not `extensions`: @uiw puts a
  // default 'light' theme ahead of any extension themes (and earlier
  // extensions win style conflicts), so a theme inside `extensions` would
  // always lose. In dark mode the app-token chrome comes first and oneDark
  // only contributes its syntax colors.

  if (connection !== "ready" || !api) {
    return (
      <p className="p-4 text-xs text-muted-foreground">
        The editor opens once the engine is connected.
      </p>
    );
  }

  const messageIsError = failed && message !== null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-1.5 py-1">
        <Button
          size="sm"
          variant="outline"
          className="h-6 gap-1 px-2 text-[11px]"
          onClick={insertAoiSnippet}
          disabled={!activeTab}
          title={`Insert a snippet that reads ${AOI_FILE} at the cursor`}
        >
          <MapPin className="size-3" aria-hidden="true" />
          Insert AOI
        </Button>
        <label
          className={cn(
            "flex h-6 items-center gap-1 rounded-md border border-border bg-background px-1.5 text-[11px] text-muted-foreground",
            !activeTab && "opacity-40",
          )}
          title="Insert a ready-made script template at the cursor"
        >
          <BookOpen className="size-3 shrink-0" aria-hidden="true" />
          <select
            aria-label="Snippets"
            className="max-w-32 cursor-pointer bg-transparent text-[11px] text-foreground outline-none disabled:cursor-default"
            disabled={!activeTab}
            value=""
            onChange={(event) => {
              insertSnippet(event.target.value);
              event.target.value = "";
            }}
          >
            <option value="" disabled>
              Snippets
            </option>
            {SNIPPETS.map((snippet) => (
              <option key={snippet.name} value={snippet.name} title={snippet.description}>
                {snippet.name}
              </option>
            ))}
          </select>
        </label>
        {aoiSummary ? (
          <span
            className="max-w-44 truncate text-[10px] text-muted-foreground"
            title={`The current AOI is published as ${AOI_FILE} in the workspace`}
          >
            {aoiSummary}
          </span>
        ) : null}
        <button
          type="button"
          aria-label="Toggle word wrap"
          aria-pressed={prefs.wrap}
          title="Toggle word wrap"
          className={cn(
            "rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground",
            prefs.wrap && "bg-accent text-foreground",
          )}
          onClick={() => setPrefs((p) => ({ ...p, wrap: !p.wrap }))}
        >
          <WrapText className="size-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="Decrease font size"
          title="Decrease font size"
          disabled={prefs.fontSize <= 10}
          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
          onClick={() => setPrefs((p) => ({ ...p, fontSize: clampFontSize(p.fontSize - 1) }))}
        >
          <Minus className="size-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="Increase font size"
          title="Increase font size"
          disabled={prefs.fontSize >= 18}
          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
          onClick={() => setPrefs((p) => ({ ...p, fontSize: clampFontSize(p.fontSize + 1) }))}
        >
          <Plus className="size-3.5" aria-hidden="true" />
        </button>
        <Button
          size="sm"
          variant="outline"
          className="h-6 gap-1 px-2 text-[11px]"
          onClick={() => void save()}
          disabled={busy !== null || !activeTab || !activeDirty}
          title="Save (Ctrl/⌘+S)"
        >
          {busy === "save" ? <Loader2 className="size-3 animate-spin" /> : <Save className="size-3" />}
          Save{activeDirty ? " •" : ""}
        </Button>
        <Button
          size="sm"
          className="h-6 gap-1 px-2 text-[11px]"
          onClick={() => void run()}
          disabled={busy !== null || !activeTab}
          title="Run (Ctrl/⌘+Enter) — saves first"
        >
          {busy === "run" ? <Loader2 className="size-3 animate-spin" /> : <Play className="size-3" />}
          Run
        </Button>
      </div>

      {activeTab ? (
        <div
          className="sb-script-editor min-h-0 flex-1 [&_.cm-editor]:h-full [&_.cm-scroller]:overflow-auto"
          style={{ "--sb-editor-font-size": `${prefs.fontSize}px` } as CSSProperties}
        >
          <CodeMirror
            key={activeTab.path}
            value={activeTab.text}
            height="100%"
            aria-label="Rust source"
            theme={dark ? [darkChrome, oneDark] : lightTheme}
            extensions={extensions}
            onCreateEditor={(view) => {
              editorViewRef.current = view;
              // A new key is a new document: its caret starts at the top, and
              // the status line follows it there.
              setCursor({ line: 1, col: 1 });
            }}
            editable={busy === null}
            onChange={(value) => {
              editScript(activeTab.path, value);
            }}
          />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-4 text-center">
          <FileCode2 className="size-8 text-muted-foreground" aria-hidden="true" />
          <p className="text-xs font-medium">No script open</p>
          <p className="max-w-sm text-[11px] leading-snug text-muted-foreground">
            Pick a script in the explorer, or create one. Single files compile with bare rustc
            (std only); bins under <span className="font-mono">src/bin/</span> use the seeded
            Cargo project with tiff and serde_json.
          </p>
          <div className="flex gap-1.5">
            <Button
              size="sm"
              variant="outline"
              className="h-6 gap-1 px-2 text-[11px]"
              onClick={() => newScript("single")}
            >
              <Plus className="size-3" aria-hidden="true" />
              New script
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-6 gap-1 px-2 text-[11px]"
              onClick={() => newScript("cargo")}
            >
              <Plus className="size-3" aria-hidden="true" />
              New Cargo bin
            </Button>
          </div>
        </div>
      )}

      <div className="flex h-6 shrink-0 items-center gap-3 overflow-hidden border-t border-border px-2 text-[10px] text-muted-foreground">
        <span className="flex min-w-0 items-center gap-1">
          <FileCode2 className="size-3 shrink-0" aria-hidden="true" />
          <span className="truncate">{activeTab ? activeTab.path : "no file open"}</span>
          {activeTab ? (
            activeDirty ? (
              <span className="shrink-0 text-amber-600 dark:text-amber-400">Unsaved</span>
            ) : (
              <span className="shrink-0">Saved</span>
            )
          ) : null}
        </span>
        {message ? (
          <span
            className={cn("min-w-0 flex-1 truncate", messageIsError && "text-destructive")}
            title={message}
          >
            {message}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        {activeTab ? (
          <span className="shrink-0" title="Run the active script (saves first)">
            Ctrl+Enter to run
          </span>
        ) : null}
        <span className="shrink-0">
          Ln {cursor.line}, Col {cursor.col}
        </span>
        <span className="shrink-0">{lineCount} lines</span>
        <span className="flex shrink-0 items-center gap-1" title="Rust">
          <RustLogo className="size-3" />
          Rust
        </span>
        <span className="shrink-0">
          {activeTab ? (scriptKind(activeTab.path) === "cargo" ? "Cargo bin" : "rustc") : "—"}
        </span>
        <span className="shrink-0">UTF-8</span>
      </div>
    </div>
  );
}
