/**
 * The bridge to the shell's Python discovery, and the words the setup screen
 * uses to describe what it found.
 *
 * The shell (`python_env.rs`) owns the probing: it asks each interpreter to
 * import the engine's stack and reports what came back. Nothing here decides
 * whether an interpreter is usable — it formats the answer and passes the
 * operator's choice back.
 */

import { invokeShell, isTauri } from "./tauri";

export interface PythonReport {
  /** The executable that was run. */
  program: string;
  /** Selects the interpreter when `program` is a launcher (`py -3.12`). */
  args: string[];
  version: string;
  major: number;
  minor: number;
  bits: number;
  /** Every required module imported. */
  ok: boolean;
  missing: string[];
  gdal: string | null;
  proj: string | null;
  in_venv: boolean;
  error: string | null;
}

export interface PrepareResult {
  ok: boolean;
  log: string;
  python: string | null;
}

/** The packages the engine cannot start without, for the screen's copy. */
export const ENGINE_PACKAGES = [
  "numpy",
  "scipy",
  "scikit-image",
  "rasterio",
  "pyproj",
  "matplotlib",
  "owslib",
  "pmtiles",
  "fastapi",
  "uvicorn",
];

const ENGINE_DIR = "apps/engine";

/** `py -3.12` as one line, for a row's title and a copy button. */
export function interpreterCommand(report: Pick<PythonReport, "program" | "args">): string {
  return [report.program, ...report.args].join(" ");
}

/** The one-liner that makes an interpreter ready, quoted for the platform. */
export function installCommand(report: Pick<PythonReport, "program" | "args">): string {
  const python = interpreterCommand(report);
  return `${python} -m pip install -r ${ENGINE_DIR}/requirements.txt -r ${ENGINE_DIR}/requirements-workbench.txt`;
}

/** A row's second line: why it cannot run, or what it brings with it. */
export function describeReport(report: PythonReport): string {
  if (report.error) return report.error;
  if (report.missing.length > 0) return `missing ${report.missing.join(", ")}`;
  if (report.gdal && report.proj) return `GDAL ${report.gdal} · PROJ ${report.proj}`;
  return "ready";
}

/** Short status word for the badge. */
export function reportState(report: PythonReport): "ready" | "incomplete" | "unusable" {
  if (report.error || (report.bits !== 0 && report.bits !== 64)) return "unusable";
  return report.ok ? "ready" : "incomplete";
}

export const pythonSetupAvailable = () => isTauri();

/** Every interpreter the shell could find, already probed. */
export async function listPythons(): Promise<PythonReport[]> {
  if (!isTauri()) return [];
  const reports = await invokeShell<PythonReport[]>("engine_python_report");
  return reports ?? [];
}

/** Remember an interpreter as the engine's, after re-probing it. */
export async function choosePythons(program: string, args: string[]): Promise<PythonReport> {
  const report = await invokeShell<PythonReport>("engine_set_python", { program, args });
  if (!report) throw new Error("The shell did not answer.");
  return report;
}

/** Install the engine's requirements into an interpreter the user already has. */
export async function installInto(python: string): Promise<PrepareResult> {
  const result = await invokeShell<PrepareResult>("engine_install_requirements", { python });
  if (!result) throw new Error("The shell did not answer.");
  return result;
}

/** Build the shell's private environment (uv when available, else venv). */
export async function prepareEnvironment(): Promise<PrepareResult> {
  const result = await invokeShell<PrepareResult>("engine_prepare_env");
  if (!result) throw new Error("The shell did not answer.");
  return result;
}
