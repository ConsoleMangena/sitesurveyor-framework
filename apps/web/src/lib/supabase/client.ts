import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./types.ts";
import { createKeychainStorage } from "../desktop/keychainStorage.ts";
import { browserSessionStorage } from "../auth/sessionPersistence.ts";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
/** Prefer legacy anon key; Supabase dashboard may show a publishable key instead. */
const supabaseKey =
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

if (!supabaseUrl || !supabaseKey) {
  throw new Error(
    "Missing Supabase environment variables. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY or VITE_SUPABASE_PUBLISHABLE_KEY.",
  );
}

export const SUPABASE_URL = supabaseUrl;
/** The project's public key, needed when the app calls edge functions directly. */
export const SUPABASE_ANON_KEY = supabaseKey;

/**
 * True when the page was opened with a session in the URL fragment.
 *
 * A recovery link is read wherever the email happens to be opened, so it
 * carries the session in the fragment instead of a PKCE code. A PKCE client
 * refuses such a redirect outright ("Not a valid PKCE flow url."), so the
 * client has to be an implicit one for that arrival.
 */
function arrivingWithImplicitSession(): boolean {
  if (typeof window === "undefined") return false;
  const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  return fragment.has("access_token");
}

export const supabase = createClient<Database>(supabaseUrl, supabaseKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    flowType: arrivingWithImplicitSession() ? "implicit" : "pkce",
    // In the desktop shell, session tokens live in the OS keychain instead of
    // web storage. In the browser the keychain adapter is undefined, so the
    // login page's "Keep me signed in" decides between localStorage and
    // sessionStorage.
    storage: createKeychainStorage() ?? browserSessionStorage,
  },
});

let recoveryClient: SupabaseClient<Database> | null = null;

/**
 * The client that requests password-reset emails.
 *
 * It asks GoTrue for a PKCE link (`?code=…`), so the emailed link carries a
 * single-use code instead of session tokens in the URL fragment — a fragment
 * that any browser, device or log can redeem. The code can only be exchanged
 * by the browser that requested the reset, because the verifier stays in that
 * browser's storage. The main client above exchanges the code on arrival
 * (`detectSessionInUrl` + PKCE), and still accepts legacy implicit links via
 * `arrivingWithImplicitSession()`.
 */
export function getRecoveryClient(): SupabaseClient<Database> {
  if (!recoveryClient) {
    recoveryClient = createClient<Database>(supabaseUrl, supabaseKey, {
      auth: {
        flowType: "pkce",
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
  }
  return recoveryClient;
}

export const isOnline = (): boolean => {
  return typeof navigator !== 'undefined' && navigator.onLine;
};
