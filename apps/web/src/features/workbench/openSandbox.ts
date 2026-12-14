/**
 * Opening the Sandbox from anywhere in the app.
 *
 * The Sandbox is one page with two homes:
 *  - the desktop shell gives it its own window (`workbench_open`), and the page
 *    connects to an engine over HTTPS like any other host;
 *  - a browser has no shell window, so the same page opens as an in-app route
 *    against whichever engine the workspace is pointed at — a hosted instance,
 *    configured from the Sandbox's own connect screen.
 *
 * Callers ask here instead of branching on Tauri themselves, so a button that
 * opens the Sandbox appears everywhere the Sandbox can actually run.
 */

import { invokeShell, isTauri } from "@/lib/desktop/tauri";
import { isMobileShell } from "@/lib/platform";

/** The in-app route of the Sandbox page. */
export const SANDBOX_PATH = "/workbench";

/** The place a caller wants the Sandbox to start at. */
export interface SandboxHandoff {
  lat?: number | null;
  lon?: number | null;
  halfDeg?: number;
  client?: string;
  /**
   * The project the analyst opened this from.
   *
   * The Sandbox is a view of a project, not a separate product: without this
   * the work it produces belongs to nobody, and "promote to a project run" has
   * nothing to promote into.
   */
  projectId?: string | null;
}

/** Storage key the desktop window reads the project from on start. */
export const HANDOFF_PROJECT_KEY = "wb:handoff-project";

/**
 * Whether the Sandbox can run in this host at all.
 *
 * Not on mobile: the page is a multi-panel GIS workspace (layer tree, map
 * canvas, resizable console) built for a pointer and a wide window.
 */
export function canOpenSandbox(): boolean {
  return !isMobileShell();
}

/** The Sandbox route, carrying a place when there is one to carry. */
export function sandboxUrl(handoff?: SandboxHandoff): string {
  if (!handoff) return SANDBOX_PATH;
  const params = new URLSearchParams();
  const { lat, lon, halfDeg, client, projectId } = handoff;
  if (projectId) params.set("projectId", projectId);
  if (typeof lat === "number" && Number.isFinite(lat)) params.set("lat", String(lat));
  if (typeof lon === "number" && Number.isFinite(lon)) params.set("lon", String(lon));
  if (typeof halfDeg === "number" && Number.isFinite(halfDeg)) params.set("halfDeg", String(halfDeg));
  if (client) params.set("client", client);
  const query = params.toString();
  return query ? `${SANDBOX_PATH}?${query}` : SANDBOX_PATH;
}

/**
 * Open the Sandbox.
 *
 * Returns the in-app path the caller should navigate to in a browser, or
 * `null` when the desktop shell opened its own window instead.
 */
export async function openSandbox(handoff?: SandboxHandoff): Promise<string | null> {
  // The shell's window reads the place from storage; the browser route reads
  // it from the query string. Both are written so either host lands right.
  if (handoff) {
    try {
      localStorage.setItem("wb:handoff-aoi", JSON.stringify(handoff));
      if (handoff.projectId) localStorage.setItem(HANDOFF_PROJECT_KEY, handoff.projectId);
    } catch {
      /* the sandbox then opens at its default AOI -- not worth failing the open */
    }
  }

  if (isTauri()) {
    await invokeShell("workbench_open");
    return null;
  }

  return sandboxUrl(handoff);
}
