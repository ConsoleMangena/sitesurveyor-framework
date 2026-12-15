/**
 * The sandbox's command table.
 *
 * An editor window is reachable from its palette: every view the activity bar
 * can show and every action the script editor offers, one keystroke away. The
 * commands are plain data — an id, a title, the group it hangs under, the chord
 * printed on its right edge and a thunk — so they can be built and tested
 * without React or the engine store, and so the palette stays a dumb renderer.
 *
 * Nothing in here touches a store on purpose: the caller closes over whatever
 * the command should do, which keeps this module import-free and lets the
 * palette outlive any particular store shape.
 */

export interface PaletteCommand {
  id: string;
  title: string;
  group: string;
  /** The chord shown on the row, e.g. "Ctrl+B". Display only — the hook binds it. */
  hint?: string;
  run: () => void | Promise<void>;
}

/** The activity bar's views, spelled as `workspaceLayout` spells them. */
type ViewName = "explorer" | "layers" | "run" | "settings";

/**
 * What the sidebar calls each view. Written out rather than imported from
 * `workspaceLayout`, which is a zustand store — a command table that reads
 * `localStorage` at import time could not be tested on its own.
 */
const VIEW_TITLES: Record<ViewName, string> = {
  explorer: "Scripts",
  layers: "Layers",
  run: "Run",
  settings: "Engine",
};

/** The activity bar's order, so the palette lists the views the way they sit. */
const VIEW_ORDER: readonly ViewName[] = ["explorer", "layers", "run", "settings"];

/**
 * Groups commands by their group label, in first-seen order.
 *
 * A bucket only exists once it holds a command, so a label with nothing under
 * it can never reach the palette — a heading over no rows is worse than no
 * heading at all.
 */
export function groupCommands(
  commands: PaletteCommand[],
): { group: string; commands: PaletteCommand[] }[] {
  const buckets = new Map<string, PaletteCommand[]>();
  for (const command of commands) {
    const bucket = buckets.get(command.group);
    if (bucket) bucket.push(command);
    else buckets.set(command.group, [command]);
  }
  // A Map iterates in first-insertion order, which is the caller's order.
  return [...buckets].map(([group, members]) => ({ group, commands: members }));
}

/** True when every character of `needle` appears in `haystack`, in order. */
function isSubsequence(haystack: string, needle: string): boolean {
  let cursor = 0;
  for (const character of needle) {
    cursor = haystack.indexOf(character, cursor);
    if (cursor === -1) return false;
    cursor += 1;
  }
  return true;
}

/**
 * Keeps the commands whose title contains the query as a case-insensitive
 * subsequence, so "tsb" still finds "Toggle sidebar". An empty query is not a
 * filter at all: the palette opens showing everything.
 */
export function filterCommands(commands: PaletteCommand[], query: string): PaletteCommand[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return commands;
  return commands.filter((command) => isSubsequence(command.title.toLowerCase(), needle));
}

/**
 * The window's own controls: the two rails every editor can fold, the four
 * activity views, and the map/editor pair the editor group shows.
 */
export function buildViewCommands(ctx: {
  toggleSidebar(): void;
  togglePanel(): void;
  showView(v: "explorer" | "layers" | "run" | "settings"): void;
  setScreen(s: "canvas" | "editor"): void;
}): PaletteCommand[] {
  return [
    {
      id: "view.toggle-sidebar",
      title: "Toggle sidebar",
      group: "View",
      hint: "Ctrl+B",
      run: () => ctx.toggleSidebar(),
    },
    {
      id: "view.toggle-panel",
      title: "Toggle panel",
      group: "View",
      hint: "Ctrl+J",
      run: () => ctx.togglePanel(),
    },
    ...VIEW_ORDER.map((view) => ({
      id: `view.show-${view}`,
      title: `Show ${VIEW_TITLES[view]}`,
      group: "View",
      run: () => ctx.showView(view),
    })),
    {
      id: "go.show-map",
      title: "Show map",
      group: "Go to",
      run: () => ctx.setScreen("canvas"),
    },
    {
      id: "go.show-editor",
      title: "Show editor",
      group: "Go to",
      run: () => ctx.setScreen("editor"),
    },
  ];
}

/** The last path segment, on either separator: the engine reports both. */
function basename(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut === -1 ? path : path.slice(cut + 1);
}

/**
 * The script editor's actions.
 *
 * Run and Save are only built when there is a script to act on: a row that does
 * nothing teaches the operator to distrust the palette, so an unavailable
 * command is absent rather than dead.
 */
export function buildScriptCommands(ctx: {
  hasActiveScript: boolean;
  scripts: string[];
  runActive(): void;
  saveActive(): void;
  refreshScripts(): void;
  openScript(path: string): void;
}): PaletteCommand[] {
  const commands: PaletteCommand[] = [];
  if (ctx.hasActiveScript) {
    commands.push(
      {
        id: "script.run",
        title: "Run the active script",
        group: "Script",
        hint: "Ctrl+Enter",
        run: () => ctx.runActive(),
      },
      {
        id: "script.save",
        title: "Save the active script",
        group: "Script",
        hint: "Ctrl+S",
        run: () => ctx.saveActive(),
      },
    );
  }
  commands.push({
    id: "script.refresh",
    title: "Refresh the script list",
    group: "Script",
    run: () => ctx.refreshScripts(),
  });
  // A path listed twice would be two rows with one id; the set keeps the
  // engine's order and gives React its keys.
  for (const path of new Set(ctx.scripts)) {
    commands.push({
      id: `script.open:${path}`,
      title: `Open ${basename(path)}`,
      group: "Script",
      run: () => ctx.openScript(path),
    });
  }
  return commands;
}
