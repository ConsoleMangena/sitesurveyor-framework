import { supabase } from "../supabase/client.ts";

/**
 * The credential a browser sends to the engine.
 *
 * The engine verifies the user's Supabase access token itself
 * (`apps/engine/src/api/auth.py`), so the web app never asks anyone to paste the
 * operator's shared secret — every visitor already has a session, and that
 * session is the thing the engine should be deciding on.
 *
 * `getSession()` returns the current token and refreshes it in the background
 * when it is close to expiry, which is why this is read per request rather than
 * captured once at connect time: a survey can outlive a single token.
 *
 * Returns null when there is no session (signed out, or storage unavailable in
 * private mode); the engine then answers 401 and the caller says so honestly.
 */
export async function engineAccessToken(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  } catch {
    return null;
  }
}
