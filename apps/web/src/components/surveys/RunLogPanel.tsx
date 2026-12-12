import { RotateCcw, ScrollText, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button.tsx";

import { WorkbenchSection } from "./WorkbenchSection.tsx";

import type { SurveyRun } from "../../lib/repositories/satelliteSurveys.ts";

interface RunLogPanelProps {
  run: SurveyRun;
  retrying: boolean;
  onRetry: (runId: string) => void;
}

/**
 * The queue/worker log lines of the run on screen, its failure reason when it
 * stopped, and a retry for runs that can be queued again. Nothing renders when
 * the run is healthy and quiet.
 */
export default function RunLogPanel({ run, retrying, onRetry }: RunLogPanelProps) {
  const retryable = run.status === "failed" || run.status === "cancelled";
  if (run.logs.length === 0 && !run.errorMessage && !retryable) return null;

  /** Folded, the block still says what the log amounts to. */
  const summary = run.errorMessage
    ? `${run.status} · ${run.logs.length} lines`
    : `${run.logs.length} log line${run.logs.length === 1 ? "" : "s"}`;

  return (
    <WorkbenchSection
      title="Run log"
      summary={summary}
      padding="px-3.5 py-3"
      bodyClassName="mt-1.5 space-y-2"
    >
      {run.errorMessage ? (
        <p
          role="alert"
          className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-[12px] sm:text-[11px] leading-snug text-destructive"
        >
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{run.errorMessage}</span>
        </p>
      ) : null}

      {run.logs.length > 0 ? (
        <details className="text-[12px] sm:text-[11px]">
          <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
            <ScrollText className="mr-1 inline size-3.5 align-[-2px]" aria-hidden="true" />
            {run.logs.length} log line{run.logs.length === 1 ? "" : "s"}
          </summary>
          <ol className="mt-1.5 max-h-40 space-y-0.5 overflow-auto rounded-md border border-border bg-muted/30 p-2 font-mono text-[11px] sm:text-[10px] leading-snug">
            {run.logs.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ol>
        </details>
      ) : null}

      {retryable ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1.5 text-xs"
          disabled={retrying}
          onClick={() => onRetry(run.id)}
        >
          <RotateCcw className={`size-3.5 ${retrying ? "animate-spin" : ""}`} aria-hidden="true" />
          {retrying ? "Re-queueing…" : "Retry run"}
        </Button>
      ) : null}
    </WorkbenchSection>
  );
}
