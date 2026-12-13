/**
 * The preview helpers: what counts as text, how much of it to show, and how a
 * table is read for a glance rather than for work.
 */

import { describe, expect, it } from "vitest";

import { PREVIEW_TEXT_CHARS, isImageFileName, isTextFileName, previewText, tablePreview } from "./preview";

describe("preview helpers", () => {
  it("knows which names it can show as text", () => {
    for (const name of ["check.py", "notes.md", "stats.csv", "aoi.geojson", "sites.KML", "config.yaml"]) {
      expect(isTextFileName(name)).toBe(true);
    }
    for (const name of ["ndvi.tif", "map.png", "report.pdf", "archive.zip", "noextension"]) {
      expect(isTextFileName(name)).toBe(false);
    }
  });

  it("knows which names an image tag can draw", () => {
    expect(isImageFileName("map.PNG")).toBe(true);
    expect(isImageFileName("photo.jpeg")).toBe(true);
    expect(isImageFileName("ndvi.tif")).toBe(false);
  });

  it("cuts long text and says so", () => {
    const short = previewText("hello");
    expect(short).toEqual({ shown: "hello", truncated: false });

    const long = previewText("x".repeat(PREVIEW_TEXT_CHARS + 10));
    expect(long.shown).toHaveLength(PREVIEW_TEXT_CHARS);
    expect(long.truncated).toBe(true);
  });

  it("reads the first rows of a comma table, quotes and all", () => {
    const table = tablePreview('site,zone\n"Gweru, north",3\nShurugwi,1\n');
    expect(table).toEqual({
      header: ["site", "zone"],
      rows: [
        ["Gweru, north", "3"],
        ["Shurugwi", "1"],
      ],
    });
  });

  it("reads a tab-separated table, and stops at the row limit", () => {
    const table = tablePreview("a\tb\n1\t2\n3\t4\n5\t6\n", 2);
    expect(table?.header).toEqual(["a", "b"]);
    expect(table?.rows).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
  });

  it("says nothing rather than guessing at an empty file", () => {
    expect(tablePreview("")).toBeNull();
    expect(tablePreview("\n\n")).toBeNull();
  });
});
