/**
 * Opening the Sandbox from anywhere in the app.
 *
 * The Sandbox is a desktop feature. The Tauri shell gives it its own window
 * (`workbench_open`), and the Rust engine that window talks to runs in a local
 * Docker container on the analyst's own machine — there is no hosted Sandbox
 * to point a browser at.
 *
 * So the page has one home, not two: the desktop app. The web app ships neither
 * the page nor a button that opens it. Callers ask here instead of branching on
 * Tauri themselves, so a Sandbox control appears only where it can run.
 */

import { invokeShell, isTauri } from "@/lib/desktop/tauri";
import { isMobileShell } from "@/lib/platform";

/** The route of the Sandbox page — the one the shell's own window loads. */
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
 * The desktop shell only. The page drives an engine in a local Docker
 * container, which a browser cannot start, so no browser gets a Sandbox to
 * open. Mobile is out for the same reason, and because the page is a
 * multi-panel GIS workspace (layer tree, map canvas, resizable console) built
 * for a pointer and a wide window.
 */
export function canOpenSandbox(): boolean {
  return isTauri() && !isMobileShell();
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
 * Whether the Sandbox window is up, or `null` when this host cannot say.
 *
 * `null` is a real answer: a browser has no Sandbox window, and an older shell
 * has no `workbench_is_open` command at all, so a caller that gets `null` keeps
 * its button rather than hiding the only way in.
 */
export async function sandboxIsOpen(): Promise<boolean | null> {
  if (!canOpenSandbox()) return null;
  try {
    return await invokeShell<boolean>("workbench_is_open");
  } catch {
    // A shell from before this command existed: unknown, not closed.
    return null;
  }
}

/**
 * Open the Sandbox in the desktop shell's own window.
 *
 * Returns the path a caller should navigate to, which is nothing: the Sandbox
 * page only ships in the desktop app, whose shell opens a window instead of
 * routing. A browser therefore gets `null` and stays where it is — there is no
 * engine on its side of the wire to open.
 */
export async function openSandbox(handoff?: SandboxHandoff): Promise<string | null> {
  // Nothing to hand over to a host that has no Sandbox to open.
  if (!canOpenSandbox()) return null;

  // The shell's window reads the place from storage; it has no query string of
  // its own to carry it. Written so a repeat open lands on the same place.
  if (handoff) {
    try {
      localStorage.setItem("wb:handoff-aoi", JSON.stringify(handoff));
      if (handoff.projectId) localStorage.setItem(HANDOFF_PROJECT_KEY, handoff.projectId);
    } catch {
      /* the sandbox then opens at its default AOI -- not worth failing the open */
    }
  }

  await invokeShell("workbench_open");
  return null;
}
