/**
 * What the Time series view works out without asking the engine twice.
 *
 * `/timeseries` answers one point with one reading per overpass the workspace
 * holds, and three things stand between that reply and a sidebar: which bands
 * this workspace can be asked about, where each reading belongs in a chart a
 * panel wide, and how a value reads in a column. All three are readings of data
 * the store already has — the layer inventory, and the reply itself — so they
 * live here as pure functions rather than inside the panel, the way `prepare`
 * keeps the Prepare view's judgements out of its controls.
 */

import {
  OPTICAL_FIELDS,
  type LayerInfo,
  type TimeSeries,
  type TimeSeriesSample,
} from "./types";

/** The band `/timeseries` reads when none is chosen: an index, not a file. */
export const NDVI_BAND = "ndvi";

/** What the picker calls the computed index: it is not a fetched layer. */
export const NDVI_LABEL = "NDVI (computed)";

/**
 * What a mask means, said once for everything that shows one.
 *
 * The engine reports a mask as a flag on the sample and never as a cause: the
 * scene's own classification removed the pixel, and the classes it removes are
 * these. The chart's dot and the table's cell quote this phrase, so a reader
 * who finds the mask in either place is told the same thing.
 */
export const MASK_EXPLANATION =
  "the scene's classification masked this pixel — cloud, shadow, snow, or no class at all";

/**
 * What the panel says before a point has been read.
 *
 * The series is not a fetch of its own: it is a read of what the workspace was
 * already given, one point per overpass, so the empty state has to say where
 * the points come from.
 */
export const EMPTY_STATE =
  "Nothing read at this point yet. Each fetch of a date adds one point here, so read the point once the imagery for the AOI is in.";

/** One option in the band picker: the name the engine takes, and its label. */
export interface BandOption {
  id: string;
  label: string;
}

/** The bands a fetch files, named the way a legend names them. */
const BAND_LABELS: Record<string, string> = {
  blue: "Blue",
  green: "Green",
  red: "Red",
  nir: "NIR",
  swir_1: "SWIR 1",
  swir_2: "SWIR 2",
};

/** The fetch's own file name: `data/raw/sentinel-2/2023-06-05/optical_red.tif`. */
const OPTICAL_FILE = /(?:^|[/\\])optical_([a-z0-9_]+)\.tiff?$/i;

/** The band word of an optical layer's id, or null when the id is not one. */
export function opticalBand(id: string): string | null {
  const match = OPTICAL_FILE.exec(id);
  return match ? match[1].toLowerCase() : null;
}

/**
 * What a band is called.
 *
 * The engine takes `ndvi` or a fetched band's file stem (`optical_red`), and
 * neither is a label a picker should show. A stem it does not know is spelled
 * out rather than hidden: an engine that grows a band should still be readable
 * here the day it does.
 */
export function bandLabel(band: string): string {
  if (band.toLowerCase() === NDVI_BAND) return NDVI_LABEL;
  const word = band.replace(/^optical_/i, "").toLowerCase();
  return BAND_LABELS[word] ?? word.replace(/_/g, " ");
}

/** Where a band word sits in the engine's own field order; unknown last. */
function bandRank(word: string): number {
  const index = (OPTICAL_FIELDS as readonly string[]).indexOf(word);
  return index === -1 ? OPTICAL_FIELDS.length : index;
}

/**
 * What the band picker offers: the computed index first, then every optical
 * band this workspace has actually fetched.
 *
 * The options are read off the layer list rather than asked of the engine,
 * because a band the workspace does not hold is a series with nothing in it —
 * offering one would be offering an error. Several dates of one band are one
 * option (the series is what puts them in order), and the engine's own field
 * order keeps the list from reshuffling as overpasses land.
 */
export function bandChoices(layers: readonly Pick<LayerInfo, "id">[]): BandOption[] {
  const words: string[] = [];
  for (const layer of layers) {
    const word = opticalBand(layer.id);
    if (word !== null && !words.includes(word)) words.push(word);
  }
  // Stable in every browser this app supports, so words the engine does not
  // name keep the layer list's order rather than a random one.
  words.sort((left, right) => bandRank(left) - bandRank(right));
  return [
    { id: NDVI_BAND, label: NDVI_LABEL },
    ...words.map((word) => ({ id: `optical_${word}`, label: bandLabel(word) })),
  ];
}

/**
 * The chart's nominal box.
 *
 * The SVG carries this as its viewBox and scales with the sidebar, so the
 * numbers are what the geometry is computed in, not what it is drawn at.
 */
export const CHART_WIDTH = 232;
export const CHART_HEIGHT = 96;

/**
 * The room the plot keeps for itself: the left is the y-axis labels' gutter,
 * the bottom is the rail a masked date sits on, and the rest is air.
 */
export const CHART_PADDING = { top: 6, right: 4, bottom: 12, left: 28 } as const;

/** Two decimals is finer than a sidebar can show; a path string stays short. */
function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** One sample where the chart puts it, or where the rail puts it. */
export interface SeriesMark {
  /** The sample's place in the series, so a caller can name it in a tooltip. */
  index: number;
  x: number;
  /** Null for a sample that measured nothing: there is no value to place. */
  y: number | null;
  value: number | null;
  masked: boolean;
}

export interface SeriesGeometry {
  width: number;
  height: number;
  /** The y-axis extremes, or null when no sample carried a value. */
  min: number | null;
  max: number | null;
  /** One `d` per unbroken run of measured readings, oldest first. */
  paths: string[];
  marks: SeriesMark[];
  /** The y every masked sample is drawn at: a rail under the plot, not a value. */
  maskY: number;
}

/**
 * Where each reading goes, and which of them are joined by a line.
 *
 * Two rules decide the shape. Dates are evenly spaced in their own order rather
 * than by how far apart they are: overpasses are not on a schedule, and a chart
 * of a point's history reads better as a list of dates than as a timeline with
 * a year-long hole in it. And a sample with no value breaks the line: a masked
 * or unmeasured date is not a reading of zero, so the path stops before it and
 * a new one starts after, which is the whole difference between a gap and a
 * measurement.
 *
 * A masked sample is placed on the rail at the foot of the box, because it has
 * no y of its own — drawing it on the value axis would claim a reading the
 * engine refused to give.
 */
export function seriesGeometry(
  samples: readonly TimeSeriesSample[],
  size: { width: number; height: number } = { width: CHART_WIDTH, height: CHART_HEIGHT },
): SeriesGeometry {
  const { width, height } = size;
  const innerWidth = Math.max(1, width - CHART_PADDING.left - CHART_PADDING.right);
  const innerHeight = Math.max(1, height - CHART_PADDING.top - CHART_PADDING.bottom);
  // The rail sits on the box's own floor, below the lowest reading the axis can
  // hold, so a masked date can never be mistaken for a measured one.
  const maskY = round(height - 4);

  const values = samples
    .map((sample) => sample.value)
    .filter((value): value is number => value !== null && Number.isFinite(value));
  const min = values.length ? Math.min(...values) : null;
  const max = values.length ? Math.max(...values) : null;

  const slot = samples.length > 1 ? innerWidth / (samples.length - 1) : 0;
  const xOf = (index: number) =>
    round(
      samples.length > 1
        ? CHART_PADDING.left + index * slot
        : CHART_PADDING.left + innerWidth / 2,
    );

  // A flat series has no span to divide by, and no reason to look flat-bottomed:
  // it sits on the middle of the box with the same value named at both ends.
  const yOf = (value: number): number => {
    if (min === null || max === null) return round(CHART_PADDING.top + innerHeight / 2);
    if (max === min) return round(CHART_PADDING.top + innerHeight / 2);
    return round(CHART_PADDING.top + (1 - (value - min) / (max - min)) * innerHeight);
  };

  const marks: SeriesMark[] = samples.map((sample, index) => ({
    index,
    x: xOf(index),
    y: sample.value === null || !Number.isFinite(sample.value) ? null : yOf(sample.value),
    value: sample.value,
    masked: sample.masked,
  }));

  const paths: string[] = [];
  let run: SeriesMark[] = [];
  const close = () => {
    // One point is not a line: it is drawn as a dot instead, so it is only a
    // path when it has a neighbour to be joined to.
    if (run.length > 1) {
      paths.push(
        run
          .map((mark, position) => `${position === 0 ? "M" : "L"} ${mark.x} ${mark.y}`)
          .join(" "),
      );
    }
    run = [];
  };
  for (const mark of marks) {
    if (mark.y === null) close();
    else run.push(mark);
  }
  close();

  return { width, height, min, max, paths, marks, maskY };
}

/**
 * A reading as a column prints it: enough decimals to see a change, and no more
 * than the number deserves. A reflectance and an index both fall under 10, which
 * is where the three decimals are worth their width.
 */
export function formatValue(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 1000) return value.toFixed(0);
  if (Math.abs(value) >= 10) return value.toFixed(1);
  return value.toFixed(3);
}

/** A sample's value cell: the number, the mask, or the absence of both. */
export function readingText(sample: TimeSeriesSample): string {
  if (sample.masked) return "masked";
  if (sample.value === null || !Number.isFinite(sample.value)) return "no data";
  return formatValue(sample.value);
}

/** A sample's date, or a dash when the engine held no usable one. */
export function sampleDate(sample: TimeSeriesSample): string {
  const date = (sample.date ?? "").trim();
  return date === "" ? "—" : date;
}

/** A point as the engine's own coordinates read, four decimals a surveyor keeps. */
function point(lat: number, lon: number): string {
  return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
}

/**
 * The series in one sentence, which is what the chart is labelled with.
 *
 * A chart the width of a sidebar cannot carry a legend, an axis title and a
 * scale, so the one thing a screen reader gets is the reading itself: what was
 * asked for, at which point, how much of it answered, and over which dates.
 */
export function seriesSummary(series: TimeSeries): string {
  const label = bandLabel(series.band || NDVI_BAND);
  const at = ` at ${point(series.lat, series.lon)}`;
  const dates = series.samples.length;
  if (dates === 0) return `${label}${at}: no overpasses yet, so there is nothing to read.`;
  const masked = series.samples.filter((sample) => sample.masked).length;
  const first = sampleDate(series.samples[0]);
  const last = sampleDate(series.samples[dates - 1]);
  const span = first === last ? `on ${first}` : `from ${first} to ${last}`;
  const maskedWords = masked === 0 ? "" : `, ${masked} of them masked`;
  return `${label}${at}: ${series.measured} of ${dates} date${
    dates === 1 ? "" : "s"
  } measured ${span}${maskedWords}.`;
}

/**
 * The same reply as one dense line: what a folded section says without opening.
 *
 * The masked count is only worth the width when there is one; a series that
 * answered everywhere says so by not mentioning it.
 */
export function coverageLine(series: TimeSeries): string {
  const dates = series.samples.length;
  if (dates === 0) return "no overpasses";
  const masked = series.samples.filter((sample) => sample.masked).length;
  const parts = [`${dates} date${dates === 1 ? "" : "s"}`, `${series.measured} measured`];
  if (masked > 0) parts.push(`${masked} masked`);
  return parts.join(" · ");
}
