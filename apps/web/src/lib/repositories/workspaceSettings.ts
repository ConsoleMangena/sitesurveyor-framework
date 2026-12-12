import { supabase } from "../supabase/client.ts";
import type { Json, Tables, TablesUpdate } from "../supabase/types.ts";

export type WorkspaceSettingsRow = Tables<"workspace_settings">;
export type WorkspaceEoTokenRow = Tables<"workspace_eo_tokens">;

/**
 * localStorage mirror of the workspace DE Africa token, so the local
 * Sandbox sidecar (which has no Supabase session of its own) receives the
 * same key the Settings page saved. Written/cleared by the token setters
 * below; read by the workbench store on connect.
 */
export const DEAFRICA_TOKEN_MIRROR_KEY = "wb:deafrica-token";

function mirrorToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(DEAFRICA_TOKEN_MIRROR_KEY, token);
    else localStorage.removeItem(DEAFRICA_TOKEN_MIRROR_KEY);
  } catch { /* storage unavailable -- the cloud token still applies to worker runs */ }
}

/** The workspace's DE Africa token (manager-readable only), or null when unset. */
export async function getWorkspaceDeafricaToken(workspaceId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("workspace_eo_tokens")
    .select("deafrica_token")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw error;
  return data?.deafrica_token ?? null;
}

/** Save (or replace) the workspace DE Africa token. Managers only (RLS). */
export async function setWorkspaceDeafricaToken(workspaceId: string, token: string): Promise<string> {
  const trimmed = token.trim();
  if (!trimmed) throw new Error("Enter the DE Africa token first.");
  // The engine refuses tokens over 512 characters (api/app.py). Catch it here
  // so the failure appears next to the field instead of on the next run.
  if (trimmed.length > 512) {
    throw new Error(
      "That token is longer than 512 characters — check you pasted the token alone, with no extra text.",
    );
  }
  const { data: userData } = await supabase.auth.getUser();
  const { error } = await supabase.from("workspace_eo_tokens").upsert(
    {
      workspace_id: workspaceId,
      deafrica_token: trimmed,
      source: "settings_page",
      updated_by: userData?.user?.id ?? null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "workspace_id" },
  );
  if (error) throw error;
  mirrorToken(trimmed);
  return trimmed;
}

/** Remove the workspace DE Africa token (worker falls back to its env key). */
export async function clearWorkspaceDeafricaToken(workspaceId: string): Promise<void> {
  const { error } = await supabase
    .from("workspace_eo_tokens")
    .delete()
    .eq("workspace_id", workspaceId);
  if (error) throw error;
  mirrorToken(null);
}

/** Boolean preference keys stored inside workspace_settings.settings (jsonb). */
export type WorkspacePreferenceKey =
  | "allow_team_invites"
  | "require_admin_approval"
  | "notify_email"
  | "notify_project_updates";

export const WORKSPACE_PREFERENCE_DEFAULTS: Record<WorkspacePreferenceKey, boolean> = {
  allow_team_invites: true,
  require_admin_approval: false,
  notify_email: true,
  notify_project_updates: true,
};

export function readPreference(
  row: Pick<WorkspaceSettingsRow, "settings"> | null | undefined,
  key: WorkspacePreferenceKey,
): boolean {
  const raw =
    row && typeof row.settings === "object" && row.settings !== null
      ? (row.settings as Record<string, unknown>)[key]
      : undefined;
  return typeof raw === "boolean" ? raw : WORKSPACE_PREFERENCE_DEFAULTS[key];
}

function settingsRecord(row: WorkspaceSettingsRow | null): Record<string, unknown> {
  return row && typeof row.settings === "object" && row.settings !== null
    ? { ...(row.settings as Record<string, unknown>) }
    : {};
}

export async function getWorkspaceSettings(
  workspaceId: string,
): Promise<WorkspaceSettingsRow | null> {
  const { data, error } = await supabase
    .from("workspace_settings")
    .select("*")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function updateWorkspaceSettings(
  workspaceId: string,
  patch: TablesUpdate<"workspace_settings">,
): Promise<WorkspaceSettingsRow> {
  const { data, error } = await supabase
    .from("workspace_settings")
    .update(patch)
    .eq("workspace_id", workspaceId)
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

/** Reads one arbitrary value from the settings jsonb blob (undefined when unset). */
export function readSettingsValue(
  row: Pick<WorkspaceSettingsRow, "settings"> | null | undefined,
  key: string,
): unknown {
  return row && typeof row.settings === "object" && row.settings !== null
    ? (row.settings as Record<string, unknown>)[key]
    : undefined;
}

/** Sets one arbitrary value inside the settings jsonb blob (null removes it). */
export async function setWorkspaceSettingsValue(
  workspaceId: string,
  key: string,
  value: unknown,
): Promise<WorkspaceSettingsRow> {
  const current = await getWorkspaceSettings(workspaceId);
  const settings: Record<string, unknown> = { ...settingsRecord(current) };
  if (value === null || value === undefined || value === "") delete settings[key];
  else settings[key] = value;
  return updateWorkspaceSettings(workspaceId, { settings: settings as unknown as NonNullable<Json> });
}

/** Sets one boolean preference inside the settings jsonb blob. */
export async function setWorkspacePreference(
  workspaceId: string,
  key: WorkspacePreferenceKey,
  value: boolean,
): Promise<WorkspaceSettingsRow> {
  const current = await getWorkspaceSettings(workspaceId);
  const settings: Record<string, unknown> = { ...settingsRecord(current), [key]: value };
  return updateWorkspaceSettings(workspaceId, { settings: settings as unknown as NonNullable<Json> });
}
