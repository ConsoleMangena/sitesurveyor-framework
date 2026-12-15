import { describe, expect, it } from "vitest";

import {
  activeAfterClose,
  clampFontSize,
  collectDirtyBuffers,
  groupScriptPaths,
  isScriptPath,
  isTabDirty,
  isValidScriptName,
  loadEditorPrefs,
  loadScriptSession,
  sanitizeScriptSession,
  saveEditorPrefs,
  saveScriptSession,
  scriptKind,
  EMPTY_SCRIPT_SESSION,
  type ScriptTab,
} from "./scriptEditorModel";

const tab = (path: string, text = "a", savedText = "a"): ScriptTab => ({ path, text, savedText });

describe("script grouping", () => {
  it("splits Cargo bins from single-file scripts and sorts by name", () => {
    const grouped = groupScriptPaths([
      "scripts/zeta.rs",
      "scripts/src/bin/analyse.rs",
      "scripts/alpha.rs",
      "scripts/src/bin/build.rs",
      "scripts/src/lib.rs",
      "scripts/notes.md",
      "outputs/nope.rs",
    ]);
    expect(grouped.single).toEqual(["scripts/alpha.rs", "scripts/zeta.rs"]);
    expect(grouped.bins).toEqual(["scripts/src/bin/analyse.rs", "scripts/src/bin/build.rs"]);
  });

  it("classifies kinds by the src/bin prefix", () => {
    expect(scriptKind("scripts/src/bin/x.rs")).toBe("cargo");
    expect(scriptKind("scripts/x.rs")).toBe("single");
  });
});

describe("tab dirty state", () => {
  it("is dirty only when the buffer diverges from the saved text", () => {
    expect(isTabDirty(tab("scripts/a.rs"))).toBe(false);
    expect(isTabDirty(tab("scripts/a.rs", "edited"))).toBe(true);
    expect(isTabDirty(tab("scripts/a.rs", "a", "a"))).toBe(false);
  });
});

describe("activeAfterClose", () => {
  const paths = ["scripts/a.rs", "scripts/b.rs", "scripts/c.rs"];

  it("focuses the next tab, then the previous, then nothing", () => {
    expect(activeAfterClose(paths, "scripts/b.rs", "scripts/b.rs")).toBe("scripts/c.rs");
    expect(activeAfterClose(paths, "scripts/c.rs", "scripts/c.rs")).toBe("scripts/b.rs");
    expect(activeAfterClose(paths, "scripts/a.rs", "scripts/a.rs")).toBe("scripts/b.rs");
    expect(activeAfterClose(["scripts/a.rs"], "scripts/a.rs", "scripts/a.rs")).toBeNull();
  });

  it("never moves focus when a background tab closes", () => {
    expect(activeAfterClose(paths, "scripts/a.rs", "scripts/c.rs")).toBe("scripts/c.rs");
  });
});

describe("font size clamp", () => {
  it("rounds and bounds to the editor range", () => {
    expect(clampFontSize(13.6)).toBe(14);
    expect(clampFontSize(4)).toBe(10);
    expect(clampFontSize(99)).toBe(18);
    expect(clampFontSize(Number.NaN)).toBe(12);
  });
});

describe("editor prefs", () => {
  const memoryStorage = () => {
    const map = new Map<string, string>();
    return {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
    };
  };

  it("round-trips and sanitises what it loads", () => {
    const storage = memoryStorage();
    saveEditorPrefs({ fontSize: 15, wrap: false }, storage);
    expect(loadEditorPrefs(storage)).toEqual({ fontSize: 15, wrap: false });
    // A blob written by the build that still stored an explorer flag loads
    // without it, rather than failing the whole read.
    storage.setItem("sb:script-editor-prefs", JSON.stringify({ fontSize: 14, explorerOpen: false }));
    expect(loadEditorPrefs(storage)).toEqual({ fontSize: 14, wrap: true });
    storage.setItem("sb:script-editor-prefs", JSON.stringify({ fontSize: 400 }));
    expect(loadEditorPrefs(storage).fontSize).toBe(18);
    storage.setItem("sb:script-editor-prefs", "not json");
    expect(loadEditorPrefs(storage).wrap).toBe(true);
  });
});

describe("hot-exit session", () => {
  const memoryStorage = () => {
    const map = new Map<string, string>();
    return {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
    };
  };

  it("collects only dirty buffers, keyed by path", () => {
    expect(
      collectDirtyBuffers([
        tab("scripts/a.rs"),
        tab("scripts/b.rs", "edited"),
      ]),
    ).toEqual({ "scripts/b.rs": "edited" });
  });

  it("round-trips open tabs, active tab, dirty buffers and the draft", () => {
    const storage = memoryStorage();
    const session = {
      openPaths: ["scripts/a.rs", "scripts/src/bin/b.rs"],
      activePath: "scripts/src/bin/b.rs",
      dirtyBuffers: { "scripts/src/bin/b.rs": "work in progress" },
      draft: { kind: "single" as const, name: "half-typed" },
    };
    saveScriptSession(session, storage);
    expect(loadScriptSession(storage)).toEqual(session);
  });

  it("sanitises stored junk: non-script paths dropped, active falls back, dirty scoped to open tabs", () => {
    const cleaned = sanitizeScriptSession({
      openPaths: ["scripts/a.rs", "../etc/passwd.rs", "scripts/a.rs", "notes.txt", "scripts/../secret.rs"],
      activePath: "scripts/gone.rs",
      dirtyBuffers: { "scripts/a.rs": "keep", "scripts/gone.rs": "drop", "scripts/a.rs2": 42 },
      draft: { kind: "bogus", name: "x" },
    });
    expect(cleaned.openPaths).toEqual(["scripts/a.rs"]);
    expect(cleaned.activePath).toBe("scripts/a.rs");
    expect(cleaned.dirtyBuffers).toEqual({ "scripts/a.rs": "keep" });
    expect(cleaned.draft).toBeNull();
  });

  it("falls back to the empty session on garbage", () => {
    expect(sanitizeScriptSession(null)).toEqual(EMPTY_SCRIPT_SESSION);
    expect(sanitizeScriptSession("nope")).toEqual(EMPTY_SCRIPT_SESSION);
    const storage = memoryStorage();
    storage.setItem("sb:script-editor-session", "{not json");
    expect(loadScriptSession(storage)).toEqual(EMPTY_SCRIPT_SESSION);
  });

  it("isScriptPath accepts workspace scripts only", () => {
    expect(isScriptPath("scripts/a.rs")).toBe(true);
    expect(isScriptPath("scripts/src/bin/a.rs")).toBe(true);
    expect(isScriptPath("scripts/../a.rs")).toBe(false);
    expect(isScriptPath("src/a.rs")).toBe(false);
    expect(isScriptPath("scripts/a.txt")).toBe(false);
  });
});

describe("script names", () => {
  it("accepts one file stem and refuses paths", () => {
    expect(isValidScriptName("analyse")).toBe(true);
    expect(isValidScriptName("my-script_2")).toBe(true);
    expect(isValidScriptName("a/b")).toBe(false);
    expect(isValidScriptName("")).toBe(false);
    expect(isValidScriptName("x.rs")).toBe(false);
  });
});
