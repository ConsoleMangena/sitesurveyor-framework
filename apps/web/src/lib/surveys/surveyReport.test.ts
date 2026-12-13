import { describe, expect, it } from "vitest";

import type { SurveyRunDetail } from "../repositories/satelliteSurveys.ts";
import {
  aoiOverviewSvg,
  buildSurveyReportModel,
  escapeHtml,
  generateSurveyReportHtml,
} from "./surveyReport.ts";

function detail(overrides: Partial<SurveyRunDetail["run"]> = {}): SurveyRunDetail {
  return {
    run: {
      id: "run-1",
      workspaceId: "ws-1",
      projectId: "p1",
      jobId: "j1",
      status: "succeeded",
      stage: "Complete",
      progress: 100,
      latitude: -19.50487,
      longitude: 29.84598,
      halfDeg: 0.12,
      categories: ["water", "minerals"],
      clientName: 'Acme "Civils" <Ltd>',
      address: "Plot 14, Masvingo",
      estimatedMinutes: 7,
      quotedCredits: 42,
      creditQuote: { credits: 42, surface_area_km2: 120.5 },
      surfaceAreaKm2: 120.5,
      errorMessage: null,
      createdAt: "2026-12-01T08:00:00Z",
      completedAt: "2026-12-01T09:00:00Z",
      result: {
        summary: "Strong groundwater indicators in the north.",
        scores: [
          { category: "water", label: "Groundwater", score: 78, klass: "high" },
          { category: "minerals", label: "Mineral prospectivity", score: null, klass: null },
        ],
        claimCeiling: "Scores rank priority within this AOI only.",
        scoreBasis: "Percentile within the AOI.",
        dataSources: {
          selectable: { optical: { coverage: "S2-L2A", label: "Sentinel-2 L2A", credit: null } },
          fixed: { dem: "NASADEM 30m" },
        },
        target: { cellM: 30, utmZone: "36S", crs: "EPSG:32736" },
        waterDepth: { wetM: 12, dryM: 18, read: "seasonal" },
        commodities: [
          {
            key: "gold",
            name: "Gold",
            group: "precious",
            indicated: true,
            confidence: "high",
            areaTopDecile: 88,
            areaBand: "top decile",
            targetScore: 0.9,
            symbol: "Au",
            color: "#ffd700",
            mapAreaKm2: 3.2,
            mapSharePct: 2.6,
          },
        ],
        unscreenableCommodities: [],
      },
      active: false,
      batchId: null,
      recurrence: "none",
      ...overrides,
    },
    targets: [
      {
        id: "t1",
        runId: "run-1",
        category: "water",
        rank: 1,
        latitude: -19.5,
        longitude: 29.85,
        score: 0.92,
        distanceKm: 0.4,
        readout: "Borehole candidate",
      },
      {
        id: "t2",
        runId: "run-1",
        category: "water",
        rank: 2,
        latitude: -19.51,
        longitude: 29.84,
        score: 0.81,
        distanceKm: 1.1,
        readout: null,
      },
    ],
    deliverables: [
      { id: "d1", runId: "run-1", kind: "map-pdf", storagePath: "x", contentType: "application/pdf", sizeBytes: 1000 },
    ],
  } as SurveyRunDetail;
}

describe("buildSurveyReportModel", () => {
  it("flattens the run detail into the report model", () => {
    const model = buildSurveyReportModel(detail());
    expect(model.runId).toBe("run-1");
    expect(model.clientName).toBe('Acme "Civils" <Ltd>');
    expect(model.scores).toHaveLength(2);
    expect(model.targets.map((t) => t.rank)).toEqual([1, 2]);
    expect(model.crs).toBe("EPSG:32736");
    expect(model.provenance?.selectable.optical.label).toBe("Sentinel-2 L2A");
    expect(model.deliverableKinds).toEqual(["map-pdf"]);
  });
});

describe("aoiOverviewSvg", () => {
  it("draws the AOI box with corner coordinates", () => {
    const svg = aoiOverviewSvg({ latitude: -19.5, longitude: 29.8, halfDeg: 0.12 } as never);
    expect(svg).toContain("<svg");
    expect(svg).toContain("-19.38000");
    expect(svg).toContain("29.92000");
    expect(svg).toContain("centre -19.50000, 29.80000");
    expect(svg).toContain("±0.12° each way");
  });
});

describe("generateSurveyReportHtml", () => {
  it("escapes user-controlled text and includes every report section", () => {
    const html = generateSurveyReportHtml(buildSurveyReportModel(detail()));
    expect(html).toContain("Acme &quot;Civils&quot; &lt;Ltd&gt;");
    expect(html).not.toContain('Acme "Civils"');
    expect(html).toContain("Survey Report");
    expect(html).toContain("Area of interest");
    expect(html).toContain("Detected categories");
    expect(html).toContain("Ranked targets");
    expect(html).toContain("Borehole candidate");
    expect(html).toContain("Survey sheet");
    expect(html).toContain("Data provenance");
    expect(html).toContain("Map sheet");
    expect(html).toContain("Free"); // surveying is free
    expect(html).toContain("120.50 km²");
    // No map image passed -> the SVG overview is drawn instead.
    expect(html).toContain("<svg");
  });

  it("embeds the map sheet image when provided", () => {
    const html = generateSurveyReportHtml(
      buildSurveyReportModel(detail()),
      "data:image/png;base64,AAAA",
    );
    expect(html).toContain('<img class="sheet-img" src="data:image/png;base64,AAAA"');
  });

  it("handles a run without a result", () => {
    const d = detail({ result: null, status: "queued" });
    d.targets = [];
    const html = generateSurveyReportHtml(buildSurveyReportModel(d));
    expect(html).toContain("No category scores were published");
    expect(html).toContain("No targets were published");
  });
});

describe("escapeHtml", () => {
  it("escapes all five HTML-significant characters", () => {
    expect(escapeHtml(`<a href="x">&'`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&#039;");
  });
});

describe("confusion matrix in the report", () => {
  it("is null without ground truth and computed when ground truth exists", () => {
    expect(buildSurveyReportModel(detail()).confusion).toBeNull();
    const withTruth = detail({
      groundTruth: [
        { lng: 29.85, lat: -19.5, category: "water" },
        { lng: 29.0, lat: -19.0, category: "minerals" },
      ],
    });
    const model = buildSurveyReportModel(withTruth);
    expect(model.confusion).not.toBeNull();
    expect(model.confusion?.total).toBe(2);
    expect(model.confusion?.matched).toBe(1);
    const html = generateSurveyReportHtml(model);
    expect(html).toContain("confusion matrix");
    expect(html).toContain("Accuracy");
  });
});

describe("geodetic overlays in the report", () => {
  it("lists requested overlays and the cross-check agreement when readings exist", () => {
    const withOverlays = detail({
      dataSources: { geodetic: "swot,grace-fo" },
      result: {
        ...(detail().run.result as object),
        geodetic: [
          { source: "swot", metric: "water_level_m", value: 112.4, unit: "m", consistent_with_imagery: true },
          { source: "grace-fo", metric: "storage_anomaly_cm", value: -2.1, consistent_with_imagery: false },
        ],
      } as never,
    });
    const model = buildSurveyReportModel(withOverlays);
    expect(model.geodeticOverlays.map((o) => o.id)).toEqual(["swot", "grace-fo"]);
    expect(model.geodeticReadings).toHaveLength(2);
    expect(model.geodeticAgreement).toEqual({ pct: 0.5, consistent: 1, total: 2 });
    const html = generateSurveyReportHtml(model);
    expect(html).toContain("Geodetic data — satellite-measured");
    expect(html).toContain("SWOT surface water height &amp; extent");
    expect(html).toContain("Cross-check agreement");
    expect(html).toContain("50%");
  });

  it("states that the section is geodetic data and names each reading's datum", () => {
    const withGravity = detail({
      dataSources: { geodetic: "goco06s,icesat2" },
      result: {
        ...(detail().run.result as object),
        geodetic: [
          {
            kind: "geodetic",
            source: "goco06s",
            metric: "free_air_anomaly_mgal",
            value: -38.2,
            unit: "mGal",
            datum: "GOCO06s satellite free-air, WGS84 ellipsoid (no terrain correction)",
            consistent_with_imagery: null,
          },
          {
            kind: "geodetic",
            source: "icesat2",
            metric: "land_surface_elevation_m",
            value: 1211.4,
            unit: "m",
            datum: "EGM2008 orthometric",
            geoid_m: 25.1,
            geoid_source: "geoid-grid",
            consistent_with_imagery: true,
          },
        ],
      } as never,
    });
    const html = generateSurveyReportHtml(buildSurveyReportModel(withGravity));
    expect(html).toContain("This section is geodetic data");
    expect(html).toContain("Geodetic data — satellite-measured");
    expect(html).toContain("GOCO06s");
    expect(html).toContain("N 25.1 m removed");
  });

  it("omits the section when no overlays were requested and scores null without verdicts", () => {
    const plain = buildSurveyReportModel(detail());
    expect(plain.geodeticOverlays).toEqual([]);
    expect(plain.geodeticAgreement).toBeNull();
    expect(generateSurveyReportHtml(plain)).not.toContain("satellite-measured");

    const noVerdicts = detail({
      dataSources: { geodetic: "icesat2" },
      result: { ...(detail().run.result as object), geodetic: [{ source: "icesat2", metric: "canopy_m" }] } as never,
    });
    const model = buildSurveyReportModel(noVerdicts);
    expect(model.geodeticOverlays.map((o) => o.id)).toEqual(["icesat2"]);
    expect(model.geodeticAgreement).toBeNull();
    const html = generateSurveyReportHtml(model);
    expect(html).toContain("Geodetic data — satellite-measured");
    expect(html).not.toContain("Cross-check agreement");
  });
});
