/**
 * Offline outbox for the desktop app.
 *
 * When the shell is offline, actions that need the network (attachment
 * uploads, anchor operations) are written to a local store and flushed when
 * connectivity returns. In the browser the outbox is a no-op — the web app
 * already degrades via the offline banner.
 */

import { isTauri, loadFs, loadPath, loadStore } from "../desktop/tauri.ts";

export interface OutboxEntry {
  id: string;
  type: "attachment-upload";
  workspaceId: string;
  /** Directory under the app data dir holding the queued file + metadata. */
  payloadDir: string;
  createdAt: number;
}

const STORE_FILE = "outbox.json";
const OUTBOX_DIR = "outbox";

type StoreApi = {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  save(): Promise<void>;
};

async function store(): Promise<StoreApi | null> {
  if (!isTauri()) return null;
  const plugin = await loadStore();
  const s = await plugin.load(STORE_FILE);
  return s as StoreApi;
}

export async function listOutbox(): Promise<OutboxEntry[]> {
  const s = await store();
  if (!s) return [];
  return (await s.get<OutboxEntry[]>("entries")) ?? [];
}

export async function enqueue(entry: OutboxEntry): Promise<void> {
  const s = await store();
  if (!s) return;
  const entries = (await s.get<OutboxEntry[]>("entries")) ?? [];
  entries.push(entry);
  await s.set("entries", entries);
  await s.save();
}

export async function dequeue(id: string): Promise<void> {
  const s = await store();
  if (!s) return;
  const entries = ((await s.get<OutboxEntry[]>("entries")) ?? []).filter((e) => e.id !== id);
  await s.set("entries", entries);
  await s.save();
}

/** True when the shell reports no network connection. */
export function isOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/**
 * Queue a file for upload while offline: the bytes are copied into the app
 * data dir and the metadata is enqueued; `flushOutbox` re-runs the upload when
 * back online.
 */
export async function stageOfflineUpload(
  workspaceId: string,
  file: File,
  meta: Record<string, unknown>,
): Promise<OutboxEntry | null> {
  if (!isTauri()) return null;
  const fs = await loadFs();
  const { BaseDirectory, appDataDir } = await loadPath();
  const id = crypto.randomUUID();
  const dir = `${await appDataDir()}${OUTBOX_DIR}/${id}/`;
  await fs.mkdir(`${OUTBOX_DIR}/${id}`, { baseDir: BaseDirectory.AppData, recursive: true });
  await fs.writeFile(`${dir}file.bin`, new Uint8Array(await file.arrayBuffer()));
  await fs.writeTextFile(`${dir}meta.json`, JSON.stringify({ name: file.name, type: file.type, ...meta }));
  const entry: OutboxEntry = {
    id,
    type: "attachment-upload",
    workspaceId,
    payloadDir: `${OUTBOX_DIR}/${id}/`,
    createdAt: Date.now(),
  };
  await enqueue(entry);
  return entry;
}

/** Remove a staged upload's files after a successful flush. */
export async function dropStagedUpload(entry: OutboxEntry): Promise<void> {
  if (!isTauri()) return;
  const fs = await loadFs();
  const { BaseDirectory } = await loadPath();
  await fs.remove(entry.payloadDir, { baseDir: BaseDirectory.AppData, recursive: true }).catch(() => undefined);
  await dequeue(entry.id);
}

/**
 * Flush the outbox. `handler` performs the actual network action for an entry
 * and should throw when it fails (the entry stays queued). Returns the number
 * of entries flushed.
 */
export async function flushOutbox(
  handler: (entry: OutboxEntry) => Promise<void>,
): Promise<number> {
  if (!isTauri()) return 0;
  const entries = await listOutbox();
  let flushed = 0;
  for (const entry of entries) {
    try {
      await handler(entry);
      await dropStagedUpload(entry);
      flushed += 1;
    } catch {
      // stays queued for the next flush
    }
  }
  return flushed;
}
