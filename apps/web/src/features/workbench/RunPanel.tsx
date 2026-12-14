/**
 * The sandbox panel: AOI control and layer acquisition -- deliberately
 * category-free. The guided survey categories (water / minerals / soil /
 * hazard, with their weights and constraints) belong to the Earth
 * Observation flow; the sandbox is a blank canvas where the operator sets
 * a place, fetches its layers, then explores, scores prepared rasters with
 * the per-category overlays below, codes against the engine's workspace,
 * or promotes the setup to a guided EO run. Every button talks to the Rust
 * engine, whose `/health` capabilities say which controls this build serves.
 */

import {
  Building2,
  ChartLine,
  ChevronDown,
  Crosshair,
  Download,
  Droplets,
  FileText,
  Leaf,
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
  // Attribution (client) is the engine's current value, kept live.
  const client = health?.client ?? "";

  const [applying, setApplying] = useState(false);
  const [aoiError, setAoiError] = useState<string | null>(null);
  // What the field shows. `null` means "follow the map": the geometry is
  // generated from the ring or the box, and the operator's own edit wins until
  // it is applied.
  const [aoiDraft, setAoiDraft] = useState<string | null>(null);
  // Drawing or clearing on the map replaces whatever was typed here, the same
  // way the map replaces the engine's AOI.
  const [drawnRing, setDrawnRing] = useState(aoiPolygon);
  // Compare by value: refresh() hands fresh objects each time, and an
  // identity compare would wipe the operator's in-progress draft.
  if (JSON.stringify(aoiPolygon ?? null) !== JSON.stringify(drawnRing ?? null)) {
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
  if (JSON.stringify(aoi ?? null) !== JSON.stringify(syncedAoi ?? null)) {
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
        await applyTarget({
          lat: parsed.lat,
          lon: parsed.lon,
          half_deg: parsed.halfDeg ?? clampHalfDeg(halfDeg),
          client,
          polygon: parsed.ring,
        });
        // Adopt the ring only once the engine accepted it; on a 422 the draft
        // stays in the field for editing.
        setAoiPolygon(parsed.ring);
      } else {
        await applyTarget({
          lat, lon, half_deg: halfDeg, client,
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
            value={Number.isFinite(halfDeg) ? halfDeg : ""}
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
            onChange={(event) => {
              void onAoiFile(event.target.files?.[0] ?? null);
              event.target.value = "";
            }}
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

/**
 * The catalogue inputs and default weights per overlay category, mirroring
 * `apps/engine-rs/data/catalogue.json`. The engine's `/weights` win when
 * loaded; these defaults only name the inputs a section needs.
 */
const CATEGORY_INPUTS: Record<string, string[]> = {
  water: ["drainage_density", "landcover_infiltration", "lineament_density", "ndvi", "rainfall", "slope", "twi"],
  minerals: ["endowment", "ferrous_mafic", "gravity_gradient", "hydroxyl_clay", "iron_oxide", "lineament_density", "lineament_intersections", "relative_relief"],
  soil: ["erosion_risk", "landcover", "rainfall", "soil_moisture", "vegetation", "wetness"],
  hazard: ["drought_stress", "erosion_washout", "flood_inundation", "slope_failure", "wildfire_fuel"],
};

const CATEGORY_DEFAULT_WEIGHTS: Record<string, Record<string, number>> = {
  water: { drainage_density: 0.1, landcover_infiltration: 0.12, lineament_density: 0.26, ndvi: 0.08, rainfall: 0.08, slope: 0.18, twi: 0.18 },
  minerals: { endowment: 0.06, ferrous_mafic: 0.12, gravity_gradient: 0.1, hydroxyl_clay: 0.12, iron_oxide: 0.12, lineament_density: 0.24, lineament_intersections: 0.17, relative_relief: 0.07 },
  soil: { erosion_risk: 0.25, landcover: 0.15, rainfall: 0.1, soil_moisture: 0.2, vegetation: 0.18, wetness: 0.12 },
  hazard: { drought_stress: 0.15, erosion_washout: 0.2, flood_inundation: 0.3, slope_failure: 0.2, wildfire_fuel: 0.15 },
};

const OVERLAY_SECTIONS: Array<{ category: string; title: string; blurb: string }> = [
  {
    category: "water",
    title: "Water suitability",
    blurb: "Weighted overlay of local, single-band rasters normalized to 0–1. Exploratory screening only, not a groundwater prediction.",
  },
  {
    category: "minerals",
    title: "Minerals suitability",
    blurb: "Weighted overlay of local, single-band rasters normalized to 0–1 over the minerals catalogue inputs. Exploratory screening only, not a prospectivity finding.",
  },
  {
    category: "soil",
    title: "Soil suitability",
    blurb: "Weighted overlay of local, single-band rasters normalized to 0–1 over the soil catalogue inputs. Exploratory screening only, not a soil survey.",
  },
  {
    category: "hazard",
    title: "Hazard suitability",
    blurb: "Weighted overlay of local, single-band rasters normalized to 0–1 over the hazard catalogue inputs. Exploratory screening only, not a hazard assessment.",
  },
];

function categoryInputPaths(
  layers: import("./types").LayerInfo[],
  category: string,
): Record<string, string> | null {
  const result: Record<string, string> = {};
  for (const input of CATEGORY_INPUTS[category] ?? []) {
    const match = layers.find((layer) => layer.group !== "output" && layer.name.toLowerCase() === input);
    if (!match) return null;
    result[input] = match.id;
  }
  return result;
}

/** One category's prepared-raster overlay: same shape for every category. */
function OverlaySection({ category, title, blurb }: { category: string; title: string; blurb: string }) {
  const api = useWorkbenchStore((s) => s.api);
  const layers = useWorkbenchStore((s) => s.layers);
  const weights = useWorkbenchStore((s) => s.weights);
  const aoiDefined = useWorkbenchStore((s) => s.aoiDefined);
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const refresh = useWorkbenchStore((s) => s.refresh);
  const revealLayer = useWorkbenchStore((s) => s.revealLayer);
  const [analysisBusy, setAnalysisBusy] = useState(false);
  const inputs = categoryInputPaths(layers, category);
  const runWeights = weights[category] ?? CATEGORY_DEFAULT_WEIGHTS[category] ?? {};

  return (
    <PanelSection title={title} summary="prepared raster inputs">
      <p className="text-[10px] leading-snug text-muted-foreground">{blurb}</p>
      <button
        type="button"
        disabled={analysisBusy || !api || !aoiDefined || !inputs}
        onClick={() => {
          if (!api || !inputs) return;
          setAnalysisBusy(true);
          void api.runOverlay(category, inputs, runWeights)
            .then(async (result) => {
              appendLog(`${category} overlay: ${result.valid_pixels} valid pixels; mean ${result.mean.toFixed(3)}; output ${result.output}`);
              await refresh();
              revealLayer(result.output);
            })
            .catch((error: unknown) => appendLog(`!! ${category} overlay failed: ${error instanceof Error ? error.message : String(error)}`))
            .finally(() => setAnalysisBusy(false));
        }}
        className="flex w-full items-center justify-center gap-1.5 rounded border border-border px-2 py-1.5 text-[11px] hover:bg-accent disabled:opacity-50"
      >
        {analysisBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Waves className="h-3 w-3" />}
        Run {category} overlay
      </button>
      {!inputs ? (
        <p className="text-[10px] text-muted-foreground">
          Requires matching rasters named {(CATEGORY_INPUTS[category] ?? []).join(", ")}. Values must be 0–1.
        </p>
      ) : null}
    </PanelSection>
  );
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
  const capabilities = useWorkbenchStore((s) => s.health?.capabilities);
  // An older engine without /fetch declines honestly instead of a dead
  // button; absent capabilities (health not loaded yet) assume available.
  const fetchCapable = capabilities?.fetch !== false;
  const timeseriesCapable = capabilities?.timeseries !== false;
  const dossierCapable = capabilities?.dossier !== false;
  // The `indices` key is part of the health contract (types.ts belongs to the
  // store side); read it through a widened shape so this compiles either way.
  const indicesCapable = (capabilities as { indices?: boolean } | undefined)?.indices !== false;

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
              disabled={busy || !aoiDefined || !fetchCapable}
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
              title={!aoiDefined ? NO_AOI_MESSAGE : !fetchCapable ? "This engine build does not serve fetch — restart the app to reload the engine" : undefined}
              className="flex flex-1 items-center justify-center gap-1 rounded border border-border px-2 py-1.5 text-[11px] hover:bg-accent disabled:opacity-50"
            >
              <Download className="h-3 w-3" /> Fetch missing
            </button>
          </div>
          {aoiDefined ? null : (
            <p className="mt-1.5 text-[10px] leading-snug text-muted-foreground">{NO_AOI_MESSAGE}</p>
          )}
          {fetchCapable ? null : (
            <p className="mt-1.5 text-[10px] leading-snug text-amber-600 dark:text-amber-400">
              This engine build has no fetch endpoint — restart the app to reload the engine it starts.
            </p>
          )}
        </PanelSection>

        <PanelSection title="Products" summary="time series · dossier · indices">
          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={busy || !aoiDefined || !timeseriesCapable}
              onClick={() => {
                // The guard is the store's; this only keeps a disabled control
                // from doing anything if it is ever re-enabled out of order.
                if (!aoiDefined) return;
                void startJob(
                  (api) => api.timeseries(),
                  "Time series",
                  { needsAoi: true },
                );
              }}
              title={!aoiDefined ? NO_AOI_MESSAGE : !timeseriesCapable ? "This engine build does not serve timeseries — restart the app to reload the engine" : undefined}
              className="flex flex-1 items-center justify-center gap-1 rounded border border-border px-2 py-1.5 text-[11px] hover:bg-accent disabled:opacity-50"
            >
              <ChartLine className="h-3 w-3" /> Time series
            </button>
            <button
              type="button"
              disabled={busy || !aoiDefined || !dossierCapable}
              onClick={() => {
                if (!aoiDefined) return;
                void startJob(
                  (api) => api.dossier(),
                  "Generate dossier",
                  { needsAoi: true },
                );
              }}
              title={!aoiDefined ? NO_AOI_MESSAGE : !dossierCapable ? "This engine build does not serve dossier — restart the app to reload the engine" : undefined}
              className="flex flex-1 items-center justify-center gap-1 rounded border border-border px-2 py-1.5 text-[11px] hover:bg-accent disabled:opacity-50"
            >
              <FileText className="h-3 w-3" /> Dossier
            </button>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              disabled={busy || !aoiDefined || !indicesCapable}
              onClick={() => {
                // The guard is the store's; this only keeps a disabled control
                // from doing anything if it is ever re-enabled out of order.
                if (!aoiDefined) return;
                void startJob(
                  (api) => api.indices("ndvi"),
                  "NDVI",
                  { needsAoi: true },
                );
              }}
              title={!aoiDefined ? NO_AOI_MESSAGE : !indicesCapable ? "This engine build does not serve indices — restart the app to reload the engine" : undefined}
              className="flex items-center justify-center gap-1 rounded border border-border px-2 py-1.5 text-[11px] hover:bg-accent disabled:opacity-50"
            >
              <Leaf className="h-3 w-3" /> NDVI
            </button>
            <button
              type="button"
              disabled={busy || !aoiDefined || !indicesCapable}
              onClick={() => {
                if (!aoiDefined) return;
                void startJob(
                  (api) => api.indices("ndwi"),
                  "NDWI",
                  { needsAoi: true },
                );
              }}
              title={!aoiDefined ? NO_AOI_MESSAGE : !indicesCapable ? "This engine build does not serve indices — restart the app to reload the engine" : undefined}
              className="flex items-center justify-center gap-1 rounded border border-border px-2 py-1.5 text-[11px] hover:bg-accent disabled:opacity-50"
            >
              <Droplets className="h-3 w-3" /> NDWI
            </button>
            <button
              type="button"
              disabled={busy || !aoiDefined || !indicesCapable}
              onClick={() => {
                if (!aoiDefined) return;
                void startJob(
                  (api) => api.indices("ndbi"),
                  "NDBI",
                  { needsAoi: true },
                );
              }}
              title={!aoiDefined ? NO_AOI_MESSAGE : !indicesCapable ? "This engine build does not serve indices — restart the app to reload the engine" : undefined}
              className="flex items-center justify-center gap-1 rounded border border-border px-2 py-1.5 text-[11px] hover:bg-accent disabled:opacity-50"
            >
              <Building2 className="h-3 w-3" /> NDBI
            </button>
          </div>
          {aoiDefined ? null : (
            <p className="mt-1.5 text-[10px] leading-snug text-muted-foreground">{NO_AOI_MESSAGE}</p>
          )}
          {timeseriesCapable ? null : (
            <p className="mt-1.5 text-[10px] leading-snug text-amber-600 dark:text-amber-400">
              This engine build has no timeseries endpoint — restart the app to reload the engine it starts.
            </p>
          )}
          {dossierCapable ? null : (
            <p className="mt-1.5 text-[10px] leading-snug text-amber-600 dark:text-amber-400">
              This engine build has no dossier endpoint — restart the app to reload the engine it starts.
            </p>
          )}
          {indicesCapable ? null : (
            <p className="mt-1.5 text-[10px] leading-snug text-amber-600 dark:text-amber-400">
              This engine build has no indices endpoint — restart the app to reload the engine it starts.
            </p>
          )}
        </PanelSection>

        {OVERLAY_SECTIONS.map((section) => (
          <OverlaySection key={section.category} {...section} />
        ))}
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
