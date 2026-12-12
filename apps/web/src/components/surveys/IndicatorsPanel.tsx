import type { SurveyScore } from "../../lib/repositories/satelliteSurveys.ts";
import { CATEGORY_LABELS } from "../../lib/surveys/labels.ts";
import type { DossierCategory } from "../../lib/surveys/labels.ts";
import {
  BAND_LABELS,
  CATEGORY_COLORS,
  DOSSIER_ORDER,
  bandFor,
  meterWidth,
  scoreValueText,
} from "../../lib/surveys/workbench.ts";
import { WorkbenchSection } from "./WorkbenchSection.tsx";

/** The domain scores. Only the category selected for the job is displayed. */
export default function IndicatorsPanel({
  scores,
  note,
  activeDossierCategory,
}: {
  scores: SurveyScore[];
  note: string;
  activeDossierCategory?: DossierCategory;
}) {
  const byCategory = new Map(scores.map((score) => [score.category, score]));
  const categoriesToShow: DossierCategory[] = activeDossierCategory
    ? [activeDossierCategory]
    : DOSSIER_ORDER;

  const scored = categoriesToShow.filter(
    (category) => byCategory.get(category)?.score !== null && byCategory.get(category)?.score !== undefined,
  ).length;

  /** Folded, the block keeps stating the score it exists to report. */
  const summary = categoriesToShow
    .map((category) => {
      const entry = byCategory.get(category);
      const band = bandFor(entry?.score ?? null);
      return `${CATEGORY_LABELS[category].name} ${scoreValueText(entry?.score ?? null)}${band ? ` ${BAND_LABELS[band]}` : ""}`;
    })
    .join(" · ");

  return (
    <WorkbenchSection
      title="Indicators"
      count={`${scored} / ${categoriesToShow.length}`}
      summary={summary}
    >
      {note ? (
        <p className="mt-1.5 text-[12.5px] sm:text-[11.5px] leading-snug text-muted-foreground">{note}</p>
      ) : null}

      <div aria-live="polite" className="mt-2.5 grid gap-2">
        {categoriesToShow.map((category) => (
          <Indicator
            key={category}
            category={category}
            score={byCategory.get(category)?.score ?? null}
            klass={byCategory.get(category)?.klass ?? null}
            label={byCategory.get(category)?.label ?? CATEGORY_LABELS[category].name}
          />
        ))}
      </div>
    </WorkbenchSection>
  );
}

function Indicator({
  category,
  score,
  klass,
  label,
}: {
  category: DossierCategory;
  score: number | null;
  klass: string | null;
  label: string;
}) {
  const band = bandFor(score);
  const color = CATEGORY_COLORS[category];
  return (
    <article className="min-w-0 rounded-lg border border-input bg-card px-2.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="sw-accent-swatch" style={{ background: color }} aria-hidden="true" />
          <span className="truncate text-[12.5px] sm:text-[11.5px] font-semibold text-muted-foreground">{label}</span>
        </span>
        <span className={`sw-band sw-band--${band ?? "none"}`}>
          {klass ?? (band ? BAND_LABELS[band] : "Not run")}
        </span>
      </div>
      <p className="sw-mono mt-1 text-[19px] leading-none font-semibold tabular-nums">
        {scoreValueText(score)}
        <span className="ml-0.5 text-[12px] sm:text-[11px] font-normal text-muted-foreground">/100</span>
      </p>
      <div className="sw-meter mt-2">
        <span style={{ width: meterWidth(score), background: color }} />
      </div>
    </article>
  );
}
