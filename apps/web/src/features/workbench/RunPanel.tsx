/**
 * The sandbox panel: AOI control and layer acquisition -- deliberately
 * category-free. The sandbox is a blank canvas where the operator sets a
 * place, fetches its layers, then codes against the engine's workspace or runs
 * one of the methods the engine ships. The suitability screens are NOT here:
 * four hard-coded category overlays used to be, each with its own input list
 * and default weights, which made this panel a second copy of
 * `apps/engine-rs/data/methods.json` -- and a copy is free to drift. The
 * Methods view owns them, and this panel points there. Every button talks to
 * the Rust engine, whose `/health` capabilities say which controls this build
 * serves.
 */

import {
  Activity,
  Building2,
  ChevronDown,
  Crosshair,
  Download,
  Droplets,
  FileText,
  FolderOpen,
  Layers,
  Leaf,
  Loader2,
  MapPin,
  Package,
  Satellite,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { cn } from "@/lib/utils";
import { aoiFromShapefile } from "@/lib/surveys/shapefile";
import { NO_AOI_MESSAGE, useWorkbenchStore } from "./workbench-store";
import { fetchRequest, opticalSourceOf } from "./fetchSelection";
import { OPTICAL_FIELDS } from "./types";
import type { SceneRow } from "./types";
import type { FetchLayer, FetchSelection } from "./types";
import { aoiFromGeoJson, aoiGeoJson } from "./aoiGeoJson";
import GeodeticPanel from "./GeodeticPanel";
import { readCloudMask, saveCloudMask } from "./prepare";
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


const CONTEXT_LAYERS = ["dem", "landcover"] as const;

const BAND_LABELS: Record<string, string> = {
  blue: "Blue",
  green: "Green",
  red: "Red",
  nir: "NIR",
  swir_1: "SWIR 1",
  swir_2: "SWIR 2",
  mask: "Mask",
};

const CLOUD_CEILINGS = [null, 5, 10, 20, 30, 50] as const;

/** How one optical product reads, in the few words a rail can carry. */
function productCaption(source: string): string {
  if (source === "s2_l2a") return "Sentinel-2 L2A · 10 m · one overpass";
  if (source.startsWith("gm_ls")) return "Landsat GeoMAD · 30 m · annual median";
  return "Sentinel-2 GeoMAD · 30 m · annual median";
}

/**
 * The provider card: the logo, the product, and the controls that shape one
 * request to it.
 *
 * Digital Earth Africa is named because the pixels are theirs — every layer this
 * engine fetches is a DE Africa WCS coverage — and the mark rides on its own
 * light plate so it reads the same in either theme instead of sitting on a white
 * rectangle in dark mode.
 */
function DeAfricaCard({ product, children }: { product: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-gradient-to-b from-muted/60 to-transparent p-2.5 shadow-sm">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold leading-tight text-foreground">
            Digital Earth Africa
          </p>
          <p className="truncate text-[10px] leading-tight text-muted-foreground">{product}</p>
        </div>
        <span className="shrink-0 rounded-full border border-border px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wide text-muted-foreground">
          anonymous
        </span>
      </div>
      <div className="mt-2.5 space-y-2">{children}</div>
    </div>
  );
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
      {children}
    </span>
  );
}

const chipClass = (active: boolean, disabled = false) =>
  cn(
    "rounded border px-1.5 py-0.5 text-[10px] transition-colors",
    active
      ? "border-primary bg-primary/10 font-medium text-foreground"
      : "border-border text-muted-foreground hover:bg-accent",
    disabled && "cursor-not-allowed opacity-40 hover:bg-transparent",
  );

/**
 * The imagery: which product, which season, which fields, which overpass.
 *
 * Everything here is a request, not a default: the engine downloads the ticked
 * fields of the ticked overpass and nothing else, so a control left alone costs
 * nothing.
 */
function ImagerySetup({
  selection,
  onChange,
  maskClouds,
  onMaskChange,
}: {
  selection: FetchSelection;
  onChange: (selection: FetchSelection) => void;
  maskClouds: boolean;
  onMaskChange: (masked: boolean) => void;
}) {
  const registry = useWorkbenchStore((s) => s.sources);
  const sources = useWorkbenchStore((s) => s.runSources);
  const setRunSources = useWorkbenchStore((s) => s.setRunSources);
  const composite = useWorkbenchStore((s) => s.runComposite);
  const setRunComposite = useWorkbenchStore((s) => s.setRunComposite);

  const selectClass =
    "w-full rounded border border-border bg-background px-1.5 py-1 text-[11px] outline-none focus-visible:ring-2 focus-visible:ring-ring";
  const spec = registry?.data_sources.optical;
  const opticalId = opticalSourceOf(sources, registry);
  const product = registry?.optical_products[opticalId];
  const years = product?.years ?? [2023];
  const windows = product?.windows ?? ["annual"];
  const year = years.includes(composite.year)
    ? composite.year
    : (years[Math.min(4, years.length - 1)] ?? 2023);
  const window = windows.includes(composite.window) ? composite.window : "annual";
  // A single scene and a median composite read the same two controls
  // differently: one picks which overpass to keep, the other which year to
  // average over, so the labels say which is which.
  const sceneBased = opticalId === "s2_l2a";
  const maskAvailable = sceneBased;

  const api = useWorkbenchStore((s) => s.api);
  // The dates that exist, not the dates someone guessed: read once per season,
  // keyed so a year change shows "loading" without a state write in the effect.
  const seasonKey = `${year}:${window}`;
  const [sceneState, setSceneState] = useState<{ key: string; rows: SceneRow[] } | null>(null);
  const scenes = sceneState?.key === seasonKey ? sceneState.rows : null;

  useEffect(() => {
    // An engine (or a test double) without `/scenes` leaves the picker with
    // "clearest in season", which is the same request with no date.
    if (!api?.scenes) return;
    let live = true;
    void api
      .scenes(year, window)
      .then((list) => {
        if (live) setSceneState({ key: seasonKey, rows: list.scenes });
      })
      .catch(() => {
        // An older engine has no /scenes, or the catalogue is down: the picker
        // keeps "clearest in season" rather than blocking the fetch.
        if (live) setSceneState({ key: seasonKey, rows: [] });
      });
    return () => {
      live = false;
    };
  }, [api, year, window, seasonKey]);

  const toggleBand = (band: string) => {
    const has = selection.bands.includes(band);
    onChange({
      ...selection,
      bands: has
        ? selection.bands.filter((entry) => entry !== band)
        : // Keep the product's order however the chips were ticked.
          OPTICAL_FIELDS.filter((field) => field === band || selection.bands.includes(field)),
    });
  };

  if (!spec) {
    return <p className="text-[10px] text-amber-600 dark:text-amber-400">Catalogue unavailable.</p>;
  }

  return (
    <>
      <label className="block">
        <FieldLabel>Product</FieldLabel>
        <select
          aria-label={spec.label}
          className={cn(selectClass, "mt-0.5")}
          value={opticalId}
          onChange={(event) => setRunSources({ ...sources, optical: event.target.value })}
        >
          {Object.entries(spec.options).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>

      <div className="grid grid-cols-2 gap-1.5">
        <label className="block">
          <FieldLabel>{sceneBased ? "Scene year" : "Composite year"}</FieldLabel>
          <select
            aria-label="Composite year"
            className={cn(selectClass, "mt-0.5")}
            value={year}
            onChange={(event) => setRunComposite({ ...composite, year: Number(event.target.value) })}
          >
            {[...years].reverse().map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <FieldLabel>{sceneBased ? "Season window" : "Composite window"}</FieldLabel>
          <select
            aria-label="Composite window"
            className={cn(selectClass, "mt-0.5")}
            value={window}
            onChange={(event) => setRunComposite({ ...composite, window: event.target.value })}
          >
            {windows.map((w) => (
              <option key={w} value={w}>
                {registry?.composite_windows[w] ?? w}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div>
        <div className="flex items-baseline justify-between">
          <FieldLabel>Fields</FieldLabel>
          <button
            type="button"
            onClick={() => onChange({ ...selection, bands: [...OPTICAL_FIELDS] })}
            className="text-[10px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            all
          </button>
        </div>
        <div className="mt-1 flex flex-wrap gap-1">
          {OPTICAL_FIELDS.map((band) => {
            const unavailable = band === "mask" && !maskAvailable;
            return (
              <button
                key={band}
                type="button"
                aria-pressed={selection.bands.includes(band)}
                disabled={unavailable}
                title={unavailable ? "A composite has no mask" : undefined}
                onClick={() => toggleBand(band)}
                className={chipClass(selection.bands.includes(band), unavailable)}
              >
                {BAND_LABELS[band] ?? band}
              </button>
            );
          })}
        </div>
      </div>

      {/* The mask is a decision about the pixels an index reads, not another
          field to download: the scene classification arrives with every s2_l2a
          scene, and what it does with it is the operator's to say. */}
      <div className="space-y-1">
        <label className="flex items-center gap-1.5 text-[11px] text-foreground">
          <input
            type="checkbox"
            checked={maskClouds}
            onChange={(event) => onMaskChange(event.target.checked)}
            className="size-3 shrink-0 accent-primary"
          />
          Mask clouds
        </label>
        <p className="text-[10px] leading-snug text-muted-foreground">
          The scene classification removes cloud, cloud shadow and snow. Masked pixels are
          NoData — unmasked, an index through cloud is a number about the cloud.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <label className="block">
          <FieldLabel>Max cloud</FieldLabel>
          <select
            aria-label="Max cloud"
            className={cn(selectClass, "mt-0.5")}
            value={selection.maxCloud === null ? "any" : String(selection.maxCloud)}
            onChange={(event) =>
              onChange({
                ...selection,
                maxCloud: event.target.value === "any" ? null : Number(event.target.value),
              })
            }
          >
            {CLOUD_CEILINGS.map((ceiling) => (
              <option key={ceiling === null ? "any" : ceiling} value={ceiling === null ? "any" : ceiling}>
                {ceiling === null ? "Any" : `≤ ${ceiling}%`}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <FieldLabel>Overpass</FieldLabel>
          <select
            aria-label="Overpass"
            className={cn(selectClass, "mt-0.5")}
            value={selection.date}
            onChange={(event) => onChange({ ...selection, date: event.target.value })}
          >
            <option value="">Clearest in season</option>
            {scenes === null ? (
              <option value={selection.date} disabled>
                Loading overpasses…
              </option>
            ) : null}
            {scenes?.map((scene) => (
              <option key={scene.id} value={scene.date}>
                {scene.date} · {scene.cloud_cover_percent.toFixed(0)}% cloud
              </option>
            ))}
            {selection.date && !scenes?.some((scene) => scene.date === selection.date) ? (
              // Kept visible rather than quietly cleared: a date with no
              // overpass is what the engine refuses, and the operator should
              // see the value that fails.
              <option value={selection.date}>{selection.date} · no overpass</option>
            ) : null}
          </select>
        </label>
      </div>
    </>
  );
}

/**
 * The context coverages, one row each: what it is, and which product of it.
 *
 * They are context, not the subject: terrain and land cover give imagery its
 * scale and its classes, and a method that needs them asks for them.
 */
function ContextSetup({
  selection,
  onChange,
}: {
  selection: FetchSelection;
  onChange: (selection: FetchSelection) => void;
}) {
  const registry = useWorkbenchStore((s) => s.sources);
  const sources = useWorkbenchStore((s) => s.runSources);
  const setRunSources = useWorkbenchStore((s) => s.setRunSources);

  const selectClass =
    "mt-0.5 w-full rounded border border-border bg-background px-1.5 py-1 text-[11px] outline-none focus-visible:ring-2 focus-visible:ring-ring";

  const toggleLayer = (layer: FetchLayer) => {
    const has = selection.layers.includes(layer);
    onChange({
      ...selection,
      layers: has
        ? selection.layers.filter((entry) => entry !== layer)
        : ([...selection.layers, layer] as FetchLayer[]),
    });
  };

  if (!registry) {
    return <p className="text-[10px] text-amber-600 dark:text-amber-400">Catalogue unavailable.</p>;
  }

  return (
    <>
      {CONTEXT_LAYERS.map((layer) => {
        const spec = registry.data_sources[layer];
        if (!spec) return null;
        const on = selection.layers.includes(layer);
        return (
          <div key={layer}>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-pressed={on}
                onClick={() => toggleLayer(layer)}
                className={chipClass(on)}
              >
                {layer === "dem" ? "DEM" : "Land cover"}
              </button>
              <span className="truncate text-[10px] text-muted-foreground">
                {on ? "context for this AOI" : "not fetched"}
              </span>
            </div>
            <select
              aria-label={spec.label}
              className={selectClass}
              value={sources[layer] ?? spec.default}
              onChange={(event) => setRunSources({ ...sources, [layer]: event.target.value })}
            >
              {Object.entries(spec.options).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        );
      })}
    </>
  );
}

/**
 * A panel section that collapses like a layer group does. The summary keeps the
 * setting readable while the section is closed, so a collapsed panel is still
 * informative rather than a blank line.
 *
 * Exported because the Prepare view is built from the same primitive: two
 * panels in one sidebar that fold differently is two panels nobody can trust.
 */
export function PanelSection({
  title,
  icon: Icon,
  summary,
  defaultOpen = false,
  children,
}: {
  title: string;
  icon?: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  summary?: string;
  /** Sections start folded, except the one the panel exists for. */
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  // Closed by default: the panel opens as a list of what it holds, and one
  // click shows a section's controls.
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="border-b border-border/50 pb-2.5 last:border-0 last:pb-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-1.5 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
      >
        <ChevronDown className={cn("h-3 w-3 shrink-0 transition-transform", !open && "-rotate-90")} />
        {Icon ? <Icon className="h-3.5 w-3.5 shrink-0 opacity-80" aria-hidden /> : null}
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

export default function RunPanel() {
  const job = useWorkbenchStore((s) => s.job);
  const startJob = useWorkbenchStore((s) => s.startJob);
  const runSources = useWorkbenchStore((s) => s.runSources);
  const runComposite = useWorkbenchStore((s) => s.runComposite);
  const log = useWorkbenchStore((s) => s.log);
  const aoi = useWorkbenchStore((s) => s.health?.aoi);
  const aoiPolygon = useWorkbenchStore((s) => s.aoiPolygon);
  const aoiDefined = useWorkbenchStore((s) => s.aoiDefined);
  const capabilities = useWorkbenchStore((s) => s.health?.capabilities);
  // An older engine without /fetch declines honestly instead of a dead
  // button; absent capabilities (health not loaded yet) assume available.
  const fetchCapable = capabilities?.fetch !== false;
  const dossierCapable = capabilities?.dossier !== false;
  // The `indices` key is part of the health contract (types.ts belongs to the
  // store side); read it through a widened shape so this compiles either way.
  const indicesCapable = (capabilities as { indices?: boolean } | undefined)?.indices !== false;
  const openFileManager = useWorkbenchStore((s) => s.openFileManager);
  const connection = useWorkbenchStore((s) => s.connection);

  // Collapsed sections carry their setting as a one-line summary.
  const targetSummary = aoi
    ? `${aoi.lat.toFixed(3)}, ${aoi.lon.toFixed(3)} ±${aoi.half_deg}°${aoiPolygon ? ` · ${aoiPolygon.length} pts` : ""}`
    : "not set";

  const busy = job?.status === "queued" || job?.status === "running";
  const lastLogLine = log[log.length - 1] ?? "";

  // Layer acquisition only: which coverages/composite to fetch for the AOI.
  // The sandbox imposes no survey category -- that choice belongs to the
  // guided Earth Observation flow. Here you start afresh: set a place,
  // fetch its layers, then explore, analyse or code against the engine
  // from the Python console, and promote the setup when it earns a run.
  const selection = useWorkbenchStore((s) => s.runFetch);
  const setRunFetch = useWorkbenchStore((s) => s.setRunFetch);
  // What the index buttons do with the scene classification; the checkbox is in
  // the imagery card, and the same flag travels to the Prepare view's NDVI.
  // Read when the view mounts: the choice is the operator's, remembered per
  // machine (see readCloudMask), and the Prepare view reads the same key.
  const [maskClouds, setMasked] = useState(readCloudMask);
  const setMaskClouds = useCallback((masked: boolean) => {
    setMasked(masked);
    saveCloudMask(masked);
  }, []);
  const registry = useWorkbenchStore((s) => s.sources);
  const opticalSource = opticalSourceOf(runSources, registry);
  const imageryRequest = useMemo(
    () =>
      fetchRequest(
        { ...selection, layers: ["optical"] },
        { sources: runSources, composite: runComposite, opticalSource },
      ),
    [selection, runSources, runComposite, opticalSource],
  );
  const contextLayers = selection.layers.filter((layer) => layer !== "optical");
  const contextRequest = useMemo(
    () =>
      fetchRequest(
        { ...selection, layers: contextLayers },
        { sources: runSources, composite: runComposite, opticalSource },
      ),
    [selection, contextLayers, runSources, runComposite, opticalSource],
  );

  const imagerySummary = `${selection.bands.length} of ${OPTICAL_FIELDS.length} fields${
    selection.maxCloud === null ? "" : ` · ≤${selection.maxCloud}% cloud`
  }${selection.date ? ` · ${selection.date}` : ""}`;


  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-center gap-1.5 border-b border-border px-3 py-2">
        <span
          aria-hidden="true"
          title={connection === "ready" ? "engine ready" : `engine ${connection}`}
          className={cn(
            "h-1.5 w-1.5 shrink-0 rounded-full",
            connection === "ready"
              ? "bg-emerald-500"
              : connection === "connecting"
                ? "animate-pulse bg-amber-500"
                : "bg-muted-foreground/50",
          )}
        />
        <h2 className="min-w-0 flex-1 truncate text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Sandbox
        </h2>
        {/* No capability check and no AOI check on purpose: the workspace's
            files are the operator's own, and a control that appears only for
            some engine builds is a control nobody can rely on. The manager
            answers "engine not connected" honestly when it is not. */}
        <button
          type="button"
          aria-label="Workspace files"
          title="Browse the project workspace — every folder, including data/external and outputs"
          onClick={() => openFileManager("")}
          className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
          Files
        </button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto px-3 py-3">
        <PanelSection title="Target site" icon={MapPin} summary={targetSummary}>
          <AoiForm />
        </PanelSection>

        <PanelSection title="Satellite imagery" icon={Satellite} summary={imagerySummary} defaultOpen>
          <DeAfricaCard product={productCaption(opticalSource)}>
            <ImagerySetup
              selection={selection}
              onChange={setRunFetch}
              maskClouds={maskClouds}
              onMaskChange={setMaskClouds}
            />
            <button
              type="button"
              disabled={busy || !aoiDefined || !fetchCapable || !selection.layers.includes("optical")}
              onClick={() => {
                if (!aoiDefined || !selection.layers.includes("optical")) return;
                void startJob(
                  (api) => api.fetch(["optical"], imageryRequest),
                  "Fetch Sentinel-2 imagery",
                  { needsAoi: true },
                );
              }}
              title={
                !aoiDefined
                  ? NO_AOI_MESSAGE
                  : !fetchCapable
                    ? "This engine build does not serve fetch — restart the app to reload the engine"
                    : undefined
              }
              className="inline-flex items-center justify-center gap-1.5 rounded-md bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" /> Fetch imagery
            </button>
            <p className="text-[10px] leading-snug text-muted-foreground">
              {selection.bands.length} field{selection.bands.length === 1 ? "" : "s"} of the{" "}
              {selection.date ? "named overpass" : "clearest overpass"} in the season, clipped to the
              AOI. Copernicus Sentinel-2, served by Digital Earth Africa — no key, no account.
            </p>
            {aoiDefined ? null : (
              <p className="text-[10px] leading-snug text-muted-foreground">{NO_AOI_MESSAGE}</p>
            )}
            {fetchCapable ? null : (
              <p className="text-[10px] leading-snug text-amber-600 dark:text-amber-400">
                This engine build has no fetch endpoint — restart the app to reload the engine it
                starts.
              </p>
            )}
          </DeAfricaCard>
        </PanelSection>

        <PanelSection
          title="Context layers"
          icon={Layers}
          summary={contextLayers.length ? contextLayers.join(" · ") : "none"}
        >
          <ContextSetup selection={selection} onChange={setRunFetch} />
          <button
            type="button"
            disabled={busy || !aoiDefined || !fetchCapable || contextLayers.length === 0}
            onClick={() => {
              if (!aoiDefined || contextLayers.length === 0) return;
              void startJob(
                (api) => api.fetch(contextLayers, contextRequest),
                `Fetch ${contextLayers.join(", ")}`,
                { needsAoi: true },
              );
            }}
            title={!aoiDefined ? NO_AOI_MESSAGE : undefined}
            className="inline-flex items-center justify-center gap-1.5 rounded border border-border px-2.5 py-1 text-[11px] hover:bg-accent disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" /> Fetch context
          </button>
          <p className="text-[10px] leading-snug text-muted-foreground">
            Terrain and land cover, from the same DE Africa service. A method that reads them will
            say so; nothing here is fetched unless you ask.
          </p>
        </PanelSection>

        <PanelSection title="Products" icon={Package} summary="dossier · indices">
          {/* One control per row, top to bottom: these do not fit three abreast
              in a rail this narrow, and a squeezed label is a button nobody
              reads before pressing. All four work on imagery the workspace
              already holds; none of them goes and gets more. */}
          <div className="flex flex-col gap-1.5">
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
            <button
              type="button"
              disabled={busy || !aoiDefined || !indicesCapable}
              onClick={() => {
                // The guard is the store's; this only keeps a disabled control
                // from doing anything if it is ever re-enabled out of order.
                if (!aoiDefined) return;
                void startJob(
                  (api) => api.indices("ndvi", undefined, maskClouds),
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
                  (api) => api.indices("ndwi", undefined, maskClouds),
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
                  (api) => api.indices("ndbi", undefined, maskClouds),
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

        <PanelSection title="Geodetic data" icon={Activity} summary="satellite-measured">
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
