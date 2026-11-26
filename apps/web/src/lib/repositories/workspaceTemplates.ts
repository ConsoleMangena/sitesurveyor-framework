import { supabase } from "../supabase/client.ts";

/**
 * Workspace templates (public.workspace_templates + apply_workspace_template
 * RPC). Templates are platform content every signed-in user can read so the
 * picker renders; applying one is a member-gated, idempotent RPC that creates
 * the template's sample projects, assets and draft quote.
 */

export interface WorkspaceTemplatePayload {
  projects?: Array<{ name: string; description?: string; status?: string }>;
  assets?: Array<{
    name: string;
    kind?: string;
    category?: string;
    make?: string;
    model?: string;
  }>;
  quotes?: Array<{
    project: string;
    quote_number: string;
    total?: number;
    currency_code?: string;
    notes?: string;
  }>;
}

export interface WorkspaceTemplate {
  id: string;
  label: string;
  description: string;
  icon: string;
  sort: number;
  payload: WorkspaceTemplatePayload;
}

export interface ApplyTemplateResult {
  applied: boolean;
  template_id: string;
  already_applied?: string;
  projects?: number;
  assets?: number;
  quotes?: number;
}

/** Active templates, in admin-defined order. Public — no session needed. */
export async function listWorkspaceTemplates(): Promise<WorkspaceTemplate[]> {
  const { data, error } = await supabase
    .from("workspace_templates")
    .select("id, label, description, icon, sort, payload")
    .eq("active", true)
    .order("sort", { ascending: true })
    .order("label", { ascending: true });
  if (error) throw error;
  return (data ?? []).map((row) => ({
    id: row.id,
    label: row.label,
    description: row.description,
    icon: row.icon,
    sort: row.sort,
    payload: (row.payload ?? {}) as WorkspaceTemplatePayload,
  }));
}

/** Applies a template to a workspace. Idempotent — a workspace applies each template at most once. */
export async function applyWorkspaceTemplate(
  workspaceId: string,
  templateId: string,
): Promise<ApplyTemplateResult> {
  const { data, error } = await supabase.rpc("apply_workspace_template", {
    p_workspace_id: workspaceId,
    p_template_id: templateId,
  });
  if (error) throw error;
  return data as unknown as ApplyTemplateResult;
}

/** The template a workspace already applied, if any (workspace_onboarding row). */
export async function fetchAppliedTemplateId(
  workspaceId: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("workspace_onboarding")
    .select("applied_template_id")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw error;
  return (data?.applied_template_id as string | null) ?? null;
}
