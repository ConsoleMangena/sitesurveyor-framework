/**
 * Geodetic data in the sandbox sidebar.
 *
 * These are not pictures: a geodetic satellite measures the shape of the Earth, its
 * gravity field and the height of water, so what comes back is a number with a datum,
 * not a raster to style. The panel asks the engine for the sources the operator picks
 * — the same ``src.geodetic`` implementation a survey run uses, so the sidebar and the
 * report can never disagree — and shows each reading with the datum it is in.
 *
 * Sources are toggled with pressed buttons rather than checkboxes: this panel holds no
 * survey category, and a checkbox here would look like one.
 */

import { Loader2, Radar } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { GEODETIC_OVERLAYS } from "@/lib/surveys/geodetic";
import type { GeodeticResponse } from "./engineApi";
import { useWorkbenchStore } from "./workbench-store";

/** Short names: the sidebar is 300 px wide, the catalogue labels are sentences. */
const SHORT_NAMES: Record<string, string> = {
  swot: "SWOT",
  "grace-fo": "GRACE-FO",
  goco06s: "GOCO06s",
  icesat2: "ICESat-2",
  "cop-dem-12": "Cop-DEM 12",
};

/** The two sources that need no credential and no provisioned grid. */
const DEFAULT_SOURCES = ["icesat2", "cop-dem-12"];

import {
  agreement,
  datumLine,
  formatValue,
  groupReadings,
  parseGeodeticReadings,
} from "./geodeticReadings";

export default function GeodeticPanel() {
  const api = useWorkbenchStore((s) => s.api);
  const aoi = useWorkbenchStore((s) => s.health?.aoi);
  const appendLog = useWorkbenchStore((s) => s.appendLog);

  const [selected, setSelected] = useState<string[]>(DEFAULT_SOURCES);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<GeodeticResponse | null>(null);

  const readings = useMemo(() => parseGeodeticReadings(result?.readings), [result]);
  const groups = useMemo(() => groupReadings(readings), [readings]);
  const staleAoi =
    result && aoi &&
    (Math.abs(result.aoi.lat - aoi.lat) > 1e-6 ||
      Math.abs(result.aoi.lon - aoi.lon) > 1e-6 ||
      Math.abs(result.aoi.half_deg - aoi.half_deg) > 1e-9);

  const toggle = (id: string) => {
    setSelected((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  };

  const check = useCallback(async () => {
    if (!api || selected.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const response = await api.geodetic(selected);
      setResult(response);
      appendLog(
        `geodetic: ${response.readings.length} reading(s) for ${response.overlays
          .map((overlay) => overlay.id)
          .join(", ")} — satellite measurements, not imagery`,
      );
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      // The sidecar runs the code it started with: an engine older than this build
      // answers 404 for a route the app knows about. Say which one it is.
      const outOfDate = /HTTP 404/.test(message);
      setError(
        outOfDate
          ? "This engine build predates the geodetic endpoint — the sidecar runs the code it started with. Restart the app to reload the engine, then check again."
          : message,
      );
      appendLog(
        `!! geodetic check failed: ${message}${outOfDate ? " (engine out of date — restart the app)" : ""}`,
      );
    } finally {
      setBusy(false);
    }
  }, [api, appendLog, selected]);

  return (
    <div className="space-y-2">
      <p className="text-[11px] leading-snug text-muted-foreground">
        <span className="mr-1 rounded bg-primary/10 px-1 py-px text-[9px] font-semibold uppercase tracking-wider text-primary">
          Geodetic
        </span>
        Measured by satellite for this AOI — gravity, elevation and water height, not imagery.
      </p>

      <div className="flex flex-wrap gap-1">
        {GEODETIC_OVERLAYS.map((overlay) => {
          const on = selected.includes(overlay.id);
          return (
            <button
              key={overlay.id}
              type="button"
              aria-pressed={on}
              aria-label={`Include ${overlay.label}`}
              title={`${overlay.provider} · ${overlay.resolution} · cross-checks ${overlay.crossChecks}`}
              onClick={() => toggle(overlay.id)}
              className={cn(
                "rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent",
                on && "border-primary/40 bg-primary/10 font-semibold text-primary",
              )}
            >
              {SHORT_NAMES[overlay.id] ?? overlay.id}
            </button>
          );
        })}
      </div>

      <button
        type="button"
        onClick={() => void check()}
        disabled={!api || busy || selected.length === 0}
        className="flex w-full items-center justify-center gap-1 rounded border border-border px-2 py-1.5 text-[11px] hover:bg-accent disabled:opacity-50"
      >
        {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Radar className="h-3 w-3" />}
        Check the AOI
      </button>
      <p className="text-[10px] leading-snug text-muted-foreground">
        Cop-DEM needs no credential · ICESat-2 needs a free SlideRule API key
        (SITESURVEYOR_SLIDERULE_API_KEY) · SWOT needs EARTHDATA_TOKEN · GOCO06s needs a
        provisioned free-air grid.
      </p>

      {error ? (
        <p className="rounded border border-amber-400/30 bg-amber-400/10 px-2 py-1 text-[10px] leading-snug text-amber-300">
          {error}
        </p>
      ) : null}

      {result ? (
        <div className="space-y-1.5" aria-label="Geodetic readings">
          <p className="font-mono text-[10px] text-muted-foreground">
            {result.aoi.lat.toFixed(4)}, {result.aoi.lon.toFixed(4)} ±{result.aoi.half_deg}°
            {staleAoi ? " · AOI changed — check again" : ""}
          </p>
          {groups.length === 0 ? (
            <p className="text-[10px] text-muted-foreground">No readings returned.</p>
          ) : (
            groups.map((group) => {
              const first = group.readings[0];
              const unavailable = first.metric === "fetch_status";
              return (
                <div
                  key={group.source}
                  className={cn(
                    "rounded border px-2 py-1",
                    unavailable ? "border-amber-400/30 bg-amber-400/5" : "border-border bg-muted/20",
                  )}
                >
                  <div className="flex items-baseline gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-foreground">
                      {group.label}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                      {group.readings.length}
                    </span>
                  </div>
                  {unavailable ? (
                    <p className="text-[10px] leading-snug text-muted-foreground" title={first.note ?? ""}>
                      {first.note ?? "unavailable"}
                    </p>
                  ) : (
                    <>
                      <p className="font-mono text-[11px] text-foreground">
                        {formatValue(first)}
                        {group.readings.length > 1 ? " · …" : ""}
                      </p>
                      <p className="truncate text-[10px] text-muted-foreground" title={datumLine(first)}>
                        {datumLine(first)}
                      </p>
                      <p className="text-[10px] text-muted-foreground">
                        {agreement(group.readings)}
                        {first.geoidSource ? ` · geoid from ${first.geoidSource}` : ""}
                      </p>
                    </>
                  )}
                </div>
              );
            })
          )}
          {result.unknown.length ? (
            <p className="text-[10px] text-amber-300">
              Unknown source(s): {result.unknown.join(", ")}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
