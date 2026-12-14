/**
 * The sandbox panel: AOI control and layer acquisition -- deliberately
 * category-free. The guided survey categories (water / minerals / soil /
 * hazard, with their weights and constraints) belong to the Earth
 * Observation flow; the sandbox is a blank canvas where the operator sets
 * a place, fetches its layers, then explores, codes against the engine
 * from the Python console, or promotes the setup to a guided EO run.
 * Every button wraps the same `src/fetch_data` / `src/report` entry points
 * the CLI calls.
 */

import {
  ChevronDown,
  Crosshair,
  Download,
  Loader2,
  Waves,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { aoiFromShapefile } from "@/lib/surveys/shapefile";
import { NO_AOI_MESSAGE, useWorkbenchStore } from "./workbench-store";
import { aoiFromGeoJson, aoiGeoJson } from "./aoiGeoJson";
import GeodeticPanel from "./GeodeticPanel";
import { clampHalfDeg, polygonRingFromGeoJson, ringAoi } from "./vectors";

/** An emptied number input is missing, not zero. */
function fieldNumber(value: string): number {
  return value.trim() === "" ? Number.NaN : Number(value);
}

function AoiForm() {
  const health = useWorkbenchStore((s) => s.health);
  const applyTarget = useWorkbenchStore((s) => s.applyTarget);
  const aoiPolygon = useWorkbenchStore((s) => s.aoiPolygon);
  const setAoiPolygon = useWorkbenchStore((s) => s.setAoiPolygon);
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const aoi = health?.aoi;

  const [lat, setLat] = useState(aoi?.lat ?? -19.5);
  const [lon, setLon] = useState(aoi?.lon ?? 29.85);
  const [halfDeg, setHalfDeg] = useState(aoi?.half_deg ?? 0.12);
  // Attribution (client/address) is captured by the guided EO form; the
  // sandbox only carries the engine's current values through untouched.
  const [client] = useState(health?.client ?? "");
  const [address] = useState("");
  const [applying, setApplying] = useState(false);
  const [aoiError, setAoiError] = useState<string | null>(null);
  // What the field shows. `null` means "follow the map": the geometry is
  // generated from the ring or the box, and the operator's own edit wins until
  // it is applied.
  const [aoiDraft, setAoiDraft] = useState<string | null>(null);
  // Drawing or clearing on the map replaces whatever was typed here, the same
  // way the map replaces the engine's AOI.
  const [drawnRing, setDrawnRing] = useState(aoiPolygon);
  if (aoiPolygon !== drawnRing) {
    setDrawnRing(aoiPolygon);
    setAoiDraft(null);
  }
  const generatedGeoJson = useMemo(
    () => aoiGeoJson(aoiPolygon, { lat, lon, half_deg: halfDeg }),
    [aoiPolygon, lat, lon, halfDeg],
  );
  // A new AOI arrives from the map: show it from the top, not the last corner.
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    if (fieldRef.current) fieldRef.current.scrollTop = 0;
  }, [generatedGeoJson]);
  // The engine's AOI wins whenever it changes (a fetch elsewhere, another
  // window, a reset). The draft is adjusted during render instead of from an
  // effect, so the fields never paint one frame of stale values.
  const [syncedAoi, setSyncedAoi] = useState(aoi);
  if (aoi !== syncedAoi) {
    setSyncedAoi(aoi);
    if (aoi) {
      setLat(aoi.lat);
      setLon(aoi.lon);
      // A ring's box is the ring's own extent, which a valid ring can push
      // past the payload's 0.5 ceiling; the form shows what it can send.
      setHalfDeg(clampHalfDeg(aoi.half_deg));
    }
  }

  const submit = async (polygonOverride?: Array<[number, number]> | null) => {
    setApplying(true);
    setAoiError(null);
    try {
      if (aoiDraft !== null) {
        // The edited geometry is the AOI: a polygon becomes the ring, a point
        // moves the centre and keeps the box the form already has.
        const parsed = aoiFromGeoJson(aoiDraft);
        setLat(parsed.lat);
        setLon(parsed.lon);
        if (parsed.halfDeg !== null) setHalfDeg(parsed.halfDeg);
        setAoiPolygon(parsed.ring);
        await applyTarget({
          lat: parsed.lat,
          lon: parsed.lon,
          half_deg: parsed.halfDeg ?? clampHalfDeg(halfDeg),
          client,
          address,
          polygon: parsed.ring,
        });
      } else {
        await applyTarget({
          lat, lon, half_deg: halfDeg, client, address,
          polygon: polygonOverride === undefined ? aoiPolygon : polygonOverride,
        });
      }
      setAoiDraft(null);
    } catch (error) {
      setAoiError(error instanceof Error ? error.message : "Could not apply the target site.");
    } finally {
      setApplying(false);
    }
  };

  const onAoiFile = async (file: File | null) => {
    if (!file) return;
    setAoiError(null);
    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith(".shp") || lower.endsWith(".zip")) {
        setAoiDraft(null);
      const bounds = await aoiFromShapefile(file, file.name);
        // aoiFromShapefile clamps to the guided survey's floor (0.005); the
        // sandbox engine starts at 0.02, so the box is widened here or every
        // Apply would be refused.
        const halfDeg = clampHalfDeg(bounds.halfDeg);
        setLat(bounds.latitude);
        setLon(bounds.longitude);
        setHalfDeg(halfDeg);
        setAoiPolygon(null);
        appendLog(`AOI from ${file.name}: bbox centre ${bounds.latitude.toFixed(5)}, ${bounds.longitude.toFixed(5)}`);
        return;
      }
      const text = await file.text();
      const ring = polygonRingFromGeoJson(text);
      if (!ring) {
        setAoiError("That file has no Polygon geometry to use as an AOI. Use GeoJSON/KML with a polygon, or a shapefile for its bbox.");
        return;
      }
      const fitted = ringAoi(ring);
      setLat(fitted.lat);
      setLon(fitted.lon);
      setHalfDeg(fitted.halfDeg);
      setAoiPolygon(ring);
      appendLog(`AOI polygon from ${file.name}: ${ring.length} points — Apply target site to use it`);
    } catch (error) {
      setAoiError(error instanceof Error ? error.message : "Could not read that AOI file.");
    }
  };

  return (
    <div className="space-y-1.5">
      <label className="block">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
          AOI (GeoJSON)
        </span>
        <textarea
          ref={fieldRef}
          aria-label="AOI GeoJSON"
          spellCheck={false}
          rows={12}
          value={aoiDraft ?? generatedGeoJson}
          onChange={(event) => setAoiDraft(event.target.value)}
          className="w-full resize-y rounded border border-border bg-background px-1.5 py-1 font-mono text-[10px] leading-snug"
        />
      </label>
      {aoiDraft !== null ? (
        <button
          type="button"
          onClick={() => setAoiDraft(null)}
          className="text-[10px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
        >
          Reset to the AOI on the map
        </button>
      ) : null}
      {aoiPolygon ? null : (
        <label className="block">
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Box half-size (degrees)
          </span>
          <input
            type="number"
            step="0.01"
            min="0.02"
            max="0.5"
            value={halfDeg}
            onChange={(event) => setHalfDeg(fieldNumber(event.target.value))}
            className="w-full rounded border border-border bg-background px-1.5 py-1 font-mono text-xs"
          />
        </label>
      )}
      <div className="flex items-center gap-1.5">
        <label className="flex-1 cursor-pointer rounded border border-border px-2 py-1 text-center text-[11px] hover:bg-accent">
          Upload AOI file…
          <input
            type="file"
            accept=".geojson,.kml,.shp,.zip,application/json"
            className="hidden"
            onChange={(event) => void onAoiFile(event.target.files?.[0] ?? null)}
          />
        </label>
        {aoiPolygon ? (
          <button
            type="button"
            onClick={() => {
              setAoiPolygon(null);
              setAoiDraft(null);
            }}
            className="rounded border border-border px-2 py-1 text-[11px] hover:bg-accent"
            title="Clear the polygon AOI and use the square bbox"
          >
            Clear polygon ({aoiPolygon.length} pts)
          </button>
        ) : null}
      </div>
      {aoiError ? (
        <p role="alert" className="rounded bg-red-500/10 px-2 py-1 text-[11px] text-red-600 dark:text-red-400">
          {aoiError}
        </p>
      ) : null}
      <button
        type="button"
        disabled={applying}
        onClick={() => void submit()}
        className="flex w-full items-center justify-center gap-1.5 rounded bg-primary px-2 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50"
      >
        {applying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Crosshair className="h-3.5 w-3.5" />}
        Apply target site{aoiPolygon ? " (polygon)" : ""}
      </button>
    </div>
  );
}

function SourcePicker() {
  const registry = useWorkbenchStore((s) => s.sources);
  const sources = useWorkbenchStore((s) => s.runSources);
  const setRunSources = useWorkbenchStore((s) => s.setRunSources);
  const composite = useWorkbenchStore((s) => s.runComposite);
  const setRunComposite = useWorkbenchStore((s) => s.setRunComposite);
  const hasApiKey = useWorkbenchStore((s) => s.hasApiKey);

  if (!registry) {
    return <p className="text-[10px] text-amber-600 dark:text-amber-400">Registry unavailable.</p>;
  }

  const selectClass =
    "w-full rounded border border-border bg-background px-1.5 py-1 text-[11px]";
  const opticalId = sources.optical ?? registry.data_sources.optical?.default ?? "";
  const optical = registry.optical_products[opticalId];
  const years = optical?.years ?? [2023];
  const windows = optical?.windows ?? ["annual"];
  const year = years.includes(composite.year) ? composite.year : years[Math.min(4, years.length - 1)] ?? 2023;
  const window = windows.includes(composite.window) ? composite.window : "annual";

  return (
    <div className="space-y-1.5">
      {!hasApiKey ? (
        <p className="rounded bg-amber-500/10 px-2 py-1.5 text-[10px] text-amber-700 dark:text-amber-400">
          No DE Africa key — set it in Settings.
        </p>
      ) : null}
      {(["dem", "landcover", "optical"] as const).map((key) => {
        const spec = registry.data_sources[key];
        if (!spec) return null;
        return (
          <label key={key} className="block">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{spec.label}</span>
            <select
              aria-label={spec.label}
              className={selectClass}
              value={sources[key] ?? spec.default}
              onChange={(event) => setRunSources({ ...sources, [key]: event.target.value })}
            >
              {Object.entries(spec.options).map(([id, label]) => (
                <option key={id} value={id}>{label}</option>
              ))}
            </select>
          </label>
        );
      })}
      <div className="grid grid-cols-2 gap-1.5">
        <label className="block">
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Composite year</span>
          <select
            aria-label="Composite year"
            className={selectClass}
            value={year}
            onChange={(event) => setRunComposite({ ...composite, year: Number(event.target.value) })}
          >
            {[...years].reverse().map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Composite window</span>
          <select
            aria-label="Composite window"
            className={selectClass}
            value={window}
            onChange={(event) => setRunComposite({ ...composite, window: event.target.value })}
          >
            {windows.map((w) => (
              <option key={w} value={w}>{registry.composite_windows[w] ?? w}</option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}

/**
 * A panel section that collapses like a layer group does. The summary keeps the
 * setting readable while the section is closed, so a collapsed panel is still
 * informative rather than a blank line.
 */
function PanelSection({
  title,
  summary,
  children,
}: {
  title: string;
  summary?: string;
  children: React.ReactNode;
}) {
  // Closed by default: the panel opens as a list of what it holds, and one
  // click shows a section's controls.
  const [open, setOpen] = useState(false);
  return (
    <section>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-1 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground"
      >
        <ChevronDown className={cn("h-3 w-3 shrink-0 transition-transform", !open && "-rotate-90")} />
        {title}
        {!open && summary ? (
          <span className="ms-auto truncate font-mono text-[10px] font-normal normal-case tracking-normal opacity-70">
            {summary}
          </span>
        ) : null}
      </button>
      {open ? <div className="space-y-2">{children}</div> : null}
    </section>
  );
}

const WATER_INPUT_NAMES = ["drainage_density", "landcover_infiltration", "lineament_density", "ndvi", "rainfall", "slope", "twi"] as const;
const defaultWaterWeights = (): Record<string, number> => ({ drainage_density: 0.1, landcover_infiltration: 0.12, lineament_density: 0.26, ndvi: 0.08, rainfall: 0.08, slope: 0.18, twi: 0.18 });
function waterInputPaths(layers: import("./types").LayerInfo[]): Record<string, string> | null {
  const result: Record<string, string> = {};
  for (const input of WATER_INPUT_NAMES) {
    const match = layers.find((layer) => layer.group !== "output" && layer.name.toLowerCase() === input);
    if (!match) return null;
    result[input] = match.id;
  }
  return result;
}
export default function RunPanel() {
  const job = useWorkbenchStore((s) => s.job);
  const startJob = useWorkbenchStore((s) => s.startJob);
  const runSources = useWorkbenchStore((s) => s.runSources);
  const runComposite = useWorkbenchStore((s) => s.runComposite);
  const log = useWorkbenchStore((s) => s.log);
  const aoi = useWorkbenchStore((s) => s.health?.aoi);
  const aoiPolygon = useWorkbenchStore((s) => s.aoiPolygon);
  const aoiDefined = useWorkbenchStore((s) => s.aoiDefined);
  const recommended = useWorkbenchStore((s) => s.health?.coverage?.recommended);
  const api = useWorkbenchStore((s) => s.api);
  const layers = useWorkbenchStore((s) => s.layers);
  const weights = useWorkbenchStore((s) => s.weights);
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const refresh = useWorkbenchStore((s) => s.refresh);
  const revealLayer = useWorkbenchStore((s) => s.revealLayer);
  const [analysisBusy, setAnalysisBusy] = useState(false);

  // Collapsed sections carry their setting as a one-line summary.
  const targetSummary = aoi
    ? `${aoi.lat.toFixed(3)}, ${aoi.lon.toFixed(3)} ±${aoi.half_deg}°${aoiPolygon ? ` · ${aoiPolygon.length} pts` : ""}`
    : "not set";
  const coverageSummary = recommended ? `recommended ${recommended}` : "engine defaults";

  const busy = job?.status === "queued" || job?.status === "running";
  const lastLogLine = log[log.length - 1] ?? "";

  // Layer acquisition only: which coverages/composite to fetch for the AOI.
  // The sandbox imposes no survey category -- that choice belongs to the
  // guided Earth Observation flow. Here you start afresh: set a place,
  // fetch its layers, then explore, analyse or code against the engine
  // from the Python console, and promote the setup when it earns a run.
  const runOptions = useMemo(
    () => ({
      sources: Object.keys(runSources).length ? runSources : undefined,
      composite: runComposite,
    }),
    [runSources, runComposite],
  );

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="border-b border-border px-3 py-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Sandbox
        </h2>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto px-3 py-3">
        <PanelSection title="Target site" summary={targetSummary}>
          <AoiForm />
        </PanelSection>

        <PanelSection title="Data & coverage" summary={coverageSummary}>
          <SourcePicker />
          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={busy || !aoiDefined}
              onClick={() => {
                // The guard is the store's; this only keeps a disabled control
                // from doing anything if it is ever re-enabled out of order.
                if (!aoiDefined) return;
                void startJob(
                  (api) => api.fetch("missing", false, runOptions),
                  "Fetch missing layers",
                  { needsAoi: true },
                );
              }}
              title={aoiDefined ? undefined : NO_AOI_MESSAGE}
              className="flex flex-1 items-center justify-center gap-1 rounded border border-border px-2 py-1.5 text-[11px] hover:bg-accent disabled:opacity-50"
            >
              <Download className="h-3 w-3" /> Fetch missing
            </button>
          </div>
          {aoiDefined ? null : (
            <p className="mt-1.5 text-[10px] leading-snug text-muted-foreground">{NO_AOI_MESSAGE}</p>
          )}
        </PanelSection>

        <PanelSection title="Water suitability" summary="prepared raster inputs">
          <p className="text-[10px] leading-snug text-muted-foreground">
            Weighted overlay of local, single-band rasters normalized to 0–1. Exploratory screening only, not a groundwater prediction.
          </p>
          <button
            type="button"
            disabled={analysisBusy || !api || !aoiDefined || !waterInputPaths(layers)}
            onClick={() => {
              if (!api) return;
              const inputs = waterInputPaths(layers);
              if (!inputs) return;
              setAnalysisBusy(true);
              void api.runWater(inputs, weights.water ?? defaultWaterWeights())
                .then(async (result) => {
                  appendLog(`water overlay: ${result.valid_pixels} valid pixels; mean ${result.mean.toFixed(3)}; output ${result.output}`);
                  await refresh();
                  revealLayer(result.output);
                })
                .catch((error: unknown) => appendLog(`!! water overlay failed: ${error instanceof Error ? error.message : String(error)}`))
                .finally(() => setAnalysisBusy(false));
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded border border-border px-2 py-1.5 text-[11px] hover:bg-accent disabled:opacity-50"
          >
            {analysisBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Waves className="h-3 w-3" />}
            Run water overlay
          </button>
          {!waterInputPaths(layers) ? (
            <p className="text-[10px] text-muted-foreground">Requires matching rasters named drainage_density, landcover_infiltration, lineament_density, ndvi, rainfall, slope, and twi. Values must be 0–1.</p>
          ) : null}
        </PanelSection>
        <PanelSection title="Geodetic data" summary="satellite-measured">
          <GeodeticPanel />
        </PanelSection>
      </div>

      {busy && lastLogLine ? (
        <div className="border-t border-border bg-muted/30 px-3 py-2">
          <p className="truncate font-mono text-[10px] text-muted-foreground" title={lastLogLine}>
            {lastLogLine}
          </p>
        </div>
      ) : null}
    </div>
  );
}
