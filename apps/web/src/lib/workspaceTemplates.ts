/**
 * Pure helpers for workspace templates. The templates themselves live in
 * public.workspace_templates (see the repository for loading/applying); these
 * helpers shape the payload for display and are unit-tested.
 */

import type { WorkspaceTemplatePayload } from "./repositories/workspaceTemplates.ts";

export interface TemplateCounts {
  projects: number;
  assets: number;
  quotes: number;
}

/** How many rows each part of the payload would create when applied. */
export function templateCounts(payload: WorkspaceTemplatePayload): TemplateCounts {
  return {
    projects: payload.projects?.length ?? 0,
    assets: payload.assets?.length ?? 0,
    quotes: payload.quotes?.length ?? 0,
  };
}

/** Short one-liner for a template card, e.g. "2 projects · 3 assets · 1 quote". */
export function templateSummaryLine(counts: TemplateCounts): string {
  const parts: string[] = [];
  if (counts.projects > 0) parts.push(`${counts.projects} project${counts.projects === 1 ? "" : "s"}`);
  if (counts.assets > 0) parts.push(`${counts.assets} asset${counts.assets === 1 ? "" : "s"}`);
  if (counts.quotes > 0) parts.push(`${counts.quotes} draft quote${counts.quotes === 1 ? "" : "s"}`);
  return parts.length > 0 ? parts.join(" · ") : "Empty template";
}
