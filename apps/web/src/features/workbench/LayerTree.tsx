/**
 * The layer tree: every raster the engine holds, grouped like a GIS project.
 *
 * Visibility, opacity and colormap per layer — the same knobs QGIS puts on a
 * layer, driving the engine's live XYZ tile renderer rather than a client-side
 * re-implementation. Per layer: band picker, true-colour (RGB) toggle for
 * optical rasters, an explicit min/max stretch with a histogram read from
 * the engine's stats endpoint. Uploaded GeoJSON/KML vectors from below are
 * drawn client-side on the canvas.
 */

import { ChevronDown, ChevronUp, Eye, EyeOff, Palette, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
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

function LegendBox({ layer }: { layer: LayerInfo }) {
  const category = legendCategoryFor(layer);
  if (!category) return null;
  const labels = CATEGORY_ZONE_LABELS[category];
  const palette = CATEGORY_RASTER_PALETTE[category];
  return (
    <div className="space-y-0.5">
      <p className="text-[10px] font-medium text-muted-foreground">Legend</p>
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

function LayerRow({ layer }: { layer: LayerInfo }) {
  const styleFor = useWorkbenchStore((s) => s.styleFor);
  const setStyle = useWorkbenchStore((s) => s.setStyle);
  const toggleLayer = useWorkbenchStore((s) => s.toggleLayer);
  const reorderLayer = useWorkbenchStore((s) => s.reorderLayer);
  const layerOrder = useWorkbenchStore((s) => s.layerOrder);
  const allLayers = useWorkbenchStore((s) => s.layers);
  const refresh = useWorkbenchStore((s) => s.refresh);
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const api = useWorkbenchStore((s) => s.api);
  const [open, setOpen] = useState(false);
  const [stats, setStats] = useState<LayerStats | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);
  const style = styleFor(layer.id);
  const bands = layer.bands?.length ? layer.bands : undefined;
  const activeBand = style.band ?? bands?.[0] ?? "1";
  const canRgb = ["red", "green", "blue"].every((b) => bands?.includes(b));

  useEffect(() => {
    if (!open || !api) return;
    let cancelled = false;
    api
      .stats(layer.id, activeBand)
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

  const numberOrNull = (value: string): number | null => {
    if (value.trim() === "") return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };

  return (
    <div
      className={cn(
        "group border-b border-border/40 last:border-0",
        open && "border-s-2 border-s-primary bg-accent/40",
        !style.visible && "opacity-60",
      )}
    >
      <div className="flex items-center gap-1 px-2 py-1.5">
        <button
          type="button"
          aria-label={style.visible ? `Hide ${layer.name}` : `Show ${layer.name}`}
          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={() => toggleLayer(layer.id)}
        >
          {style.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          className="min-w-0 flex-1 text-left"
          onClick={toggleOpen}
          title={layer.path}
        >
          <span className="block truncate font-mono text-[11px]">{layer.name}</span>
          <span className="block text-[10px] text-muted-foreground">
            {layer.width}×{layer.height} · {layer.dtype} · {formatBytes(layer.size_bytes)}
          </span>
        </button>
        <button
          type="button"
          aria-label={`Style ${layer.name}`}
          className={cn(
            "rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100",
            open && "bg-accent opacity-100",
          )}
          onClick={toggleOpen}
        >
          <Palette className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-label={`Delete layer file ${layer.name}`}
          title="Delete this layer file from the engine (downloaded/uploaded raster or output)"
          className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-red-600 focus-visible:opacity-100 group-hover:opacity-100 dark:hover:text-red-400"
          onClick={() => {
            if (!api) return;
            void api
              .deleteLayer(layer.id)
              .then(async () => {
                appendLog(`deleted layer file ${layer.name}`);
                await refresh();
              })
              .catch((error) =>
                appendLog(`!! could not delete ${layer.name}: ${error instanceof Error ? error.message : String(error)}`),
              );
          }}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {open && (
        <div className="space-y-2 bg-muted/40 px-3 py-2">
          <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
            <span className="mr-1 uppercase tracking-wider">Stacking</span>
            <button
              type="button"
              aria-label={`Move ${layer.name} up`}
              disabled={(layerOrder.length ? layerOrder : allLayers.map((l) => l.id)).indexOf(layer.id) <= 0}
              onClick={() => reorderLayer(layer.id, "up")}
              className="rounded border border-border p-0.5 hover:bg-accent disabled:opacity-40"
            >
              <ChevronUp className="h-3 w-3" />
            </button>
            <button
              type="button"
              aria-label={`Move ${layer.name} down`}
              disabled={(layerOrder.length ? layerOrder : allLayers.map((l) => l.id)).indexOf(layer.id) >= (layerOrder.length ? layerOrder : allLayers.map((l) => l.id)).length - 1}
              onClick={() => reorderLayer(layer.id, "down")}
              className="rounded border border-border p-0.5 hover:bg-accent disabled:opacity-40"
            >
              <ChevronDown className="h-3 w-3" />
            </button>
            <span className="ms-auto font-mono tabular-nums">
              {layer.crs} · {layer.bounds_wgs84.map((v) => v.toFixed(2)).join(", ")}
            </span>
          </div>
          <LegendBox layer={layer} />
          {bands && bands.length > 1 ? (
            <label className="block">
              <span className="block text-[10px] text-muted-foreground">Band</span>
              <select
                aria-label={`Band for ${layer.name}`}
                value={activeBand}
                onChange={(event) =>
                  setStyle(layer.id, { band: event.target.value, rgb: false, vmin: null, vmax: null })
                }
                className="w-full rounded border border-border bg-background px-1.5 py-0.5 text-[11px]"
              >
                {bands.map((band, i) => (
                  <option key={`${band}-${i}`} value={band}>{band}</option>
                ))}
              </select>
            </label>
          ) : null}
          {canRgb ? (
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px]">
              <input
                type="checkbox"
                checked={Boolean(style.rgb)}
                onChange={(event) => setStyle(layer.id, { rgb: event.target.checked })}
              />
              True-colour (red / green / blue)
            </label>
          ) : null}
          <div>
            <label className="flex justify-between gap-2 text-[11px] text-muted-foreground">
              <span>Opacity</span>
              <span className="tabular-nums">{Math.round(style.opacity * 100)}%</span>
            </label>
            <input
              type="range"
              min={0.1}
              max={1}
              step={0.05}
              value={style.opacity}
              onChange={(event) => setStyle(layer.id, { opacity: Number(event.target.value) })}
              className="w-full accent-primary"
            />
          </div>
          {!style.rgb ? (
            <>
              <label className="block text-[11px] text-muted-foreground">Colormap</label>
              <select
                value={style.cmap}
                onChange={(event) => setStyle(layer.id, { cmap: event.target.value })}
                className="w-full rounded border border-border bg-background px-1.5 py-0.5 text-[11px]"
              >
                {COLORMAPS.map((cmap) => (
                  <option key={cmap} value={cmap}>{cmap}</option>
                ))}
              </select>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="block">
                  <span className="block text-[10px] text-muted-foreground">Stretch min (blank = auto)</span>
                  <input
                    type="number"
                    step="any"
                    value={style.vmin ?? ""}
                    placeholder={stats?.min != null ? String(Number(stats.min.toFixed(3))) : ""}
                    onChange={(event) => setStyle(layer.id, { vmin: numberOrNull(event.target.value) })}
                    className="w-full rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[11px]"
                  />
                </label>
                <label className="block">
                  <span className="block text-[10px] text-muted-foreground">Stretch max (blank = auto)</span>
                  <input
                    type="number"
                    step="any"
                    value={style.vmax ?? ""}
                    placeholder={stats?.max != null ? String(Number(stats.max.toFixed(3))) : ""}
                    onChange={(event) => setStyle(layer.id, { vmax: numberOrNull(event.target.value) })}
                    className="w-full rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[11px]"
                  />
                </label>
              </div>
              {stats ? <Histogram stats={stats} /> : null}
              {statsError ? <p className="text-[10px] text-muted-foreground">{statsError}</p> : null}
            </>
          ) : null}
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
  const api = useWorkbenchStore((s) => s.api);
  const refresh = useWorkbenchStore((s) => s.refresh);
  const [error, setError] = useState<string | null>(null);

  const onRasterFile = async (file: File | null) => {
    if (!file || !api) return;
    setError(null);
    try {
      appendLog(`importing ${file.name}…`);
      await api.uploadRaster(file);
      await refresh();
      appendLog(`imported layer ${file.name} — toggle it in the tree above`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not import that raster.");
    }
  };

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
    <div className="border-t border-border px-3 py-2">
      <div className="flex items-center justify-between">
        <h3 className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          Your data
          <span className="rounded border border-border/60 px-1 py-0.5 font-mono text-[10px] tabular-nums">
            {vectors.length}
          </span>
        </h3>
        <span className="flex gap-1">
          <label className="cursor-pointer rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent">
            Import GeoTIFF…
            <input
              type="file"
              accept=".tif,.tiff,.geotiff,image/tiff"
              className="hidden"
              onChange={(event) => void onRasterFile(event.target.files?.[0] ?? null)}
            />
          </label>
          <label className="cursor-pointer rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent">
            Add GeoJSON/KML…
            <input
              type="file"
              accept=".geojson,.kml,application/json"
              className="hidden"
              onChange={(event) => void onFile(event.target.files?.[0] ?? null)}
            />
          </label>
        </span>
      </div>
      {error ? <p role="alert" className="pt-1 text-[10px] text-red-600 dark:text-red-400">{error}</p> : null}
      {vectors.length === 0 ? (
        <p className="pt-1 text-[10px] text-muted-foreground">No vectors yet — parcels, borehole registers, field tracks.</p>
      ) : (
        <ul className="space-y-1 pt-1">
          {vectors.map((vector) => (
            <li key={vector.id} className="flex items-center gap-1.5 text-[11px]">
              <span className="min-w-0 flex-1 truncate font-mono" title={vector.name}>{vector.name}</span>
              <span className="text-[10px] text-muted-foreground">{vector.featureCount} feat</span>
              <button
                type="button"
                aria-label={`Remove ${vector.name}`}
                onClick={() => removeVector(vector.id)}
                className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * One collapsible group, the way a GIS project stacks its sources: a caret, the
 * group name and how many rasters sit inside. Collapsed state is per group and
 * lives only for the session.
 */
function LayerGroup({ group, layers }: { group: LayerInfo["group"]; layers: LayerInfo[] }) {
  const [open, setOpen] = useState(true);
  if (layers.length === 0) return null;
  return (
    <section>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-1 px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground"
      >
        <ChevronDown className={cn("h-3 w-3 transition-transform", !open && "-rotate-90")} />
        {GROUP_LABELS[group]}
        <span className="ms-auto font-mono tabular-nums opacity-70">{layers.length}</span>
      </button>
      {open ? layers.map((layer) => <LayerRow key={layer.id} layer={layer} />) : null}
    </section>
  );
}

export default function LayerTree() {
  const layers = useWorkbenchStore((s) => s.layers);

  const groups = GROUP_ORDER.map((group) => ({
    group,
    layers: layers.filter((layer) => layer.group === group),
  }));

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <h2 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Layers</h2>
        <span className="rounded border border-border/60 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
          {layers.length} rasters
        </span>
      </div>
      <div className="flex-1 overflow-y-auto">
        {layers.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-muted-foreground">
            No rasters yet. Fetch layers or run a survey and they appear here.
          </p>
        ) : (
          groups.map(({ group, layers: groupLayers }) => (
            <LayerGroup key={group} group={group} layers={groupLayers} />
          ))
        )}
      </div>
      <VectorSection />
    </div>
  );
}
