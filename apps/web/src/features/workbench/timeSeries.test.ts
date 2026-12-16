/**
 * The Time series view's judgements, without a panel or an engine.
 *
 * Everything here is a reading of data the workbench already holds: which bands
 * the picker may offer, where a reading belongs in a chart the width of a
 * sidebar, and how a value reads in a column. The interesting cases are the
 * ones the engine can return and a naive chart gets wrong — a date with no
 * value, a date the scene masked, and a series that never moved.
 */

import { describe, expect, it } from "vitest";

import type { TimeSeries, TimeSeriesSample } from "./types";
import {
  CHART_HEIGHT,
  CHART_PADDING,
  CHART_WIDTH,
  bandChoices,
  bandLabel,
  coverageLine,
  formatValue,
  opticalBand,
  readingText,
  sampleDate,
  seriesGeometry,
  seriesSummary,
} from "./timeSeries";

/** One overpass: a measured reading, a masked date, or a date with no value. */
function sample(
  date: string,
  value: number | null,
  masked = false,
): TimeSeriesSample {
  return { label: date, date, value, masked };
}

/** The reply for one point, with the counts the engine computes itself. */
function series(samples: TimeSeriesSample[], band = "ndvi"): TimeSeries {
  return {
    lat: -19.5,
    lon: 29.85,
    band,
    samples,
    measured: samples.filter((entry) => entry.value !== null).length,
    note: "One reading per overpass held on disk.",
  };
}

/**
 * A series with both kinds of hole in it: a masked date and a date that simply
 * answered nothing, on either side of a reading.
 */
const WITH_HOLES: TimeSeriesSample[] = [
  sample("2023-06-05", 0.2),
  sample("2023-10-28", 0.4),
  sample("2024-02-11", null, true),
  sample("2024-06-01", 0.6),
  sample("2024-09-14", null),
  sample("2025-01-19", 0.5),
  sample("2025-03-02", 0.9),
];

describe("the chart's geometry", () => {
  it("joins measured readings and breaks the line at every hole", () => {
    const geometry = seriesGeometry(WITH_HOLES);

    // Two runs, not one: the masked date and the empty date both break the line
    // rather than being drawn as a zero the engine never reported.
    expect(geometry.paths).toEqual([
      "M 28 84 L 61.33 61.71",
      "M 194.67 50.57 L 228 6",
    ]);
    // The masked date is a mark with no y of its own, on the rail under the
    // plot; the empty date is a mark with no y and no mask.
    expect(geometry.marks[2]).toEqual({
      index: 2,
      x: 94.67,
      y: null,
      value: null,
      masked: true,
    });
    expect(geometry.marks[4]).toMatchObject({ y: null, masked: false });
    expect(geometry.maskY).toBe(92);
  });

  it("spaces the dates evenly and puts the extremes on the axis ends", () => {
    const geometry = seriesGeometry(WITH_HOLES);

    expect(geometry.min).toBe(0.2);
    expect(geometry.max).toBe(0.9);
    expect(geometry.marks.map((mark) => mark.x)).toEqual([
      28, 61.33, 94.67, 128, 161.33, 194.67, 228,
    ]);
    // The lowest reading sits on the floor of the plot, the highest on its lid.
    expect(geometry.marks[0].y).toBe(CHART_HEIGHT - CHART_PADDING.bottom);
    expect(geometry.marks[6].y).toBe(CHART_PADDING.top);
  });

  it("draws a series that never moved as one flat line, named the same at both ends", () => {
    const geometry = seriesGeometry([sample("2023-06-05", 0.42), sample("2023-10-28", 0.42)]);

    expect(geometry.min).toBe(0.42);
    expect(geometry.max).toBe(0.42);
    expect(geometry.paths).toEqual(["M 28 45 L 228 45"]);
  });

  it("centres a single overpass and reports no axis without a value", () => {
    const one = seriesGeometry([sample("2023-06-05", 0.42)]);
    expect(one.marks[0]).toMatchObject({ x: 128, y: 45 });
    // One point is a dot, never a line with nothing to join.
    expect(one.paths).toEqual([]);

    const none = seriesGeometry([sample("2023-06-05", null, true)]);
    expect(none.min).toBeNull();
    expect(none.max).toBeNull();
    expect(none.paths).toEqual([]);
  });

  it("scales to the box it is given", () => {
    const geometry = seriesGeometry([sample("2023-06-05", 0.1), sample("2023-10-28", 0.3)], {
      width: CHART_WIDTH,
      height: 48,
    });

    expect(geometry.marks[0].x).toBe(28);
    expect(geometry.marks[1].x).toBe(228);
    expect(geometry.marks[0].y).toBe(48 - CHART_PADDING.bottom);
  });
});

describe("the band picker", () => {
  it("offers the computed index first, then the fetched bands once each", () => {
    const choices = bandChoices([
      { id: "data/raw/sentinel-2/2023-06-05/optical_red.tif" },
      { id: "data/raw/sentinel-2/2023-06-05/optical_nir.tif" },
      { id: "data/raw/sentinel-2/2023-10-28/optical_red.tif" },
      { id: "data/raw/sentinel-2/2023-10-28/optical_swir_1.tif" },
      { id: "data/raw/dem.tif" },
      { id: "outputs/ndvi_2023-06-05.tif" },
    ]);

    // One option per band, not per date: the series is what puts the dates in
    // order. And the engine's own field order, so the list does not reshuffle
    // as overpasses land.
    expect(choices).toEqual([
      { id: "ndvi", label: "NDVI (computed)" },
      { id: "optical_red", label: "Red" },
      { id: "optical_nir", label: "NIR" },
      { id: "optical_swir_1", label: "SWIR 1" },
    ]);
  });

  it("offers nothing but the index in a workspace with no optical bands", () => {
    expect(bandChoices([{ id: "data/raw/dem.tif" }, { id: "data/raw/landcover.tif" }])).toEqual([
      { id: "ndvi", label: "NDVI (computed)" },
    ]);
    expect(bandChoices([])).toHaveLength(1);
  });

  it("reads the band word out of the fetch's own file name", () => {
    expect(opticalBand("data/raw/sentinel-2/2023-06-05/optical_red.tif")).toBe("red");
    expect(opticalBand("data/raw/sentinel-2/2023-06-05/optical_green.TIF")).toBe("green");
    expect(opticalBand("data/raw/dem.tif")).toBeNull();
    expect(bandLabel("optical_swir_2")).toBe("SWIR 2");
    // A band the engine grows is still readable here the day it does.
    expect(bandLabel("optical_b08")).toBe("b08");
    expect(bandLabel("")).toBe("");
  });
});

describe("how a series reads", () => {
  it("prints a value with the precision the number deserves", () => {
    expect(formatValue(0.4236)).toBe("0.424");
    expect(formatValue(0.42)).toBe("0.420");
    expect(formatValue(-0.0501)).toBe("-0.050");
    expect(formatValue(12.34)).toBe("12.3");
    expect(formatValue(8000)).toBe("8000");
    expect(formatValue(null)).toBe("—");
    expect(formatValue(Number.NaN)).toBe("—");
  });

  it("names a cell by what it holds: the reading, the mask, or nothing", () => {
    expect(readingText(sample("2023-06-05", 0.42))).toBe("0.420");
    expect(readingText(sample("2023-06-05", null, true))).toBe("masked");
    expect(readingText(sample("2023-06-05", null))).toBe("no data");
    expect(sampleDate(sample("2023-06-05", 0.42))).toBe("2023-06-05");
    expect(sampleDate({ label: "median", date: "", value: 1, masked: false })).toBe("—");
  });

  it("summarises the chart in one sentence, for the screen reader", () => {
    const reply = series([
      sample("2023-06-05", 0.42),
      sample("2023-10-28", 0.51),
      sample("2024-02-11", null, true),
      sample("2024-08-11", null),
    ]);

    expect(seriesSummary(reply)).toBe(
      "NDVI (computed) at -19.5000, 29.8500: 2 of 4 dates measured from 2023-06-05 to 2024-08-11, 1 of them masked.",
    );
    expect(seriesSummary(series([]))).toBe(
      "NDVI (computed) at -19.5000, 29.8500: no overpasses yet, so there is nothing to read.",
    );
    expect(seriesSummary(series([sample("2023-06-05", 0.42)], "optical_red"))).toBe(
      "Red at -19.5000, 29.8500: 1 of 1 date measured on 2023-06-05.",
    );
  });

  it("counts what the reply holds, in one line", () => {
    expect(coverageLine(series(WITH_HOLES))).toBe("7 dates · 5 measured · 1 masked");
    expect(coverageLine(series([sample("2023-06-05", 0.42)]))).toBe("1 date · 1 measured");
    expect(coverageLine(series([]))).toBe("no overpasses");
  });
});
