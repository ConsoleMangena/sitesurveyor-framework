import { describe, expect, it } from "vitest";

import { buildWorkspaceCsvFiles, toCsv, type WorkspaceExport } from "./workspaceExport.ts";

describe("toCsv", () => {
  it("builds an RFC 4180 document with a union-of-keys header", () => {
    const csv = toCsv([
      { id: "a", name: "Alpha", amount: 10 },
      { id: "b", name: "Beta, Inc", note: 'say "hi"' },
    ]);
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe("id,name,amount,note");
    expect(lines[1]).toBe("a,Alpha,10,");
    expect(lines[2]).toBe('b,"Beta, Inc",,"say ""hi"""');
    expect(csv.endsWith("\r\n")).toBe(true);
  });

  it("serializes nested objects as JSON and blanks nullish cells", () => {
    const csv = toCsv([{ id: "x", meta: { a: 1 }, empty: null }]);
    expect(csv).toContain('"{""a"":1}"');
    expect(csv).toContain("x,");
  });

  it("handles an empty table (header only is impossible, so just a newline)", () => {
    expect(toCsv([])).toBe("\r\n");
  });
});

describe("buildWorkspaceCsvFiles", () => {
  const data = {
    exported_at: "2026-12-12T00:00:00Z",
    workspace: { id: "w1" },
    organizations: [],
    members: [{ user_id: "u1" }],
    projects: [{ id: "p1", name: "Survey A" }],
    assets: [],
    quotes: [],
    invoices: [],
    contacts: [],
    jobs: [],
    time_entries: [],
    expenses: [],
    survey_runs: [],
  } as unknown as WorkspaceExport;

  it("emits one CSV per non-empty section and skips empty ones", () => {
    const files = buildWorkspaceCsvFiles(data);
    expect(files.map((f) => f.name)).toEqual(["sitesurveyor-projects.csv", "sitesurveyor-members.csv"]);
    expect(files[0].contents).toContain("id,name");
    expect(files[0].contents).toContain("p1,Survey A");
  });
});
