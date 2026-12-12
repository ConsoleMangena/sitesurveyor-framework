import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRightLeft, Loader2, MapPin, TrendingDown, TrendingUp } from "lucide-react";

import { useAsyncAction } from "../../hooks/useAsyncAction.ts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { WorkbenchSection } from "./WorkbenchSection.tsx";
import {
  getSurveyRunDetail,
  type SurveyRun,
  type SurveyRunDetail,
} from "../../lib/repositories/satelliteSurveys.ts";
import {
  summarizeChange,
  type ChangeSummary,
} from "../../lib/surveys/changeDetection.ts";

import { createNotification } from "../../lib/repositories/notifications.ts";
import { getCurrentUser } from "../../lib/auth/session.ts";
import { cn } from "@/lib/utils.ts";

interface ChangeDetectionPanelProps {
  /** All runs in scope; only succeeded runs can be compared. */
  runs: SurveyRun[];
}

function runLabel(run: SurveyRun): string {
  const when = run.completedAt ?? run.createdAt;
  const date = new Date(when).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${run.clientName || "Survey"} · ${date}`;
}

/**
 * The workbench's Compare tab: pick a baseline and a current run over the same
 * area and read what changed — score deltas per category, targets that
 * appeared or disappeared, and commodity-screen flips. All computation is in
 * lib/surveys/changeDetection.ts; this component only loads the two run
 * details and renders the summary.
 */
export default function ChangeDetectionPanel({ runs }: ChangeDetectionPanelProps) {
  const comparable = useMemo(
    () =>
      runs
        .filter((run) => run.status === "succeeded" && run.result)
        .sort((a, b) => new Date(b.completedAt ?? b.createdAt).getTime() - new Date(a.completedAt ?? a.createdAt).getTime()),
    [runs],
  );

  const [baselineId, setBaselineId] = useState<string | null>(null);
  const [currentId, setCurrentId] = useState<string | null>(null);

  // Default to the two most recent succeeded runs (derived, no effect needed).
  const effectiveBaseline = baselineId ?? comparable[1]?.id ?? comparable[0]?.id ?? null;
  const effectiveCurrent = currentId ?? comparable[0]?.id ?? null;

  const [baselineDetail, setBaselineDetail] = useState<SurveyRunDetail | null>(null);
  const [currentDetail, setCurrentDetail] = useState<SurveyRunDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!effectiveBaseline || !effectiveCurrent) return;
    setLoading(true);
    setError(null);
    try {
      const [b, c] = await Promise.all([
        getSurveyRunDetail(effectiveBaseline),
        getSurveyRunDetail(effectiveCurrent),
      ]);
      setBaselineDetail(b);
      setCurrentDetail(c);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load the two runs.");
    } finally {
      setLoading(false);
    }
  }, [effectiveBaseline, effectiveCurrent]);

  useAsyncAction(load, [load]);

  const summary: ChangeSummary | null = useMemo(() => {
    if (!baselineDetail || !currentDetail) return null;
    return summarizeChange(
      { result: baselineDetail.run.result },
      { result: currentDetail.run.result },
      baselineDetail.targets,
      currentDetail.targets,
    );
  }, [baselineDetail, currentDetail]);

  // Change alert: when the share of targets that appeared or disappeared crosses the
  // reader's threshold, one notification is raised per compared pair (the daily digest
  // carries it from there). Notifications must never break the panel, so failures are
  // swallowed here.
  const [threshold, setThreshold] = useState(10);
  const notifiedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!summary) return;
    const changed = summary.targets.appeared.length + summary.targets.disappeared.length;
    const total = summary.targets.persisted + changed;
    if (total === 0) return;
    const pct = (changed / total) * 100;
    const key = `${effectiveBaseline}->${effectiveCurrent}`;
    if (pct < threshold || notifiedFor.current === key) return;
    const workspaceId = runs[0]?.workspaceId;
    if (!workspaceId) return;
    notifiedFor.current = key;
    void (async () => {
      try {
        const user = await getCurrentUser();
        if (!user) return;
        await createNotification({
          workspaceId,
          userId: user.id,
          title: `Change alert: ${pct.toFixed(0)}% of targets changed (threshold ${threshold}%)`,
          body:
            `${changed} of ${total} targets appeared or disappeared between the baseline and current runs over this area. ` +
            "Open Earth Observation → Contents → Compare runs to inspect the differences.",
          metadata: {
            type: "survey_change",
            view: "satellite",
            baseline: effectiveBaseline,
            current: effectiveCurrent,
            pct: Math.round(pct),
            threshold,
          },
        });
      } catch {
        // A failed notification must not break the comparison on screen.
      }
    })();
  }, [summary, threshold, effectiveBaseline, effectiveCurrent, runs]);

  if (comparable.length < 2) {
    return (
      <WorkbenchSection
        title="Compare runs"
        summary="needs two completed runs"
        padding="px-3.5 py-3"
      >
        <p className="mt-1.5 text-[12.5px] sm:text-[11.5px] leading-snug text-muted-foreground">
          Change detection needs two completed surveys over the same area. Queue a second run to
          compare against the first.
        </p>
      </WorkbenchSection>
    );
  }

  return (
    <WorkbenchSection
      title="Compare runs"
      count={comparable.length}
      summary={summary ? summary.headline : "one run has no result yet"}
      padding="px-3.5 py-3"
      bodyClassName="mt-1.5 space-y-3"
    >
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1.5">
        <Select value={effectiveBaseline ?? undefined} onValueChange={setBaselineId}>
          <SelectTrigger aria-label="Baseline run" className="h-8 text-xs">
            <SelectValue placeholder="Baseline" />
          </SelectTrigger>
          <SelectContent>
            {comparable.map((run) => (
              <SelectItem key={run.id} value={run.id} className="text-xs">
                {runLabel(run)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <ArrowRightLeft className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <Select value={effectiveCurrent ?? undefined} onValueChange={setCurrentId}>
          <SelectTrigger aria-label="Current run" className="h-8 text-xs">
            <SelectValue placeholder="Current" />
          </SelectTrigger>
          <SelectContent>
            {comparable.map((run) => (
              <SelectItem key={run.id} value={run.id} className="text-xs">
                {runLabel(run)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex items-center gap-2">
        <label htmlFor="change-threshold" className="text-[11px] font-medium text-muted-foreground">
          Alert when changed targets reach
        </label>
        <input
          id="change-threshold"
          type="number"
          min={1}
          max={100}
          value={threshold}
          onChange={(event) => setThreshold(Math.max(1, Math.min(100, Number(event.target.value) || 1)))}
          className="h-7 w-16 rounded-md border border-input bg-background px-1.5 text-center text-xs tabular-nums outline-none focus-visible:ring-[2px] focus-visible:ring-ring/60"
        />
        <span className="text-[11px] text-muted-foreground">% — raises a notification</span>
      </div>

      {loading ? (
        <div className="space-y-1.5" aria-busy="true" aria-label="Comparing runs">
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-6 w-full" />
        </div>
      ) : error ? (
        <p role="alert" className="text-xs text-destructive">{error}</p>
      ) : !summary ? (
        <p className="text-[12.5px] sm:text-[11.5px] text-muted-foreground">
          One of the two runs has no published result yet.
        </p>
      ) : (
        <div className="space-y-3">
          <p className="rounded-md border border-border bg-muted/40 px-2.5 py-2 text-[12.5px] sm:text-[11.5px] leading-snug text-foreground">
            {summary.headline}
          </p>

          <div className="overflow-hidden rounded-md border border-border">
            <table className="w-full text-left text-[12px] sm:text-[11px]">
              <thead>
                <tr className="border-b border-border bg-muted/40 text-muted-foreground">
                  <th className="px-2 py-1.5 font-medium">Category</th>
                  <th className="px-2 py-1.5 text-right font-medium">Before</th>
                  <th className="px-2 py-1.5 text-right font-medium">After</th>
                  <th className="px-2 py-1.5 text-right font-medium">Δ</th>
                </tr>
              </thead>
              <tbody>
                {summary.scores.map((row) => (
                  <tr key={row.category} className="border-b border-border/60 last:border-0">
                    <td className="px-2 py-1.5 text-foreground">{row.label}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums text-muted-foreground">
                      {row.before ?? "—"}
                    </td>
                    <td className="px-2 py-1.5 text-right tabular-nums text-muted-foreground">
                      {row.after ?? "—"}
                    </td>
                    <td className="px-2 py-1.5 text-right tabular-nums">
                      {row.delta === null ? (
                        <span className="text-muted-foreground">—</span>
                      ) : (
                        <span
                          className={cn(
                            "inline-flex items-center gap-0.5 font-medium",
                            row.delta > 0 && "text-warning",
                            row.delta < 0 && "text-success",
                          )}
                        >
                          {row.delta > 0 ? (
                            <TrendingUp className="size-3" aria-hidden="true" />
                          ) : row.delta < 0 ? (
                            <TrendingDown className="size-3" aria-hidden="true" />
                          ) : null}
                          {row.delta > 0 ? `+${row.delta}` : `${row.delta}`}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {summary.waterNote ? (
            <p className="text-[12px] sm:text-[11px] text-muted-foreground">{summary.waterNote}</p>
          ) : null}

          {summary.targets.appeared.length > 0 || summary.targets.disappeared.length > 0 ? (
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Targets ({summary.targets.persisted} persisted)
              </p>
              {summary.targets.appeared.map((t) => (
                <p key={t.id} className="flex items-center gap-1.5 text-[12px] sm:text-[11px] text-warning">
                  <MapPin className="size-3 shrink-0" aria-hidden="true" />
                  New: {t.readout ?? `${t.latitude.toFixed(5)}, ${t.longitude.toFixed(5)}`} ({t.category})
                </p>
              ))}
              {summary.targets.disappeared.map((t) => (
                <p key={t.id} className="flex items-center gap-1.5 text-[12px] sm:text-[11px] text-muted-foreground line-through">
                  <MapPin className="size-3 shrink-0" aria-hidden="true" />
                  Gone: {t.readout ?? `${t.latitude.toFixed(5)}, ${t.longitude.toFixed(5)}`} ({t.category})
                </p>
              ))}
            </div>
          ) : null}

          {summary.commodities.filter((c) => c.beforeIndicated !== c.afterIndicated).length > 0 ? (
            <div className="space-y-1">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Commodity screen flips
              </p>
              {summary.commodities
                .filter((c) => c.beforeIndicated !== c.afterIndicated)
                .map((c) => (
                  <Badge key={c.key} variant={c.afterIndicated ? "default" : "outline"} className="text-[10px]">
                    {c.name}: {c.afterIndicated ? "now indicated" : "no longer indicated"}
                  </Badge>
                ))}
            </div>
          ) : null}
        </div>
      )}
      {loading ? <Loader2 className="sr-only" aria-hidden="true" /> : null}
    </WorkbenchSection>
  );
}
