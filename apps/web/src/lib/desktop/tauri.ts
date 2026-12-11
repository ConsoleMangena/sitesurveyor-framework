/**
 * Tauri detection + lazy plugin loaders.
 *
 * Every desktop-only capability is loaded dynamically and only when the page
 * actually runs inside the Tauri shell, so the browser build never touches the
 * plugins (and a missing plugin can never break the web app).
 */

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

/** True when the page runs inside the SiteSurveyor desktop shell. */
export function isTauri(): boolean {
  return typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
}

type Plugin<T> = () => Promise<T>;

/** Lazy loader cache so each plugin module is imported at most once. */
const loaders = new Map<string, Plugin<unknown>>();

function lazy<T>(specifier: string, loader: () => Promise<T>): Plugin<T> {
  let entry = loaders.get(specifier);
  if (!entry) {
    entry = loader as Plugin<unknown>;
    loaders.set(specifier, entry);
  }
  return entry as Plugin<T>;
}

export const loadCore = lazy("@tauri-apps/api/core", () => import("@tauri-apps/api/core"));
export const loadEvent = lazy("@tauri-apps/api/event", () => import("@tauri-apps/api/event"));
export const loadPath = lazy("@tauri-apps/api/path", () => import("@tauri-apps/api/path"));
export const loadDialog = lazy("@tauri-apps/plugin-dialog", () => import("@tauri-apps/plugin-dialog"));
export const loadFs = lazy("@tauri-apps/plugin-fs", () => import("@tauri-apps/plugin-fs"));
export const loadNotification = lazy("@tauri-apps/plugin-notification", () =>
  import("@tauri-apps/plugin-notification"),
);
export const loadStore = lazy("@tauri-apps/plugin-store", () => import("@tauri-apps/plugin-store"));
export const loadSerial = lazy("tauri-plugin-serialport-api", () => import("tauri-plugin-serialport-api"));
export const loadUpdater = lazy("@tauri-apps/plugin-updater", () => import("@tauri-apps/plugin-updater"));
export const loadProcess = lazy("@tauri-apps/plugin-process", () => import("@tauri-apps/plugin-process"));
export const loadWindow = lazy("@tauri-apps/api/window", () => import("@tauri-apps/api/window"));

/** Invoke a shell command; resolves to null outside the desktop shell. */
export async function invokeShell<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!isTauri()) return null;
  const { invoke } = await loadCore();
  return invoke<T>(cmd, args);
}
