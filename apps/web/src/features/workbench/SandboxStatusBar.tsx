/**
 * The sandbox status bar: the bottom strip a GIS operator glances at.
 *
 * QGIS keeps the same three answers on one line -- where the cursor is, what
 * the grid and scale are, and what state the project is in -- so this strip
 * carries the cursor's latitude/longitude, the same point in the engine's UTM
 * grid, the scale, the CRS pair, how many layers are drawn, and the engine's
 * state. Coordinates are the one thing worth copying, so the readout is a
 * button: one click puts `lat, lon` on the clipboard for a script or a report.
 */

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type { EngineAoi, JobInfo } from "./types";
import {
  formatArea,
  formatDistance,
  formatLatLon,
  formatLatLonHemispheres,
  formatScale,
  formatUtm,
  groundResolutionM,
  utmFromLatLon,
  type LatLon,
} from "./measure";

export interface MeasureReadout {
  mode: "distance" | "area";
  distanceKm: number | null;
  areaKm2: number | null;
}

interface SandboxStatusBarProps {
  /** Where the pointer is on the canvas, `[lat, lon]`; null when it is off it. */
  cursor: LatLon | null;
  zoom: number;
  aoi: EngineAoi | null;
  visibleLayers: number;
  totalLayers: number;
  measure: MeasureReadout | null;
  /** Area of the drawn AOI polygon, in square kilometres. */
  aoiAreaKm2: number | null;
  job: JobInfo | null;
  runtime: string | null;
  connected: boolean;
  /** `cloud` when the workspace's deployed engine answered, `local` otherwise. */
  backend?: "cloud" | "local" | null;
}

/** One readout cell: a hairline separates the answers without boxing them in. */
function Cell({ children, className, title }: { children: React.ReactNode; className?: string; title?: string }) {
  return (
    <span title={title} className={cn("shrink-0 border-e border-border/60 pe-3 last:border-0 last:pe-0", className)}>
      {children}
    </span>
  );
}

export default function SandboxStatusBar({
  cursor,
  zoom,
  aoi,
  visibleLayers,
  totalLayers,
  measure,
  aoiAreaKm2,
  job,
  runtime,
  connected,
  backend = null,
}: SandboxStatusBarProps) {
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
  }, []);

  // The scale is a property of the view, not of the pointer: it follows the
  // pointer's latitude when there is one, and the AOI's otherwise.
  const referenceLat = cursor?.[0] ?? aoi?.lat ?? 0;
  const resolution = groundResolutionM(referenceLat, zoom);
  const utm = cursor ? utmFromLatLon(cursor[0], cursor[1]) : null;

  const copy = async () => {
    if (!cursor) return;
    const text = formatLatLon(cursor[0], cursor[1]);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // No clipboard permission (or no clipboard API): the readout is still
      // selectable, so the operator can copy it by hand.
      return;
    }
    setCopied(true);
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 1200);
  };

  const measureText = (() => {
    if (!measure) return null;
    if (measure.mode === "distance") return `line · ${formatDistance(measure.distanceKm)}`;
    return `area · ${formatArea(measure.areaKm2)}`;
  })();

  return (
    <footer
      aria-label="Sandbox status bar"
      className="flex h-6 shrink-0 items-center gap-3 overflow-x-auto whitespace-nowrap border-t border-border bg-muted/40 px-3 font-mono text-[10px] tabular-nums text-muted-foreground"
    >
      <button
        type="button"
        onClick={() => void copy()}
        disabled={!cursor}
        aria-label={cursor ? `Copy coordinates ${formatLatLon(cursor[0], cursor[1])}` : "Copy coordinates"}
        title={cursor ? `Copy ${formatLatLon(cursor[0], cursor[1])}` : "Move the pointer over the map"}
        className={cn(
          "shrink-0 rounded px-1 py-0.5 text-start hover:bg-accent hover:text-foreground",
          !cursor && "opacity-60",
        )}
      >
        {cursor ? formatLatLonHemispheres(cursor[0], cursor[1]) : "—° —, —° —"}
        <span className={cn("ms-1.5 text-[9px] uppercase", copied ? "text-primary" : "opacity-50")}>
          {copied ? "copied" : "wgs84"}
        </span>
      </button>

      <Cell title="The same point in the engine's UTM grid">
        {utm ? formatUtm(utm) : "utm —"}
      </Cell>

      {measureText ? (
        <Cell className="font-semibold text-foreground">{measureText}</Cell>
      ) : aoiAreaKm2 !== null ? (
        <Cell title="Area of the drawn AOI polygon">aoi · {formatArea(aoiAreaKm2)}</Cell>
      ) : null}

      <Cell title="Zoom level, map scale and ground resolution">
        z{zoom} · {formatScale(resolution)} · {resolution < 1 ? `${resolution.toFixed(2)} m/px` : `${resolution.toFixed(0)} m/px`}
      </Cell>

      <Cell title="Projection: the canvas is WGS84, the engine works in UTM">
        EPSG:4326{aoi ? ` · EPSG:${aoi.epsg}` : ""}
        {aoi ? ` (UTM ${aoi.utm_zone}${aoi.lat < 0 ? "S" : "N"})` : ""}
      </Cell>

      <Cell className="ms-auto" title="Layers drawn on the canvas">
        {visibleLayers}/{totalLayers} layers
      </Cell>

      <Cell
        title={
          backend === "cloud"
            ? "The deployed engine: workspace folders, the Storage archive, surveys that outlive this machine"
            : "An engine on this machine: nothing leaves the disk"
        }
      >
        <span className={cn("me-1 inline-block size-1.5 rounded-full align-middle", connected ? "bg-emerald-500" : "bg-red-500")} />
        {connected
          ? `engine${backend ? ` · ${backend}` : ""}${runtime ? ` · ${runtime}` : ""}`
          : "engine offline"}
        {job ? ` · ${job.kind} ${job.status}` : ""}
      </Cell>
    </footer>
  );
}
