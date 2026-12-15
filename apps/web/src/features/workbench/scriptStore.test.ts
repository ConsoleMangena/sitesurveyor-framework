/**
 * The script documents themselves: what the engine lists, which scripts are
 * open as tabs, what their buffers hold, how a close picks the next tab, and
 * what a refresh brings back.
 *
 * These rules used to live in `ScriptEditor`'s own state and were only
 * reachable through CodeMirror. The editor group's tab strip reads them now,
 * so they are tested where they live — no rendering, no editor.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EngineApi } from "./engineApi";
import { runScript } from "./engineApi";
import { isTabDirty, loadScriptSession, saveScriptSession } from "./scriptEditorModel";
import { lastScriptError, useScriptStore } from "./scriptStore";
import type { WorkspaceEntry, WorkspaceListing } from "./types";
import { useWorkbenchStore } from "./workbench-store";

// runScript shells out to the desktop, which vitest's jsdom is not; the tests
// only need to see it called with the active path and to feed it output.
vi.mock("./engineApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engineApi")>();
  return { ...actual, runScript: vi.fn(async (path: string) => `${path} ran`) };
});

const SESSION_KEY = "sb:script-editor-session";

/** A tiny in-memory workspace, so what a test writes reads back as written. */
function fakeApi(seed: Record<string, string> = {}) {
  const files = new Map<string, string>(
    Object.entries({
      "scripts/alpha.rs": "fn main() {}\n",
      "scripts/beta.rs": "fn main() {}\n",
      "scripts/src/bin/analyse.rs": "fn main() {}\n",
      ...seed,
    }),
  );
  const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");
  const entry = (path: string): WorkspaceEntry => ({
    name: path.split("/").pop() ?? path,
    path,
    type: "file",
    kind: "other",
    size_bytes: files.get(path)?.length ?? 0,
    mtime: 0,
  });
  const listing = (dir: string): WorkspaceListing => ({
    path: dir,
    parent: null,
    parts: [],
    entries: [...files.keys()].filter((path) => folderOf(path) === dir).map(entry),
  });
  return {
    listWorkspaceDir: vi.fn(async (dir: string) => listing(dir)),
    readWorkspaceText: vi.fn(async (path: string) => {
      if (!files.has(path)) throw new Error(`HTTP 404: ${path} is gone`);
      return { path, text: files.get(path) ?? "", size_bytes: 1, mtime: 0 };
    }),
    saveWorkspaceText: vi.fn(async (path: string, text: string) => {
      if (!files.has(path)) throw new Error(`HTTP 404: ${path} is gone`);
      files.set(path, text);
      return {};
    }),
    createWorkspaceText: vi.fn(async (path: string, text: string) => {
      if (files.has(path)) throw new Error(`HTTP 409: ${path} already exists`);
      files.set(path, text);
      return {};
    }),
    deleteWorkspaceEntry: vi.fn(async (path: string) => {
      files.delete(path);
      return {};
    }),
  };
}

type FakeApi = ReturnType<typeof fakeApi>;

/** The engine the store will reach for. */
const apiOf = () => useWorkbenchStore.getState().api as unknown as FakeApi;

const store = () => useScriptStore.getState();

/** The three seeded scripts, opened in order, with the last one active. */
async function openAll() {
  for (const path of ["scripts/alpha.rs", "scripts/beta.rs", "scripts/src/bin/analyse.rs"]) {
    await store().openScript(path);
  }
}

describe("the script store", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(runScript).mockClear();
    useWorkbenchStore.setState({
      connection: "ready",
      api: fakeApi() as unknown as EngineApi,
      log: [],
      logSources: [],
    });
    useScriptStore.setState({ scripts: [], tabs: [], activePath: null, draft: null });
  });

  describe("refreshScripts", () => {
    it("lists the single files and the Cargo bins, .rs files only", async () => {
      useWorkbenchStore.setState({
        api: fakeApi({
          "scripts/notes.md": "not a script",
          "scripts/src/lib.rs": "not a bin",
        }) as unknown as EngineApi,
      });

      const paths = await store().refreshScripts();

      expect(paths).toEqual([
        "scripts/alpha.rs",
        "scripts/beta.rs",
        "scripts/src/bin/analyse.rs",
      ]);
      expect(store().scripts).toEqual(paths);
    });

    it("lists nothing, quietly, before the engine is connected", async () => {
      useWorkbenchStore.setState({ api: null });
      await expect(store().refreshScripts()).resolves.toEqual([]);
      expect(store().scripts).toEqual([]);
    });
  });

  describe("openScript", () => {
    it("opens a script as a tab and activates it", async () => {
      await store().openScript("scripts/alpha.rs");

      expect(store().tabs).toEqual([
        { path: "scripts/alpha.rs", text: "fn main() {}\n", savedText: "fn main() {}\n" },
      ]);
      expect(store().activePath).toBe("scripts/alpha.rs");
    });

    it("activates the tab that is already open instead of duplicating it", async () => {
      await store().openScript("scripts/alpha.rs");
      await store().openScript("scripts/beta.rs");
      await store().openScript("scripts/alpha.rs");

      expect(store().tabs.map((open) => open.path)).toEqual([
        "scripts/alpha.rs",
        "scripts/beta.rs",
      ]);
      expect(store().activePath).toBe("scripts/alpha.rs");
      expect(apiOf().readWorkspaceText).toHaveBeenCalledTimes(2);
    });

    it("opens nothing and says why when the script cannot be read", async () => {
      await store().openScript("scripts/gone.rs");

      expect(store().tabs).toEqual([]);
      expect(lastScriptError()).toContain("HTTP 404");
    });
  });

  describe("closeScript", () => {
    it("focuses the next tab, then the previous one", async () => {
      await openAll();
      store().activateScript("scripts/beta.rs");
      store().closeScript("scripts/beta.rs");
      expect(store().activePath).toBe("scripts/src/bin/analyse.rs");

      store().closeScript("scripts/src/bin/analyse.rs");
      expect(store().activePath).toBe("scripts/alpha.rs");
    });

    it("leaves the active tab alone when a background tab closes", async () => {
      await openAll();
      store().activateScript("scripts/alpha.rs");
      store().closeScript("scripts/beta.rs");

      expect(store().activePath).toBe("scripts/alpha.rs");
    });

    it("leaves no active path when the last tab closes", async () => {
      await store().openScript("scripts/alpha.rs");
      store().closeScript("scripts/alpha.rs");

      expect(store().tabs).toEqual([]);
      expect(store().activePath).toBeNull();
    });
  });

  describe("activateScript", () => {
    it("ignores a path that is not open", async () => {
      await store().openScript("scripts/alpha.rs");
      store().activateScript("scripts/beta.rs");

      expect(store().activePath).toBe("scripts/alpha.rs");
    });
  });

  describe("buffers", () => {
    it("is dirty after an edit and clean after a save", async () => {
      await store().openScript("scripts/alpha.rs");
      store().editScript("scripts/alpha.rs", 'fn main() { println!("hi"); }\n');
      expect(isTabDirty(store().tabs[0])).toBe(true);

      await expect(store().saveScript("scripts/alpha.rs")).resolves.toBe(true);

      expect(isTabDirty(store().tabs[0])).toBe(false);
      expect(apiOf().saveWorkspaceText).toHaveBeenCalledWith(
        "scripts/alpha.rs",
        'fn main() { println!("hi"); }\n',
      );
      expect(lastScriptError()).toBeNull();
    });

    it("writes nothing when the buffer is already clean", async () => {
      await store().openScript("scripts/alpha.rs");

      await expect(store().saveScript("scripts/alpha.rs")).resolves.toBe(true);

      expect(apiOf().saveWorkspaceText).not.toHaveBeenCalled();
    });

    it("recreates a script deleted in the File Manager while its tab was open", async () => {
      await store().openScript("scripts/alpha.rs");
      store().editScript("scripts/alpha.rs", "fn main() { /* new */ }\n");
      await apiOf().deleteWorkspaceEntry("scripts/alpha.rs");

      await expect(store().saveScript("scripts/alpha.rs")).resolves.toBe(true);

      expect(apiOf().createWorkspaceText).toHaveBeenCalledWith(
        "scripts/alpha.rs",
        "fn main() { /* new */ }\n",
      );
      expect(isTabDirty(store().tabs[0])).toBe(false);
    });

    it("keeps the buffer dirty and reports the reason a save was refused", async () => {
      await store().openScript("scripts/alpha.rs");
      store().editScript("scripts/alpha.rs", "x");
      apiOf().saveWorkspaceText.mockRejectedValueOnce(new Error("HTTP 500: disk full"));

      await expect(store().saveScript("scripts/alpha.rs")).resolves.toBe(false);

      expect(lastScriptError()).toBe("HTTP 500: disk full");
      expect(isTabDirty(store().tabs[0])).toBe(true);
    });

    it("saves whatever the tab strip has active, and nothing when it has none", async () => {
      await expect(store().saveActive()).resolves.toBe(false);

      await store().openScript("scripts/alpha.rs");
      store().editScript("scripts/alpha.rs", "x");

      await expect(store().saveActive()).resolves.toBe(true);
      expect(apiOf().saveWorkspaceText).toHaveBeenCalledWith("scripts/alpha.rs", "x");
    });
  });

  describe("deleteScript", () => {
    it("deletes the file, closes its tab and lists the folder again", async () => {
      await store().openScript("scripts/alpha.rs");

      await store().deleteScript("scripts/alpha.rs");

      expect(apiOf().deleteWorkspaceEntry).toHaveBeenCalledWith("scripts/alpha.rs");
      expect(store().tabs).toEqual([]);
      expect(store().activePath).toBeNull();
      expect(store().scripts).toEqual(["scripts/beta.rs", "scripts/src/bin/analyse.rs"]);
    });

    it("keeps the script listed and reports the reason a delete failed", async () => {
      await store().deleteScript("scripts/alpha.rs");
      apiOf().deleteWorkspaceEntry.mockRejectedValueOnce(new Error("HTTP 403: read-only"));

      await store().deleteScript("scripts/beta.rs");

      expect(lastScriptError()).toBe("HTTP 403: read-only");
    });
  });

  describe("createScript", () => {
    it("writes the Cargo starter, clears the draft and opens the new bin", async () => {
      store().setDraft({ kind: "cargo", name: "dem_stats" });

      const path = await store().createScript("cargo", " dem_stats ");

      expect(path).toBe("scripts/src/bin/dem_stats.rs");
      expect(apiOf().createWorkspaceText).toHaveBeenCalledWith(
        "scripts/src/bin/dem_stats.rs",
        expect.stringContaining("serde_json::json!"),
      );
      expect(store().draft).toBeNull();
      expect(store().scripts).toContain("scripts/src/bin/dem_stats.rs");
      expect(store().activePath).toBe("scripts/src/bin/dem_stats.rs");
    });

    it("writes the single-file starter under scripts/", async () => {
      const path = await store().createScript("single", "custom");

      expect(path).toBe("scripts/custom.rs");
      expect(apiOf().createWorkspaceText).toHaveBeenCalledWith(
        "scripts/custom.rs",
        expect.stringContaining("hello from the Sandbox"),
      );
    });

    it("refuses a name that is not one word, and writes nothing", async () => {
      await expect(store().createScript("single", "a/b")).resolves.toBeNull();
      expect(apiOf().createWorkspaceText).not.toHaveBeenCalled();
    });

    it("opens the script that already carries the name instead of failing", async () => {
      await expect(store().createScript("single", "alpha")).resolves.toBe("scripts/alpha.rs");

      expect(store().activePath).toBe("scripts/alpha.rs");
      expect(store().tabs.map((open) => open.path)).toEqual(["scripts/alpha.rs"]);
      expect(lastScriptError()).toBeNull();
    });

    it("reports the engine's reason when the creation is refused", async () => {
      apiOf().createWorkspaceText.mockRejectedValueOnce(new Error("HTTP 500: no space left"));

      await expect(store().createScript("single", "custom")).resolves.toBeNull();
      expect(lastScriptError()).toBe("HTTP 500: no space left");
    });
  });

  describe("runScript", () => {
    it("does nothing, and says nothing, without an active tab", async () => {
      await expect(store().runScript()).resolves.toEqual({ ok: false, message: "" });
      expect(vi.mocked(runScript)).not.toHaveBeenCalled();
    });

    it("saves a dirty buffer first, then runs it and returns the summary", async () => {
      await store().openScript("scripts/alpha.rs");
      store().editScript("scripts/alpha.rs", "x");

      const result = await store().runScript();

      expect(apiOf().saveWorkspaceText).toHaveBeenCalledWith("scripts/alpha.rs", "x");
      expect(vi.mocked(runScript)).toHaveBeenCalledWith("scripts/alpha.rs", expect.any(Function));
      expect(result).toEqual({ ok: true, message: "scripts/alpha.rs ran" });
    });

    it("appends every line the run prints to the log, tagged as a script's", async () => {
      await store().openScript("scripts/alpha.rs");
      await store().runScript();

      const append = vi.mocked(runScript).mock.calls[0][1];
      append("building the binary");
      append("hello from the Sandbox");

      expect(useWorkbenchStore.getState().log).toEqual([
        "building the binary",
        "hello from the Sandbox",
      ]);
      expect(useWorkbenchStore.getState().logSources).toEqual(["script", "script"]);
    });

    it("never runs a buffer it could not save", async () => {
      await store().openScript("scripts/alpha.rs");
      store().editScript("scripts/alpha.rs", "x");
      apiOf().saveWorkspaceText.mockRejectedValueOnce(new Error("HTTP 500: disk full"));

      await expect(store().runScript()).resolves.toEqual({
        ok: false,
        message: "HTTP 500: disk full",
      });
      expect(vi.mocked(runScript)).not.toHaveBeenCalled();
    });

    it("appends the reason a failed run gives", async () => {
      await store().openScript("scripts/alpha.rs");
      vi.mocked(runScript).mockRejectedValueOnce(new Error("rustc: not installed"));

      await expect(store().runScript()).resolves.toEqual({
        ok: false,
        message: "rustc: not installed",
      });
      expect(useWorkbenchStore.getState().log).toEqual(["!! rustc: not installed"]);
      expect(useWorkbenchStore.getState().logSources).toEqual(["script"]);
    });

    it("knows whether the tab strip has anything to act on", async () => {
      expect(store().hasActive()).toBe(false);
      await store().openScript("scripts/alpha.rs");
      expect(store().hasActive()).toBe(true);
    });
  });

  describe("restoreSession", () => {
    it("reopens the stored tabs, with the unsaved buffer on top of the disk text", async () => {
      saveScriptSession({
        openPaths: ["scripts/alpha.rs", "scripts/beta.rs"],
        activePath: "scripts/beta.rs",
        dirtyBuffers: { "scripts/beta.rs": "work in progress" },
        draft: { kind: "single", name: "half-typed" },
      });

      await store().restoreSession();

      expect(store().tabs).toEqual([
        { path: "scripts/alpha.rs", text: "fn main() {}\n", savedText: "fn main() {}\n" },
        { path: "scripts/beta.rs", text: "work in progress", savedText: "fn main() {}\n" },
      ]);
      expect(store().activePath).toBe("scripts/beta.rs");
      expect(store().draft).toEqual({ kind: "single", name: "half-typed" });
    });

    it("skips a script deleted since the session was stored", async () => {
      saveScriptSession({
        openPaths: ["scripts/alpha.rs", "scripts/gone.rs"],
        activePath: "scripts/gone.rs",
        dirtyBuffers: { "scripts/gone.rs": "written before the delete" },
        draft: null,
      });

      await store().restoreSession();

      expect(store().tabs.map((open) => open.path)).toEqual(["scripts/alpha.rs"]);
      // The tab it named is gone, so the first one that survived takes over.
      expect(store().activePath).toBe("scripts/alpha.rs");
    });

    it("opens nothing when nothing was stored", async () => {
      await store().restoreSession();
      expect(store().tabs).toEqual([]);
      expect(store().activePath).toBeNull();
    });
  });

  describe("the stored session", () => {
    it("follows the open tabs, their dirty buffers and the draft", async () => {
      await store().restoreSession();
      await store().openScript("scripts/alpha.rs");
      store().editScript("scripts/alpha.rs", "work in progress");
      store().setDraft({ kind: "cargo", name: "half-typed" });

      expect(loadScriptSession()).toEqual({
        openPaths: ["scripts/alpha.rs"],
        activePath: "scripts/alpha.rs",
        dirtyBuffers: { "scripts/alpha.rs": "work in progress" },
        draft: { kind: "cargo", name: "half-typed" },
      });
    });

    it("drops a tab once it is closed", async () => {
      await store().restoreSession();
      await store().openScript("scripts/alpha.rs");
      store().closeScript("scripts/alpha.rs");

      expect(loadScriptSession()).toEqual({
        openPaths: [],
        activePath: null,
        dirtyBuffers: {},
        draft: null,
      });
    });

    it("is not written before it has been read back", async () => {
      // The guard is per page load, and the copy imported above has already
      // been restored: this needs the module in its starting state.
      vi.resetModules();
      const fresh = await import("./scriptStore");

      fresh.useScriptStore.getState().setDraft({ kind: "single", name: "half-typed" });

      expect(localStorage.getItem(SESSION_KEY)).toBeNull();
    });
  });
});
