/**
 * The OUTCOMES view: the ledger that closes the field loop.
 *
 * Every other view in this window produces something — a fetch, an aligned
 * grid, a suitability surface — and none of them can say whether it was right.
 * A screening surface is a hypothesis drawn from a DEM and a land-cover class;
 * only a person standing on the ground turns it into a measurement. That is
 * what this ledger is for, and it is the only thing in the workbench that does
 * it: each row is a place someone went and what they found there, recorded
 * against the same category the surface was screened for. The engine keeps them
 * in `data/outcomes.jsonl`, reads them back with a count, a success rate and an
 * accuracy interval, and every report it writes cites that summary.
 *
 * Two rules shape the form. It posts the engine's own record shape — a
 * category, a coordinate pair, `observed`, and whatever the operator wrote down
 * — and nothing else, because a ledger of defaults is a ledger of guesses. And
 * the category picker offers what this engine actually catalogues: the four
 * categories `/health` advertises, or, on an older build without that list, the
 * domains `/methods` groups its roster by. An invented category is refused by
 * the engine, so the form does not offer one.
 *
 * Like every other sidebar view it takes no props and reads the workbench store
 * directly.
 */

import { Check, ListChecks, Loader2, MapPin, RotateCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import type { MethodDomainGroup } from "./engineApi";
import { PanelSection } from "./RunPanel";
import type { OutcomeRecord, OutcomeSummary } from "./types";
import { useWorkbenchStore } from "./workbench-store";

/** The engine is not connected, in the voice the other panels refuse in. */
const NOT_CONNECTED = "The engine is not connected — start it from the Engine view";

const captionClass = "text-[10px] leading-snug text-muted-foreground";

const fieldClass =
  "w-full rounded border border-border bg-background px-1.5 py-1 font-mono text-[11px] tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring";

const actionClass =
  "inline-flex items-center justify-center gap-1.5 rounded border border-border px-2 py-1 text-[11px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

const primaryClass =
  "inline-flex items-center justify-center gap-1.5 rounded-md bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground shadow-sm transition-colors outline-none hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

/** What the ledger is for, said once, at the top of the form. */
const PURPOSE =
  "The ledger is the only thing that turns a screening surface into a calibrated one: every row is a place someone went and what they found there.";

/**
 * The categories a record may name.
 *
 * `/health` already carries the catalogue's own list, so the form does not ask
 * the engine twice; an older build without it gets the domains `/methods`
 * groups its roster by, which are the same names. Labels come from the roster
 * where it has them, so the picker reads "Water" rather than "water".
 */
function categoryChoices(
  catalogued: string[] | undefined,
  domains: MethodDomainGroup[] | undefined,
): Array<{ id: string; label: string }> {
  const known = new Map((domains ?? []).map((group) => [group.domain, group.label]));
  if (catalogued && catalogued.length > 0) {
    return catalogued.map((id) => ({ id, label: known.get(id as MethodDomainGroup["domain"]) ?? id }));
  }
  return (domains ?? []).map((group) => ({ id: group.domain, label: group.label }));
}

/** A rate as the percentage it means, or a dash when the engine reports none. */
function share(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return "—";
  return `${Math.round(rate * 100)}%`;
}

/**
 * The ledger's summary in the three lines that matter.
 *
 * The count is what makes the rate readable at all ("100%" off one visit is not
 * a rate), and the interval is what makes the rate honest: the engine reports a
 * Wilson interval over the predictions it could judge, and a percentage without
 * it invites a decision the sample cannot support. A summary with no judged
 * predictions says so by leaving the accuracy line out.
 */
function summaryLines(summary: OutcomeSummary | null): string[] {
  if (!summary) return [];
  const observations = summary.observations;
  const lines = [
    `${observations} observation${observations === 1 ? "" : "s"} · ${summary.observed_successes} seen, ${summary.observed_failures} not`,
    `${share(summary.success_rate)} success`,
  ];
  if (summary.accuracy !== null && summary.accuracy !== undefined) {
    const interval = summary.accuracy_ci95;
    lines.push(
      `accuracy ${share(summary.accuracy)} over ${summary.judged_predictions} judged${
        interval ? ` · 95% CI ${share(interval[0])}–${share(interval[1])}` : ""
      }`,
    );
  }
  return lines;
}

/**
 * When a record was made, as the ledger's own stamp.
 *
 * UTC on purpose: an observation is read against a report and against other
 * observers, not against this laptop's clock. A record without a readable stamp
 * drops the line instead of printing "Invalid Date".
 */
function formatRecorded(at: string | undefined): string | null {
  if (!at) return null;
  const parsed = Date.parse(at);
  if (Number.isNaN(parsed)) return null;
  const date = new Date(parsed);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(
    date.getUTCHours(),
  )}:${pad(date.getUTCMinutes())} UTC`;
}

export default function OutcomesPanel() {
  const api = useWorkbenchStore((s) => s.api);
  const aoi = useWorkbenchStore((s) => s.health?.aoi);
  const catalogued = useWorkbenchStore((s) => s.health?.capabilities?.run_categories);
  const appendLog = useWorkbenchStore((s) => s.appendLog);

  const [domains, setDomains] = useState<MethodDomainGroup[] | undefined>(undefined);
  const [records, setRecords] = useState<OutcomeRecord[]>([]);
  const [summary, setSummary] = useState<OutcomeSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The form. A coordinate the operator typed wins over the AOI's centre; until
  // then the two fields follow the place the map is on, the way the Run view's
  // target box does.
  const [typed, setTyped] = useState<{ lat: string; lon: string } | null>(null);
  const [chosenCategory, setChosenCategory] = useState<string | null>(null);
  const [observed, setObserved] = useState<"yes" | "no">("yes");
  const [notes, setNotes] = useState("");

  const choices = categoryChoices(catalogued, domains);
  const category = chosenCategory ?? choices[0]?.id ?? "";
  const lat = typed?.lat ?? (aoi ? String(aoi.lat) : "");
  const lon = typed?.lon ?? (aoi ? String(aoi.lon) : "");

  const load = useCallback(async () => {
    if (!api) return;
    setBusy(true);
    setError(null);
    try {
      const ledger = await api.outcomes();
      setRecords(ledger.records ?? []);
      setSummary(ledger.summary ?? null);
    } catch (failure) {
      // The engine's own sentence ("/outcomes → HTTP 500 — …").
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }, [api]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  // An engine whose health does not name the catalogue still groups its roster
  // by domain, and the names are the ones a record takes.
  const catalogueSize = catalogued?.length ?? 0;
  useEffect(() => {
    if (catalogueSize > 0 || !api) return;
    void api
      .methods()
      .then((catalogue) => setDomains(catalogue.domains))
      .catch(() => undefined);
  }, [api, catalogueSize]);

  const record = async () => {
    if (!api) return;
    const latitude = Number(lat);
    const longitude = Number(lon);
    if (lat.trim() === "" || lon.trim() === "" || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      setError("Enter the latitude and longitude of the observation, in degrees");
      return;
    }
    if (!category) {
      setError("This engine has not named its categories yet — reconnect it in the Engine view");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api.recordOutcome({
        category,
        latitude,
        longitude,
        observed: observed === "yes",
        // An empty note is absent, not an empty string: the ledger is read by
        // people, and "no note" and "wrote nothing" are the same thing there.
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      appendLog(
        `outcome recorded: ${category} at ${latitude.toFixed(4)}, ${longitude.toFixed(4)} (${
          observed === "yes" ? "seen" : "not seen"
        })`,
      );
      setNotes("");
      // Re-read rather than appending locally: the engine stamps the record and
      // owns the summary, and a rate computed here would be a second opinion.
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  };

  const lines = summaryLines(summary);
  const byCategory = summary?.by_category ?? {};
  const grouped = Object.entries(byCategory).filter(([, group]) => group.observations > 0);
  const countLabel =
    records.length === 0 ? "empty" : `${records.length} observation${records.length === 1 ? "" : "s"}`;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex-1 space-y-3 overflow-y-auto px-3 py-3">
        {error ? (
          <p
            role="alert"
            className="rounded bg-red-500/10 px-2 py-1 font-mono text-[10px] leading-snug break-words text-red-600 dark:text-red-400"
          >
            {error}
          </p>
        ) : null}

        <PanelSection title="Record an observation" icon={MapPin} summary={category || "no category"} defaultOpen>
          <p className={captionClass}>{PURPOSE}</p>

          <div className="space-y-1">
            <label className="block text-[10px] text-muted-foreground" htmlFor="outcome-category">
              Category
            </label>
            <select
              id="outcome-category"
              className={cn(fieldClass, "font-sans")}
              value={category}
              disabled={choices.length === 0}
              onChange={(event) => setChosenCategory(event.target.value)}
            >
              {choices.length === 0 ? <option value="">No categories from this engine</option> : null}
              {choices.map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {choice.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex gap-1">
            <div className="min-w-0 flex-1 space-y-1">
              <label className="block text-[10px] text-muted-foreground" htmlFor="outcome-lat">
                Latitude
              </label>
              <input
                id="outcome-lat"
                inputMode="decimal"
                className={fieldClass}
                value={lat}
                onChange={(event) => setTyped({ lat: event.target.value, lon })}
              />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <label className="block text-[10px] text-muted-foreground" htmlFor="outcome-lon">
                Longitude
              </label>
              <input
                id="outcome-lon"
                inputMode="decimal"
                className={fieldClass}
                value={lon}
                onChange={(event) => setTyped({ lat, lon: event.target.value })}
              />
            </div>
          </div>
          <p className={captionClass}>
            {aoi ? `Prefilled from the AOI centre (${aoi.slug}).` : "No AOI set — type the place you stood."}
          </p>

          <div className="space-y-1">
            <label className="block text-[10px] text-muted-foreground" htmlFor="outcome-observed">
              Observed
            </label>
            <select
              id="outcome-observed"
              className={cn(fieldClass, "font-sans")}
              value={observed}
              onChange={(event) => setObserved(event.target.value === "no" ? "no" : "yes")}
            >
              <option value="yes">Yes — it is there</option>
              <option value="no">No — it is not</option>
            </select>
          </div>

          <div className="space-y-1">
            <label className="block text-[10px] text-muted-foreground" htmlFor="outcome-notes">
              Notes
            </label>
            <textarea
              id="outcome-notes"
              rows={2}
              placeholder="What you found, and how you checked"
              className={cn(fieldClass, "resize-none font-sans")}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
          </div>

          <button
            type="button"
            disabled={api === null || saving || choices.length === 0}
            title={api === null ? NOT_CONNECTED : choices.length === 0 ? "This engine has not named its categories" : "Add this observation to the ledger"}
            onClick={() => void record()}
            className={primaryClass}
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            Record
          </button>
        </PanelSection>

        <PanelSection title="The ledger" icon={ListChecks} summary={countLabel} defaultOpen>
          <div className="flex items-center gap-1.5">
            <p className="min-w-0 flex-1 text-[10px] text-muted-foreground">
              {summary ? `${summary.observations} recorded` : "nothing read yet"}
            </p>
            <button
              type="button"
              aria-label="Refresh the ledger"
              title="Re-read the engine's ledger"
              onClick={() => void load()}
              className={actionClass}
            >
              <RotateCw className={cn("size-3", busy && "animate-spin")} aria-hidden="true" />
              Refresh
            </button>
          </div>

          {api === null ? <p className={captionClass}>{NOT_CONNECTED}.</p> : null}

          {lines.length ? (
            <ul className="space-y-0.5">
              {lines.map((line) => (
                <li key={line} className="font-mono text-[10px] tabular-nums text-foreground/80">
                  {line}
                </li>
              ))}
              {grouped.map(([name, group]) => (
                <li key={name} className="font-mono text-[10px] tabular-nums text-muted-foreground">
                  {name} · {group.observations} observation{group.observations === 1 ? "" : "s"} ·{" "}
                  {share(group.success_rate)} success
                </li>
              ))}
            </ul>
          ) : null}

          {records.length === 0 ? (
            <p className={captionClass}>
              No observations yet — record one above and the summary starts answering.
            </p>
          ) : (
            <ul className="space-y-2">
              {records.map((entry, index) => {
                const when = formatRecorded(entry.recorded_at);
                return (
                  <li
                    key={entry.id ?? `${entry.category}-${entry.recorded_at ?? ""}-${index}`}
                    className="rounded border border-border px-2 py-1.5"
                  >
                    <div className="flex items-center gap-1.5">
                      <span
                        className={cn(
                          "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium",
                          entry.observed
                            ? "bg-green-500/10 text-green-600 dark:text-green-400"
                            : "bg-muted text-muted-foreground",
                        )}
                      >
                        {entry.observed ? "seen" : "not seen"}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[11px] font-medium">{entry.category}</span>
                      <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                        {entry.latitude.toFixed(4)}, {entry.longitude.toFixed(4)}
                      </span>
                    </div>
                    {entry.notes ? (
                      <p className="mt-0.5 text-[10px] leading-snug text-muted-foreground">{entry.notes}</p>
                    ) : null}
                    {when ? (
                      <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">{when}</p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </PanelSection>
      </div>
    </div>
  );
}
