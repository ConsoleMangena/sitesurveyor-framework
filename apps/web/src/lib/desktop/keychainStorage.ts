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

export function createKeychainStorage(): SupportedStorage | undefined {
  if (!isTauri()) return undefined;
  return {
    getItem: async (key: string) => {
      const value = await invokeShell<string | null>("keychain_load", { key: PREFIX + key });
      return value ?? null;
    },
    setItem: async (key: string, value: string) => {
      await invokeShell("keychain_store", { key: PREFIX + key, value });
    },
    removeItem: async (key: string) => {
      await invokeShell("keychain_delete", { key: PREFIX + key });
    },
  };
}
