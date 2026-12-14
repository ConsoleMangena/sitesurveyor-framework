/**
 * The snippet list the editor's "Snippets" menu offers: every entry is a
 * ready-to-paste template with a name, a description and code, and the
 * lookup helper finds them by the exact menu name.
 */

import { describe, expect, it } from "vitest";

import { SNIPPETS, snippetByName } from "./snippets";

describe("SNIPPETS", () => {
  it("is non-empty", () => {
    expect(SNIPPETS.length).toBeGreaterThan(0);
  });

  it("gives every snippet a non-empty name, description and code", () => {
    for (const snippet of SNIPPETS) {
      expect(snippet.name.trim()).not.toBe("");
      expect(snippet.description.trim()).not.toBe("");
      expect(snippet.code.trim()).not.toBe("");
    }
  });

  it("has unique names, so the menu and snippetByName never collide", () => {
    const names = SNIPPETS.map((snippet) => snippet.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("covers the four cargo-script templates", () => {
    const names = SNIPPETS.map((snippet) => snippet.name);
    expect(names).toContain("DEM stats");
    expect(names).toContain("NDVI from bands");
    expect(names).toContain("AOI reader");
    expect(names).toContain("Workspace listing");
  });

  it("points scripts at the workspace layout (data/raw, outputs, aoi.geojson)", () => {
    const all = SNIPPETS.map((snippet) => snippet.code).join("\n");
    expect(all).toContain("data/raw");
    expect(all).toContain("outputs/");
    expect(all).toContain("aoi.geojson");
  });
});

describe("snippetByName", () => {
  it("returns the snippet whose name matches exactly", () => {
    const snippet = snippetByName("AOI reader");
    expect(snippet).toBeDefined();
    expect(snippet?.code).toContain("serde_json");
  });

  it("returns undefined for an unknown name", () => {
    expect(snippetByName("no such snippet")).toBeUndefined();
  });
});
