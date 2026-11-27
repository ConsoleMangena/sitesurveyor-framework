/**
 * Native "save as" for the desktop shell.
 *
 * In a browser, exports go through the download bar; in the desktop app they
 * should land where the user chooses via the OS save dialog. Both paths produce
 * the same file — this module only swaps the delivery mechanism.
 */

import { isTauri, loadDialog, loadFs, loadPath } from "./tauri.ts";

/** True when a native save dialog can be shown (desktop shell only). */
export function canSaveNatively(): boolean {
  return isTauri();
}

async function saveViaDialog(filename: string, bytes: Uint8Array, mime: string): Promise<boolean> {
  const dialog = await loadDialog();
  const fs = await loadFs();
  const { resolve } = await loadPath();

  const target = await dialog.save({
    defaultPath: filename,
    filters: [{ name: mime, extensions: [filename.split(".").pop() ?? "bin"] }],
  });
  if (!target) return false;

  // fs.writeFile accepts a byte array; resolve the plain string path the dialog
  // returns (it may be a platform path object on some targets).
  const filePath = typeof target === "string" ? target : await resolve(target);
  await fs.writeFile(filePath, bytes);
  return true;
}

/** Save binary contents via the OS save dialog in the desktop shell. */
export async function saveBlobNatively(blob: Blob, filename: string): Promise<boolean> {
  if (!isTauri()) return false;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return saveViaDialog(filename, bytes, blob.type || "application/octet-stream");
}

/** Save text contents via the OS save dialog in the desktop shell. */
export async function saveTextNatively(filename: string, contents: string, mime: string): Promise<boolean> {
  if (!isTauri()) return false;
  return saveViaDialog(filename, new TextEncoder().encode(contents), mime);
}
