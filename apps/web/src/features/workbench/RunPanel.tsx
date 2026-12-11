/**
 * The run panel: AOI control, data readiness, the AHP weight knobs and the
 * engine actions (fetch / run / dossier). This is the processing toolbox of
 * the workbench — every button wraps the same `src/fetch_data`, `src/engines/*`
 * and `src/report` entry points the CLI calls.
 */

import { Crosshair, Download, Loader2, Play, RefreshCw, Satellite } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { useWorkbenchStore } from "./workbench-store";
import { CATEGORY_LABELS, type CategoryStatus } from "./types";

const CATEGORIES = ["water", "minerals", "soil", "hazard"] as const;

function AoiForm() {
  const health = useWorkbenchStore((s) => s.health);
  const applyTarget = useWorkbenchStore((s) => s.applyTarget);
  const aoi = health?.aoi;

  const [lat, setLat] = useState(aoi?.lat ?? -19.5);
  const [lon, setLon] = useState(aoi?.lon ?? 29.85);
  const [halfDeg, setHalfDeg] = useState(aoi?.half_deg ?? 0.12);
  const [client, setClient] = useState(health?.client ?? "");
  const [address, setAddress] = useState("");
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    if (!aoi) return;
    setLat(aoi.lat);
    setLon(aoi.lon);
    setHalfDeg(aoi.half_deg);
  }, [aoi]);

  const submit = async () => {
    setApplying(true);
    try {
      await applyTarget({ lat, lon, half_deg: halfDeg, client, address });
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-2 gap-1.5">
        <label className="block">
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Latitude</span>
          <input
            type="number"
            step="0.0001"
            value={lat}
            onChange={(event) => setLat(Number(event.target.value))}
            className="w-full rounded border border-border bg-background px-1.5 py-1 font-mono text-xs"
          />
        </label>
        <label className="block">
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Longitude</span>
          <input
            type="number"
            step="0.0001"
            value={lon}
            onChange={(event) => setLon(Number(event.target.value))}
            className="w-full rounded border border-border bg-background px-1.5 py-1 font-mono text-xs"
          />
        </label>
      </div>
      <label className="block">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
          AOI half-size (degrees)
        </span>
        <input
          type="number"
          step="0.01"
          min="0.02"
          max="0.5"
          value={halfDeg}
          onChange={(event) => setHalfDeg(Number(event.target.value))}
          className="w-full rounded border border-border bg-background px-1.5 py-1 font-mono text-xs"
        />
      </label>
      <label className="block">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Client / project</span>
        <input
          value={client}
          onChange={(event) => setClient(event.target.value)}
          className="w-full rounded border border-border bg-background px-1.5 py-1 text-xs"
        />
      </label>
      <label className="block">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Address / description</span>
        <input
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          className="w-full rounded border border-border bg-background px-1.5 py-1 text-xs"
        />
      </label>
      <button
        type="button"
        disabled={applying}
        onClick={() => void submit()}
        className="flex w-full items-center justify-center gap-1.5 rounded bg-primary px-2 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50"
      >
        {applying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Crosshair className="h-3.5 w-3.5" />}
        Apply target site
      </button>
    </div>
  );
}

function CategoryCard({
  status,
  selected,
  onToggle,
  edits,
  onEditWeight,
  onResetWeights,
}: {
  status: CategoryStatus;
  selected: boolean;
  onToggle: () => void;
  edits: Record<string, number>;
  onEditWeight: (key: string, value: number) => void;
  onResetWeights: () => void;
}) {
  const weights = useWorkbenchStore((s) => s.weights[status.category]);
  const [expanded, setExpanded] = useState(false);

  const current = { ...(weights ?? {}), ...edits };
  const total = Object.values(current).reduce((sum, value) => sum + value, 0);

  return (
    <div className="rounded border border-border">
      <div className="flex items-start gap-2 px-2 py-1.5">
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggle}
          className="mt-0.5"
          aria-label={`Select ${status.category}`}
        />
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setExpanded((v) => !v)}>
          <span className="block text-xs font-medium capitalize">{status.category}</span>
          <span
            className={cn(
              "block text-[10px]",
              status.ready ? "text-green-600 dark:text-green-400" : "text-amber-600 dark:text-amber-400",
            )}
          >
            {status.ready ? "ready" : `${status.missing.length} of ${status.required} layers missing`}
          </span>
        </button>
      </div>
      {expanded && (
        <div className="space-y-1.5 border-t border-border/60 px-2 py-2">
          <p className="text-[10px] text-muted-foreground">{CATEGORY_LABELS[status.category]}</p>
          {Object.entries(current).map(([key, value]) => (
            <div key={key}>
              <label className="flex justify-between font-mono text-[10px]">
                <span className="truncate text-muted-foreground" title={key}>
                  {key}
                </span>
                <span
                  className={cn(
                    "tabular-nums",
                    edits[key] !== undefined && "font-semibold text-primary",
                  )}
                >
                  {value.toFixed(2)}
                </span>
              </label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={value}
                onChange={(event) => onEditWeight(key, Number(event.target.value))}
                className="h-1.5 w-full accent-primary"
              />
            </div>
          ))}
          <div className="flex items-center justify-between pt-1">
            <span
              className={cn(
                "text-[10px]",
                Math.abs(total - 1) <= 0.02 ? "text-muted-foreground" : "text-amber-600 dark:text-amber-400",
              )}
            >
              Σ {total.toFixed(2)}
              {Math.abs(total - 1) > 0.02 && " — engines renormalise"}
            </span>
            <button
              type="button"
              onClick={onResetWeights}
              className="rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent"
            >
              reset
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function RunPanel() {
  const categories = useWorkbenchStore((s) => s.categories);
  const weights = useWorkbenchStore((s) => s.weights);
  const hasApiKey = useWorkbenchStore((s) => s.hasApiKey);
  const job = useWorkbenchStore((s) => s.job);
  const startJob = useWorkbenchStore((s) => s.startJob);

  const [selected, setSelected] = useState<string[]>(["water"]);
  const [weightEdits, setWeightEdits] = useState<Record<string, Record<string, number>>>({});

  const busy = job?.status === "queued" || job?.status === "running";
  const selectedWeights = useMemo(() => {
    const subset: Record<string, Record<string, number>> = {};
    for (const category of selected) {
      const edits = weightEdits[category];
      subset[category] = edits && Object.keys(edits).length > 0 ? edits : weights[category] ?? {};
    }
    return subset;
  }, [selected, weightEdits, weights]);

  const toggle = (category: string) =>
    setSelected((current) =>
      current.includes(category) ? current.filter((c) => c !== category) : [...current, category],
    );

  const editWeight = (category: string, key: string, value: number) =>
    setWeightEdits((current) => ({
      ...current,
      [category]: { ...(current[category] ?? {}), [key]: value },
    }));

  const resetWeights = (category: string) =>
    setWeightEdits((current) => ({ ...current, [category]: {} }));

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="border-b border-border px-3 py-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Analysis
        </h2>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto px-3 py-3">
        <section className="space-y-2">
          <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Target site
          </h3>
          <AoiForm />
        </section>

        <section className="space-y-2">
          <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Data & coverage
          </h3>
          {!hasApiKey && (
            <p className="rounded bg-amber-500/10 px-2 py-1.5 text-[10px] text-amber-700 dark:text-amber-400">
              No Digital Earth Africa key — fetching will fail. Set it in the engine's .env.
            </p>
          )}
          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void startJob((api) => api.fetch("missing"), "Fetch missing layers")}
              className="flex flex-1 items-center justify-center gap-1 rounded border border-border px-2 py-1.5 text-[11px] hover:bg-accent disabled:opacity-50"
            >
              <Download className="h-3 w-3" /> Fetch missing
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void startJob((api) => api.fetch("all", true), "Fetch all layers")}
              className="flex flex-1 items-center justify-center gap-1 rounded border border-border px-2 py-1.5 text-[11px] hover:bg-accent disabled:opacity-50"
            >
              <RefreshCw className="h-3 w-3" /> Force re-fetch
            </button>
          </div>
          <div className="space-y-1.5">
            {categories.map((status) => (
              <CategoryCard
                key={status.category}
                status={status}
                selected={selected.includes(status.category)}
                onToggle={() => toggle(status.category)}
                edits={weightEdits[status.category] ?? {}}
                onEditWeight={(key, value) => editWeight(status.category, key, value)}
                onResetWeights={() => resetWeights(status.category)}
              />
            ))}
          </div>
        </section>
      </div>

      <div className="space-y-1.5 border-t border-border px-3 py-2">
        <button
          type="button"
          disabled={busy || selected.length === 0}
          onClick={() => void startJob((api) => api.run(selected, selectedWeights), "Survey run")}
          className="flex w-full items-center justify-center gap-1.5 rounded bg-primary px-2 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
          Run {selected.join(", ")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void startJob((api) => api.dossier(), "Site dossier")}
          className="flex w-full items-center justify-center gap-1.5 rounded border border-border px-2 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
        >
          <Satellite className="h-3.5 w-3.5" /> Generate dossier
        </button>
      </div>
    </div>
  );
}
