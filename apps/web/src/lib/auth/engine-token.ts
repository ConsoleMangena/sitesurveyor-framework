import { supabase } from "../supabase/client.ts";

/**
 * The credential a browser sends to the engine.
 *
 * The engine verifies a bearer token itself, so the web app never asks anyone to
 * paste the operator's shared secret — every visitor already has a session, and
 * that session is the thing the engine should be deciding on. (The Rust engine
 * currently checks the shared `ENGINE_API_TOKEN`; verifying a Supabase JWT
 * against the project's JWKS is the next step before it is multi-tenant.)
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
