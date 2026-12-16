/**
 * The METHODS view: the catalogue of ready-made analyses the engine provides.
 *
 * A method is data, not a code path. The engine names the criteria, the weights
 * that combine them and the constraints that cut the surface, and this panel is
 * the operator's read of that card before a run. Two rules shape it. Nothing
 * here fetches: the plan says what the workspace already holds, and the Run view
 * is where a missing input is acquired. And the limitations sit last, directly
 * above Run, because they are the sentence the operator has to have read by the
 * time a "screening" surface lands on the map and looks like a finding.
 *
 * It takes no props: like every other sidebar view it reads the workbench store
 * directly, so the sidebar can mount it without threading engine state through.
 */

import {
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Copy,
  Download,
  Loader2,
  Play,
  RotateCcw,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { fetchRequest, isFetchLayer, opticalSourceOf } from "./fetchSelection";
import type {
  MethodCatalogue,
  MethodDetail,
  MethodNeeds,
  MethodPlan,
  MethodRunResult,
  MethodSpreadSummary,
  MethodSummary,
} from "./engineApi";
import { NO_AOI_MESSAGE, useWorkbenchStore } from "./workbench-store";
import { keyWords, preparationFor, type RequirementPreparation } from "./requirementPrep";

/**
 * How far a weight set may miss 1 before the run is refused.
 *
 * The engine's run handler applies this same 0.01 (a method whose weights do not
 * add up is a different method, and it answers 400 to say so), so the panel uses
 * that bound rather than a stricter one of its own: a total the panel accepts
 * must never be one the engine rejects.
 */
const WEIGHT_SUM_TOLERANCE = 0.01;

/** The needs, in the order the engine's `MethodNeeds` introduces them. */
const NEED_ROWS: Array<{
  key: "dem" | "landcover" | "optical" | "composite";
  label: string;
}> = [
  { key: "dem", label: "Elevation (DEM)" },
  { key: "landcover", label: "Land cover" },
  { key: "optical", label: "Optical imagery" },
  { key: "composite", label: "Composite" },
];

/** The engine's message, or something true about a failure that carried none. */
function reasonOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

/** An emptied number input is missing, not zero — the same rule the Run view uses. */
function fieldNumber(value: string): number {
  return value.trim() === "" ? Number.NaN : Number(value);
}

/** One need as the operator reads it: a product name, or the products that will do. */
function needValue(
  needs: MethodNeeds,
  key: (typeof NEED_ROWS)[number]["key"],
): string {
  const value = needs[key];
  return Array.isArray(value) ? value.join(", ") : (value ?? "");
}

/** Keys whose words are acronyms, so a row does not read "Ndvi". */
const ACRONYMS = new Set(["ndvi", "ndwi", "ndbi", "dem", "aoi", "s2", "chirps"]);

/**
 * A requirement's key as a heading: `lineament_density` is "Lineament density",
 * `ndvi` is "NDVI". The label underneath says what the file is for; this says
 * what it is.
 */
function requirementTitle(key: string | null | undefined): string {
  const [first, ...rest] = keyWords(key ?? "");
  if (!first) return "Prepared layer";
  const head = ACRONYMS.has(first) ? first.toUpperCase() : first.charAt(0).toUpperCase() + first.slice(1);
  return [head, ...rest].join(" ");
}

/**
 * A total that cannot be read is not zero.
 *
 * An emptied field makes the sum unknowable, and an unknowable total must never
 * pass for a valid one — it is NaN here so every comparison against 1 fails.
 */
function weightTotal(weights: Record<string, number>): number {
  let total = 0;
  for (const weight of Object.values(weights)) {
    if (!Number.isFinite(weight)) return Number.NaN;
    total += weight;
  }
  return total;
}

/** The criteria the operator has changed, in the method's own order. */
function editedKeys(
  draft: Record<string, number>,
  methodWeights: Record<string, number>,
): string[] {
  return Object.keys(methodWeights).filter((key) => draft[key] !== methodWeights[key]);
}

/**
 * The weight rows, in the method's criterion order.
 *
 * `weights` is a JSON object, so its key order is whatever the engine serialised
 * — Rust writes a BTreeMap alphabetically. Reading them in criterion order keeps
 * the weights next to the criteria they belong to on the card.
 */
function weightKeys(detail: MethodDetail): string[] {
  const fromCriteria = detail.criteria
    .map((criterion) => criterion.key)
    .filter((key) => key in detail.weights);
  // A weighted key the card does not describe is shown rather than hidden: the
  // operator can see an engine disagreeing with itself, instead of losing a row.
  const unexplained = Object.keys(detail.weights).filter(
    (key) => !fromCriteria.includes(key),
  );
  return [...fromCriteria, ...unexplained];
}

/**
 * The sensitivity band, in one line.
 *
 * Three places, like the score line the band is read against: a standard
 * deviation rounded to two would turn a small band into "0.00" and read as no
 * sensitivity at all, which is the one answer this number must never give when
 * the surface did move.
 */
function spreadLine(spread: MethodSpreadSummary): string {
  return (
    `spread ${spread.min.toFixed(3)}–${spread.max.toFixed(3)} · ` +
    `mean ${spread.mean.toFixed(3)} over ${spread.perturbed} weight sets`
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <h4 className="pb-1 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
      {children}
    </h4>
  );
}

/**
 * Present, missing, or not mentioned by the plan.
 *
 * The word travels with the icon: colour alone would be the only clue for a
 * colour-blind operator, and "missing" is the one state that has to be read.
 */
function PresenceMark({ present }: { present?: boolean | null }) {
  if (present === undefined || present === null) {
    return (
      <span
        title="The engine's plan does not mention this input"
        className="shrink-0 text-[9px] tracking-wider text-muted-foreground uppercase"
      >
        unplanned
      </span>
    );
  }
  const Icon = present ? Check : X;
  return (
    <span
      className={cn(
        "flex shrink-0 items-center gap-0.5 text-[9px] tracking-wider uppercase",
        present
          ? "text-green-600 dark:text-green-400"
          : "text-amber-600 dark:text-amber-400",
      )}
    >
      <Icon className="size-3" aria-hidden="true" />
      {present ? "present" : "missing"}
    </span>
  );
}

function MethodRow({
  method,
  onSelect,
}: {
  method: MethodSummary;
  onSelect: (id: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelect(method.id)}
      className="group flex w-full items-start gap-1.5 px-2 py-1.5 text-left hover:bg-accent"
    >
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-1.5">
          <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-foreground">
            {method.title}
          </span>
          <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
            {method.criterionCount} criteria
          </span>
        </span>
        <span className="line-clamp-2 block text-[10px] leading-snug text-muted-foreground">
          {method.summary}
        </span>
      </span>
      {/* The row opens a card, and the chevron is what says so: without it a
          row of text under a domain heading reads as a label. */}
      <ChevronRight
        className="mt-0.5 size-3 shrink-0 text-muted-foreground/60 group-hover:text-foreground"
        aria-hidden="true"
      />
    </button>
  );
}

function CatalogueView({
  catalogue,
  error,
  loading,
  onRetry,
  onSelect,
}: {
  catalogue: MethodCatalogue | null;
  error: string | null;
  loading: boolean;
  onRetry: () => void;
  onSelect: (id: string) => void;
}) {
  if (error) {
    return (
      <div role="alert" className="space-y-1.5 rounded bg-red-500/10 px-2 py-1.5">
        {/* The engine's own words: it is the only one that knows what it minded. */}
        <p className="font-mono text-[10px] leading-snug break-words text-red-600 dark:text-red-400">
          {error}
        </p>
        <button
          type="button"
          onClick={onRetry}
          className="rounded border border-border px-2 py-1 text-[11px] hover:bg-accent"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!catalogue) {
    // Only while a request is actually out: an engine that never answers must
    // not leave a spinner turning on its own.
    if (!loading) return null;
    return (
      <p className="flex items-center gap-1.5 px-0.5 py-1 text-[10px] text-muted-foreground">
        <Loader2 className="size-3 animate-spin" aria-hidden="true" />
        Reading the engine's catalogue…
      </p>
    );
  }

  if (catalogue.domains.length === 0) {
    return (
      <p className="px-0.5 py-1 text-[10px] text-muted-foreground">
        This engine lists no methods.
      </p>
    );
  }

  return (
    <div className="space-y-2.5">
      {catalogue.domains.map((group) => (
        <div key={group.domain}>
          <h3 className="flex items-baseline gap-1.5 px-0.5 pb-1 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
            {group.label}
            {/* Decorative: it counts the rows below, and folding it into the
                heading's name would rename "Water" to "Water 2". */}
            <span
              aria-hidden="true"
              className="font-mono text-[9px] font-normal tracking-normal text-muted-foreground/70"
            >
              {group.methods.length}
            </span>
          </h3>
          <ul className="divide-y divide-border overflow-hidden rounded border border-border">
            {group.methods.map((method) => (
              <li key={method.id}>
                <MethodRow method={method} onSelect={onSelect} />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

interface MethodCardProps {
  detail: MethodDetail;
  plan: MethodPlan | null;
  weights: Record<string, number>;
  edited: string[];
  total: number;
  blockers: string[];
  running: boolean;
  runError: string | null;
  result: MethodRunResult | null;
  /** True when the operator asked this run for the weights-sensitivity band. */
  spread: boolean;
  /** True when the band's file is the path on the clipboard. */
  spreadCopied: boolean;
  /** The sources the plan says are absent and the engine can go and get. */
  fetchTargets: string[];
  fetching: boolean;
  /** Why the fetch cannot be offered, when it cannot. */
  fetchBlocked: string | null;
  /** What the plan still said was absent after the last fetch. */
  stillMissing: string[] | null;
  /** True while a requirement is being computed and placed. */
  preparing: boolean;
  /** Why a preparation cannot be offered, when it cannot. */
  prepareBlocked: string | null;
  /** The last preparation's failure, in the engine's words. */
  prepareError: string | null;
  onFetch: () => void;
  onPrepare: (preparation: RequirementPreparation) => void;
  onBack: () => void;
  onWeight: (key: string, value: number) => void;
  onResetWeights: () => void;
  onRun: () => void;
  onSpreadChange: (asked: boolean) => void;
  onCopySpread: () => void;
}

function MethodCard({
  detail,
  plan,
  weights,
  edited,
  total,
  blockers,
  running,
  runError,
  result,
  spread,
  spreadCopied,
  fetchTargets,
  fetching,
  fetchBlocked,
  stillMissing,
  preparing,
  prepareBlocked,
  prepareError,
  onFetch,
  onPrepare,
  onBack,
  onWeight,
  onResetWeights,
  onRun,
  onSpreadChange,
  onCopySpread,
}: MethodCardProps) {
  const needsRows = NEED_ROWS.map((row) => ({
    ...row,
    value: needValue(detail.needs, row.key),
  })).filter((row) => row.value !== "");
  const requirements = plan?.requires ?? [];
  // An engine that plans inputs but not constraints would leave the operator
  // blind to conditions the method still applies, so the card's own list stands
  // in — marked "unplanned" rather than guessed present or missing.
  const constraintRows = plan?.constraints.length
    ? plan.constraints
    : detail.constraints.map((constraint) => ({
        ...constraint,
        present: null,
        layer: null,
      }));
  const weightsAddUp =
    Number.isFinite(total) && Math.abs(total - 1) <= WEIGHT_SUM_TOLERANCE;
  const missingMasks = constraintRows.filter((row) => row.present === false).length;

  return (
    <>
      {/* The card scrolls; the run bar below does not. A rail this narrow cannot
          keep a Run button visible under five sections of prose, and the button
          is the reason the card was opened. */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Back to the method catalogue"
            title="Back to the method catalogue"
            onClick={onBack}
            className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <ChevronLeft className="size-3.5" aria-hidden="true" />
          </button>
          <h3
            className="min-w-0 flex-1 truncate text-[11px] font-semibold text-foreground"
            title={detail.title}
          >
            {detail.title}
          </h3>
          <span className="shrink-0 rounded bg-muted px-1 py-px font-mono text-[9px] text-muted-foreground">
            v{detail.version}
          </span>
        </div>

        <p className="text-[10px] leading-snug text-muted-foreground">{detail.summary}</p>

        <section>
          <SectionLabel>Needs</SectionLabel>
          <ul className="divide-y divide-border overflow-hidden rounded border border-border">
            {needsRows.map((row) => {
              const input = plan?.inputs.find((entry) => entry.key === row.key);
              return (
                <li key={row.key} className="flex items-start gap-1.5 px-2 py-1.5">
                  <PresenceMark present={input?.present} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[10px] text-foreground">{row.label}</span>
                    {/* The layer is where the plan found it — the answer to
                        "but which file will it read?". */}
                    {/* Both halves matter: the product is what to fetch, the
                        layer is what the plan actually found. */}
                    <span
                      className="block truncate font-mono text-[10px] text-muted-foreground"
                      title={`${row.value}${input?.layer ? ` · ${input.layer}` : ""}`}
                    >
                      {row.value}
                      {input?.layer ? ` · ${input.layer}` : ""}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>

          {/* The whole point of naming what is missing is being able to go and
              get it: one button for everything this engine can fetch, which is
              exactly the sources the plan resolved (dem, land cover, imagery).
              A prepared layer no provider serves is not offered here -- the
              limitations say so, and the note below says which one stayed. */}
          {fetchTargets.length ? (
            <div className="mt-1 space-y-1">
              <button
                type="button"
                onClick={onFetch}
                disabled={fetching || fetchBlocked !== null}
                title={
                  fetchBlocked ??
                  `Fetch ${fetchTargets.join(", ")} from the engine's providers`
                }
                className="flex w-full items-center justify-center gap-1.5 rounded border border-border px-2 py-1.5 text-[11px] hover:bg-accent disabled:opacity-50"
              >
                {fetching ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="size-3.5" aria-hidden="true" />
                )}
                {fetching ? "Fetching…" : `Fetch ${fetchTargets.join(", ")}`}
              </button>
              {fetchBlocked ? (
                <p className="text-[10px] leading-snug text-muted-foreground">
                  {fetchBlocked}
                </p>
              ) : null}
            </div>
          ) : null}

          {stillMissing && stillMissing.length ? (
            <p className="mt-1 text-[10px] leading-snug text-amber-600 dark:text-amber-400">
              Fetched, and still missing: {stillMissing.join(", ")} — that one is a
              layer the engine does not compute, so it has to be prepared.
            </p>
          ) : null}

          {prepareError ? (
            <p
              role="alert"
              className="mt-1 rounded bg-red-500/10 px-1.5 py-1 font-mono text-[10px] leading-snug break-words text-red-600 dark:text-red-400"
            >
              {prepareError}
            </p>
          ) : null}

          {/* Evidence the engine cannot derive. It lives in `data/external`, so
              the plan can now say whether it is there — and where the engine can
              make the product itself (rainfall, NDVI), the row offers to. */}
          {requirements.length ? (
            <ul className="mt-1 divide-y divide-border overflow-hidden rounded border border-border">
              {requirements.map((entry) => {
                const preparation =
                  entry.present || !entry.key ? null : preparationFor(entry.key);
                return (
                  <li key={entry.key || entry.label} className="px-2 py-1.5">
                    <div className="flex items-start gap-1.5">
                      <PresenceMark present={entry.present} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-1">
                          <span
                            className="min-w-0 flex-1 truncate text-[10px] font-medium text-foreground"
                            title={entry.key}
                          >
                            {requirementTitle(entry.key)}
                          </span>
                          <span
                            className={cn(
                              "shrink-0 text-[9px] tracking-wide uppercase",
                              entry.present
                                ? "text-muted-foreground"
                                : "text-amber-600 dark:text-amber-400",
                            )}
                          >
                            {entry.present ? "prepared" : "not prepared"}
                          </span>
                        </span>
                        <span className="mt-0.5 block text-[10px] leading-snug text-muted-foreground">
                          {entry.label}
                        </span>
                        {entry.layer ? (
                          <span
                            className="mt-0.5 block truncate font-mono text-[10px] text-muted-foreground"
                            title={entry.layer}
                          >
                            {entry.layer}
                          </span>
                        ) : null}
                        {preparation ? (
                          <button
                            type="button"
                            onClick={() => onPrepare(preparation)}
                            disabled={preparing || prepareBlocked !== null}
                            title={
                              prepareBlocked ??
                              `${preparation.action}, then copy it into ${preparation.into}`
                            }
                            className="mt-1 flex w-full items-center justify-center gap-1.5 rounded border border-border px-2 py-1 text-[11px] hover:bg-accent disabled:opacity-50"
                          >
                            {preparing ? (
                              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Download className="size-3.5" aria-hidden="true" />
                            )}
                            {preparing ? "Preparing…" : preparation.action}
                          </button>
                        ) : null}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </section>

        <section>
          <div className="flex items-baseline gap-1.5 pb-1">
            <SectionLabel>Constraints</SectionLabel>
            {/* A count, not a paragraph: the row already names the mask and what
                it cuts, and a missing one is the only thing to shout about. */}
            {missingMasks ? (
              <span className="ms-auto text-[9px] tracking-wider text-amber-600 uppercase dark:text-amber-400">
                {missingMasks} missing
              </span>
            ) : null}
          </div>
          <ul className="divide-y divide-border overflow-hidden rounded border border-border">
            {constraintRows.map((row) => {
              const cut = detail.constraints.find(
                (constraint) => constraint.name === row.name,
              )?.exclude;
              return (
                <li key={row.name} className="flex items-start gap-1.5 px-2 py-1.5">
                  <PresenceMark present={row.present} />
                  <span className="min-w-0 flex-1">
                    <span
                      className="block truncate text-[10px] text-foreground"
                      title={row.name}
                    >
                      {row.name}
                    </span>
                    <span
                      className="block truncate font-mono text-[10px] text-muted-foreground"
                      title={row.layer ?? row.source}
                    >
                      {row.layer ?? row.source}
                    </span>
                    {/* What the mask actually removes, when the method says: a
                        class list is the only way to check an exclusion. */}
                    {cut && cut.length ? (
                      <span className="block truncate text-[10px] text-muted-foreground">
                        cuts class {cut.join(", ")}
                      </span>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>

        <section>
          <div className="flex items-center gap-1 pb-1">
            <h4 className="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
              Advanced
            </h4>
            <span
              className={cn(
                "ms-auto font-mono text-[10px]",
                weightsAddUp
                  ? "text-muted-foreground"
                  : "text-amber-600 dark:text-amber-400",
              )}
              title="A method's weights must sum to 1; the engine refuses a set that does not."
            >
              sum {Number.isFinite(total) ? total.toFixed(3) : "—"}
            </span>
            <button
              type="button"
              aria-label="Reset the weights to the method's own"
              title="Reset the weights to the method's own"
              onClick={onResetWeights}
              disabled={edited.length === 0}
              className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent"
            >
              <RotateCcw className="size-3" aria-hidden="true" />
            </button>
          </div>
          <ul className="divide-y divide-border overflow-hidden rounded border border-border">
            {weightKeys(detail).map((key) => {
              const value = weights[key];
              const changed = edited.includes(key);
              return (
                <li key={key}>
                  <label className="flex items-center gap-1.5 px-2 py-1">
                    <span
                      className="min-w-0 flex-1 truncate font-mono text-[10px] text-foreground"
                      title={key}
                    >
                      {key}
                    </span>
                    {changed ? (
                      <span className="shrink-0 text-[9px] tracking-wider text-primary uppercase">
                        edited
                      </span>
                    ) : null}
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      max="1"
                      aria-label={`Weight for ${key}`}
                      value={Number.isFinite(value) ? value : ""}
                      onChange={(event) => onWeight(key, fieldNumber(event.target.value))}
                      className={cn(
                        "w-14 shrink-0 rounded border bg-background px-1 py-0.5 text-right font-mono text-[10px]",
                        changed ? "border-primary/40" : "border-border",
                      )}
                    />
                  </label>
                </li>
              );
            })}
          </ul>
        </section>

        <section>
          <SectionLabel>Limitations</SectionLabel>
          {/* Last thing above Run on purpose: this is what the surface is not. */}
          <p className="rounded border border-border bg-muted/40 px-2 py-1.5 text-[10px] leading-relaxed text-foreground">
            {detail.limitations}
          </p>
        </section>
      </div>

      <div className="shrink-0 space-y-1.5 border-t border-border bg-background p-2">
        {blockers.length ? (
          <ul className="space-y-0.5">
            {blockers.map((blocker) => (
              <li
                key={blocker}
                className="text-[10px] leading-snug text-amber-600 dark:text-amber-400"
              >
                {blocker}
              </li>
            ))}
          </ul>
        ) : null}

        {runError ? (
          <p
            role="alert"
            className="rounded bg-red-500/10 px-2 py-1 font-mono text-[10px] leading-snug break-words text-red-600 dark:text-red-400"
          >
            {runError}
          </p>
        ) : null}

        {/* Asked for, never assumed: the band is a second pass over the grid and
            a second file, and a run that does not ask for it writes exactly what
            it wrote before this option existed. */}
        <div className="space-y-0.5">
          <label className="flex items-center gap-1.5 text-[11px] text-foreground">
            <input
              type="checkbox"
              checked={spread}
              onChange={(event) => onSpreadChange(event.target.checked)}
              className="size-3 shrink-0 accent-primary"
            />
            Weights sensitivity
          </label>
          <p className="text-[10px] leading-snug text-muted-foreground">
            Nudges each weight by a tenth and reports how far the surface moves — a
            sensitivity band, not a confidence interval.
          </p>
        </div>

        <button
          type="button"
          onClick={onRun}
          disabled={running || blockers.length > 0}
          title={blockers.length ? blockers.join(" ") : `Run ${detail.title}`}
          className="flex w-full items-center justify-center gap-1.5 rounded bg-primary px-2 py-1.5 text-[11px] font-semibold text-primary-foreground disabled:opacity-50"
        >
          {running ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Play className="size-3.5" aria-hidden="true" />
          )}
          {/* A run in flight is its own reason for a dead button, and the label
              has to carry it: the spinner alone does not say "wait". */}
          {running ? "Running…" : "Run method"}
        </button>

        {result ? (
          <div className="space-y-0.5 rounded border border-border bg-muted/30 px-2 py-1.5">
            <p className="font-mono text-[10px] break-all text-foreground">
              {result.output}
            </p>
            <p className="font-mono text-[10px] text-muted-foreground">
              scores {result.scores.min.toFixed(3)}–{result.scores.max.toFixed(3)} ·
              mean {result.scores.mean.toFixed(3)}
            </p>
            <p className="text-[10px] text-muted-foreground">
              {result.scores.scored} pixels scored · {result.scores.excluded} excluded
              {/* Named only when it happened: a hole in a criterion is the one
                  count an operator should not have to infer from the map. */}
              {result.scores.absent
                ? ` · ${result.scores.absent} with no evidence`
                : ""}
            </p>
            <p
              className="font-mono text-[10px] break-all text-muted-foreground"
              title="The JSON written beside the raster: this run's weights, inputs and versions"
            >
              {result.sidecar}
            </p>
            {/* Only when the engine answered with a band. An engine that
                predates the option says nothing about one, and an empty box
                would read as a band of no spread — which is a claim, not a
                blank. */}
            {result.spread ? (
              <div className="space-y-0.5 border-t border-border pt-1">
                <p className="font-mono text-[10px] text-foreground">
                  {spreadLine(result.spread)}
                </p>
                {result.spreadOutput ? (
                  <>
                    <p className="text-[10px] leading-snug text-muted-foreground">
                      The standard deviation of the surface across those weight sets,
                      written to{" "}
                      <span className="font-mono break-all text-foreground/80">
                        {result.spreadOutput}
                      </span>
                      .
                    </p>
                    <button
                      type="button"
                      aria-label="Copy the spread path"
                      title={`Copy ${result.spreadOutput}`}
                      onClick={onCopySpread}
                      className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent"
                    >
                      {spreadCopied ? (
                        <ClipboardCheck className="size-3" aria-hidden="true" />
                      ) : (
                        <Copy className="size-3" aria-hidden="true" />
                      )}
                      {spreadCopied ? "Copied" : "Copy path"}
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  );
}

/**
 * A job this card started, and what has to happen when it lands.
 *
 * A fetch only needs the plan re-read. A preparation also has to move the
 * product the job wrote — into `data/external`, where a method reads prepared
 * evidence — before the plan is worth reading again.
 */
interface PendingJob {
  jobId: string;
  /** The product to copy once the job has written it. */
  product?: { path: string; into: string };
  /** The button that started it, for a failure the operator has to recognise. */
  action: string;
}

export default function MethodsPanel() {
  const api = useWorkbenchStore((s) => s.api);
  const connection = useWorkbenchStore((s) => s.connection);
  const connectionError = useWorkbenchStore((s) => s.connectionError);
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const reloadLayers = useWorkbenchStore((s) => s.reloadLayers);
  const startJob = useWorkbenchStore((s) => s.startJob);
  const job = useWorkbenchStore((s) => s.job);
  const health = useWorkbenchStore((s) => s.health);
  const aoiDefined = useWorkbenchStore((s) => s.aoiDefined);
  // The sources the operator configured in the Run view, so a method fetches
  // the products this workspace asks for instead of inventing its own.
  const runSources = useWorkbenchStore((s) => s.runSources);
  const runComposite = useWorkbenchStore((s) => s.runComposite);
  const runFetch = useWorkbenchStore((s) => s.runFetch);
  const sourceRegistry = useWorkbenchStore((s) => s.sources);
  // The operator's field/overpass choices apply to a method's fetch too, so
  // pressing "fetch what this method needs" downloads the same shape of scene.
  const methodFetchOptions = useMemo(
    () =>
      fetchRequest(
        { ...runFetch, layers: runFetch.layers },
        {
          sources: runSources,
          composite: runComposite,
          opticalSource: opticalSourceOf(runSources, sourceRegistry),
        },
      ),
    [runFetch, runSources, runComposite, sourceRegistry],
  );

  const [catalogue, setCatalogue] = useState<MethodCatalogue | null>(null);
  const [catalogueError, setCatalogueError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MethodDetail | null>(null);
  const [plan, setPlan] = useState<MethodPlan | null>(null);
  const [methodError, setMethodError] = useState<string | null>(null);

  const [weights, setWeights] = useState<Record<string, number> | null>(null);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [result, setResult] = useState<MethodRunResult | null>(null);
  // Off for every card until the operator asks: a sensitivity band is a second
  // pass over the grid and a second file, and it is never what a plain run meant.
  const [spread, setSpread] = useState(false);
  /** The band's file, while it is the path on the clipboard. */
  const [copiedSpread, setCopiedSpread] = useState<string | null>(null);

  // The job this card started, by id, so the plan is re-read when *that* job
  // finishes rather than whenever any job does. A preparation also carries the
  // product it has to copy into `data/external` once the job has written it.
  const [pending, setPending] = useState<PendingJob | null>(null);
  const [stillMissing, setStillMissing] = useState<string[] | null>(null);
  const [prepareError, setPrepareError] = useState<string | null>(null);

  // The last selection the operator asked for. Two selects in quick succession
  // must not let the slower answer paint the card the faster one replaced.
  const ticket = useRef(0);

  /**
   * Read the catalogue.
   *
   * No "loading" flag: "the engine has been asked and has not answered" is
   * already `!catalogue && !catalogueError`, and a stored mirror of it would be
   * one more thing a failed request could leave stuck on.
   */
  const loadCatalogue = useCallback(async () => {
    if (!api) return;
    try {
      setCatalogue(await api.methods());
    } catch (failure) {
      setCatalogueError(reasonOf(failure));
    }
  }, [api]);

  // `api` arrives when connecting finished, and is replaced if it is reconnected:
  // that is also when a Retry has something new to talk to. The request starts on
  // the next tick, the way the file list does it — the mount commit is not the
  // place to trigger a second render from the answer's own callbacks.
  useEffect(() => {
    const timer = window.setTimeout(() => void loadCatalogue(), 0);
    return () => window.clearTimeout(timer);
  }, [loadCatalogue]);

  // When the job this card started finishes, the workspace has new files and
  // the plan on screen describes the old one: place a prepared product where the
  // method reads it, then re-read the plan, and say which sources are still
  // absent so a pressed button does not look like a silent no-op. Every state
  // change here happens after an await (or on a task), never in the effect body.
  useEffect(() => {
    if (!pending || !job || job.id !== pending.jobId) return;
    if (job.status !== "done" && job.status !== "error") return;
    const id = selectedId;
    if (!api || !id) {
      const release = setTimeout(() => setPending(null), 0);
      return () => clearTimeout(release);
    }
    const failed = job.status === "error";
    let cancelled = false;
    void (async () => {
      try {
        if (failed) {
          setPrepareError(
            pending.product
              ? `${pending.action} failed — ${job.error ?? "the engine gave no reason"}`
              : null,
          );
        } else if (pending.product) {
          setPrepareError(null);
          // A copy that fails is not this card's to guess at: the plan read
          // below is what decides whether the evidence is there.
          try {
            await api.copyWorkspaceEntry(pending.product.path, pending.product.into);
            await reloadLayers().catch(() => undefined);
          } catch (failure) {
            appendLog(
              `!! cannot place ${pending.product.path} in ${pending.product.into}: ${reasonOf(failure)}`,
            );
          }
        }
        const next = await api.planMethod(id);
        if (cancelled) return;
        setPlan(next);
        setStillMissing(failed ? null : next.missing);
      } catch (failure) {
        if (cancelled) return;
        setMethodError(reasonOf(failure));
      } finally {
        if (!cancelled) setPending(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pending, job, api, selectedId, reloadLayers, appendLog]);

  const closeMethod = () => {
    // Bump the ticket so a selection still in flight cannot reopen the card the
    // operator just closed.
    ticket.current += 1;
    setSelectedId(null);
    setDetail(null);
    setPlan(null);
    setWeights(null);
    setMethodError(null);
    setRunError(null);
    setResult(null);
    setSpread(false);
    setCopiedSpread(null);
    setPending(null);
    setStillMissing(null);
    setPrepareError(null);
  };

  const openMethod = async (id: string) => {
    if (!api) return;
    const mine = ++ticket.current;
    setSelectedId(id);
    setDetail(null);
    setPlan(null);
    setWeights(null);
    setMethodError(null);
    setRunError(null);
    setResult(null);
    setSpread(false);
    setCopiedSpread(null);
    setPending(null);
    setStillMissing(null);
    setPrepareError(null);
    try {
      // The card and the plan are one question — "what is this, and can it run
      // here?" — so they travel together and either one failing fails the card.
      const [nextDetail, nextPlan] = await Promise.all([
        api.method(id),
        api.planMethod(id),
      ]);
      if (ticket.current !== mine) return;
      setDetail(nextDetail);
      setPlan(nextPlan);
      setWeights({ ...nextDetail.weights });
    } catch (failure) {
      if (ticket.current !== mine) return;
      setMethodError(reasonOf(failure));
    }
  };

  const run = async () => {
    if (!api || !detail || !weights) return;
    setRunning(true);
    setRunError(null);
    setResult(null);
    setCopiedSpread(null);
    try {
      // The method's own calibration needs no body; only the operator's edits
      // travel, so an untouched run is exactly what the engine calibrated. The
      // sensitivity flag travels either way: it is a question about the weights
      // the run uses, not about the weights the operator changed.
      const changed = editedKeys(weights, detail.weights);
      const outcome = await api.runMethod(
        detail.id,
        changed.length ? weights : undefined,
        spread,
      );
      appendLog(
        `${outcome.methodId} ${outcome.methodVersion} — ${outcome.output}`,
        "engine",
      );
      appendLog(
        `scores ${outcome.scores.min.toFixed(3)}–${outcome.scores.max.toFixed(3)} · ` +
          `mean ${outcome.scores.mean.toFixed(3)} · ${outcome.scores.excluded} pixels excluded` +
          (outcome.scores.absent ? ` · ${outcome.scores.absent} with no evidence` : ""),
        "engine",
      );
      // The band is a second surface and a second file, so it is logged with
      // its own path: the engine pane is where a run stays readable after the
      // card has been closed.
      if (outcome.spread) {
        const band = spreadLine(outcome.spread);
        appendLog(
          outcome.spreadOutput ? `${band} — ${outcome.spreadOutput}` : band,
          "engine",
        );
      }
      // The surface is a new file in the workspace, so the layer tree has to see
      // it; a tree that fails to reload must not cost the operator this report.
      await reloadLayers().catch(() => undefined);
      setResult(outcome);
    } catch (failure) {
      const message = reasonOf(failure);
      setRunError(message);
      appendLog(`!! ${detail.id} run failed: ${message}`);
    } finally {
      setRunning(false);
    }
  };

  /**
   * Put the sensitivity band's path on the clipboard.
   *
   * The same affordance the run list offers for an output — the button says
   * "Copied" and then goes quiet — and a log line either way, because a
   * clipboard the page cannot write to must never fail in silence.
   */
  const copySpread = async () => {
    const path = result?.spreadOutput;
    if (!path) return;
    try {
      await navigator.clipboard.writeText(path);
      setCopiedSpread(path);
      window.setTimeout(
        () => setCopiedSpread((current) => (current === path ? null : current)),
        1500,
      );
      appendLog(`copied ${path}`);
    } catch (failure) {
      appendLog(`!! could not copy ${path}: ${reasonOf(failure)}`);
    }
  };

  const edited = detail && weights ? editedKeys(weights, detail.weights) : [];
  const total = weights ? weightTotal(weights) : Number.NaN;

  // Everything standing between the operator and a run, in the order they would
  // meet it. The button is disabled by these same lines, so a greyed-out Run
  // always has its reason written above it.
  // What the engine can go and get for this method: every source the plan
  // resolved to nothing. `composite` is not a source the fetch takes (it is how
  // the optical source is composed), so it is never offered as one.
  const missingSources = plan ? plan.inputs.filter((entry) => !entry.present).map((entry) => entry.key) : [];
  // Only what the engine can actually fetch, and only what this method is
  // missing: a fetch is never a way to bring in data nobody asked for.
  const fetchTargets = missingSources.filter(isFetchLayer);
  const jobRunning = job?.status === "running" || job?.status === "queued";
  const fetchBlocked = !fetchTargets.length
    ? null
    : health?.capabilities?.fetch === false
      ? "This engine build does not serve fetch — restart the app to reload the engine it starts."
      : !aoiDefined
        ? NO_AOI_MESSAGE
        : jobRunning
          ? "A job is running — the fetch can start when it finishes."
          : null;

  /**
   * Fetch every source this method is missing, then re-read the plan.
   *
   * `mode: "missing"` is what makes it safe to press: the engine skips what the
   * workspace already holds, so the button cannot re-download a coverage. The
   * plan is re-read on the job's finish (below) rather than here — a fetch that
   * has been accepted has not delivered anything yet.
   */
  const fetchMissing = async () => {
    if (!detail || !fetchTargets.length) return;
    setStillMissing(null);
    const started = await startJob(
      (engine) => engine.fetch(fetchTargets, methodFetchOptions),
      `Fetch ${fetchTargets.join(", ")} for ${detail.title}`,
      { needsAoi: true },
    );
    if (started) setPending({ jobId: started.id, action: `Fetch ${fetchTargets.join(", ")}` });
  };

  /**
   * Compute one requirement and put it where the method reads it.
   *
   * Two steps, and the second is the point: the engine's NDVI lands in
   * `outputs/` and its rainfall mean in `data/raw/`, and a method reads neither.
   * So the product is copied into `data/external` on the job's finish (below)
   * and the plan is re-read there — the row turns from "not prepared" to the
   * file that answers it only once the file is really there.
   */
  const prepareRequirement = async (preparation: RequirementPreparation) => {
    if (!detail) return;
    setPrepareError(null);
    setStillMissing(null);
    const started = await startJob(
      (engine) => engine.indices("ndvi", "ndvi"),
      `${preparation.action} for ${detail.title}`,
      { needsAoi: true },
    );
    if (started)
      setPending({
        jobId: started.id,
        product: { path: preparation.product, into: preparation.into },
        action: preparation.action,
      });
  };

  // The same two conditions the fetch has, and for the same reasons: both read
  // the AOI, and the store runs one job at a time.
  const prepareBlocked = !aoiDefined
    ? NO_AOI_MESSAGE
    : jobRunning
      ? "A job is running — this can start when it finishes."
      : null;

  const blockers: string[] = [];
  if (!plan) {
    blockers.push("The engine has not planned this method for the workspace yet.");
  } else if (!plan.ready) {
    blockers.push(
      plan.missing.length
        ? `Missing: ${plan.missing.join(", ")}.`
        : "The workspace does not hold everything this method reads.",
    );
  }
  // A `requires` entry stays advisory: the run reads none of them, so treating
  // one as a blocker would disable every shipped method until the operator had
  // gathered evidence the method only mentions. The list says which are prepared
  // and which are not; the limitations say what a run without them cannot tell
  // you.
  if (weights) {
    if (!Number.isFinite(total)) {
      blockers.push("One weight is empty — every criterion needs a number.");
    } else if (Math.abs(total - 1) > WEIGHT_SUM_TOLERANCE) {
      blockers.push(`The weights sum to ${total.toFixed(3)}, not 1.`);
    }
  }

  if (!api) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2.5 py-3">
        <p className="text-[11px] font-medium text-foreground">
          The engine is not running
        </p>
        <p className="mt-1 text-[10px] leading-snug text-muted-foreground">
          The method catalogue is the engine's own, so this view stays empty until
          one answers. Start it from the Engine view, then come back.
        </p>
        {connection === "connecting" ? (
          <p className="mt-1 text-[10px] leading-snug text-muted-foreground">
            Connecting…
          </p>
        ) : null}
        {connectionError ? (
          <p
            role="alert"
            className="mt-1.5 rounded bg-red-500/10 px-2 py-1 font-mono text-[10px] leading-snug break-words text-red-600 dark:text-red-400"
          >
            {connectionError}
          </p>
        ) : null}
      </div>
    );
  }

  // The card and the catalogue get different shells on purpose: the card needs a
  // fixed run bar under a scrolling body, which means the card owns its scroll.
  // The catalogue is one long list and scrolls as a whole.
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {selectedId ? (
        methodError ? (
          <div role="alert" className="m-2 space-y-1.5 rounded bg-red-500/10 px-2 py-1.5">
            <p className="font-mono text-[10px] leading-snug break-words text-red-600 dark:text-red-400">
              {methodError}
            </p>
            <button
              type="button"
              onClick={closeMethod}
              className="rounded border border-border px-2 py-1 text-[11px] hover:bg-accent"
            >
              Back to the catalogue
            </button>
          </div>
        ) : !detail || !weights ? (
          <p className="flex items-center gap-1.5 px-2 py-2 text-[10px] text-muted-foreground">
            <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            Reading {selectedId}…
          </p>
        ) : (
          <MethodCard
            detail={detail}
            plan={plan}
            weights={weights}
            edited={edited}
            total={total}
            blockers={blockers}
            running={running}
            runError={runError}
            result={result}
            spread={spread}
            spreadCopied={
              !!result?.spreadOutput && copiedSpread === result.spreadOutput
            }
            fetchTargets={fetchTargets}
            fetching={pending !== null}
            fetchBlocked={fetchBlocked}
            stillMissing={stillMissing}
            preparing={pending?.product !== undefined}
            prepareBlocked={prepareBlocked}
            prepareError={prepareError}
            onFetch={() => void fetchMissing()}
            onPrepare={(preparation) => void prepareRequirement(preparation)}
            onBack={closeMethod}
            onWeight={(key, value) =>
              setWeights((current) =>
                current ? { ...current, [key]: value } : current,
              )
            }
            onResetWeights={() => setWeights({ ...detail.weights })}
            onRun={() => void run()}
            onSpreadChange={setSpread}
            onCopySpread={() => void copySpread()}
          />
        )
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          <CatalogueView
            catalogue={catalogue}
            error={catalogueError}
            loading={!catalogue && !catalogueError}
            onRetry={() => {
              // Clear the failure first, so the retry is not shown under a
              // message about the attempt before it.
              setCatalogueError(null);
              void loadCatalogue();
            }}
            onSelect={(id) => void openMethod(id)}
          />
        </div>
      )}
    </div>
  );
}
