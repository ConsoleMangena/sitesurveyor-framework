import { supabase } from "../supabase/client.ts";
import type { Json } from "../supabase/types.ts";

/**
 * Persistence for the Home "Getting started" checklist
 * (public.workspace_onboarding — one row per workspace, member-writable).
 * Completion itself is computed live from workspace data; this row only keeps
 * the user's manual check-offs and the dismissed flag.
 */

export interface WorkspaceOnboardingRow {
  workspace_id: string;
  completed_steps: string[];
  dismissed: boolean;
}

export async function fetchWorkspaceOnboarding(
  workspaceId: string,
): Promise<WorkspaceOnboardingRow | null> {
  const { data, error } = await supabase
    .from("workspace_onboarding")
    .select("workspace_id, completed_steps, dismissed")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    workspace_id: data.workspace_id,
    completed_steps: Array.isArray(data.completed_steps)
      ? (data.completed_steps as string[])
      : [],
    dismissed: Boolean(data.dismissed),
  };
}

export async function saveWorkspaceOnboarding(
  workspaceId: string,
  patch: { completedSteps?: string[]; dismissed?: boolean },
): Promise<WorkspaceOnboardingRow> {
  const current = await fetchWorkspaceOnboarding(workspaceId);
  const next = {
    completed_steps: (patch.completedSteps ?? current?.completed_steps ?? []) as unknown as Json,
    dismissed: patch.dismissed ?? current?.dismissed ?? false,
  };
  const { data, error } = await supabase
    .from("workspace_onboarding")
    .upsert({ workspace_id: workspaceId, ...next }, { onConflict: "workspace_id" })
    .select("workspace_id, completed_steps, dismissed")
    .single();
  if (error) throw error;
  return {
    workspace_id: data.workspace_id,
    completed_steps: Array.isArray(data.completed_steps)
      ? (data.completed_steps as string[])
      : [],
    dismissed: Boolean(data.dismissed),
  };
}
