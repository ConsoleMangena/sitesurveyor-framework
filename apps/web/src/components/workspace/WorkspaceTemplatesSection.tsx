import { useCallback, useState } from "react";
import { toast } from "sonner";
import {
  Boxes,
  Building2,
  CheckCircle2,
  Compass,
  Globe2,
  Loader2,
  Sparkles,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import ErrorNotice from "@/components/errors/ErrorNotice";
import { useAsyncAction } from "../../hooks/useAsyncAction.ts";
import { cn } from "@/lib/utils.ts";
import { templateCounts, templateSummaryLine } from "../../lib/workspaceTemplates.ts";
import {
  applyWorkspaceTemplate,
  fetchAppliedTemplateId,
  listWorkspaceTemplates,
  type WorkspaceTemplate,
} from "../../lib/repositories/workspaceTemplates.ts";

const TEMPLATE_ICONS: Record<string, typeof Sparkles> = {
  survey: Compass,
  building: Building2,
  globe: Globe2,
  sparkles: Sparkles,
};

function templateIcon(name: string) {
  return TEMPLATE_ICONS[name] ?? Boxes;
}

interface WorkspaceTemplatesSectionProps {
  workspaceId: string;
  /** Workspace owners/admins may apply; plain members only see the cards. */
  canManage: boolean;
  onApplied?: () => void;
}

/**
 * "Start from a template" cards on Workspace Settings. Applying a template
 * creates its sample projects, assets and draft quote through the
 * member-gated apply_workspace_template RPC; each workspace can apply only
 * one template (tracked on workspace_onboarding.applied_template_id).
 */
export default function WorkspaceTemplatesSection({
  workspaceId,
  canManage,
  onApplied,
}: WorkspaceTemplatesSectionProps) {
  const [templates, setTemplates] = useState<WorkspaceTemplate[]>([]);
  const [appliedId, setAppliedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [applyingId, setApplyingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [rows, applied] = await Promise.all([
        listWorkspaceTemplates(),
        fetchAppliedTemplateId(workspaceId),
      ]);
      setTemplates(rows);
      setAppliedId(applied);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load workspace templates.");
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useAsyncAction(load, [load]);

  async function apply(template: WorkspaceTemplate) {
    setApplyingId(template.id);
    try {
      const result = await applyWorkspaceTemplate(workspaceId, template.id);
      if (result.applied) {
        setAppliedId(template.id);
        onApplied?.();
        toast.success(
          `“${template.label}” applied — created ${result.projects ?? 0} projects, ${result.assets ?? 0} assets and ${result.quotes ?? 0} draft quote${(result.quotes ?? 0) === 1 ? "" : "s"}.`,
        );
      } else {
        toast.info(`This workspace already started from a template (${result.already_applied ?? template.id}).`);
      }
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not apply the template. Try again.");
    } finally {
      setApplyingId(null);
    }
  }

  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold tracking-tight text-foreground">Start from a template</h3>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Pre-fill this workspace with sample projects, equipment and a draft quote for how you work.
          Each workspace can apply one template.
        </p>
      </div>

      {error ? (
        <ErrorNotice
          action={
            <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
              Retry
            </Button>
          }
        >
          {error}
        </ErrorNotice>
      ) : null}

      {loading ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" aria-busy="true" aria-label="Loading templates">
          <Skeleton className="h-36 w-full" />
          <Skeleton className="h-36 w-full" />
          <Skeleton className="h-36 w-full" />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {templates.map((template) => {
            const Icon = templateIcon(template.icon);
            const counts = templateCounts(template.payload);
            const isApplied = appliedId === template.id;
            const blocked = appliedId !== null && !isApplied;
            const applying = applyingId === template.id;
            return (
              <Card key={template.id} className={cn(isApplied && "border-success/50")}>
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <Icon className="size-4 shrink-0 text-primary" aria-hidden="true" />
                    <span className="truncate">{template.label}</span>
                    {isApplied ? (
                      <span className="ml-auto inline-flex items-center gap-1 text-[11px] font-medium text-success">
                        <CheckCircle2 className="size-3.5" aria-hidden="true" /> Applied
                      </span>
                    ) : null}
                  </CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                  <p className="min-h-10 text-xs leading-relaxed text-muted-foreground">
                    {template.description}
                  </p>
                  <p className="text-[11px] tabular-nums text-muted-foreground">
                    {templateSummaryLine(counts)}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant={isApplied ? "outline" : "default"}
                    className="mt-auto gap-1.5"
                    disabled={!canManage || applying || blocked}
                    title={
                      !canManage
                        ? "Only workspace owners and admins can apply a template."
                        : blocked
                          ? "This workspace already started from a template."
                          : undefined
                    }
                    onClick={() => void apply(template)}
                  >
                    {applying ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
                    {isApplied ? "Applied" : applying ? "Applying…" : "Use this template"}
                  </Button>
                </CardContent>
              </Card>
            );
          })}
          {templates.length === 0 && !error ? (
            <p className="text-sm text-muted-foreground sm:col-span-3">
              No templates are available yet — a platform admin can add them in the workspace_templates table.
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
