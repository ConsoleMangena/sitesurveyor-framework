/**
 * The TIME SERIES view: what one point has been doing across the overpasses.
 *
 * Every other view in this window reads a layer or starts a job; none of them
 * can answer the question a surveyor asks on the second visit to a site, which
 * is what the ground did between the two. The engine holds one reading per
 * overpass for a point, and `GET /timeseries` returns them in date order — the
 * greenness or the reflectance of one place, once per date the workspace was
 * fetched for. That reply is what this view draws: a point, a band, a line over
 * the dates, and the same numbers as a table for the reader who wants them.
 *
 * Four rules shape it. The point is the AOI centre until the operator types
 * over it, because the AOI is the place the fetch was for. The band options are
 * read off the layer list, so the picker offers the computed index plus the
 * bands this workspace actually holds, and never a band that would come back
 * empty. A missing value breaks the line instead of being drawn at zero: a
 * masked date measured nothing, and a chart that fills the hole with a number is
 * a chart that invents a reading. And every failure is shown in the engine's own
 * sentence, because that sentence says which query the engine refused.
 *
 * The chart is an inline SVG rather than a chart library: the sidebar is the
 * narrowest place in the app, the drawing is one polyline and a handful of dots,
 * and a dependency that ships a layout engine to draw four points is a
 * dependency this panel does not need.
 *
 * Like every other sidebar view it takes no props and reads the workbench store
 * directly.
 */

import { ChartLine, Loader2, MapPin } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { PanelSection } from "./RunPanel";
import type { TimeSeries } from "./types";
import {
  CHART_PADDING,
  EMPTY_STATE,
  MASK_EXPLANATION,
  NDVI_BAND,
  bandChoices,
  bandLabel,
  coverageLine,
  formatValue,
  readingText,
  sampleDate,
  seriesGeometry,
  seriesSummary,
} from "./timeSeries";
import { useWorkbenchStore } from "./workbench-store";

/** The engine is not connected, in the voice the other panels refuse in. */
const NOT_CONNECTED = "The engine is not connected — start it from the Engine view";

const captionClass = "text-[10px] leading-snug text-muted-foreground";

const fieldClass =
  "w-full rounded border border-border bg-background px-1.5 py-1 font-mono text-[11px] tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring";

const primaryClass =
  "inline-flex items-center justify-center gap-1.5 rounded-md bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground shadow-sm transition-colors outline-none hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

/** What a series is for, said once, at the top of the form. */
const PURPOSE =
  "A series is one point's history: every overpass this workspace holds, read at the place you name, oldest first.";

export default function TimeSeriesPanel() {
  const api = useWorkbenchStore((s) => s.api);
  const aoi = useWorkbenchStore((s) => s.health?.aoi);
  const layers = useWorkbenchStore((s) => s.layers);

  // The form. A coordinate the operator typed wins over the AOI's centre; until
  // then the two fields follow the place the map is on, the way the Run view's
  // target box and the outcomes ledger do.
  const [typed, setTyped] = useState<{ lat: string; lon: string } | null>(null);
  const [chosenBand, setChosenBand] = useState<string | null>(null);
  const [series, setSeries] = useState<TimeSeries | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choices = bandChoices(layers);
  // A band the layer list no longer holds falls back to the index: the picker
  // must always be on an option it is showing.
  const band = choices.find((choice) => choice.id === chosenBand)?.id ?? NDVI_BAND;
  const lat = typed?.lat ?? (aoi ? String(aoi.lat) : "");
  const lon = typed?.lon ?? (aoi ? String(aoi.lon) : "");

  const read = async () => {
    if (!api) return;
    const latitude = Number(lat);
    const longitude = Number(lon);
    if (
      lat.trim() === "" ||
      lon.trim() === "" ||
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude)
    ) {
      setError("Enter the latitude and longitude of the point, in degrees");
      return;
    }
    setReading(true);
    setError(null);
    try {
      setSeries(await api.timeseries(latitude, longitude, band));
    } catch (failure) {
      // The engine's own sentence ("GET /timeseries → HTTP 400 — …"), which
      // names the query it refused rather than a guess about why.
      setSeries(null);
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setReading(false);
    }
  };

  const geometry = series ? seriesGeometry(series.samples) : null;
  const masked = series ? series.samples.filter((sample) => sample.masked).length : 0;
  const firstDate = series && series.samples.length > 0 ? sampleDate(series.samples[0]) : null;
  const lastDate =
    series && series.samples.length > 0
      ? sampleDate(series.samples[series.samples.length - 1])
      : null;
  // The note explains an empty answer — no overpasses at all, or every one of
  // them masked. It is the engine's, so it is shown verbatim and not rewritten.
  const showNote = series !== null && (series.samples.length === 0 || series.measured === 0);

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

        <PanelSection title="Read a point" icon={MapPin} summary={bandLabel(band)} defaultOpen>
          <p className={captionClass}>{PURPOSE}</p>

          <div className="flex gap-1">
            <div className="min-w-0 flex-1 space-y-1">
              <label className="block text-[10px] text-muted-foreground" htmlFor="series-lat">
                Latitude
              </label>
              <input
                id="series-lat"
                inputMode="decimal"
                className={fieldClass}
                value={lat}
                onChange={(event) => setTyped({ lat: event.target.value, lon })}
              />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <label className="block text-[10px] text-muted-foreground" htmlFor="series-lon">
                Longitude
              </label>
              <input
                id="series-lon"
                inputMode="decimal"
                className={fieldClass}
                value={lon}
                onChange={(event) => setTyped({ lat, lon: event.target.value })}
              />
            </div>
          </div>
          <p className={captionClass}>
            {aoi
              ? `Prefilled from the AOI centre (${aoi.slug}).`
              : "No AOI set — type the point you want the series for."}
          </p>

          <div className="space-y-1">
            <label className="block text-[10px] text-muted-foreground" htmlFor="series-band">
              Band
            </label>
            <select
              id="series-band"
              className={cn(fieldClass, "font-sans")}
              value={band}
              onChange={(event) => setChosenBand(event.target.value)}
            >
              {choices.map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {choice.label}
                </option>
              ))}
            </select>
            <p className={captionClass}>
              NDVI is computed from the NIR and red bands a fetch files; the other options
              are the band files this workspace holds.
            </p>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void read()}
              disabled={reading || api === null}
              className={primaryClass}
            >
              {reading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <ChartLine className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Read series
            </button>
            {api === null ? (
              <p className={cn(captionClass, "min-w-0 flex-1")}>{NOT_CONNECTED}.</p>
            ) : null}
          </div>
        </PanelSection>

        <PanelSection
          title="The series"
          icon={ChartLine}
          summary={series ? coverageLine(series) : "nothing read"}
          defaultOpen
        >
          {series === null ? (
            <p className={captionClass}>{EMPTY_STATE}</p>
          ) : (
            <>
              <p className={captionClass}>{coverageLine(series)}</p>

              {geometry && firstDate ? (
                <figure className="space-y-1">
                  <svg
                    role="img"
                    aria-label={seriesSummary(series)}
                    viewBox={`0 0 ${geometry.width} ${geometry.height}`}
                    className="block w-full text-primary"
                  >
                    {geometry.min !== null && geometry.max !== null ? (
                      <>
                        <text
                          x={CHART_PADDING.left - 4}
                          y={CHART_PADDING.top + 5}
                          textAnchor="end"
                          fontSize="7.5"
                          fill="currentColor"
                          className="text-muted-foreground"
                        >
                          {formatValue(geometry.max)}
                        </text>
                        <text
                          x={CHART_PADDING.left - 4}
                          y={geometry.height - CHART_PADDING.bottom}
                          textAnchor="end"
                          fontSize="7.5"
                          fill="currentColor"
                          className="text-muted-foreground"
                        >
                          {formatValue(geometry.min)}
                        </text>
                      </>
                    ) : null}

                    {/* The rail a masked date sits on, drawn faint so it reads as
                        the foot of the chart and not as a value of zero. */}
                    <line
                      x1={CHART_PADDING.left}
                      x2={geometry.width - CHART_PADDING.right}
                      y1={geometry.maskY}
                      y2={geometry.maskY}
                      stroke="currentColor"
                      strokeWidth={0.5}
                      className="text-border"
                    />

                    {geometry.paths.map((path, index) => (
                      <path
                        key={`run-${index}`}
                        d={path}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={1.25}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    ))}

                    {geometry.marks.map((mark) =>
                      mark.y === null ? null : (
                        <circle
                          key={`reading-${mark.index}`}
                          cx={mark.x}
                          cy={mark.y}
                          r={1.4}
                          fill="currentColor"
                        />
                      ),
                    )}

                    {geometry.marks.map((mark) =>
                      mark.masked ? (
                        <circle
                          key={`masked-${mark.index}`}
                          cx={mark.x}
                          cy={geometry.maskY}
                          r={2.4}
                          fill="none"
                          stroke="currentColor"
                          strokeWidth={1}
                          className="text-muted-foreground"
                        >
                          <title>{`${sampleDate(series.samples[mark.index])}: ${MASK_EXPLANATION}`}</title>
                        </circle>
                      ) : null,
                    )}
                  </svg>
                  {/* The dates line up with the ends of the plot, not with the
                      box: the same share of the width the chart's own padding is. */}
                  <figcaption className="flex items-baseline justify-between gap-1 ps-[12%] pe-[2%] font-mono text-[9px] tabular-nums text-muted-foreground">
                    <span>{firstDate}</span>
                    {lastDate && lastDate !== firstDate ? <span>{lastDate}</span> : null}
                  </figcaption>
                </figure>
              ) : null}

              {masked > 0 ? (
                <p className={captionClass}>
                  A hollow dot is a date with no reading: {MASK_EXPLANATION}.
                </p>
              ) : null}

              {/* No rows means no table: the note below is the whole answer. */}
              {series.samples.length > 0 ? (
                <table className="w-full border-collapse text-[10px]">
                  <thead>
                    <tr className="text-muted-foreground">
                      <th scope="col" className="pb-0.5 text-start font-normal">
                        Label
                      </th>
                      <th scope="col" className="pb-0.5 text-start font-normal">
                        Date
                      </th>
                      <th scope="col" className="pb-0.5 text-end font-normal">
                        Value
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {series.samples.map((sample, index) => (
                      <tr key={`${sample.label}-${index}`} className="border-t border-border/50">
                        <td className="max-w-0 truncate py-0.5 pe-1">{sample.label}</td>
                        <td className="py-0.5 font-mono tabular-nums">{sampleDate(sample)}</td>
                        <td
                          title={sample.masked ? `No reading for this date: ${MASK_EXPLANATION}.` : undefined}
                          className={cn(
                            "py-0.5 text-end font-mono tabular-nums",
                            sample.masked || sample.value === null ? "text-muted-foreground" : null,
                          )}
                        >
                          {readingText(sample)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}

              {showNote ? <p className={captionClass}>{series.note}</p> : null}
            </>
          )}
        </PanelSection>
      </div>
    </div>
  );
}
