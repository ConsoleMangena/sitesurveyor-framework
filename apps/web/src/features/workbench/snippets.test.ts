/**
 * The snippet list the editor's "Snippets" menu offers: every entry is a
 * ready-to-paste template with a name, a description and code, and the
 * lookup helper finds them by the exact menu name.
 */

import { describe, expect, it } from "vitest";

import { SNIPPETS, canUseSnippet, snippetByName } from "./snippets";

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

  it("reads the engine's canonical optical band names for NDVI", () => {
    // /indices 400s unless data/raw holds optical_nir.tif + optical_red.tif,
    // so the from-scratch check must read exactly those files.
    const ndvi = snippetByName("NDVI from bands");
    expect(ndvi?.code).toContain("optical_nir.tif");
    expect(ndvi?.code).toContain("optical_red.tif");
    expect(ndvi?.description).toContain("/indices");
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

describe("canUseSnippet", () => {
  it("flags crate-dependent templates as Cargo-bin only", () => {
    // tiff / serde_json exist only in the seeded Cargo project, so a bare
    // rustc single file cannot compile them ("unresolved crate").
    for (const name of ["DEM stats", "NDVI from bands", "AOI reader"]) {
      const snippet = snippetByName(name);
      expect(snippet?.cargoOnly).toBe(true);
      expect(canUseSnippet(snippet!, "scripts/eeer.rs")).toBe(false);
      expect(canUseSnippet(snippet!, "scripts/src/bin/eeer.rs")).toBe(true);
    }
  });

  it("lets std-only templates into any script", () => {
    const snippet = snippetByName("Workspace listing");
    expect(snippet?.cargoOnly).toBeUndefined();
    expect(canUseSnippet(snippet!, "scripts/eeer.rs")).toBe(true);
    expect(canUseSnippet(snippet!, "scripts/src/bin/eeer.rs")).toBe(true);
  });
});
