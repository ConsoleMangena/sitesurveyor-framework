/**
 * The script editor's pure model: open-tab buffers, script grouping, and
 * the persisted view preferences. Kept out of the component so the rules —
 * what "dirty" means, which tab takes focus after a close, which scripts
 * are Cargo bins — are testable without rendering CodeMirror.
 */

/** One open script buffer. `savedText` is what the workspace holds. */
export interface ScriptTab {
  path: string;
  text: string;
  savedText: string;
}

export function isTabDirty(tab: ScriptTab): boolean {
  return tab.text !== tab.savedText;
}

/** `scripts/src/bin/…` compiles through Cargo; everything else is bare rustc. */
export function scriptKind(path: string): "cargo" | "single" {
  return path.startsWith("scripts/src/bin/") ? "cargo" : "single";
}

/** The file name a tab or explorer row shows. */
export function scriptBaseName(path: string): string {
  return path.split("/").pop() ?? path;
}

/**
 * Split the workspace's script paths into explorer groups: Cargo bins
 * first-class under `src/bin/`, single files at the `scripts/` top level.
 * Nested paths outside both shapes are not offered as scripts.
 */
export function groupScriptPaths(paths: string[]): { single: string[]; bins: string[] } {
  const bins: string[] = [];
  const single: string[] = [];
  for (const path of paths) {
    if (!path.endsWith(".rs")) continue;
    if (path.startsWith("scripts/src/bin/")) {
      bins.push(path);
    } else if (path.startsWith("scripts/") && !path.slice("scripts/".length).includes("/")) {
      single.push(path);
    }
  }
  const byName = (a: string, b: string) => scriptBaseName(a).localeCompare(scriptBaseName(b));
  return { single: single.sort(byName), bins: bins.sort(byName) };
}

/**
 * Which tab to focus after `closed` goes away: the next tab, else the
 * previous, else nothing. Closing a background tab never moves focus.
 */
export function activeAfterClose(
  paths: string[],
  closed: string,
  active: string | null,
): string | null {
  if (active !== closed) return active;
  const index = paths.indexOf(closed);
  if (index === -1) return active;
  return paths[index + 1] ?? paths[index - 1] ?? null;
}

export const EDITOR_FONT_MIN = 10;
export const EDITOR_FONT_MAX = 18;
export const EDITOR_FONT_DEFAULT = 12;

export function clampFontSize(value: number): number {
  if (!Number.isFinite(value)) return EDITOR_FONT_DEFAULT;
  return Math.min(EDITOR_FONT_MAX, Math.max(EDITOR_FONT_MIN, Math.round(value)));
}

/**
 * What the editor remembers about itself. There is no `explorerOpen`: the
 * script list is a sidebar view now, and the sidebar keeps its own state.
 */
export interface EditorPrefs {
  fontSize: number;
  wrap: boolean;
}

export const DEFAULT_EDITOR_PREFS: EditorPrefs = {
  fontSize: EDITOR_FONT_DEFAULT,
  wrap: true,
};

const PREFS_KEY = "sb:script-editor-prefs";

export function loadEditorPrefs(storage: Pick<Storage, "getItem"> = localStorage): EditorPrefs {
  try {
    const raw = storage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_EDITOR_PREFS;
    const parsed = JSON.parse(raw) as Partial<EditorPrefs>;
    return {
      fontSize: clampFontSize(parsed.fontSize ?? EDITOR_FONT_DEFAULT),
      wrap: parsed.wrap !== false,
    };
  } catch {
    return DEFAULT_EDITOR_PREFS;
  }
}

export function saveEditorPrefs(
  prefs: EditorPrefs,
  storage: Pick<Storage, "setItem"> = localStorage,
): void {
  try {
    storage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* private mode: prefs just do not persist */
  }
}

/** A name the New-script input accepts: one file stem, no separators. */
export function isValidScriptName(name: string): boolean {
  return /^[\w-]+$/.test(name.trim());
}

export function scriptPathFor(kind: "single" | "cargo", name: string): string {
  return kind === "cargo" ? `scripts/src/bin/${name}.rs` : `scripts/${name}.rs`;
}

// ---------------------------------------------------------------------------
// Session persistence (hot exit): open tabs, unsaved buffers, the
// half-typed new-script name. Without this a refresh — or switching to the
// Log tab, which unmounts the editor — throws away everything unsaved.
// ---------------------------------------------------------------------------

export interface ScriptEditorSession {
  openPaths: string[];
  activePath: string | null;
  /** path -> unsaved buffer text, for tabs whose edits diverge from disk. */
  dirtyBuffers: Record<string, string>;
  draft: { kind: "single" | "cargo"; name: string } | null;
}

export const EMPTY_SCRIPT_SESSION: ScriptEditorSession = {
  openPaths: [],
  activePath: null,
  dirtyBuffers: {},
  draft: null,
};

const SESSION_KEY = "sb:script-editor-session";

/** A workspace script path: under `scripts/`, a `.rs` file, no traversal. */
export function isScriptPath(path: string): boolean {
  return (
    path.startsWith("scripts/") &&
    path.endsWith(".rs") &&
    !path.split("/").includes("..")
  );
}

/** The unsaved text of every dirty tab, keyed by path. */
export function collectDirtyBuffers(tabs: ScriptTab[]): Record<string, string> {
  const buffers: Record<string, string> = {};
  for (const tab of tabs) {
    if (isTabDirty(tab)) buffers[tab.path] = tab.text;
  }
  return buffers;
}

/** Coerce untrusted stored JSON into a session that can only name scripts. */
export function sanitizeScriptSession(raw: unknown): ScriptEditorSession {
  if (!raw || typeof raw !== "object") return EMPTY_SCRIPT_SESSION;
  const value = raw as Record<string, unknown>;

  const openPaths: string[] = [];
  if (Array.isArray(value.openPaths)) {
    for (const entry of value.openPaths) {
      if (typeof entry === "string" && isScriptPath(entry) && !openPaths.includes(entry)) {
        openPaths.push(entry);
      }
    }
  }

  const activePath =
    typeof value.activePath === "string" && openPaths.includes(value.activePath)
      ? value.activePath
      : (openPaths[0] ?? null);

  const dirtyBuffers: Record<string, string> = {};
  if (value.dirtyBuffers && typeof value.dirtyBuffers === "object") {
    for (const [path, text] of Object.entries(value.dirtyBuffers as Record<string, unknown>)) {
      if (typeof text === "string" && openPaths.includes(path)) {
        dirtyBuffers[path] = text;
      }
    }
  }

  let draft: ScriptEditorSession["draft"] = null;
  if (value.draft && typeof value.draft === "object") {
    const candidate = value.draft as Record<string, unknown>;
    if (
      (candidate.kind === "single" || candidate.kind === "cargo") &&
      typeof candidate.name === "string"
    ) {
      draft = { kind: candidate.kind, name: candidate.name.slice(0, 64) };
    }
  }

  return { openPaths, activePath, dirtyBuffers, draft };
}

export function loadScriptSession(
  storage: Pick<Storage, "getItem"> = localStorage,
): ScriptEditorSession {
  try {
    const raw = storage.getItem(SESSION_KEY);
    return raw ? sanitizeScriptSession(JSON.parse(raw)) : EMPTY_SCRIPT_SESSION;
  } catch {
    return EMPTY_SCRIPT_SESSION;
  }
}

export function saveScriptSession(
  session: ScriptEditorSession,
  storage: Pick<Storage, "setItem"> = localStorage,
): void {
  try {
    storage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    /* private mode: the session just does not survive a refresh */
  }
}
