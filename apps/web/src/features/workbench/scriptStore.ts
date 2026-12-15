/**
 * The Sandbox's scripts as documents: which ones the workspace holds, which
 * are open as tabs, their buffers, which tab is active, and the half-typed
 * name of a script being created.
 *
 * These used to live inside `ScriptEditor`. The editor group's tab strip now
 * sits above the editor and draws the same documents, the explorer beside it
 * lists them, and the command palette runs and saves them — three surfaces
 * that cannot reach into one component's state. Hoisting them here is what
 * lets the tab strip exist at all.
 *
 * The engine is reached the way the editor always reached it: through
 * `workbench-store`, which owns the connection and the `EngineApi` instance.
 */

import { create } from "zustand";

import { runScript as runScriptOnEngine } from "./engineApi";
import {
  activeAfterClose,
  collectDirtyBuffers,
  isValidScriptName,
  isTabDirty,
  loadScriptSession,
  saveScriptSession,
  scriptPathFor,
  type ScriptTab,
} from "./scriptEditorModel";
import type { WorkspaceListing } from "./types";
import { useWorkbenchStore } from "./workbench-store";

/**
 * What a new single-file script starts as. It is compiled by bare `rustc`
 * with the workspace as its working directory, so the note says which
 * folders it may read and write.
 */
const STARTER = `// A custom algorithm for the Sandbox.
// The shell compiles this with rustc and runs it with the workspace
// as its working directory, so read/write files under out/, raw/, scripts/.
// For crates (tiff, serde_json), put the script in scripts/src/bin/ instead:
// the seeded Cargo project there compiles it with those dependencies.
fn main() {
    println!("hello from the Sandbox");
}
`;

/** A Cargo bin starts with the seeded crates already in play. */
const CARGO_STARTER = `// A Cargo-bin script: compiled with the dependencies in
// scripts/Cargo.toml (tiff, serde, serde_json) and run with the
// workspace as its working directory.
fn main() {
    let payload = serde_json::json!({ "ok": true });
    println!("{payload}");
}
`;

/** The name being typed in the explorer's New-script row. */
export type ScriptDraft = { kind: "single" | "cargo"; name: string };

export interface ScriptState {
  /** Available .rs paths from the engine, both explorer groups. */
  scripts: string[];
  /** Open scripts, in tab order. */
  tabs: ScriptTab[];
  activePath: string | null;
  draft: ScriptDraft | null;

  refreshScripts: () => Promise<string[]>;
  openScript: (path: string) => Promise<void>;
  closeScript: (path: string) => void;
  activateScript: (path: string) => void;
  editScript: (path: string, text: string) => void;
  saveScript: (path: string) => Promise<boolean>;
  /** Save whatever the tab strip has active; false when nothing is open. */
  saveActive: () => Promise<boolean>;
  /** Save, then run the active script; the summary or the failure, for the UI. */
  runScript: () => Promise<{ ok: boolean; message: string }>;
  hasActive: () => boolean;
  deleteScript: (path: string) => Promise<void>;
  createScript: (kind: "single" | "cargo", name: string) => Promise<string | null>;
  setDraft: (draft: ScriptDraft | null) => void;
  restoreSession: () => Promise<void>;
}

/**
 * Why the last action failed, in the engine's own words.
 *
 * The actions themselves report a boolean or a path, which is all a caller
 * needs to decide what to do next — but the surface that shows a failure needs
 * the reason the engine gave ("HTTP 409", a refused connection), not a generic
 * apology. Each action clears this on entry and sets it on failure, so a
 * caller reads it straight after awaiting.
 */
let lastError: string | null = null;

export function lastScriptError(): string | null {
  return lastError;
}

/**
 * Whether the stored session has been read back yet. Until it has, writing
 * would overwrite the tabs a refresh — or leaving the editor screen, which
 * unmounts `ScriptEditor` — interrupted, with the store's empty starting
 * point.
 */
let sessionRestored = false;

/** The engine, through the store that owns the connection and the client. */
const api = () => useWorkbenchStore.getState().api;

function failure(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Write the open documents back; `restoreSession` is what reads them. */
function persistSession(state: Pick<ScriptState, "tabs" | "activePath" | "draft">): void {
  if (!sessionRestored) return;
  saveScriptSession({
    openPaths: state.tabs.map((tab) => tab.path),
    activePath: state.activePath,
    dirtyBuffers: collectDirtyBuffers(state.tabs),
    draft: state.draft,
  });
}

function scriptPaths(listing: WorkspaceListing | null): string[] {
  return (listing?.entries ?? [])
    .filter((entry) => entry.type !== "dir" && entry.name.endsWith(".rs"))
    .map((entry) => entry.path);
}

export const useScriptStore = create<ScriptState>()((set, get) => ({
  scripts: [],
  tabs: [],
  activePath: null,
  draft: null,

  refreshScripts: async () => {
    const engine = api();
    if (!engine) return [];
    try {
      const [single, bins] = await Promise.all([
        engine.listWorkspaceDir("scripts").catch(() => null),
        engine.listWorkspaceDir("scripts/src/bin").catch(() => null),
      ]);
      const paths = [...new Set([...scriptPaths(single), ...scriptPaths(bins)])];
      set({ scripts: paths });
      return paths;
    } catch {
      /* the folders appear on first save */
      return [];
    }
  },

  openScript: async (path) => {
    lastError = null;
    if (get().tabs.some((tab) => tab.path === path)) {
      get().activateScript(path);
      return;
    }
    const engine = api();
    if (!engine) return;
    try {
      const file = await engine.readWorkspaceText(path);
      const text = file.text ?? "";
      set((current) =>
        current.tabs.some((tab) => tab.path === path)
          ? current
          : { tabs: [...current.tabs, { path, text, savedText: text }] },
      );
      get().activateScript(path);
    } catch (error) {
      lastError = failure(error);
    }
  },

  closeScript: (path) => {
    const { tabs, activePath } = get();
    if (!tabs.some((tab) => tab.path === path)) return;
    const paths = tabs.map((tab) => tab.path);
    set({
      tabs: tabs.filter((tab) => tab.path !== path),
      activePath: activePath === path ? activeAfterClose(paths, path, activePath) : activePath,
    });
    persistSession(get());
  },

  activateScript: (path) => {
    if (get().activePath === path) return;
    if (!get().tabs.some((tab) => tab.path === path)) return;
    set({ activePath: path });
    persistSession(get());
  },

  editScript: (path, text) => {
    if (!get().tabs.some((tab) => tab.path === path)) return;
    set((current) => ({
      tabs: current.tabs.map((tab) => (tab.path === path ? { ...tab, text } : tab)),
    }));
    persistSession(get());
  },

  saveScript: async (path) => {
    lastError = null;
    const tab = get().tabs.find((candidate) => candidate.path === path);
    if (!tab) return false;
    if (!isTabDirty(tab)) return true;
    const engine = api();
    if (!engine) return false;
    const markSaved = () =>
      set((current) => ({
        tabs: current.tabs.map((candidate) =>
          candidate.path === tab.path
            ? { ...candidate, savedText: candidate.text }
            : candidate,
        ),
      }));
    try {
      await engine.saveWorkspaceText(tab.path, tab.text);
      markSaved();
      persistSession(get());
      return true;
    } catch (error) {
      const text = failure(error);
      // The file may have been deleted in the File Manager while this tab was
      // open; PUT never creates, so fall back to POST create.
      if (text.includes("HTTP 404")) {
        try {
          await engine.createWorkspaceText(tab.path, tab.text);
          markSaved();
          persistSession(get());
          return true;
        } catch (fallbackError) {
          lastError = failure(fallbackError);
          return false;
        }
      }
      lastError = text;
      return false;
    }
  },

  saveActive: async () => {
    const path = get().activePath;
    if (!path) return false;
    return get().saveScript(path);
  },

  runScript: async () => {
    const { tabs, activePath } = get();
    const tab = tabs.find((candidate) => candidate.path === activePath);
    if (!tab) return { ok: false, message: "" };
    lastError = null;
    // Run means run what is on screen: save first, and only run a saved file.
    if (isTabDirty(tab) && !(await get().saveScript(tab.path))) {
      return { ok: false, message: lastScriptError() ?? "" };
    }
    // Everything this run prints is tagged "script", so the console's Script
    // filter can hold it above the engine's job chatter.
    const appendScript = (line: string) => useWorkbenchStore.getState().appendLog(line, "script");
    try {
      const summary = await runScriptOnEngine(tab.path, appendScript);
      return { ok: true, message: summary };
    } catch (error) {
      const text = failure(error);
      appendScript(`!! ${text}`);
      return { ok: false, message: text };
    }
  },

  hasActive: () => get().activePath !== null,

  deleteScript: async (path) => {
    lastError = null;
    const engine = api();
    if (!engine) return;
    try {
      await engine.deleteWorkspaceEntry(path);
      get().closeScript(path);
      await get().refreshScripts();
    } catch (error) {
      lastError = failure(error);
    }
  },

  createScript: async (kind, name) => {
    lastError = null;
    const engine = api();
    const trimmed = name.trim();
    if (!engine || !isValidScriptName(trimmed)) return null;
    const path = scriptPathFor(kind, trimmed);
    try {
      await engine.createWorkspaceText(path, kind === "cargo" ? CARGO_STARTER : STARTER);
    } catch (error) {
      const text = failure(error);
      // A taken name is not a failure: the operator asked for that script, so
      // open the one that is already there.
      if (!text.includes("already exists")) {
        lastError = text;
        return null;
      }
    }
    set({ draft: null });
    await get().refreshScripts();
    await get().openScript(path);
    return path;
  },

  setDraft: (draft) => {
    set({ draft });
    persistSession(get());
  },

  restoreSession: async () => {
    const engine = api();
    if (!engine) return;
    const session = loadScriptSession();
    if (session.draft) set({ draft: session.draft });
    const available = await get().refreshScripts();
    const restored: ScriptTab[] = [];
    for (const path of session.openPaths.filter((candidate) => available.includes(candidate))) {
      try {
        const file = await engine.readWorkspaceText(path);
        const disk = file.text ?? "";
        // The buffer on top of the disk text: a hot exit keeps unsaved work,
        // but the saved baseline has to be what the workspace actually holds.
        restored.push({ path, text: session.dirtyBuffers[path] ?? disk, savedText: disk });
      } catch {
        /* deleted since the session was stored */
      }
    }
    if (restored.length > 0) {
      set({
        tabs: restored,
        activePath: restored.some((tab) => tab.path === session.activePath)
          ? session.activePath
          : restored[0].path,
      });
    }
    sessionRestored = true;
  },
}));
