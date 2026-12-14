import { useCallback, useState } from "react";
import { canOpenSandbox, openSandbox } from "@/features/workbench/openSandbox";
import { FlaskConical, Satellite } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Badge } from "@/components/ui/badge";
import {
  AOI_CHOICES,
  CATEGORY_LABELS,
  SURVEY_CATEGORY_OPTIONS,
} from "@/lib/surveys/labels.ts";

const dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function jobStatusVariant(status: string): "success" | "default" | "secondary" | "destructive" | "warning" {
  switch (status) {
    case "completed":
      return "success";
    case "failed":
    case "cancelled":
      return "destructive";
    case "running":
    case "queued":
      return "warning";
    default:
      return "secondary";
  }
}
import { useAsyncAction } from "@/hooks/useAsyncAction.ts";
import { listJobs, type JobWithProject } from "@/lib/repositories/jobs";
import { parseJobSpec } from "@/lib/surveys/jobSpec";

interface ProjectEarthObservationPanelProps {
  workspaceId: string;
  projectId: string;
  onNavigate?: (view: string, context?: Record<string, string>) => void;
}

/** Survey history remains project-scoped even though field jobs have no UI. */
export function ProjectEarthObservationPanel({
  workspaceId,
  projectId,
  onNavigate,
}: ProjectEarthObservationPanelProps) {
  const [surveys, setSurveys] = useState<JobWithProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const rows = await listJobs(workspaceId);
    setSurveys(rows.filter(
      (job) => job.project_id === projectId && parseJobSpec(job.description) !== null,
    ));
  }, [workspaceId, projectId]);

  useAsyncAction(async () => {
    try {
      setError(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load this project's surveys.");
    } finally {
      setLoading(false);
    }
  }, [load]);

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="text-base">Earth Observation</CardTitle>
          <CardDescription>Satellite surveys and saved runs for this project.</CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* The Sandbox is a view of this project, not a separate tool: it
              opens against this project so its runs and files land here. It is
              a desktop feature — its engine runs in a local Docker container —
              so a browser never gets a button that could not open one. */}
          {canOpenSandbox() ? (
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              onClick={() => void openSandbox({ projectId })}
            >
              <FlaskConical className="size-3.5" /> Open Sandbox
            </Button>
          ) : null}
          <Button size="sm" className="gap-1.5" onClick={() => onNavigate?.("satellite", { projectId })}>
            <Satellite className="size-3.5" /> New survey
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {error ? <p className="mb-3 text-sm text-destructive">{error}</p> : null}
        {loading ? (
          <div className="space-y-2 py-2" aria-busy="true">
            {[0, 1, 2].map((i) => <div key={i} className="h-12 animate-pulse rounded-md bg-muted" />)}
          </div>
        ) : surveys.length === 0 ? (
          <Empty className="border border-dashed py-8">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Satellite />
              </EmptyMedia>
              <EmptyTitle>No Earth Observation surveys yet</EmptyTitle>
              <EmptyDescription>
                Start a survey to analyse this project's area of interest.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button
                size="sm"
                className="gap-1.5"
                onClick={() => onNavigate?.("satellite", { projectId })}
              >
                <Satellite className="size-3.5" /> New survey
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <div className="divide-y divide-border">
            {surveys.map((survey) => {
              const spec = parseJobSpec(survey.description);
              const categoryOption = spec
                ? SURVEY_CATEGORY_OPTIONS.find((option) => option.id === spec.category)
                : null;
              const categoryLabel = categoryOption
                ? CATEGORY_LABELS[categoryOption.dossier].short
                : null;
              const aoiLabel = spec
                ? AOI_CHOICES.find((choice) => choice.value === spec.halfDeg)?.label
                : null;
              const meta = [
                categoryLabel,
                aoiLabel,
                survey.created_at ? dateFormatter.format(new Date(survey.created_at)) : null,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <div
                  key={survey.id}
                  className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-sm font-medium" title={survey.title}>
                        {survey.title}
                      </p>
                      <Badge
                        variant={jobStatusVariant(survey.status)}
                        className="shrink-0 capitalize"
                      >
                        {survey.status.replaceAll("_", " ")}
                      </Badge>
                    </div>
                    {meta ? (
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">{meta}</p>
                    ) : null}
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="shrink-0 gap-1.5"
                    onClick={() => onNavigate?.("satellite", { projectId, jobId: survey.id })}
                  >
                    <Satellite className="size-3.5" /> Open survey
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
