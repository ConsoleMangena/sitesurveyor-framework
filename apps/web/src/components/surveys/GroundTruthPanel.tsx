import { useMemo, useState } from "react";

import { FlaskConical, Save } from "lucide-react";

import { Button } from "@/components/ui/button.tsx";

import { WorkbenchSection } from "./WorkbenchSection.tsx";

import {
  coerceGroundTruth,
  confusionMatrix,
  haversineKm,
  parseGroundTruthCsv,
  type GroundTruthPoint,
} from "../../lib/surveys/groundTruth.ts";

import {
  recordSurveyOutcome,
  setSurveyRunGroundTruth,
  type SurveyCategory,
  type SurveyRun,
  type SurveyTarget,
} from "../../lib/repositories/satelliteSurveys.ts";

interface GroundTruthPanelProps {
  run: SurveyRun;
  targets: SurveyTarget[];
  /** Called with the saved points so the page can refresh the run and the report. */
  onSaved: (points: unknown[]) => void;
}

function toCsvLines(points: readonly unknown[]): string {
  return coerceGroundTruth(points)
    .map((point) => `${point.lng},${point.lat},${point.category}${point.label ? `,${point.label}` : ""}`)
    .join("\n");
}

/**
 * Field validation for a finished run: the operator pastes ground-truth points
 * (one "lng,lat,category[,label]" per line), they are saved on the run, and the
 * confusion matrix against the detected targets is shown live — the same matrix
 * the PDF report prints.
 */
export default function GroundTruthPanel({ run, targets, onSaved }: GroundTruthPanelProps) {
  const [text, setText] = useState(() => toCsvLines(run.groundTruth));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recordLedger, setRecordLedger] = useState(true);
  const [ledgerNote, setLedgerNote] = useState<string | null>(null);

  const truth: GroundTruthPoint[] = useMemo(() => {
    const parsed = parseGroundTruthCsv(text);
    return parsed.length > 0 ? parsed : coerceGroundTruth(run.groundTruth);
  }, [text, run.groundTruth]);

  const matrix = useMemo(
    () => (truth.length > 0 && targets.length > 0 ? confusionMatrix(truth, targets) : null),
    [truth, targets],
  );

  async function save() {
    setSaving(true);
    setError(null);
    setSaved(false);
    setLedgerNote(null);
    try {
      const points = parseGroundTruthCsv(text);
      await setSurveyRunGroundTruth(run.id, points);
      setSaved(true);
      onSaved(points);
      // Close the calibration loop: newly saved points also enter the
      // validation ledger as field outcomes (present = observed true,
      // predicted positive = a same-category target within 250 m). Best
      // effort -- a ledger failure must not lose the ground truth itself.
      const existing = JSON.stringify(coerceGroundTruth(run.groundTruth));
      if (recordLedger && JSON.stringify(points) !== existing) {
        const categoryMap: Record<string, SurveyCategory> = {
          water: "water", minerals: "minerals", soil: "soil", soil_land: "soil",
          hazard: "hazard", hazard_safety: "hazard",
        };
        let recorded = 0;
        for (const point of points) {
          const category = categoryMap[point.category];
          if (!category) continue;
          const predictedPositive = targets.some(
            (t) =>
              (t.category === point.category || categoryMap[t.category] === category) &&
              haversineKm(point.lng, point.lat, t.longitude, t.latitude) <= 0.25,
          );
          try {
            await recordSurveyOutcome({
              workspaceId: run.workspaceId,
              category,
              latitude: point.lat,
              longitude: point.lng,
              observed: true,
              kind: "ground_truth_point",
              predictedPositive,
              source: "ground_truth_panel",
              surveyRunId: run.id,
              notes: point.label ?? null,
            });
            recorded += 1;
          } catch {
            // Ledger is advisory here; keep recording the rest.
          }
        }
        if (recorded > 0) {
          setLedgerNote(`${recorded} point(s) recorded in the validation ledger.`);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "The ground truth could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  /** Folded, the block keeps its point count and the accuracy it measured. */
  const summary = `${truth.length} point${truth.length === 1 ? "" : "s"}${
    matrix ? ` · accuracy ${(matrix.accuracy * 100).toFixed(1)}%` : ""
  }`;

  return (
    <WorkbenchSection
      title="Field validation (ground truth)"
      count={truth.length > 0 ? truth.length : undefined}
      summary={summary}
      padding="px-3.5 py-3"
      bodyClassName="mt-1.5 space-y-2"
    >
      <p className="text-[12px] sm:text-[11px] leading-snug text-muted-foreground">
        One field observation per line:{" "}
        <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10.5px]">lng,lat,category[,label]</code>.
        Saved on the run, and the PDF report prints the confusion matrix against the detected targets.
      </p>

      <textarea
        aria-label="Ground truth points, one per line: lng,lat,category,label"
        className="h-24 w-full rounded-md border border-input bg-background p-2 font-mono text-[11px] tabular-nums outline-none focus-visible:ring-[2px] focus-visible:ring-ring/60"
        placeholder={"29.84598,-19.50487,water,Borehole 1"}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setSaved(false);
        }}
      />

      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1.5 text-xs"
          disabled={saving}
          onClick={() => void save()}
        >
          <Save className={`size-3.5 ${saving ? "animate-spin" : ""}`} aria-hidden="true" />
          {saving ? "Saving…" : "Save ground truth"}
        </Button>
        {saved ? (
          <span role="status" className="text-[11px] font-medium text-success">
            Saved — the report will include it.
          </span>
        ) : null}
        <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <input
            type="checkbox"
            checked={recordLedger}
            onChange={(event) => setRecordLedger(event.target.checked)}
          />
          record in validation ledger
        </label>
      </div>
      {ledgerNote ? (
        <p role="status" className="text-[11px] text-muted-foreground">{ledgerNote}</p>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      {matrix ? (
        <div className="overflow-hidden rounded-md border border-border">
          <table className="w-full text-left text-[11px] sm:text-[10.5px]">
            <thead>
              <tr className="border-b border-border bg-muted/40 text-muted-foreground">
                <th className="px-2 py-1.5 font-medium">Actual \ predicted</th>
                {matrix.categories.map((category) => (
                  <th key={category} className="px-2 py-1.5 text-right font-medium">
                    {category}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {matrix.categories.map((category, row) => (
                <tr key={category} className="border-b border-border/60 last:border-0">
                  <td className="px-2 py-1.5 font-medium text-foreground">{category}</td>
                  {matrix.categories.map((_, col) => (
                    <td key={col} className="px-2 py-1.5 text-right tabular-nums">
                      {matrix.matrix[row][col] > 0 ? matrix.matrix[row][col] : ""}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="flex items-center gap-1.5 border-t border-border bg-muted/30 px-2 py-1.5 text-[11px] text-muted-foreground">
            <FlaskConical className="size-3 shrink-0" aria-hidden="true" />
            Accuracy {(matrix.accuracy * 100).toFixed(1)}% · {matrix.matched}/{matrix.total}{" "}
            ground-truth points matched a detected target within 250 m
          </p>
        </div>
      ) : null}
    </WorkbenchSection>
  );
}
