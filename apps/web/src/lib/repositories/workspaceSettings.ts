import { supabase } from "../supabase/client.ts";
import type { Json, Tables, TablesUpdate } from "../supabase/types.ts";

export type WorkspaceSettingsRow = Tables<"workspace_settings">;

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
