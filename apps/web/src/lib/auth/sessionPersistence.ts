import type { SupportedStorage } from "@supabase/supabase-js";

/**
 * "Keep me signed in", for the browser.
 *
 * The template's login form has this checkbox and the app did not: session
 * persistence is a property of the Supabase client, not of one sign-in call,
 * so a checkbox that only looks the part would be a dead control. This is the
 * adapter that makes it real. In the desktop shell the session lives in the OS
 * keychain (`lib/desktop/keychainStorage.ts`) and the box is not offered, so
 * only the browser path needs it.
 *
 * The flag is read whenever the client writes a token, so it applies to the
 * sign-in that sets it and to every refresh afterwards:
 *
 * - remembered (the default, and what the app did before the box existed):
 *   `localStorage`, so the session survives a browser restart;
 * - not remembered: `sessionStorage`, so closing the tab ends it.
 *
 * `getItem` checks both stores, because a session can legitimately be in either
 * one — a reader who unticked the box yesterday still has a `sessionStorage`
 * token in the tab they are in, and one who ticked it has a `localStorage`
 * token. `setItem` always clears the store it is not using, so unticking the
 * box actually erases the long-lived copy instead of leaving it to be found
 * again on the next load.
 */

/** Remembered unless the reader says otherwise, which is today's behaviour. */
let rememberDevice = true;

/** Called with the checkbox state immediately before a sign-in. */
export function setRememberDevice(remember: boolean): void {
  rememberDevice = remember;
}

export function isRememberingDevice(): boolean {
  return rememberDevice;
}

function storageAvailable(kind: "local" | "session"): Storage | null {
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    // Storage can throw outright when the browser blocks it (private mode with
    // cookies disabled, an embedded webview). A sign-in must not fail on the
    // preference, so the remembered path simply does nothing.
    return null;
  }
}

export const browserSessionStorage: SupportedStorage = {
  getItem(key: string) {
    const remembered = storageAvailable("local")?.getItem(key) ?? null;
    if (remembered !== null) return remembered;
    return storageAvailable("session")?.getItem(key) ?? null;
  },
  setItem(key: string, value: string) {
    if (rememberDevice) {
      storageAvailable("local")?.setItem(key, value);
      storageAvailable("session")?.removeItem(key);
      return;
    }
    storageAvailable("session")?.setItem(key, value);
    storageAvailable("local")?.removeItem(key);
  },
  removeItem(key: string) {
    storageAvailable("local")?.removeItem(key);
    storageAvailable("session")?.removeItem(key);
  },
};
