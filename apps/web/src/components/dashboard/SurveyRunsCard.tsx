import { format, parseISO } from "date-fns";
import { ArrowRight, Satellite } from "lucide-react";

import ErrorNotice from "@/components/errors/ErrorNotice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DashboardCard } from "@/components/dashboard/DashboardCard";
import { PanelMeta } from "@/components/dashboard/DashboardShell";
import { cn } from "@/lib/utils";
import {
  isActiveStatus,
  type SurveyRun,
  type SurveyStatus,
} from "../../lib/repositories/satelliteSurveys";

type Tone = "success" | "info" | "warning" | "danger" | "muted";

function statusTone(status: SurveyStatus): { label: string; tone: Tone } {
  switch (status) {
    case "succeeded":
      return { label: "Done", tone: "success" };
    case "failed":
      return { label: "Failed", tone: "danger" };
    case "cancelled":
      return { label: "Cancelled", tone: "muted" };
    case "queued":
      return { label: "Queued", tone: "warning" };
    default:
      return { label: "Running", tone: "info" };
  }
}

const TONE_BADGE: Record<Tone, string> = {
  success: "border-success/40 bg-success/10 text-success",
  info: "border-info/40 bg-info/10 text-info",
  warning: "border-warning/40 bg-warning/10 text-warning",
  danger: "border-destructive/40 bg-destructive/10 text-destructive",
  muted: "border-border bg-muted text-muted-foreground",
};

interface SurveyRunsCardProps {
  runs: SurveyRun[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onNavigate?: (view: string) => void;
  maxItems?: number;
}

/**
 * Home-dashboard panel for the workspace's latest Earth Observation runs:
 * status, ground covered and progress at a glance, with a jump into the
 * satellite workbench.
 */
export function SurveyRunsCard({
  runs,
  loading,
  error,
  onRetry,
  onNavigate,
  maxItems = 6,
}: SurveyRunsCardProps) {
  const shown = runs.slice(0, maxItems);
  const activeCount = runs.filter((run) => isActiveStatus(run.status)).length;

  return (
    <DashboardCard
      title="Earth Observation runs"
      icon={<Satellite />}
      titleAction={
        <PanelMeta>
          {activeCount > 0 ? `${activeCount} active · ` : ""}
          {runs.length} total
        </PanelMeta>
      }
      footer={
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-xs"
          onClick={() => onNavigate?.("satellite")}
        >
          Open Earth Observation <ArrowRight className="size-3" aria-hidden="true" />
        </Button>
      }
    >
      {error ? (
        <ErrorNotice
          title="Unable to load Earth Observation runs"
          action={
            <Button type="button" variant="outline" size="sm" onClick={onRetry}>
              Retry
            </Button>
          }
        >
          {error}
        </ErrorNotice>
      ) : loading && runs.length === 0 ? (
        <Skeleton className="h-32 w-full" />
      ) : shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No satellite surveys yet — queue one from a project to see runs here.
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((run) => {
            const { label, tone } = statusTone(run.status);
            const active = isActiveStatus(run.status);
            return (
              <div
                key={run.id}
                className="flex flex-col gap-1.5 rounded-lg border bg-muted/30 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate text-sm font-medium text-foreground">
                    {run.clientName || "Survey run"}
                  </span>
                  <Badge
                    variant="outline"
                    className={cn("shrink-0 text-[10px]", TONE_BADGE[tone])}
                  >
                    {label}
                  </Badge>
                </div>
                <p className="text-[11px] tabular-nums text-muted-foreground">
                  {run.surfaceAreaKm2 != null
                    ? `${run.surfaceAreaKm2.toFixed(2)} km² · `
                    : ""}
                  {format(parseISO(run.createdAt), "d MMM yyyy")}
                  {run.quotedCredits != null ? ` · ${run.quotedCredits} cr` : ""}
                </p>
                {active ? (
                  <div
                    role="progressbar"
                    aria-valuenow={run.progress}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`Survey progress ${run.progress}%`}
                    className="h-1 w-full overflow-hidden rounded-full bg-muted"
                  >
                    <div
                      className="h-full rounded-full bg-info transition-all"
                      style={{ width: `${Math.min(100, Math.max(0, run.progress))}%` }}
                    />
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </DashboardCard>
  );
}
