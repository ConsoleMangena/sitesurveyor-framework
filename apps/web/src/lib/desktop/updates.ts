/**
 * In-app updates for the desktop shell (tauri-plugin-updater).
 *
 * Checks on app start; when an update is found it asks the user via the native
 * dialog, downloads and installs it, then relaunches. Browser builds no-op.
 */

import { isTauri, loadDialog, loadProcess, loadUpdater } from "./tauri.ts";
import { notify } from "./notifications.ts";

let checking = false;

/**
 * Check for a desktop update once. Returns a short status string for logging;
 * never throws — an update failure must not block the app.
 *
 * Microsoft Store MSIX builds set `VITE_STORE_BUILD=1` so updates come from
 * the Store rather than writing into the immutable `WindowsApps` package.
 */
export async function checkForDesktopUpdate(): Promise<"none" | "updated" | "skipped" | "error"> {
  const storeBuild = import.meta.env.VITE_STORE_BUILD;
  if (!isTauri() || checking || storeBuild === "1" || storeBuild === "true") return "none";
  checking = true;
  try {
    const updater = await loadUpdater();
    const update = await updater.check();
    if (!update) return "none";

    await notify("Update available", `SiteSurveyor ${update.version} is available — install now?`);

    const dialog = await loadDialog();
    const yes = await dialog.ask(
      `SiteSurveyor ${update.version} is available. Download and install it now? The app restarts after installing.`,
      { title: "Update available", kind: "info" },
    );
    if (!yes) return "skipped";

    await update.downloadAndInstall();
    const { relaunch } = await loadProcess();
    await relaunch();
    return "updated";
  } catch (error) {
    console.warn("desktop update check failed", error);
    return "error";
  } finally {
    checking = false;
  }
}
