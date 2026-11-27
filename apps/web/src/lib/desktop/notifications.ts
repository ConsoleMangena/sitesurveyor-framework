/**
 * OS notifications from the desktop shell. Browser builds are a no-op.
 */

import { isTauri, loadNotification } from "./tauri.ts";

let permissionRequested = false;

/** Show an OS notification (requests permission on first use). No-op in browser. */
export async function notify(title: string, body: string): Promise<void> {
  if (!isTauri()) return;
  try {
    const plugin = await loadNotification();
    if (!permissionRequested) {
      permissionRequested = true;
      const permission = await plugin.requestPermission();
      if (permission !== "granted") return;
    }
    plugin.sendNotification({ title, body });
  } catch {
    // Notifications are best-effort — never break the flow over them.
  }
}
