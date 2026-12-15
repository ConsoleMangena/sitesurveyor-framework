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
  AlertTriangle,
  Check,
  ChevronLeft,
  Loader2,
  Play,
  RotateCcw,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type {
  MethodCatalogue,
  MethodDetail,
  MethodNeeds,
  MethodPlan,
  MethodRunResult,
  MethodSummary,
} from "./engineApi";
import { useWorkbenchStore } from "./workbench-store";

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
      className="w-full rounded px-1.5 py-1 text-left hover:bg-accent"
    >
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
          <h3 className="px-0.5 pb-1 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
            {group.label}
          </h3>
          <ul className="space-y-0.5">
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
  onBack: () => void;
  onWeight: (key: string, value: number) => void;
  onResetWeights: () => void;
  onRun: () => void;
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
  onBack,
  onWeight,
  onResetWeights,
  onRun,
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

  return (
    <div className="space-y-2.5">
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
        <ul className="space-y-0.5">
          {needsRows.map((row) => {
            const input = plan?.inputs.find((entry) => entry.key === row.key);
            return (
              <li
                key={row.key}
                className="flex items-start gap-1.5 rounded border border-border px-1.5 py-1"
              >
                <PresenceMark present={input?.present} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[10px] text-foreground">{row.label}</span>
                  {/* The layer is where the plan found it — the answer to "but
                      which file will it read?". */}
                  <span
                    className="block truncate font-mono text-[10px] text-muted-foreground"
                    title={input?.layer ?? row.value}
                  >
                    {row.value}
                    {input?.layer ? ` · ${input.layer}` : ""}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>

        {requirements.map((entry) => (
          <p
            key={entry.key}
            className={cn(
              "mt-1 flex items-start gap-1 rounded px-1.5 py-1 text-[10px] leading-snug",
              entry.present
                ? "text-muted-foreground"
                : "border border-amber-400/30 bg-amber-400/10 text-amber-700 dark:text-amber-400",
            )}
          >
            {entry.present ? (
              <Check className="mt-px size-3 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="mt-px size-3 shrink-0" aria-hidden="true" />
            )}
            <span>
              {entry.label}
              {entry.present ? "" : " — prepare it before running"}
            </span>
          </p>
        ))}

        <p className="mt-1 text-[10px] leading-snug text-muted-foreground">
          Fetch what is missing from the Run view — a method reads what the
          workspace already holds, and this panel does not fetch.
        </p>
      </section>

      <section>
        <SectionLabel>Constraints</SectionLabel>
        <ul className="space-y-0.5">
          {constraintRows.map((row) => (
            <li
              key={row.name}
              className="flex items-start gap-1.5 rounded border border-border px-1.5 py-1"
            >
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
                  {row.source}
                </span>
                {/* What the mask actually removes, when the method says: a
                    class list is the only way to check an exclusion. */}
                {(() => {
                  const cut = detail.constraints.find(
                    (constraint) => constraint.name === row.name,
                  )?.exclude;
                  if (!cut || cut.length === 0) return null;
                  return (
                    <span className="block truncate text-[10px] text-muted-foreground">
                      cuts class {cut.join(", ")}
                    </span>
                  );
                })()}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-1 text-[10px] leading-snug text-muted-foreground">
          The method's own, not negotiable here: a run either satisfies them or
          reports the pixels it had to cut.
        </p>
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
        <ul className="space-y-0.5">
          {weightKeys(detail).map((key) => {
            const value = weights[key];
            const changed = edited.includes(key);
            return (
              <li key={key}>
                <label className="flex items-center gap-1.5">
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
        <p className="mt-1 text-[10px] leading-snug text-muted-foreground">
          The method's own calibration unless you change it, and it must sum to
          1 — the engine refuses a set that does not.
        </p>
      </section>

      <section>
        <SectionLabel>Limitations</SectionLabel>
        {/* Last thing above Run on purpose: this is what the surface is not. */}
        <p className="rounded border border-border bg-muted/40 px-2 py-1.5 text-[10px] leading-relaxed text-foreground">
          {detail.limitations}
        </p>
      </section>

      <section className="border-t border-border pt-2">
        {blockers.length ? (
          <ul className="space-y-0.5 pb-1.5">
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
            className="mb-1.5 rounded bg-red-500/10 px-2 py-1 font-mono text-[10px] leading-snug break-words text-red-600 dark:text-red-400"
          >
            {runError}
          </p>
        ) : null}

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
          <div className="mt-1.5 space-y-0.5 rounded border border-border bg-muted/30 px-2 py-1.5">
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
          </div>
        ) : null}
      </section>
    </div>
  );
}

export default function MethodsPanel() {
  const api = useWorkbenchStore((s) => s.api);
  const connection = useWorkbenchStore((s) => s.connection);
  const connectionError = useWorkbenchStore((s) => s.connectionError);
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const reloadLayers = useWorkbenchStore((s) => s.reloadLayers);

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
    try {
      // The method's own calibration needs no body; only the operator's edits
      // travel, so an untouched run is exactly what the engine calibrated.
      const changed = editedKeys(weights, detail.weights);
      const outcome = await api.runMethod(
        detail.id,
        changed.length ? weights : undefined,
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

  const edited = detail && weights ? editedKeys(weights, detail.weights) : [];
  const total = weights ? weightTotal(weights) : Number.NaN;

  // Everything standing between the operator and a run, in the order they would
  // meet it. The button is disabled by these same lines, so a greyed-out Run
  // always has its reason written above it.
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
  // A `requires` entry is advisory on purpose: the engine reports it as unmet
  // by definition (nothing it computes answers one), so treating it as a
  // blocker would disable every shipped method forever. The needs list names
  // it in amber; the limitations say what a run without it cannot tell you.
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

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {/*
          The card replaces the list rather than sitting under it. At 300 px the
          catalogue is already taller than the sidebar, so a card below a dozen
          rows is a card nobody scrolls to find; the back control above the title
          is one click, and it keeps the whole card readable in the space there is.
        */}
        {selectedId ? (
          methodError ? (
            <div role="alert" className="space-y-1.5 rounded bg-red-500/10 px-2 py-1.5">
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
            <p className="flex items-center gap-1.5 px-0.5 py-1 text-[10px] text-muted-foreground">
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
              onBack={closeMethod}
              onWeight={(key, value) =>
                setWeights((current) =>
                  current ? { ...current, [key]: value } : current,
                )
              }
              onResetWeights={() => setWeights({ ...detail.weights })}
              onRun={() => void run()}
            />
          )
        ) : (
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
        )}
      </div>
    </div>
  );
}
