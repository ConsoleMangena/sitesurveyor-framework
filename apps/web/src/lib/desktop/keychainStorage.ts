/**
 * Supabase auth storage backed by the OS keychain when running in the desktop
 * shell.
 *
 * supabase-js accepts a custom `storage` adapter; in the browser we keep its
 * default (localStorage), but in the desktop app the session tokens go to the
 * OS credential manager via the shell's `keychain_*` commands (Windows
 * Credential Manager / macOS Keychain / Secret Service), so a stolen webview
 * localStorage dump no longer yields a usable session.
 */

import type { SupportedStorage } from "@supabase/supabase-js";
import { invokeShell, isTauri } from "./tauri.ts";

const PREFIX = "sb-session:";
// Windows Credential Manager limits the UTF-16 credential blob to 2,560 bytes.
const CHUNK_SIZE = 1200;
const MANIFEST_PREFIX = "sitesurveyor-keychain-v1:";

type ChunkManifest = { id: string; count: number };

const queues = new Map<string, Promise<void>>();

function parseManifest(value: string | null): ChunkManifest | null {
  if (!value?.startsWith(MANIFEST_PREFIX)) return null;
  const [id, rawCount] = value.slice(MANIFEST_PREFIX.length).split(":");
  const count = Number(rawCount);
  if (
    !/^[a-f0-9-]{36}$/.test(id ?? "") ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > 1000
  ) {
    throw new Error("The stored sign-in session has an invalid keychain manifest.");
  }
  return { id, count };
}

function chunkKey(key: string, id: string, index: number): string {
  return `${PREFIX}${key}:chunk:${id}:${index}`;
}

function splitValue(value: string): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < value.length) {
    let end = Math.min(start + CHUNK_SIZE, value.length);
    const lastCodeUnit = value.charCodeAt(end - 1);
    if (
      end < value.length &&
      lastCodeUnit >= 0xd800 &&
      lastCodeUnit <= 0xdbff
    ) {
      end -= 1;
    }
    chunks.push(value.slice(start, end));
    start = end;
  }
  return chunks;
}

async function deleteChunks(key: string, manifest: ChunkManifest): Promise<void> {
  const results = await Promise.allSettled(
    Array.from({ length: manifest.count }, (_, index) =>
      invokeShell("keychain_delete", {
        key: chunkKey(key, manifest.id, index),
      }),
    ),
  );
  const failed = results.find((result) => result.status === "rejected");
  if (failed?.status === "rejected") {
    console.warn("[keychain] could not remove a superseded credential chunk");
  }
}

function exclusive<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const current = previous.then(operation);
  const settled = current.then(
    () => undefined,
    () => undefined,
  );
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return current;
}

export function createKeychainStorage(): SupportedStorage | undefined {
  if (!isTauri()) return undefined;
  return {
    getItem: (key: string) =>
      exclusive(key, async () => {
        const storageKey = PREFIX + key;
        const value = await invokeShell<string | null>("keychain_load", {
          key: storageKey,
        });
        if (value === null) return null;

        const manifest = parseManifest(value);
        if (!manifest) return value;

        const chunks = await Promise.all(
          Array.from({ length: manifest.count }, (_, index) =>
            invokeShell<string | null>("keychain_load", {
              key: chunkKey(key, manifest.id, index),
            }),
          ),
        );
        if (chunks.some((chunk) => chunk === null)) {
          throw new Error("The stored sign-in session is incomplete in the keychain.");
        }
        return chunks.join("");
      }),
    setItem: (key: string, value: string) =>
      exclusive(key, async () => {
        const storageKey = PREFIX + key;
        const previous = parseManifest(
          await invokeShell<string | null>("keychain_load", { key: storageKey }),
        );

        if (value.length <= CHUNK_SIZE) {
          await invokeShell("keychain_store", { key: storageKey, value });
          if (previous) await deleteChunks(key, previous);
          return;
        }

        const id = crypto.randomUUID();
        const chunks = splitValue(value);
        try {
          for (const [index, chunk] of chunks.entries()) {
            await invokeShell("keychain_store", {
              key: chunkKey(key, id, index),
              value: chunk,
            });
          }
          await invokeShell("keychain_store", {
            key: storageKey,
            value: `${MANIFEST_PREFIX}${id}:${chunks.length}`,
          });
        } catch (error) {
          await Promise.allSettled(
            chunks.map((_, index) =>
              invokeShell("keychain_delete", {
                key: chunkKey(key, id, index),
              }),
            ),
          );
          throw error;
        }

        if (previous) await deleteChunks(key, previous);
      }),
    removeItem: (key: string) =>
      exclusive(key, async () => {
        const storageKey = PREFIX + key;
        const manifest = parseManifest(
          await invokeShell<string | null>("keychain_load", { key: storageKey }),
        );
        await invokeShell("keychain_delete", { key: storageKey });
        if (manifest) await deleteChunks(key, manifest);
      }),
  };
}
