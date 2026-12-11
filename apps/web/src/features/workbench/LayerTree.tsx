/**
 * The layer tree: every raster the engine holds, grouped like a GIS project.
 *
 * Visibility, opacity and colormap per layer — the same knobs QGIS puts on a
 * layer, driving the engine's live XYZ tile renderer rather than a client-side
 * re-implementation.
 */

import { ChevronDown, Eye, EyeOff, Palette } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { useWorkbenchStore } from "./workbench-store";
import { COLORMAPS, GROUP_LABELS, type LayerInfo } from "./types";

const GROUP_ORDER: LayerInfo["group"][] = ["output", "external", "raw"];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function LayerRow({ layer }: { layer: LayerInfo }) {
  const styleFor = useWorkbenchStore((s) => s.styleFor);
  const setStyle = useWorkbenchStore((s) => s.setStyle);
  const toggleLayer = useWorkbenchStore((s) => s.toggleLayer);
  const [open, setOpen] = useState(false);
  const style = styleFor(layer.id);

  return (
    <div className="border-b border-border/40 last:border-0">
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
          onClick={() => setOpen((value) => !value)}
          title={layer.path}
        >
          <span className="block truncate font-mono text-xs">{layer.name}</span>
          <span className="block text-[10px] text-muted-foreground">
            {layer.width}×{layer.height} · {layer.dtype} · {formatBytes(layer.size_bytes)}
          </span>
        </button>
        <button
          type="button"
          aria-label={`Style ${layer.name}`}
          className={cn(
            "rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground",
            open && "bg-accent text-foreground",
          )}
          onClick={() => setOpen((value) => !value)}
        >
          <Palette className="h-3.5 w-3.5" />
        </button>
      </div>

      {open && (
        <div className="space-y-2 bg-muted/40 px-3 py-2">
          <label className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            Opacity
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
          <label className="block text-[11px] text-muted-foreground">Colormap</label>
          <select
            value={style.cmap}
            onChange={(event) => setStyle(layer.id, { cmap: event.target.value })}
            className="w-full rounded border border-border bg-background px-1.5 py-1 text-xs"
          >
            {COLORMAPS.map((cmap) => (
              <option key={cmap} value={cmap}>
                {cmap}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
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
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Layers
        </h2>
        <span className="text-[10px] text-muted-foreground">{layers.length} rasters</span>
      </div>
      <div className="flex-1 overflow-y-auto">
        {layers.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-muted-foreground">
            No rasters yet. Fetch layers or run a survey and they appear here.
          </p>
        ) : (
          groups.map(({ group, layers: groupLayers }) =>
            groupLayers.length === 0 ? null : (
              <div key={group}>
                <div className="flex items-center gap-1 bg-muted/60 px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  <ChevronDown className="h-3 w-3" />
                  {GROUP_LABELS[group]}
                </div>
                {groupLayers.map((layer) => (
                  <LayerRow key={layer.id} layer={layer} />
                ))}
              </div>
            ),
          )
        )}
      </div>
    </div>
  );
}
