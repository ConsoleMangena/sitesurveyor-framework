import { describe, expect, it } from "vitest";

import {
  describeReport,
  installCommand,
  interpreterCommand,
  reportState,
  type PythonReport,
} from "./engineSetup.ts";

function report(overrides: Partial<PythonReport> = {}): PythonReport {
  return {
    program: "C:\\Program Files\\Python312\\python.exe",
    args: [],
    version: "3.12.7",
    major: 3,
    minor: 12,
    bits: 64,
    ok: true,
    missing: [],
    gdal: "3.9.2",
    proj: "9.4.0",
    in_venv: false,
    error: null,
    ...overrides,
  };
}

describe("engine setup copy", () => {
  it("writes a launcher and an interpreter as one runnable line", () => {
    expect(interpreterCommand({ program: "py", args: ["-3.12"] })).toBe("py -3.12");
    expect(interpreterCommand({ program: "python3", args: [] })).toBe("python3");
  });

  it("gives the exact pip line, pointed at the engine's requirements", () => {
    expect(installCommand({ program: "py", args: ["-3.12"] })).toBe(
      "py -3.12 -m pip install -r apps/engine/requirements.txt -r apps/engine/requirements-workbench.txt",
    );
  });

  it("reads a ready interpreter's bundled GDAL and PROJ", () => {
    expect(describeReport(report())).toBe("GDAL 3.9.2 · PROJ 9.4.0");
    expect(reportState(report())).toBe("ready");
  });

  it("names what an incomplete interpreter is missing", () => {
    const incomplete = report({ ok: false, missing: ["rasterio", "fastapi"], gdal: null, proj: null });
    expect(describeReport(incomplete)).toBe("missing rasterio, fastapi");
    expect(reportState(incomplete)).toBe("incomplete");
  });

  it("marks a broken or 32-bit interpreter unusable, with the reason", () => {
    expect(reportState(report({ error: "not a working Python: usage", missing: [] }))).toBe("unusable");
    expect(reportState(report({ ok: false, bits: 32, error: "32-bit Python cannot load the raster wheels" }))).toBe(
      "unusable",
    );
    expect(describeReport(report({ error: "no answer in 25s" }))).toBe("no answer in 25s");
  });

  it("still says ready when the versions were not reported", () => {
    expect(describeReport(report({ gdal: null, proj: null }))).toBe("ready");
  });
});
