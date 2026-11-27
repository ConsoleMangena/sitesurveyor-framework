import { useCallback, useState } from "react";
import { ArrowRight, CheckCircle2, Circle, Rocket, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DashboardCard } from "@/components/dashboard/DashboardCard";
import { PanelMeta } from "@/components/dashboard/DashboardShell";
import { Skeleton } from "@/components/ui/skeleton";
import { useAsyncAction } from "@/hooks/useAsyncAction";
import { cn } from "@/lib/utils";
import {
  isStepDone,
  stepsForAccount,
  summarizeOnboarding,
  type OnboardingStats,
} from "../../lib/onboarding/steps.ts";
import {
  fetchWorkspaceOnboarding,
  saveWorkspaceOnboarding,
} from "../../lib/repositories/onboarding.ts";

interface GettingStartedCardProps {
  workspaceId: string;
  isBusiness: boolean;
  stats: OnboardingStats;
  onNavigate?: (view: string) => void;
}

/**
 * Home-dashboard "Getting started" checklist. A step counts as done when the
 * workspace's live data shows the action happened (project created, asset
 * registered, …) or the user checked it off manually; both are persisted in
 * public.workspace_onboarding. The card hides itself once everything is done
 * or the user dismisses it.
 */
export default function GettingStartedCard({
  workspaceId,
  isBusiness,
  stats,
  onNavigate,
}: GettingStartedCardProps) {
  const [manual, setManual] = useState<string[] | null>(null);
  const [dismissed, setDismissed] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const row = await fetchWorkspaceOnboarding(workspaceId);
      setManual(row?.completed_steps ?? []);
      setDismissed(Boolean(row?.dismissed));
    } catch {
      // The checklist is a nicety — never block Home on it.
      setManual([]);
      setDismissed(false);
    }
  }, [workspaceId]);

  useAsyncAction(load, [load]);

  const steps = stepsForAccount(isBusiness);
  const progress = summarizeOnboarding(steps, stats, manual ?? []);

  // Dismissed or everything done → render nothing. While the persisted state
  // is still loading, keep the card mounted with a skeleton so it doesn't
  // pop in and shift the dashboard layout once the fetch resolves.
  if (dismissed === true || (manual !== null && progress.allDone)) return null;

  const persist = async (nextManual: string[], nextDismissed: boolean) => {
    setSaving(true);
    try {
      await saveWorkspaceOnboarding(workspaceId, {
        completedSteps: nextManual,
        dismissed: nextDismissed,
      });
      setManual(nextManual);
      setDismissed(nextDismissed);
    } catch {
      // Keep the local state; the next load reconciles.
    } finally {
      setSaving(false);
    }
  };

  const toggleStep = (stepId: string, done: boolean) => {
    const current = manual ?? [];
    const next = done ? current.filter((id) => id !== stepId) : [...current, stepId];
    void persist(next, false);
  };

  return (
    <DashboardCard
      title="Getting started"
      icon={<Rocket />}
      titleAction={<PanelMeta>{progress.done} of {progress.total} done</PanelMeta>}
      footer={
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-xs text-muted-foreground"
          onClick={() => void persist(manual ?? [], true)}
          disabled={saving}
        >
          <X className="size-3" aria-hidden="true" /> Dismiss checklist
        </Button>
      }
    >
      {manual === null ? (
        <Skeleton className="h-24 w-full" />
      ) : (
        <div className="flex flex-col gap-3">
          <div
            role="progressbar"
            aria-valuenow={progress.percent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Getting started progress"
            className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full rounded-full bg-primary transition-all"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
          <ul className="flex flex-col divide-y divide-border">
            {steps.map((step) => {
              const done = isStepDone(step.id, stats, manual ?? []);
              return (
                <li key={step.id} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
                  <button
                    type="button"
                    onClick={() => toggleStep(step.id, done)}
                    disabled={saving}
                    aria-pressed={done}
                    aria-label={done ? `Mark "${step.label}" as not done` : `Mark "${step.label}" as done`}
                    className={cn(
                      "flex size-5 shrink-0 items-center justify-center rounded-full border transition-colors",
                      done
                        ? "border-success bg-success/15 text-success"
                        : "border-border text-muted-foreground hover:border-primary/50",
                    )}
                  >
                    {done ? (
                      <CheckCircle2 className="size-4" aria-hidden="true" />
                    ) : (
                      <Circle className="size-4" aria-hidden="true" />
                    )}
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className={cn("text-sm font-medium", done && "text-muted-foreground line-through")}>
                      {step.label}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">{step.description}</p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 shrink-0 gap-1 px-2 text-xs"
                    onClick={() => onNavigate?.(step.view)}
                  >
                    Go <ArrowRight className="size-3" aria-hidden="true" />
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </DashboardCard>
  );
}
