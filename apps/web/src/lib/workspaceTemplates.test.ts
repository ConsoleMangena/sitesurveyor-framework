import { describe, expect, it } from "vitest";

import { templateCounts, templateSummaryLine } from "./workspaceTemplates.ts";

describe("templateCounts", () => {
  it("counts each payload section", () => {
    expect(
      templateCounts({
        projects: [{ name: "A" }, { name: "B" }],
        assets: [{ name: "Drone" }],
        quotes: [{ project: "A", quote_number: "Q-1" }],
      }),
    ).toEqual({ projects: 2, assets: 1, quotes: 1 });
  });

  it("treats missing sections as zero", () => {
    expect(templateCounts({})).toEqual({ projects: 0, assets: 0, quotes: 0 });
  });
});

describe("templateSummaryLine", () => {
  it("joins the non-zero counts and pluralizes", () => {
    expect(templateSummaryLine({ projects: 2, assets: 3, quotes: 1 })).toBe(
      "2 projects · 3 assets · 1 draft quote",
    );
    expect(templateSummaryLine({ projects: 1, assets: 0, quotes: 0 })).toBe("1 project");
    expect(templateSummaryLine({ projects: 0, assets: 0, quotes: 0 })).toBe("Empty template");
  });
});
