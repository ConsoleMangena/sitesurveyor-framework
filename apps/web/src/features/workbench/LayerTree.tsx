/**
 * The layer tree: every raster the engine holds, grouped like a GIS project.
 *
 * Visibility, opacity and colormap per layer — the same knobs QGIS puts on a
 * layer, driving the engine's live XYZ tile renderer rather than a client-side
 * re-implementation. Per layer: band picker, true-colour (RGB) toggle for
 * optical rasters, an explicit min/max stretch with a histogram read from
 * the engine's stats endpoint. Uploaded GeoJSON/KML vectors from below are
 * drawn client-side on the canvas.
 *
 * The panel reads top-down the way an operator thinks about it: which rasters
 * exist (searchable, counted, grouped by where they came from), then one row
 * per raster with its visibility and colour, then the style editor for the row
 * that is open, then the operator's own vectors.
 */

import {
  ChartColumn,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  FilePlus2,
  GitCompareArrows,
  Layers,
  RotateCw,
  Scissors,
  Search,
  Trash2,
  TriangleAlert,
  Upload,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useWorkbenchStore } from "./workbench-store";
import { COLORMAPS, GROUP_LABELS, type LayerInfo, type LayerStats } from "./types";
import { parseVectorFile } from "./vectors";
import {
  CATEGORY_LEGEND_CODES,
  CATEGORY_RASTER_PALETTE,
  CATEGORY_ZONE_LABELS,
  type DossierCategory,
} from "@/lib/surveys/labels";

/** Classified zone rasters get a legend; indices carry the raw score, no legend needed. */
function legendCategoryFor(layer: LayerInfo): DossierCategory | null {
  const name = layer.name.toLowerCase();
  if (!name.includes("zones")) return null;
  if (name.includes("groundwater")) return "water";
  if (name.includes("mineral")) return "minerals";
  if (name.includes("soil")) return "soil_land";
  if (name.includes("hazard")) return "hazard_safety";
  return null;
}

/**
 * A readable swatch per colormap, so a row says what it looks like on the map
 * instead of naming a scheme. Names are the engine's matplotlib list.
 */
const COLORMAP_SWATCHES: Record<string, string> = {
  viridis: "linear-gradient(90deg, #440154, #3b528b, #21918c, #5ec962, #fde725)",
  terrain: "linear-gradient(90deg, #333399, #00cc00, #ffff99, #cc6600, #ffffff)",
  turbo:
    "linear-gradient(90deg, #30123b, #4675ed, #1bcfd4, #61fc6c, #d1e834, #fe9b2d, #cb2a04, #7a0403)",
  RdYlGn: "linear-gradient(90deg, #a50026, #f46d43, #fee08b, #a6d96a, #1a9850, #006837)",
  RdBu: "linear-gradient(90deg, #67001f, #d6604d, #fddbc7, #f7f7f7, #92c5de, #2166ac, #053061)",
  gray: "linear-gradient(90deg, #000000, #ffffff)",
  magma: "linear-gradient(90deg, #000004, #3b0f70, #8c2981, #de4968, #fe9f6d, #fcfdbf)",
  YlOrBr: "linear-gradient(90deg, #ffffe5, #fee391, #fec44f, #ec7014, #993404, #662506)",
  OrRd: "linear-gradient(90deg, #fff7ec, #fdbb84, #ef6548, #d7301f, #7f0000)",
  Blues: "linear-gradient(90deg, #f7fbff, #c6dbef, #6baed6, #2171b5, #08306b)",
};

function swatchFor(cmap: string): string {
  return COLORMAP_SWATCHES[cmap] ?? "linear-gradient(90deg, #64748b, #cbd5e1)";
}

function LegendBox({ layer }: { layer: LayerInfo }) {
  const category = legendCategoryFor(layer);
  if (!category) return null;
  const labels = CATEGORY_ZONE_LABELS[category];
  const palette = CATEGORY_RASTER_PALETTE[category];
  return (
    <div className="space-y-0.5">
      <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Legend</p>
      {CATEGORY_LEGEND_CODES[category].map((code) => (
        <div key={code} className="flex items-center gap-1.5 text-[10px]">
          <span
            className="inline-block h-2.5 w-2.5 shrink-0 rounded-[2px] border border-border"
            style={{ backgroundColor: palette[code] ?? "transparent" }}
          />
          <span className="truncate">{labels[code] ?? `Class ${code}`}</span>
        </div>
      ))}
    </div>
  );
}

const GROUP_ORDER: LayerInfo["group"][] = ["output", "external", "raw"];

/**
 * The layers in the order the canvas stacks them.
 *
 * `layerOrder` is the one true order — the map z-orders by it — so the tree
 * lists by it as well, and each row's up/down moves an entry in the same list
 * that decides whether those buttons are enabled. Listing the engine's
 * inventory (`layers`) here is what let "Move up" rewrite this panel while the
 * map stayed put. An empty order means nothing has been stacked yet, so the
 * inventory's own order stands, and a layer the order does not name yet (it
 * arrived between a refresh and the render that follows) keeps its inventory
 * seat at the end rather than jumping to the top.
 */
function inStackOrder(layers: LayerInfo[], layerOrder: string[]): LayerInfo[] {
  if (layerOrder.length === 0) return layers;
  const rank = (id: string) => {
    const index = layerOrder.indexOf(id);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };
  // The sort is stable, so unnamed layers keep the relative order the engine
  // gave them rather than shuffling on every render.
  return [...layers].sort((a, b) => rank(a.id) - rank(b.id));
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function Histogram({ stats }: { stats: LayerStats }) {
  const max = Math.max(...stats.histogram, 1);
  return (
    <div>
      <div className="flex h-8 items-end gap-px" aria-hidden>
        {stats.histogram.map((value, i) => (
          <div
            key={i}
            className="flex-1 bg-primary/60"
            style={{ height: `${Math.max(4, (value / max) * 100)}%` }}
          />
        ))}
      </div>
      <div className="flex justify-between font-mono text-[9px] text-muted-foreground tabular-nums">
        <span>{stats.min?.toFixed(2) ?? "—"}</span>
        <span>mean {stats.mean?.toFixed(2) ?? "—"}</span>
        <span>{stats.max?.toFixed(2) ?? "—"}</span>
      </div>
    </div>
  );
}

/** A labelled row inside the open layer's editor. */
function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</span>
        {hint ? <span className="font-mono text-[10px] tabular-nums text-muted-foreground">{hint}</span> : null}
      </div>
      {children}
    </div>
  );
}

const controlClass =
  "w-full rounded border border-border bg-background px-1.5 py-1 font-mono text-[11px] text-foreground";

function LayerRow({ layer, revealed }: { layer: LayerInfo; revealed?: boolean }) {
  const styleFor = useWorkbenchStore((s) => s.styleFor);
  const setStyle = useWorkbenchStore((s) => s.setStyle);
  const toggleLayer = useWorkbenchStore((s) => s.toggleLayer);
  const reorderLayer = useWorkbenchStore((s) => s.reorderLayer);
  const compareWith = useWorkbenchStore((s) => s.compareWith);
  const setCompareWith = useWorkbenchStore((s) => s.setCompareWith);
  const job = useWorkbenchStore((s) => s.job);
  const layerOrder = useWorkbenchStore((s) => s.layerOrder);
  const allLayers = useWorkbenchStore((s) => s.layers);
  const refresh = useWorkbenchStore((s) => s.refresh);
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const api = useWorkbenchStore((s) => s.api);
  const [open, setOpen] = useState(false);
  const [stats, setStats] = useState<LayerStats | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);

  // The AOI stats panel is a second, independent stats read: same shape, but
  // restricted to the drawn area of interest. It expands inline under the row.
  const [aoiOpen, setAoiOpen] = useState(false);
  const [aoiStats, setAoiStats] = useState<LayerStats | null>(null);
  const [aoiStatsError, setAoiStatsError] = useState<string | null>(null);
  const [aoiLoading, setAoiLoading] = useState(false);
  const [clipping, setClipping] = useState(false);
  const aoiRequest = useRef(0);
  // Two-click arm for deleting a layer file from the engine's disk.
  const [armedDelete, setArmedDelete] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const style = styleFor(layer.id);
  const bands = layer.bands?.length ? layer.bands : undefined;
  const activeBand = style.band ?? bands?.[0] ?? "1";
  const canRgb = ["red", "green", "blue"].every((b) => bands?.includes(b));
  // Where this row sits in the stack it is listed in, so the buttons gate on
  // the very list the canvas z-orders by: up greyed at the top, down greyed at
  // the bottom, and nothing else.
  const stack = inStackOrder(allLayers, layerOrder);
  const index = stack.findIndex((l) => l.id === layer.id);

  useEffect(() => {
    if (!open || !api) return;
    let cancelled = false;
    api
      .layerStats(layer.id, { band: activeBand })
      .then((result) => {
        if (!cancelled) setStats(result);
      })
      .catch((error) => {
        if (!cancelled) setStatsError(error instanceof Error ? error.message : "stats unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, [open, api, layer.id, activeBand]);

  // The error belongs to the request the panel made, so it is cleared when the
  // panel opens rather than from the fetching effect.
  const toggleOpen = () => {
    if (!open) setStatsError(null);
    setOpen((value) => !value);
  };

  // Stats in AOI is a separate read from the stretch histogram: same stats
  // shape, restricted to the drawn area of interest. Re-opening refetches.
  const toggleAoiStats = () => {
    if (!api) return;
    if (aoiOpen) {
      setAoiOpen(false);
      return;
    }
    const request = ++aoiRequest.current;
    setAoiOpen(true);
    setAoiLoading(true);
    setAoiStatsError(null);
    api
      .layerStats(layer.id, { aoi: true, band: activeBand })
      .then((result) => {
        if (aoiRequest.current !== request) return;
        setAoiStats(result);
        setAoiLoading(false);
      })
      .catch((error) => {
        if (aoiRequest.current !== request) return;
        setAoiStatsError(error instanceof Error ? error.message : "stats unavailable");
        setAoiLoading(false);
      });
  };

  // Clipping starts an engine job; the store's `job` tracks its progress, so
  // the button stands down while any job is queued or running.
  const clipToAoi = async () => {
    if (!api || clipping) return;
    setClipping(true);
    try {
      const started = await api.clipLayer(layer.id);
      appendLog(`clip to AOI started for ${layer.name} — job ${started.id}`);
    } catch (error) {
      appendLog(`!! could not clip ${layer.name} to the AOI: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setClipping(false);
    }
  };

  const numberOrNull = (value: string): number | null => {
    if (value.trim() === "") return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };

  const removeLayer = async () => {
    if (!api) return;
    setDeleting(true);
    try {
      await api.deleteLayer(layer.id);
      appendLog(`deleted layer file ${layer.name}`);
      await refresh();
    } catch (error) {
      appendLog(`!! could not delete ${layer.name}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      id={`layer-${layer.id}`}
      className={cn(
        "border-b border-border/40 last:border-b-0",
        open && "bg-accent/30",
        !style.visible && "text-muted-foreground",
        revealed && "bg-primary/10 ring-1 ring-inset ring-primary/50",
      )}
    >
      <div className="flex items-start gap-1.5 px-2 py-1.5">
        <button
          type="button"
          aria-label={style.visible ? `Hide ${layer.name}` : `Show ${layer.name}`}
          aria-pressed={style.visible}
          title={style.visible ? "Hide on the map" : "Show on the map"}
          className={cn(
            "mt-0.5 rounded p-1 hover:bg-accent hover:text-foreground",
            style.visible ? "text-foreground" : "text-muted-foreground/70",
          )}
          onClick={() => toggleLayer(layer.id)}
        >
          {style.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
        </button>

        <button
          type="button"
          aria-expanded={open}
          aria-label={`Style ${layer.name}`}
          title={layer.path}
          onClick={toggleOpen}
          className="group min-w-0 flex-1 rounded text-left"
        >
          <span className="flex items-center gap-1.5">
            <span
              aria-hidden
              className="h-2.5 w-6 shrink-0 rounded-[2px] border border-border/70"
              style={{ backgroundImage: style.rgb ? "linear-gradient(90deg,#dc2626,#16a34a,#2563eb)" : swatchFor(style.cmap) }}
            />
            <span className="truncate font-mono text-[11px] text-foreground">{layer.name}</span>
            {style.rgb ? (
              <span className="rounded border border-border/70 px-1 font-mono text-[9px] uppercase tracking-wider">rgb</span>
            ) : null}
          </span>
          <span className="mt-0.5 block truncate text-[10px] text-muted-foreground">
            {layer.width}×{layer.height} · {layer.dtype} · {formatBytes(layer.size_bytes)} · {style.cmap}
          </span>
        </button>

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            aria-label={`Stats in AOI for ${layer.name}`}
            aria-expanded={aoiOpen}
            title="Statistics within the area of interest"
            disabled={!api}
            onClick={toggleAoiStats}
            className={cn(
              "rounded p-0.5 hover:bg-accent hover:text-foreground disabled:opacity-40",
              aoiOpen ? "bg-accent text-foreground" : "text-muted-foreground",
            )}
          >
            <ChartColumn className="h-3 w-3" />
          </button>
          <button
            type="button"
            aria-label={`Clip ${layer.name} to AOI`}
            title="Clip this layer to the area of interest"
            disabled={!api || clipping || job?.status === "running" || job?.status === "queued"}
            onClick={() => void clipToAoi()}
            className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
          >
            <Scissors className="h-3 w-3" />
          </button>
          <button
            type="button"
            aria-label={`Compare with ${layer.name}`}
            aria-pressed={compareWith === layer.id}
            title="Compare this layer with another on the map"
            onClick={() => setCompareWith(compareWith === layer.id ? null : layer.id)}
            className={cn(
              "rounded p-0.5 hover:bg-accent hover:text-foreground",
              compareWith === layer.id ? "bg-primary/15 text-primary" : "text-muted-foreground",
            )}
          >
            <GitCompareArrows className="h-3 w-3" />
          </button>
          <button
            type="button"
            aria-label={`Move ${layer.name} up`}
            disabled={index <= 0}
            onClick={() => reorderLayer(layer.id, "up")}
            className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
          >
            <ChevronUp className="h-3 w-3" />
          </button>
          <button
            type="button"
            aria-label={`Move ${layer.name} down`}
            disabled={index < 0 || index >= stack.length - 1}
            onClick={() => reorderLayer(layer.id, "down")}
            className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
          >
            <ChevronDown className="h-3 w-3" />
          </button>
        </div>

        <button
          type="button"
          aria-label={open ? `Collapse style for ${layer.name}` : `Expand style for ${layer.name}`}
          aria-expanded={open}
          onClick={toggleOpen}
          className="mt-0.5 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", !open && "-rotate-90")} />
        </button>
      </div>

      {aoiOpen && (
        <div className="space-y-1.5 border-t border-border/40 px-3 py-2">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Stats in AOI · {activeBand}
          </p>
          {aoiLoading ? <p className="text-[10px] text-muted-foreground">computing…</p> : null}
          {aoiStats ? (
            <>
              <div className="grid grid-cols-4 gap-1 font-mono text-[10px] tabular-nums">
                <span>min {aoiStats.min?.toFixed(2) ?? "—"}</span>
                <span>max {aoiStats.max?.toFixed(2) ?? "—"}</span>
                <span>mean {aoiStats.mean?.toFixed(2) ?? "—"}</span>
                <span>std {aoiStats.std?.toFixed(2) ?? "—"}</span>
              </div>
              <Histogram stats={aoiStats} />
            </>
          ) : null}
          {aoiStatsError ? (
            <p role="alert" className="text-[10px] text-red-600 dark:text-red-400">{aoiStatsError}</p>
          ) : null}
        </div>
      )}

      {open && (
        <div className="space-y-2.5 border-t border-border/40 px-3 py-2.5">
          <Field label="Opacity" hint={`${Math.round(style.opacity * 100)}%`}>
            <input
              type="range"
              min={0.1}
              max={1}
              step={0.05}
              aria-label={`Opacity for ${layer.name}`}
              value={style.opacity}
              onChange={(event) => setStyle(layer.id, { opacity: Number(event.target.value) })}
              className="w-full accent-primary"
            />
          </Field>

          {bands && bands.length > 1 ? (
            <Field label="Band">
              <select
                aria-label={`Band for ${layer.name}`}
                value={activeBand}
                onChange={(event) =>
                  setStyle(layer.id, { band: event.target.value, rgb: false, vmin: null, vmax: null })
                }
                className={controlClass}
              >
                {bands.map((band, i) => (
                  <option key={`${band}-${i}`} value={band}>{band}</option>
                ))}
              </select>
            </Field>
          ) : null}

          {canRgb ? (
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px]">
              <input
                type="checkbox"
                aria-label={`True colour for ${layer.name}`}
                checked={Boolean(style.rgb)}
                onChange={(event) => setStyle(layer.id, { rgb: event.target.checked })}
              />
              True colour (red / green / blue)
            </label>
          ) : null}

          {!style.rgb ? (
            <>
              <Field label="Colormap">
                <div className="flex items-center gap-1.5">
                  <select
                    aria-label={`Colormap for ${layer.name}`}
                    value={style.cmap}
                    onChange={(event) => setStyle(layer.id, { cmap: event.target.value })}
                    className={controlClass}
                  >
                    {COLORMAPS.map((cmap) => (
                      <option key={cmap} value={cmap}>{cmap}</option>
                    ))}
                  </select>
                  <span
                    aria-hidden
                    className="h-6 w-10 shrink-0 rounded border border-border"
                    style={{ backgroundImage: swatchFor(style.cmap) }}
                  />
                </div>
              </Field>

              <Field label="Stretch" hint="blank = auto">
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="number"
                    step="any"
                    aria-label={`Stretch minimum for ${layer.name}`}
                    value={style.vmin ?? ""}
                    placeholder={stats?.min != null ? String(Number(stats.min.toFixed(3))) : "min"}
                    onChange={(event) => setStyle(layer.id, { vmin: numberOrNull(event.target.value) })}
                    className={controlClass}
                  />
                  <input
                    type="number"
                    step="any"
                    aria-label={`Stretch maximum for ${layer.name}`}
                    value={style.vmax ?? ""}
                    placeholder={stats?.max != null ? String(Number(stats.max.toFixed(3))) : "max"}
                    onChange={(event) => setStyle(layer.id, { vmax: numberOrNull(event.target.value) })}
                    className={controlClass}
                  />
                </div>
              </Field>
              {stats ? <Histogram stats={stats} /> : null}
              {statsError ? (
                <p role="alert" className="text-[10px] text-red-600 dark:text-red-400">{statsError}</p>
              ) : null}
            </>
          ) : null}

          <LegendBox layer={layer} />

          <Field label="Extent" hint={`${layer.width}×${layer.height} px`}>
            <p className="font-mono text-[10px] leading-relaxed text-muted-foreground">
              {layer.crs}
              <br />
              {layer.bounds_wgs84.map((value) => value.toFixed(3)).join(", ")}
            </p>
          </Field>

          <div className="flex items-center gap-1.5 border-t border-border/40 pt-2">
            <button
              type="button"
              aria-label={`Delete layer file ${layer.name}`}
              title="Delete this layer file from the engine"
              disabled={!api || deleting}
              onClick={() => {
                // Two clicks, like the file manager: deleting removes the
                // raster from the engine's disk.
                if (armedDelete === layer.id) {
                  setArmedDelete(null);
                  void removeLayer();
                } else {
                  setArmedDelete(layer.id);
                }
              }}
              className="ms-auto flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-600 disabled:opacity-40 dark:hover:text-red-400"
            >
              <Trash2 className="h-3 w-3" />
              {armedDelete === layer.id ? "Sure?" : "Delete"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function VectorSection() {
  const vectors = useWorkbenchStore((s) => s.vectors);
  const addVector = useWorkbenchStore((s) => s.addVector);
  const removeVector = useWorkbenchStore((s) => s.removeVector);
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(true);

  const onFile = async (file: File | null) => {
    if (!file) return;
    setError(null);
    try {
      const vector = await parseVectorFile(file);
      addVector(vector);
      appendLog(`vector layer added: ${vector.name} (${vector.featureCount} features)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read that vector file.");
    }
  };

  return (
    <section className="border-t border-border">
      <div className="flex items-center gap-1 bg-muted/40 px-2 py-1">
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
          className="flex min-w-0 flex-1 items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className={cn("h-3 w-3 shrink-0 transition-transform", collapsed && "-rotate-90")} />
          <span className="truncate">Your vectors</span>
          <span className="ms-1 font-mono text-[9px] tabular-nums opacity-70">{vectors.length}</span>
        </button>
        <label
          title="Add a GeoJSON or KML vector layer"
          className="flex cursor-pointer items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <FilePlus2 className="h-3 w-3" />
          Add
          <input
            type="file"
            accept=".geojson,.kml,application/json"
            className="hidden"
onChange={(event) => {
              void onFile(event.target.files?.[0] ?? null);
              event.target.value = "";
            }}
          />
        </label>
      </div>
      {error ? (
        <p role="alert" className="px-3 pb-1 text-[10px] text-red-600 dark:text-red-400">{error}</p>
      ) : null}
      {collapsed ? null : vectors.length === 0 ? (
        <p className="px-3 pb-2 pt-1 text-[10px] leading-relaxed text-muted-foreground">
          Parcels, borehole registers, field tracks — drawn over the rasters.
        </p>
      ) : (
        <ul className="pb-1">
          {vectors.map((vector) => (
            <li key={vector.id} className="group flex items-center gap-1.5 px-3 py-1 text-[11px] hover:bg-accent/40">
              <span className="min-w-0 flex-1 truncate font-mono" title={vector.name}>{vector.name}</span>
              <span className="text-[10px] tabular-nums text-muted-foreground">{vector.featureCount} feat</span>
              <button
                type="button"
                aria-label={`Remove ${vector.name}`}
                onClick={() => removeVector(vector.id)}
                className="rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * One collapsible group, the way a GIS project stacks its sources: a caret, the
 * group name, how many rasters sit inside, and a group-wide visibility toggle.
 * Collapsed state is per group and lives only for the session.
 */
function LayerGroup({
  group,
  layers,
  revealId,
}: {
  group: LayerInfo["group"];
  layers: LayerInfo[];
  revealId: string | null;
}) {
  // Folded by default: the sidebar opens as a table of contents, not a wall of
  // rows. A reveal still opens the group that holds the layer.
  const [collapsed, setCollapsed] = useState(true);
  const styles = useWorkbenchStore((s) => s.styles);
  const setStyle = useWorkbenchStore((s) => s.setStyle);
  if (layers.length === 0) return null;
  // Derived, not an effect: revealing a layer opens the group that holds it.
  const reveals = layers.some((layer) => layer.id === revealId);
  const open = !collapsed || reveals;

  const shown = layers.filter((layer) => styles[layer.id]?.visible).length;
  const allShown = shown === layers.length;
  const label = GROUP_LABELS[group];

  return (
    <section className="border-b border-border/60 last:border-b-0">
      <div className="flex items-center gap-1 bg-muted/40 px-2 py-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setCollapsed((value) => !value)}
          className="flex min-w-0 flex-1 items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className={cn("h-3 w-3 shrink-0 transition-transform", !open && "-rotate-90")} />
          <span className="truncate">{label}</span>
          <span className="ms-1 font-mono text-[9px] tabular-nums opacity-70">
            {shown}/{layers.length}
          </span>
        </button>
        <button
          type="button"
          aria-label={allShown ? `Hide all ${label}` : `Show all ${label}`}
          title={allShown ? "Hide this group" : "Show this group"}
          onClick={() => {
            for (const layer of layers) setStyle(layer.id, { visible: !allShown });
          }}
          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {allShown ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
        </button>
      </div>
      {open
        ? layers.map((layer) => (
            <LayerRow key={layer.id} layer={layer} revealed={layer.id === revealId} />
          ))
        : null}
    </section>
  );
}

/** Nothing loaded yet: say what fills this panel and offer the first step. */
function EmptyState() {
  const api = useWorkbenchStore((s) => s.api);
  const refresh = useWorkbenchStore((s) => s.refresh);
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const [error, setError] = useState<string | null>(null);

  const onRasterFile = async (file: File | null) => {
    if (!file || !api) return;
    setError(null);
    try {
      appendLog(`importing ${file.name}…`);
      await api.uploadRaster(file);
      await refresh();
      appendLog(`imported layer ${file.name} — it is in the tree now`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not import that raster.");
    }
  };

  return (
    <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
      <Layers className="h-6 w-6 text-muted-foreground/60" aria-hidden />
      <p className="text-xs font-medium">No rasters yet</p>
      <p className="max-w-[15rem] text-[10px] leading-relaxed text-muted-foreground">
        Layers arrive when you fetch data, run a survey, or import a GeoTIFF of your own.
      </p>
      <label className="mt-1 flex cursor-pointer items-center gap-1 rounded border border-border px-2 py-1 text-[11px] hover:bg-accent">
        <Upload className="h-3 w-3" />
        Import GeoTIFF…
        <input
          type="file"
          accept=".tif,.tiff,.geotiff,image/tiff"
          className="hidden"
onChange={(event) => {
            void onRasterFile(event.target.files?.[0] ?? null);
            event.target.value = "";
          }}
        />
      </label>
      {error ? (
        <p role="alert" className="flex items-start gap-1 text-[10px] text-red-600 dark:text-red-400">
          <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0" />
          {error}
        </p>
      ) : null}
    </div>
  );
}

export default function LayerTree({ children }: { children?: React.ReactNode }) {
  const layers = useWorkbenchStore((s) => s.layers);
  const layerOrder = useWorkbenchStore((s) => s.layerOrder);
  const revealLayerId = useWorkbenchStore((s) => s.revealLayerId);
  const refresh = useWorkbenchStore((s) => s.refresh);
  const api = useWorkbenchStore((s) => s.api);
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const [filter, setFilter] = useState("");
  const [importError, setImportError] = useState<string | null>(null);

  const visibleCount = useWorkbenchStore(
    (s) => s.layers.filter((layer) => s.styles[layer.id]?.visible).length,
  );
  const totalBytes = layers.reduce((sum, layer) => sum + Math.max(0, layer.size_bytes), 0);
  // Stack order first, then the filter and the grouping: both preserve the
  // relative order they are handed, so each group reads top-down exactly as the
  // canvas draws it.
  const stacked = inStackOrder(layers, layerOrder);
  const needle = filter.trim().toLowerCase();
  const matched = needle ? stacked.filter((layer) => layer.name.toLowerCase().includes(needle)) : stacked;
  const groups = GROUP_ORDER.map((group) => ({
    group,
    layers: matched.filter((layer) => layer.group === group),
  }));

  // A layer was revealed from elsewhere (the Files panel): bring its row into
  // view. No state changes here, so this stays a plain scroll.
  useEffect(() => {
    if (!revealLayerId) return;
    document.getElementById(`layer-${revealLayerId}`)?.scrollIntoView?.({ block: "nearest" });
  }, [revealLayerId]);

  const onRasterFile = async (file: File | null) => {
    if (!file || !api) return;
    setImportError(null);
    try {
      appendLog(`importing ${file.name}…`);
      await api.uploadRaster(file);
      await refresh();
      appendLog(`imported layer ${file.name} — it is in the tree now`);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : "Could not import that raster.");
    }
  };

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-background">
      <header className="border-b border-border">
        <div className="flex items-baseline gap-2 px-3 pt-2">
          <h2 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Layers</h2>
          <span className="ms-auto font-mono text-[10px] tabular-nums text-muted-foreground">
            {layers.length === 0
              ? "empty"
              : `${visibleCount}/${layers.length} shown · ${formatBytes(totalBytes)}`}
          </span>
        </div>
        <div className="flex items-center gap-1.5 px-3 py-1.5">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={filter}
              aria-label="Filter layers"
              placeholder="Filter by name"
              onChange={(event) => setFilter(event.target.value)}
              className="w-full rounded border border-border bg-background py-0.5 pe-1.5 ps-6 text-[11px] placeholder:text-muted-foreground/70"
            />
          </div>
          <button
            type="button"
            aria-label="Refresh layers"
            title="Reload the layer list from the engine"
            onClick={() => void refresh()}
            className="rounded border border-border p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <RotateCw className="h-3 w-3" />
          </button>
          <label
            title="Import a GeoTIFF as a layer"
            className="flex cursor-pointer items-center gap-1 rounded border border-border p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Upload className="h-3 w-3" />
            <span className="sr-only">Import GeoTIFF</span>
            <input
              type="file"
              accept=".tif,.tiff,.geotiff,image/tiff"
              className="hidden"
onChange={(event) => {
                void onRasterFile(event.target.files?.[0] ?? null);
                event.target.value = "";
              }}
            />
          </label>
        </div>
        {importError ? (
          <p role="alert" className="px-3 pb-1.5 text-[10px] text-red-600 dark:text-red-400">{importError}</p>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {layers.length === 0 ? (
          <EmptyState />
        ) : matched.length === 0 ? (
          <p className="px-3 py-6 text-center text-[11px] text-muted-foreground">
            Nothing matches “{filter.trim()}”.
          </p>
        ) : (
          groups.map(({ group, layers: groupLayers }) => (
            <LayerGroup key={group} group={group} layers={groupLayers} revealId={revealLayerId} />
          ))
        )}

        <VectorSection />
        {children}
      </div>
    </div>
  );
}
