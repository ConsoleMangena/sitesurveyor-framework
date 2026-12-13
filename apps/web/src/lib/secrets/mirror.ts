/**
 * The browser mirror of the workspace "Secrets" keys.
 *
 * A key the Settings page saves lives in the cloud (`workspace_eo_tokens`,
 * manager-readable only), but the local Sandbox sidecar has no Supabase session
 * of its own — it reads keys from its environment. So each saved secret is also
 * mirrored here, and the workbench store pushes the mirror to the sidecar when
 * it connects. The cloud row stays the source of truth for hosted runs; the
 * mirror is what makes "I pasted my key" work without a restart.
 *
 * Kept free of imports: the workbench store uses it, and must not drag the
 * Supabase client into the sidecar's bundle.
 */

export type SecretKey = "deafrica_token" | "sliderule_api_key" | "earthdata_token";

/** localStorage key per secret. `deafrica_token` keeps its original name. */
export const SECRET_MIRROR_KEYS: Record<SecretKey, string> = {
  deafrica_token: "wb:deafrica-token",
  sliderule_api_key: "wb:sliderule-key",
  earthdata_token: "wb:earthdata-token",
};

/** Which secrets travel to the engine's /settings/secrets (the DE Africa one has its own route). */
export const ENGINE_SECRET_KEYS: Exclude<SecretKey, "deafrica_token">[] = [
  "sliderule_api_key",
  "earthdata_token",
];

export function mirrorSecret(key: SecretKey, value: string | null): void {
  try {
    if (value) localStorage.setItem(SECRET_MIRROR_KEYS[key], value);
    else localStorage.removeItem(SECRET_MIRROR_KEYS[key]);
  } catch {
    /* storage unavailable — the cloud row still applies to worker runs */
  }
}

export function readMirroredSecret(key: SecretKey): string | null {
  try {
    return localStorage.getItem(SECRET_MIRROR_KEYS[key]);
  } catch {
    return null;
  }
}
