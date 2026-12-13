import { supabase } from "../supabase/client.ts";
import { mirrorSecret, SECRET_MIRROR_KEYS, type SecretKey } from "../secrets/mirror.ts";
import type { Json, Tables, TablesInsert, TablesUpdate } from "../supabase/types.ts";

export type WorkspaceSettingsRow = Tables<"workspace_settings">;
export type WorkspaceEoTokenRow = Tables<"workspace_eo_tokens">;

/**
 * localStorage mirror of the workspace's Secrets keys, so the local Sandbox
 * sidecar (which has no Supabase session of its own) receives the same key the
 * Settings page saved. Written by the setters below; read by the workbench
 * store on connect. `deafrica_token` keeps its original storage key.
 */
export const DEAFRICA_TOKEN_MIRROR_KEY = SECRET_MIRROR_KEYS.deafrica_token;

/** Human names, used in errors that appear next to a field. */
const SECRET_LABELS: Record<SecretKey, string> = {
  deafrica_token: "DE Africa token",
  sliderule_api_key: "SlideRule API key",
  earthdata_token: "NASA Earthdata token",
};

/** The engine refuses over-long values (src/secrets_store.py). */
const SECRET_MAX_CHARS: Record<SecretKey, number> = {
  deafrica_token: 512,
  sliderule_api_key: 4096,
  earthdata_token: 4096,
};

/** One saved secret for this workspace (manager-readable only), or null. */
export async function getWorkspaceSecret(workspaceId: string, key: SecretKey): Promise<string | null> {
  const { data, error } = await supabase
    .from("workspace_eo_tokens")
    .select("*")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw error;
  const value = data ? (data as Record<string, unknown>)[key] : null;
  return typeof value === "string" && value ? value : null;
}

/** Save (or replace) one secret. Managers only (RLS). */
export async function setWorkspaceSecret(
  workspaceId: string,
  key: SecretKey,
  value: string,
): Promise<string> {
  const label = SECRET_LABELS[key];
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`Enter the ${label} first.`);
  if (trimmed.length > SECRET_MAX_CHARS[key]) {
    throw new Error(
      `That ${label} is longer than ${SECRET_MAX_CHARS[key]} characters — check you pasted the key alone, with no extra text.`,
    );
  }
  const { data: userData } = await supabase.auth.getUser();
  const { error } = await supabase.from("workspace_eo_tokens").upsert(
    {
      workspace_id: workspaceId,
      [key]: trimmed,
      source: "settings_page",
      updated_by: userData?.user?.id ?? null,
      updated_at: new Date().toISOString(),
    } as TablesInsert<"workspace_eo_tokens">,
    { onConflict: "workspace_id" },
  );
  if (error) throw error;
  mirrorSecret(key, trimmed);
  return trimmed;
}

/**
 * Remove one secret (worker falls back to its env key).
 *
 * The row holds every key this workspace has, so only the column is cleared --
 * unless that leaves nothing at all, in which case the row goes: an empty row
 * would claim the workspace configured something.
 */
export async function clearWorkspaceSecret(workspaceId: string, key: SecretKey): Promise<void> {
  const { data, error } = await supabase
    .from("workspace_eo_tokens")
    .select("*")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw error;
  const remaining = data
    ? Object.entries(data as Record<string, unknown>).filter(
        ([name, value]) => (Object.keys(SECRET_LABELS) as SecretKey[]).includes(name as SecretKey) && name !== key && typeof value === "string" && value,
      )
    : [];
  if (!data || remaining.length === 0) {
    const { error: deleteError } = await supabase
      .from("workspace_eo_tokens")
      .delete()
      .eq("workspace_id", workspaceId);
    if (deleteError) throw deleteError;
  } else {
    const { error: updateError } = await supabase
      .from("workspace_eo_tokens")
      .update({ [key]: null } as TablesUpdate<"workspace_eo_tokens">)
      .eq("workspace_id", workspaceId);
    if (updateError) throw updateError;
  }
  mirrorSecret(key, null);
}

/** The workspace's DE Africa token (manager-readable only), or null when unset. */
export async function getWorkspaceDeafricaToken(workspaceId: string): Promise<string | null> {
  return getWorkspaceSecret(workspaceId, "deafrica_token");
}

/** Save (or replace) the workspace DE Africa token. Managers only (RLS). */
export async function setWorkspaceDeafricaToken(workspaceId: string, token: string): Promise<string> {
  return setWorkspaceSecret(workspaceId, "deafrica_token", token);
}

/** Remove the workspace DE Africa token (worker falls back to its env key). */
export async function clearWorkspaceDeafricaToken(workspaceId: string): Promise<void> {
  return clearWorkspaceSecret(workspaceId, "deafrica_token");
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
