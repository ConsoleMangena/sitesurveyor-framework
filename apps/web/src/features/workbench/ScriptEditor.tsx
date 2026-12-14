import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  BookOpen,
  FileCode2,
  FilePlus2,
  Loader2,
  MapPin,
  Minus,
  PanelLeft,
  Play,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  WrapText,
  X,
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
import { runScript } from "./engineApi";

import { AOI_FILE, AOI_SNIPPET_RUST } from "./aoiVariable";
import { SNIPPETS, canUseSnippet, snippetByName } from "./snippets";
import {
  activeAfterClose,
  clampFontSize,
  collectDirtyBuffers,
  groupScriptPaths,
  isTabDirty,
  isValidScriptName,
  loadEditorPrefs,
  loadScriptSession,
  saveEditorPrefs,
  saveScriptSession,
  scriptBaseName,
  scriptKind,
  scriptPathFor,
  type EditorPrefs,
  type ScriptTab,
} from "./scriptEditorModel";

const STARTER = `// A custom algorithm for the Sandbox.
// The shell compiles this with rustc and runs it with the workspace
// as its working directory, so read/write files under out/, raw/, scripts/.
// For crates (tiff, serde_json), put the script in scripts/src/bin/ instead:
// the seeded Cargo project there compiles it with those dependencies.
fn main() {
    println!("hello from the Sandbox");
}
`;

const CARGO_STARTER = `// A Cargo-bin script: compiled with the dependencies in
// scripts/Cargo.toml (tiff, serde, serde_json) and run with the
// workspace as its working directory.
fn main() {
    let payload = serde_json::json!({ "ok": true });
    println!("{payload}");
}
`;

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
 * The Rust editor in the Sandbox's bottom panel — an editor, not a select
 * box: a script explorer (single-file `rustc` scripts and Cargo bins),
 * open-file tabs whose buffers survive switching, dirty markers, a status
 * bar with cursor position, and the usual keys (Ctrl/Cmd-S save,
 * Ctrl/Cmd-Enter run-and-save, Ctrl/Cmd-F find from the basic setup).
 *
 * Scripts live in the workspace's scripts/ folder (served by the engine's
 * /ws endpoints, so they survive and sync with the project). Running one is
 * a desktop-shell command: the shell compiles it — bare `rustc` for a
 * single file, Cargo for a bin — and runs it with the workspace as cwd,
 * so the engine container stays toolchain-free. Output streams to the log.
 */
export default function ScriptEditor({ onShowLog }: { onShowLog?: () => void }) {
  const api = useWorkbenchStore((s) => s.api);
  const connection = useWorkbenchStore((s) => s.connection);
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const aoiPolygon = useWorkbenchStore((s) => s.aoiPolygon);
  const aoiDefined = useWorkbenchStore((s) => s.aoiDefined);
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

  const [scripts, setScripts] = useState<string[]>([]);
  const [tabs, setTabs] = useState<ScriptTab[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "run" | "create" | "delete" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // Set in catch blocks only, so a script merely NAMED "failed.rs" never
  // paints a success message red.
  const [failed, setFailed] = useState(false);
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [creating, setCreating] = useState<"single" | "cargo" | null>(null);
  const [createName, setCreateName] = useState("");
  const [prefs, setPrefs] = useState<EditorPrefs>(() => loadEditorPrefs());
  const [restored, setRestored] = useState(false);
  const restoredRef = useRef(false);
  // The live CodeMirror view, so the Insert AOI button can paste at the caret.
  const editorViewRef = useRef<EditorView | null>(null);

  useEffect(() => {
    saveEditorPrefs(prefs);
  }, [prefs]);

  const activeTab = tabs.find((tab) => tab.path === activePath) ?? null;
  const activeDirty = activeTab !== null && isTabDirty(activeTab);
  const grouped = useMemo(() => groupScriptPaths(scripts), [scripts]);
  const lineCount = useMemo(
    () => (activeTab ? activeTab.text.split("\n").length : 0),
    [activeTab],
  );
  // What the toolbar says about the AOI variable next to the Insert button.
  const aoiSummary = aoiDefined
    ? `${aoiPolygon && aoiPolygon.length >= 3 ? `${aoiPolygon.length}-point ring` : "box AOI"} · ${AOI_FILE}`
    : null;

  const listScripts = useCallback(async (): Promise<string[]> => {
    if (!api) return [];
    const collect = (listing: Awaited<ReturnType<typeof api.listWorkspaceDir>>) =>
      (listing.entries ?? [])
        .filter((entry) => entry.type !== "dir" && entry.name.endsWith(".rs"))
        .map((entry) => entry.path);
    try {
      const [single, bins] = await Promise.all([
        api.listWorkspaceDir("scripts").catch(() => null),
        api.listWorkspaceDir("scripts/src/bin").catch(() => null),
      ]);
      const paths = [...new Set([...(single ? collect(single) : []), ...(bins ? collect(bins) : [])])];
      setScripts(paths);
      return paths;
    } catch {
      /* the folders appear on first save */
      return [];
    }
  }, [api]);

  // Hot exit: on mount, reopen the tabs a refresh (or a trip to the Log
  // tab, which unmounts this editor) interrupted — fresh disk text as the
  // saved baseline, the persisted buffer on top where it diverges — and
  // bring back a half-typed new-script name. Files deleted meanwhile are
  // skipped by the listing check.
  useEffect(() => {
    if (!api || restoredRef.current) return;
    restoredRef.current = true;
    void (async () => {
      const session = loadScriptSession();
      if (session.draft) {
        setCreating(session.draft.kind);
        setCreateName(session.draft.name);
        setPrefs((p) => ({ ...p, explorerOpen: true }));
      }
      const available = await listScripts();
      const restoredTabs: ScriptTab[] = [];
      for (const path of session.openPaths.filter((candidate) => available.includes(candidate))) {
        try {
          const file = await api.readWorkspaceText(path);
          const disk = file.text ?? "";
          restoredTabs.push({ path, text: session.dirtyBuffers[path] ?? disk, savedText: disk });
        } catch {
          /* deleted since the session was stored */
        }
      }
      if (restoredTabs.length > 0) {
        setTabs(restoredTabs);
        setActivePath(
          restoredTabs.some((tab) => tab.path === session.activePath)
            ? session.activePath
            : restoredTabs[0].path,
        );
      }
      setRestored(true);
    })();
  }, [api, listScripts]);

  // Persist after every change, but only once restore has run — the
  // initial empty state must not overwrite the stored session first.
  useEffect(() => {
    if (!restored) return;
    saveScriptSession({
      openPaths: tabs.map((tab) => tab.path),
      activePath,
      dirtyBuffers: collectDirtyBuffers(tabs),
      draft: creating ? { kind: creating, name: createName } : null,
    });
  }, [activePath, createName, creating, restored, tabs]);

  const activate = useCallback(
    (path: string) => {
      if (path !== activePath) setCursor({ line: 1, col: 1 });
      setActivePath(path);
      setMessage(null);
      setFailed(false);
    },
    [activePath],
  );

  const open = useCallback(
    async (path: string) => {
      if (!api) return;
      if (tabs.some((tab) => tab.path === path)) {
        activate(path);
        return;
      }
      setMessage(null);
      try {
        const file = await api.readWorkspaceText(path);
        const text = file.text ?? "";
        setTabs((current) =>
          current.some((tab) => tab.path === path)
            ? current
            : [...current, { path, text, savedText: text }],
        );
        activate(path);
      } catch (error) {
        setMessage(error instanceof Error ? error.message : String(error));
      }
    },
    [activate, api, tabs],
  );

  const closeTab = useCallback(
    (path: string, force = false) => {
      const tab = tabs.find((candidate) => candidate.path === path);
      if (!tab) return;
      if (!force && isTabDirty(tab) && !window.confirm(`Discard unsaved changes to ${scriptBaseName(path)}?`)) {
        return;
      }
      const remaining = tabs.filter((candidate) => candidate.path !== path);
      setTabs(remaining);
      if (activePath === path) {
        setActivePath(activeAfterClose(tabs.map((t) => t.path), path, activePath));
        setCursor({ line: 1, col: 1 });
      }
    },
    [activePath, tabs],
  );

  const persistTab = useCallback(
    async (tab: ScriptTab): Promise<boolean> => {
      if (!api) return false;
      try {
        await api.saveWorkspaceText(tab.path, tab.text);
        setTabs((current) =>
          current.map((candidate) =>
            candidate.path === tab.path ? { ...candidate, savedText: candidate.text } : candidate,
          ),
        );
        return true;
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        // The file may have been deleted in the File Manager while this tab
        // was open; PUT never creates, so fall back to POST create.
        if (text.includes("HTTP 404")) {
          try {
            await api.createWorkspaceText(tab.path, tab.text);
            setTabs((current) =>
              current.map((candidate) =>
                candidate.path === tab.path ? { ...candidate, savedText: candidate.text } : candidate,
              ),
            );
            setMessage(`recreated and saved ${tab.path}`);
            return true;
          } catch (fallbackError) {
            setFailed(true);
            setMessage(fallbackError instanceof Error ? fallbackError.message : String(fallbackError));
            return false;
          }
        }
        setFailed(true);
        setMessage(text);
        return false;
      }
    },
    [api],
  );

  const saveActive = useCallback(async (): Promise<boolean> => {
    if (!activeTab || !isTabDirty(activeTab)) return activeTab !== null;
    setBusy("save");
    setMessage(null);
    const ok = await persistTab(activeTab);
    setBusy(null);
    if (ok) {
      setFailed(false);
      setMessage(`saved ${activeTab.path}`);
    }
    return ok;
  }, [activeTab, persistTab]);

  const runActive = useCallback(async () => {
    if (!activeTab || busy !== null) return;
    setBusy("run");
    setMessage(null);
    // Run means run what is on screen: save first, and only run a saved file.
    if (isTabDirty(activeTab) && !(await persistTab(activeTab))) {
      setBusy(null);
      return;
    }
    onShowLog?.();
    try {
      const summary = await runScript(activeTab.path, appendLog);
      setFailed(false);
      setMessage(summary);
    } catch (error) {
      appendLog(`!! ${error instanceof Error ? error.message : String(error)}`);
      setFailed(true);
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }, [activeTab, appendLog, busy, onShowLog, persistTab]);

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
      setTabs((current) =>
        current.map((tab) =>
          tab.path === activeTab.path
            ? {
                ...tab,
                text: tab.text.endsWith("\n") ? tab.text + text : `${tab.text}\n${text}`,
              }
            : tab,
        ),
      );
    },
    [activeTab],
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
        await listScripts();
        await open(path);
        // After open: activating the new tab clears the status message.
        if (created) {
          setFailed(false);
          setMessage(`created ${path} — a Cargo bin, compiled with the seeded crates`);
        }
      })();
    },
    [activeTab, api, insertAtCaret, listScripts, open],
  );

  const submitCreate = useCallback(async () => {
    if (!api || !creating) return;
    const name = createName.trim();
    if (!isValidScriptName(name)) {
      setMessage("A script name is one word: letters, digits, - and _");
      return;
    }
    setBusy("create");
    setMessage(null);
    const path = scriptPathFor(creating, name);
    try {
      await api.createWorkspaceText(path, creating === "cargo" ? CARGO_STARTER : STARTER);
      setCreating(null);
      setCreateName("");
      await listScripts();
      await open(path);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (text.includes("already exists")) {
        // The name is taken: open the existing script instead of failing.
        setCreating(null);
        await listScripts();
        await open(path);
      } else {
        setFailed(true);
        setMessage(text);
      }
    } finally {
      setBusy(null);
    }
  }, [api, createName, creating, listScripts, open]);

  const deleteScript = useCallback(
    async (path: string) => {
      if (!api) return;
      if (
        !window.confirm(
          `Delete ${path} from the workspace? An open tab's unsaved changes are lost.`,
        )
      )
        return;
      setBusy("delete");
      setMessage(null);
      try {
        await api.deleteWorkspaceEntry(path);
        closeTab(path, true);
        await listScripts();
        setMessage(`deleted ${path}`);
      } catch (error) {
        setFailed(true);
        setMessage(error instanceof Error ? error.message : String(error));
      } finally {
        setBusy(null);
      }
    },
    [api, closeTab, listScripts],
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
            void saveActive();
            return true;
          },
        },
        {
          key: "Mod-Enter",
          run: () => {
            void runActive();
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

  const tabByPath = new Map(tabs.map((tab) => [tab.path, tab]));

  const renderGroup = (title: string, kind: "single" | "cargo", items: string[]) => (
    <div className="mb-1">
      <div className="flex items-center gap-1 px-2 pt-2 pb-1">
        <span className="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
          {title}
        </span>
        <button
          type="button"
          aria-label={kind === "cargo" ? "New Cargo bin script" : "New script"}
          title={kind === "cargo" ? "New Cargo bin (scripts/src/bin/)" : "New script (scripts/)"}
          className="ms-auto rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={() => {
            setCreating(kind);
            setCreateName("");
          }}
        >
          <Plus className="size-3.5" aria-hidden="true" />
        </button>
      </div>
      {creating === kind ? (
        <form
          className="flex items-center gap-1 px-2 pb-1"
          onSubmit={(event) => {
            event.preventDefault();
            void submitCreate();
          }}
        >
          <FilePlus2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            autoFocus
            aria-label="New script name"
            placeholder="name"
            value={createName}
            onChange={(event) => setCreateName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setCreating(null);
            }}
            className="h-5 min-w-0 flex-1 rounded border border-border bg-background px-1 text-[11px]"
          />
          <span className="text-[10px] text-muted-foreground">.rs</span>
        </form>
      ) : null}
      {items.length === 0 && creating !== kind ? (
        <p className="px-2 pb-1 text-[10px] text-muted-foreground">none yet</p>
      ) : null}
      {items.map((path) => {
        const tab = tabByPath.get(path);
        const dirty = tab ? isTabDirty(tab) : false;
        const isActive = path === activePath;
        return (
          <div
            key={path}
            className={cn(
              "group flex items-center gap-1 rounded px-2 py-1 text-[11px]",
              isActive ? "bg-accent font-medium" : "hover:bg-accent/60",
            )}
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              title={path}
              aria-current={isActive ? "true" : undefined}
              onClick={() => void open(path)}
            >
              <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="truncate">{scriptBaseName(path)}</span>
              {dirty ? (
                <span className="size-1.5 shrink-0 rounded-full bg-amber-500" title="Unsaved changes" />
              ) : null}
            </button>
            <button
              type="button"
              aria-label={`Delete ${scriptBaseName(path)}`}
              title={`Delete ${path}`}
              className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-destructive/10 hover:text-destructive"
              onClick={() => void deleteScript(path)}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );

  const messageIsError = failed && message !== null;

  return (
    <div className="flex h-full min-h-0">
      {prefs.explorerOpen ? (
        <div className="flex w-[190px] shrink-0 flex-col overflow-y-auto border-r border-border" aria-label="Script explorer">
          <div className="flex items-center justify-between border-b border-border px-2 py-1.5 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
            Scripts
            <button
              type="button"
              aria-label="Refresh the script list"
              title="Refresh the script list"
              className="rounded p-0.5 hover:bg-accent hover:text-foreground"
              onClick={() => void listScripts()}
            >
              <RefreshCw className="size-3" aria-hidden="true" />
            </button>
          </div>
          <div className="px-1 pb-2">
            {renderGroup("scripts/", "single", grouped.single)}
            {renderGroup("src/bin — Cargo", "cargo", grouped.bins)}
          </div>
          <p className="mt-auto border-t border-border px-2 py-1.5 text-[10px] leading-snug text-muted-foreground">
            Single files run on bare rustc (std only); Cargo bins use the seeded project&apos;s
            crates.
          </p>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-stretch gap-0 border-b border-border">
          <button
            type="button"
            aria-label="Toggle script explorer"
            aria-pressed={prefs.explorerOpen}
            title="Toggle script explorer"
            className={cn(
              "flex items-center px-2 text-muted-foreground hover:bg-accent hover:text-foreground",
              prefs.explorerOpen && "bg-accent/60 text-foreground",
            )}
            onClick={() => setPrefs((p) => ({ ...p, explorerOpen: !p.explorerOpen }))}
          >
            <PanelLeft className="size-3.5" aria-hidden="true" />
          </button>

          <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto" role="tablist" aria-label="Open scripts">
            {tabs.map((tab) => {
              const dirty = isTabDirty(tab);
              const isActive = tab.path === activePath;
              return (
                <div
                  key={tab.path}
                  className={cn(
                    "group/tab flex shrink-0 items-center border-r border-border",
                    isActive ? "bg-accent" : "hover:bg-accent/50",
                  )}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    title={tab.path}
                    className="flex items-center gap-1.5 py-1.5 pr-1 pl-2.5 text-[11px]"
                    onClick={() => activate(tab.path)}
                  >
                    <FileCode2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    <span className={isActive ? "font-medium" : undefined}>{scriptBaseName(tab.path)}</span>
                  </button>
                  <span className="relative grid size-5 place-items-center">
                    {dirty ? (
                      <span className="absolute size-1.5 rounded-full bg-amber-500 group-hover/tab:opacity-0" />
                    ) : null}
                    <button
                      type="button"
                      aria-label={`Close ${scriptBaseName(tab.path)}`}
                      title={`Close ${scriptBaseName(tab.path)}`}
                      className={cn(
                        "absolute rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive",
                        dirty ? "opacity-0 group-hover/tab:opacity-100" : "opacity-60 hover:opacity-100",
                      )}
                      onClick={() => closeTab(tab.path)}
                    >
                      <X className="size-3" aria-hidden="true" />
                    </button>
                  </span>
                </div>
              );
            })}
          </div>

          <div className="flex shrink-0 items-center gap-1 px-2">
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
              onClick={() => void saveActive()}
              disabled={busy !== null || !activeTab || !activeDirty}
              title="Save (Ctrl/⌘+S)"
            >
              {busy === "save" ? <Loader2 className="size-3 animate-spin" /> : <Save className="size-3" />}
              Save{activeDirty ? " •" : ""}
            </Button>
            <Button
              size="sm"
              className="h-6 gap-1 px-2 text-[11px]"
              onClick={() => void runActive()}
              disabled={busy !== null || !activeTab}
              title="Run (Ctrl/⌘+Enter) — saves first"
            >
              {busy === "run" ? <Loader2 className="size-3 animate-spin" /> : <Play className="size-3" />}
              Run
            </Button>
          </div>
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
              }}
              editable={busy !== "save" && busy !== "run"}
              onChange={(value) => {
                setTabs((current) =>
                  current.map((tab) => (tab.path === activeTab.path ? { ...tab, text: value } : tab)),
                );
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
                onClick={() => {
                  setPrefs((p) => ({ ...p, explorerOpen: true }));
                  setCreating("single");
                }}
              >
                <Plus className="size-3" aria-hidden="true" /> New script
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-6 gap-1 px-2 text-[11px]"
                onClick={() => {
                  setPrefs((p) => ({ ...p, explorerOpen: true }));
                  setCreating("cargo");
                }}
              >
                <Plus className="size-3" aria-hidden="true" /> New Cargo bin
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
          <span className="shrink-0">Ln {cursor.line}, Col {cursor.col}</span>
          <span className="shrink-0">{lineCount} lines</span>
          <span className="shrink-0">Rust</span>
          <span className="shrink-0">
            {activeTab ? (scriptKind(activeTab.path) === "cargo" ? "Cargo bin" : "rustc") : "—"}
          </span>
          <span className="shrink-0">UTF-8</span>
        </div>
      </div>
    </div>
  );
}
