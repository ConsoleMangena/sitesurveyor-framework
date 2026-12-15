/**
 * The command table: what the palette lists, in what order, and what each row
 * does when it is chosen. Rows that cannot act are absent, never dead.
 */

import { describe, expect, it, vi } from "vitest";

import {
  buildScriptCommands,
  buildViewCommands,
  filterCommands,
  groupCommands,
  type PaletteCommand,
} from "./paletteCommands";

function command(title: string, group: string): PaletteCommand {
  return { id: title.toLowerCase().replace(/\s+/g, "-"), title, group, run: () => {} };
}

function titles(commands: PaletteCommand[]): string[] {
  return commands.map((entry) => entry.title);
}

function ids(commands: PaletteCommand[]): string[] {
  return commands.map((entry) => entry.id);
}

describe("groupCommands", () => {
  it("keeps the order the groups were first seen in", () => {
    const grouped = groupCommands([
      command("Toggle sidebar", "View"),
      command("Open a.js", "Script"),
      command("Toggle panel", "View"),
      command("Show map", "Go to"),
    ]);

    expect(grouped.map((entry) => entry.group)).toEqual(["View", "Script", "Go to"]);
    expect(grouped[0].commands.map((entry) => entry.title)).toEqual([
      "Toggle sidebar",
      "Toggle panel",
    ]);
  });

  it("never hands back a heading with no rows under it", () => {
    expect(groupCommands([])).toEqual([]);
    const grouped = groupCommands([command("Show map", "Go to")]);
    expect(grouped).toHaveLength(1);
    expect(grouped[0].commands).toHaveLength(1);
  });
});

describe("filterCommands", () => {
  const commands = [
    command("Toggle sidebar", "View"),
    command("Toggle panel", "View"),
    command("Run the active script", "Script"),
  ];

  it("shows everything for an empty query", () => {
    expect(filterCommands(commands, "")).toEqual(commands);
    expect(filterCommands(commands, "   ")).toEqual(commands);
  });

  it("matches the title as a case-insensitive subsequence", () => {
    expect(titles(filterCommands(commands, "TSB"))).toEqual(["Toggle sidebar"]);
    expect(titles(filterCommands(commands, "panel"))).toEqual(["Toggle panel"]);
    expect(titles(filterCommands(commands, "tgl sid"))).toEqual(["Toggle sidebar"]);
  });

  it("requires the letters in order, and only in the title", () => {
    expect(filterCommands(commands, "sbt")).toEqual([]);
    // "View" is the group's name, not the row's: the palette searches titles.
    expect(filterCommands(commands, "view")).toEqual([]);
  });
});

describe("buildViewCommands", () => {
  function build() {
    const ctx = {
      toggleSidebar: vi.fn(),
      togglePanel: vi.fn(),
      showView: vi.fn(),
      setScreen: vi.fn(),
    };
    return { ctx, commands: buildViewCommands(ctx) };
  }

  it("lists the window's controls under View, then the documents under Go to", () => {
    const { commands } = build();

    expect(groupCommands(commands).map((entry) => entry.group)).toEqual(["View", "Go to"]);
    expect(titles(commands)).toEqual([
      "Toggle sidebar",
      "Toggle panel",
      "Show Scripts",
      "Show Layers",
      "Show Run",
      "Show Engine",
      "Show map",
      "Show editor",
    ]);
    expect(new Set(ids(commands)).size).toBe(commands.length);
  });

  it("prints the chords the keyboard layer binds", () => {
    const { commands } = build();

    expect(commands.find((entry) => entry.title === "Toggle sidebar")?.hint).toBe("Ctrl+B");
    expect(commands.find((entry) => entry.title === "Toggle panel")?.hint).toBe("Ctrl+J");
  });

  it("calls the control each row names", () => {
    const { ctx, commands } = build();
    const run = (title: string) => commands.find((entry) => entry.title === title)?.run();

    run("Toggle sidebar");
    run("Toggle panel");
    run("Show Scripts");
    run("Show Layers");
    run("Show Run");
    run("Show Engine");
    run("Show map");
    run("Show editor");

    expect(ctx.toggleSidebar).toHaveBeenCalledTimes(1);
    expect(ctx.togglePanel).toHaveBeenCalledTimes(1);
    expect(ctx.showView.mock.calls).toEqual([
      ["explorer"],
      ["layers"],
      ["run"],
      ["settings"],
    ]);
    expect(ctx.setScreen.mock.calls).toEqual([["canvas"], ["editor"]]);
  });
});

describe("buildScriptCommands", () => {
  function build(overrides: { hasActiveScript?: boolean; scripts?: string[] } = {}) {
    const ctx = {
      hasActiveScript: overrides.hasActiveScript ?? false,
      scripts: overrides.scripts ?? [],
      runActive: vi.fn(),
      saveActive: vi.fn(),
      refreshScripts: vi.fn(),
      openScript: vi.fn(),
    };
    return { ctx, commands: buildScriptCommands(ctx) };
  }

  it("leaves run and save out while no script is active", () => {
    const { commands } = build({ scripts: ["a/zimbabwe.ndvi.js"] });

    expect(titles(commands)).toEqual(["Refresh the script list", "Open zimbabwe.ndvi.js"]);
    expect(ids(commands)).not.toContain("script.run");
    expect(ids(commands)).not.toContain("script.save");
  });

  it("offers run and save, with their chords, once a script is active", () => {
    const { ctx, commands } = build({ hasActiveScript: true });

    expect(titles(commands).slice(0, 2)).toEqual([
      "Run the active script",
      "Save the active script",
    ]);
    expect(commands[0].hint).toBe("Ctrl+Enter");
    expect(commands[1].hint).toBe("Ctrl+S");

    commands[0].run();
    commands[1].run();
    expect(ctx.runActive).toHaveBeenCalledTimes(1);
    expect(ctx.saveActive).toHaveBeenCalledTimes(1);
  });

  it("refreshes the list it was built from", () => {
    const { ctx, commands } = build();
    commands[0].run();
    expect(ctx.refreshScripts).toHaveBeenCalledTimes(1);
  });

  it("opens each script by its basename and passes the whole path back", () => {
    const { ctx, commands } = build({
      scripts: ["a/b/zimbabwe.ndvi.js", "a\\b\\soil-cover.js"],
    });
    const opens = commands.filter((entry) => entry.id.startsWith("script.open:"));

    expect(titles(opens)).toEqual(["Open zimbabwe.ndvi.js", "Open soil-cover.js"]);
    expect(new Set(ids(opens)).size).toBe(2);
    opens[1].run();
    expect(ctx.openScript).toHaveBeenCalledWith("a\\b\\soil-cover.js");
  });

  it("lists a script once even when the engine reports it twice", () => {
    const { commands } = build({ scripts: ["a/x.js", "a/x.js"] });
    expect(ids(commands)).toEqual(["script.refresh", "script.open:a/x.js"]);
  });
});

describe("the whole table", () => {
  it("keeps ids unique across the view and script commands together", () => {
    const view = buildViewCommands({
      toggleSidebar: vi.fn(),
      togglePanel: vi.fn(),
      showView: vi.fn(),
      setScreen: vi.fn(),
    });
    const script = buildScriptCommands({
      hasActiveScript: true,
      scripts: ["a/x.js", "b/y.js"],
      runActive: vi.fn(),
      saveActive: vi.fn(),
      refreshScripts: vi.fn(),
      openScript: vi.fn(),
    });
    const all = [...view, ...script];

    expect(new Set(ids(all)).size).toBe(all.length);
  });
});
