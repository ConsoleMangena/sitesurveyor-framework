/**
 * Automated survey report: a print-ready, client-facing PDF ("Save as PDF")
 * per Earth Observation run — AOI details, detected categories with
 * confidence scores, ranked targets, credit cost, provenance, and the map
 * sheet when the workbench map is available. The model builder and HTML
 * generator are pure and unit-tested; printing goes through a hidden iframe,
 * the same mechanism as the Academy certificate and invoice printing.
 */

import type {
  SurveyRun,
  SurveyRunDetail,
  SurveyScore,
  SurveyTarget,
} from "../repositories/satelliteSurveys.ts";

import {
  coerceGroundTruth,
  confusionMatrix,
  type ConfusionMatrix,
} from "./groundTruth.ts";

import {
  geodeticAgreement,
  geodeticReadings,
  requestedOverlays,
  type GeodeticOverlay,
  type GeodeticReading,
} from "./geodetic.ts";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

export interface SurveyReportModel {
  runId: string;
  clientName: string;
  address: string | null;
  status: string;
  createdAt: string;
  completedAt: string | null;
  latitude: number;
  longitude: number;
  halfDeg: number;
  surfaceAreaKm2: number | null;
  categories: string[];
  crs: string | null;
  utmZone: string | null;
  gridM: number | null;
  summary: string | null;
  claimCeiling: string | null;
  scoreBasis: string | null;
  scores: SurveyScore[];
  waterDepth: { wetM: number | null; dryM: number | null; read: string | null } | null;
  commodities: Array<{
    name: string;
    group: string;
    indicated: boolean;
    confidence: string;
    areaBand: string;
  }>;
  targets: SurveyTarget[];
  provenance: { selectable: Record<string, { coverage: string; label: string }>; fixed: Record<string, string> } | null;
  deliverableKinds: string[];
  /** Field ground-truth points saved on the run, and the confusion matrix they
   *  produce against the detected targets. Null when no ground truth was saved. */
  confusion: ConfusionMatrix | null;
  /** Geodetic overlay sources the run was queued with (SWOT, GRACE-FO, …). */
  geodeticOverlays: GeodeticOverlay[];
  /** Readings the engine published for those overlays, and their cross-check
   *  agreement with the imagery-derived detections. */
  geodeticReadings: GeodeticReading[];
  geodeticAgreement: { pct: number; consistent: number; total: number } | null;
}

/** Flattens a run + its detail rows into the report's view model. */
export function buildSurveyReportModel(detail: SurveyRunDetail): SurveyReportModel {
  const { run, targets, deliverables } = detail;
  const result = run.result;
  return {
    runId: run.id,
    clientName: run.clientName,
    address: run.address,
    status: run.status,
    createdAt: run.createdAt,
    completedAt: run.completedAt,
    latitude: run.latitude,
    longitude: run.longitude,
    halfDeg: run.halfDeg,
    surfaceAreaKm2: run.surfaceAreaKm2,
    categories: run.categories,
    crs: result?.target?.crs ?? null,
    utmZone: result?.target?.utmZone ?? null,
    gridM: result?.target?.cellM ?? null,
    summary: result?.summary ?? null,
    claimCeiling: result?.claimCeiling ?? null,
    scoreBasis: result?.scoreBasis ?? null,
    scores: result?.scores ?? [],
    waterDepth: result?.waterDepth ?? null,
    commodities: (result?.commodities ?? []).map((c) => ({
      name: c.name,
      group: c.group,
      indicated: c.indicated,
      confidence: c.confidence,
      areaBand: c.areaBand,
    })),
    targets: [...targets].sort((a, b) => a.rank - b.rank),
    provenance: result
      ? {
          selectable: Object.fromEntries(
            Object.entries(result.dataSources.selectable).map(([k, v]) => [
              k,
              { coverage: v.coverage, label: v.label },
            ]),
          ),
          fixed: result.dataSources.fixed,
        }
      : null,
    deliverableKinds: deliverables.map((d) => d.kind),
    confusion: (() => {
      const truth = coerceGroundTruth(run.groundTruth);
      if (truth.length === 0 || targets.length === 0) return null;
      return confusionMatrix(truth, targets);
    })(),
    geodeticOverlays: requestedOverlays(run.dataSources ?? {}),
    geodeticReadings: geodeticReadings(run.result),
    geodeticAgreement: geodeticAgreement(geodeticReadings(run.result)),
  };
}

/**
 * A lightweight AOI overview drawn as inline SVG, used when no map image is
 * available: the AOI box centred on its coordinates with corner labels, so the
 * report always shows the surveyed ground even offline from the map view.
 */
export function aoiOverviewSvg(run: Pick<SurveyRun, "latitude" | "longitude" | "halfDeg">): string {
  const lat = run.latitude;
  const lon = run.longitude;
  const half = run.halfDeg;
  const n = (lat + half).toFixed(5);
  const s = (lat - half).toFixed(5);
  const e = (lon + half).toFixed(5);
  const w = (lon - half).toFixed(5);
  return `<svg viewBox="0 0 400 300" width="100%" role="img" aria-label="AOI overview map" xmlns="http://www.w3.org/2000/svg">
  <rect x="0" y="0" width="400" height="300" fill="#f4f6f8"/>
  <g stroke="#c8d0d8" stroke-width="1">
    ${[60, 120, 180, 240, 300].map((x) => `<line x1="${x}" y1="0" x2="${x}" y2="300"/>`).join("")}
    ${[50, 100, 150, 200, 250].map((y) => `<line x1="0" y1="${y}" x2="400" y2="${y}"/>`).join("")}
  </g>
  <rect x="90" y="65" width="220" height="170" fill="#dbe9f7" stroke="#007ac2" stroke-width="2" stroke-dasharray="6 4"/>
  <line x1="200" y1="150" x2="200" y2="150" stroke="#007ac2"/>
  <circle cx="200" cy="150" r="5" fill="#c2410c"/>
  <line x1="190" y1="150" x2="210" y2="150" stroke="#c2410c" stroke-width="1.5"/>
  <line x1="200" y1="140" x2="200" y2="160" stroke="#c2410c" stroke-width="1.5"/>
  <g font-family="Arial, sans-serif" font-size="10" fill="#414b54">
    <text x="94" y="60">N ${n}</text>
    <text x="94" y="248">S ${s}</text>
    <text x="316" y="60">E ${e}</text>
    <text x="316" y="248">W ${w}</text>
    <text x="150" y="168">centre ${lat.toFixed(5)}, ${lon.toFixed(5)}</text>
    <text x="150" y="182">±${half}° each way</text>
  </g>
</svg>`;
}

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function scoreBar(score: number | null): string {
  if (score === null) return "—";
  const pct = Math.max(0, Math.min(100, score));
  const color = pct >= 70 ? "#1a9e5c" : pct >= 40 ? "#d97706" : "#c2410c";
  return `<span class="bar"><span class="bar-fill" style="width:${pct}%;background:${color}"></span></span>`;
}

/**
 * The full report document as a standalone HTML string. `mapImageDataUrl` is
 * the rendered map sheet (PNG data URL) when the workbench map was available;
 * otherwise the SVG AOI overview is drawn instead.
 */
export function generateSurveyReportHtml(
  model: SurveyReportModel,
  mapImageDataUrl?: string | null,
): string {
  const esc = escapeHtml;
  const scoresRows = model.scores.length
    ? model.scores
        .map(
          (s) => `<tr>
            <td>${esc(s.label)}</td>
            <td class="num">${s.score === null ? "—" : s.score}</td>
            <td>${scoreBar(s.score)}</td>
            <td>${esc(s.klass ?? "")}</td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="4" class="muted">No category scores were published for this run.</td></tr>`;

  const targetRows = model.targets
    .slice(0, 25)
    .map(
      (t) => `<tr>
        <td class="num">${t.rank}</td>
        <td>${esc(t.category)}</td>
        <td class="num">${t.latitude.toFixed(5)}, ${t.longitude.toFixed(5)}</td>
        <td class="num">${t.score === null ? "—" : Number(t.score).toFixed(3)}</td>
        <td class="num">${t.distanceKm === null ? "—" : `${Number(t.distanceKm).toFixed(2)} km`}</td>
        <td>${esc(t.readout ?? "")}</td>
      </tr>`,
    )
    .join("");

  const commodityRows = model.commodities.length
    ? model.commodities
        .map(
          (c) => `<tr>
            <td>${esc(c.name)}</td>
            <td>${esc(c.group)}</td>
            <td>${c.indicated ? '<span class="pill yes">indicated</span>' : '<span class="pill">not indicated</span>'}</td>
            <td>${esc(c.confidence)}</td>
            <td>${esc(c.areaBand)}</td>
          </tr>`,
        )
        .join("")
    : "";

  const provenanceRows = model.provenance
    ? [
        ...Object.entries(model.provenance.selectable).map(
          ([layer, v]) => `<tr><td>${esc(layer)}</td><td>${esc(v.label)}</td><td class="mono">${esc(v.coverage)}</td></tr>`,
        ),
        ...Object.entries(model.provenance.fixed).map(
          ([k, v]) => `<tr><td>${esc(k)}</td><td colspan="2" class="mono">${esc(v)}</td></tr>`,
        ),
      ].join("")
    : "";

  const confusionSection = model.confusion
    ? (() => {
        const c = model.confusion;
        const head = `<tr><th>Actual \\ predicted</th>${c.categories
          .map((cat) => `<th class="num">${esc(cat)}</th>`)
          .join("")}</tr>`;
        const body = c.categories
          .map(
            (cat, r) => `<tr><td>${esc(cat)}</td>${c.categories
              .map((_, col) => `<td class="num">${c.matrix[r][col] > 0 ? c.matrix[r][col] : ""}</td>`)
              .join("")}</tr>`,
          )
          .join("");
        return `<h2>Field validation — confusion matrix</h2>
  <table>
    <thead>${head}</thead>
    <tbody>${body}</tbody>
  </table>
  <p class="muted" style="margin-top:2mm">Accuracy ${(c.accuracy * 100).toFixed(1)}% — ${c.matched} of ${c.total} ground-truth points matched a detected target within 250 m. Rows are field observations; columns are what the engine detected at that spot.</p>`;
      })()
    : "";

  const geodeticSection = model.geodeticOverlays.length
    ? `<h2>Geodetic data — satellite-measured</h2>
  <table>
    <thead><tr><th>Source</th><th>Provider</th><th>Resolution</th><th>Revisit</th><th>Measures</th></tr></thead>
    <tbody>${model.geodeticOverlays
      .map(
        (o) => `<tr><td>${esc(o.label)}</td><td>${esc(o.provider)}</td><td class="mono">${esc(o.resolution)}</td><td>${esc(o.revisit)}</td><td>${esc(o.measures)}</td></tr>`,
      )
      .join("")}</tbody>
  </table>
  <p class="muted" style="margin-top:1.5mm"><strong>This section is geodetic data.</strong> Geodetic satellites measure shape, gravity and water height rather than take pictures, so nothing here is an image: it is a measurement of the Earth to compare the imagery-derived detections against. Heights are EGM2008 orthometric — the geoid undulation is removed from ellipsoidal altimetry before comparison. These overlays use free public data and add no credit charge. Cross-checks: ${esc(model.geodeticOverlays.map((o) => o.crossChecks).join(", "))}.</p>
  ${
    model.geodeticAgreement
      ? `<p style="margin-top:1.5mm"><strong>Cross-check agreement with imagery-derived detections: ${(model.geodeticAgreement.pct * 100).toFixed(0)}%</strong> — ${model.geodeticAgreement.consistent} of ${model.geodeticAgreement.total} published geodetic readings agreed with what the optical/SAR layers detected.</p>`
      : ""
  }
  ${
    model.geodeticReadings.length
      ? `<table style="margin-top:1.5mm">
    <thead><tr><th>Source (geodetic)</th><th>Metric</th><th style="text-align:right">Value</th><th>Datum</th><th>Consistent</th><th>Note</th></tr></thead>
    <tbody>${model.geodeticReadings
      .map(
        (r) => `<tr><td>${esc(r.source)}</td><td>${esc(r.metric)}</td><td class="num">${r.value === null ? "—" : `${r.value}${r.unit ? ` ${esc(r.unit)}` : ""}`}</td><td class="muted">${esc(r.datum ?? "—")}${r.geoidM === null ? "" : ` (N ${r.geoidM.toFixed(1)} m removed)`}</td><td>${r.consistentWithImagery === null ? "—" : r.consistentWithImagery ? '<span class="pill yes">yes</span>' : '<span class="pill">no</span>'}</td><td class="muted">${esc(r.note ?? "")}</td></tr>`,
      )
      .join("")}</tbody>
  </table>`
      : ""
  }`
    : "";

  const mapSection = mapImageDataUrl
    ? `<img class="sheet-img" src="${mapImageDataUrl}" alt="Map sheet of the surveyed AOI" />`
    : aoiOverviewSvg(model);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>SiteSurveyor Survey Report — ${esc(model.clientName)}</title>
<style>
  @page { size: A4 portrait; margin: 14mm 12mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #1c2126; font-size: 9.5pt; line-height: 1.45; }
  .brand { font-size: 15pt; font-weight: 700; letter-spacing: 2.5pt; text-transform: uppercase; color: #007ac2; }
  .kind { font-size: 7.5pt; letter-spacing: 3pt; text-transform: uppercase; color: #5c6770; margin-top: 1mm; }
  h1 { font-size: 17pt; margin: 4mm 0 1mm; font-weight: 600; }
  .runid { font-family: 'Courier New', monospace; font-size: 8pt; color: #5c6770; }
  .rule { border-top: 0.6pt solid #007ac2; margin: 4mm 0; }
  h2 { font-size: 10.5pt; text-transform: uppercase; letter-spacing: 1pt; color: #007ac2; margin: 6mm 0 2mm; border-bottom: 0.4pt solid #c8d0d8; padding-bottom: 1mm; }
  table { width: 100%; border-collapse: collapse; margin-top: 1.5mm; }
  th { text-align: left; font-size: 7.5pt; text-transform: uppercase; letter-spacing: 0.5pt; color: #5c6770; border-bottom: 0.6pt solid #9aa4ae; padding: 1.2mm 1.5mm; }
  td { border-bottom: 0.3pt solid #e2e6ea; padding: 1.2mm 1.5mm; vertical-align: top; }
  .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .mono { font-family: 'Courier New', monospace; font-size: 8pt; }
  .muted { color: #5c6770; }
  .meta { display: grid; grid-template-columns: repeat(3, 1fr); gap: 2mm 4mm; margin-top: 3mm; }
  .meta div { border: 0.3pt solid #e2e6ea; border-radius: 1.5mm; padding: 2mm 2.5mm; }
  .meta .k { display: block; font-size: 7pt; text-transform: uppercase; letter-spacing: 0.6pt; color: #5c6770; }
  .meta .v { display: block; font-size: 9.5pt; font-weight: 600; margin-top: 0.8mm; }
  .bar { display: inline-block; width: 60pt; height: 3mm; background: #eef1f4; border-radius: 1mm; overflow: hidden; vertical-align: middle; }
  .bar-fill { display: block; height: 100%; }
  .pill { display: inline-block; padding: 0.6mm 2mm; border-radius: 2mm; font-size: 7.5pt; background: #eef1f4; color: #5c6770; }
  .pill.yes { background: #dcf5e7; color: #146c3c; font-weight: 600; }
  .summary { background: #f4f8fb; border-left: 1mm solid #007ac2; padding: 2.5mm 3mm; margin-top: 2mm; }
  .sheet-img { width: 100%; border: 0.4pt solid #c8d0d8; margin-top: 2mm; page-break-inside: avoid; }
  .pagebreak { page-break-before: always; }
  .footer { margin-top: 8mm; padding-top: 2mm; border-top: 0.4pt solid #c8d0d8; font-size: 7.5pt; color: #5c6770; display: flex; justify-content: space-between; }
  .credits { display: grid; grid-template-columns: repeat(3, 1fr); gap: 2mm 4mm; }
  .credits div { border: 0.3pt solid #e2e6ea; border-radius: 1.5mm; padding: 2mm 2.5mm; }
  .credits .k { display: block; font-size: 7pt; text-transform: uppercase; letter-spacing: 0.6pt; color: #5c6770; }
  .credits .v { display: block; font-size: 11pt; font-weight: 700; margin-top: 0.8mm; }
</style>
</head>
<body>
  <div class="brand">SiteSurveyor</div>
  <div class="kind">Earth Observation Engine</div>
  <h1>Survey Report</h1>
  <div class="runid">Run ${esc(model.runId)}</div>
  <div class="rule"></div>

  <div class="meta">
    <div><span class="k">Client / site</span><span class="v">${esc(model.clientName)}</span></div>
    <div><span class="k">Location note</span><span class="v">${esc(model.address ?? "—")}</span></div>
    <div><span class="k">Status</span><span class="v">${esc(model.status)}</span></div>
    <div><span class="k">Queued</span><span class="v">${fmtDate(model.createdAt)}</span></div>
    <div><span class="k">Completed</span><span class="v">${fmtDate(model.completedAt)}</span></div>
    <div><span class="k">Categories</span><span class="v">${esc(model.categories.join(", ") || "—")}</span></div>
  </div>

  <h2>Area of interest</h2>
  <div class="meta">
    <div><span class="k">Centre</span><span class="v">${model.latitude.toFixed(5)}, ${model.longitude.toFixed(5)}</span></div>
    <div><span class="k">Extent (half-side)</span><span class="v">±${model.halfDeg}°</span></div>
    <div><span class="k">Ground covered</span><span class="v">${model.surfaceAreaKm2 !== null ? `${Number(model.surfaceAreaKm2).toFixed(2)} km²` : "—"}</span></div>
    <div><span class="k">Coordinate system</span><span class="v">${esc(model.crs ?? "—")}</span></div>
    <div><span class="k">UTM zone</span><span class="v">${esc(model.utmZone ?? "—")}</span></div>
    <div><span class="k">Scoring grid</span><span class="v">${model.gridM !== null ? `${model.gridM} m` : "—"}</span></div>
  </div>

  <div class="pagebreak"></div>
  <h2>Detected categories &amp; confidence</h2>
  <table>
    <thead><tr><th>Category</th><th style="text-align:right">Score /100</th><th>Confidence</th><th>Class</th></tr></thead>
    <tbody>${scoresRows}</tbody>
  </table>
  ${model.summary ? `<div class="summary"><strong>Executive summary.</strong> ${esc(model.summary)}</div>` : ""}
  ${model.scoreBasis ? `<p class="muted" style="margin-top:2mm">Score basis: ${esc(model.scoreBasis)}</p>` : ""}
  ${model.claimCeiling ? `<p class="muted">${esc(model.claimCeiling)}</p>` : ""}
  ${model.waterDepth ? `<p style="margin-top:2mm"><strong>Depth to water at survey centre:</strong> ${model.waterDepth.wetM !== null ? `${model.waterDepth.wetM} m (wet season)` : "—"}${model.waterDepth.dryM !== null ? `, ${model.waterDepth.dryM} m (dry season)` : ""}${model.waterDepth.read ? ` — ${esc(model.waterDepth.read)}` : ""}</p>` : ""}

  ${commodityRows ? `<h2>Mineral systems screened</h2>
  <table>
    <thead><tr><th>System</th><th>Group</th><th>Screen</th><th>Discrimination</th><th>Area band</th></tr></thead>
    <tbody>${commodityRows}</tbody>
  </table>` : ""}

  <div class="pagebreak"></div>
  <h2>Ranked targets${model.targets.length > 25 ? ` (top 25 of ${model.targets.length})` : ""}</h2>
  <table>
    <thead><tr><th style="text-align:right">Rank</th><th>Category</th><th style="text-align:right">Latitude, longitude</th><th style="text-align:right">Score</th><th style="text-align:right">Distance</th><th>Readout</th></tr></thead>
    <tbody>${targetRows || `<tr><td colspan="6" class="muted">No targets were published for this run.</td></tr>`}</tbody>
  </table>

  <h2>Survey sheet</h2>
  <div class="credits">
    <div><span class="k">Ground covered</span><span class="v">${model.surfaceAreaKm2 !== null ? `${Number(model.surfaceAreaKm2).toFixed(2)} km²` : "—"}</span></div>
    <div><span class="k">Deliverable files</span><span class="v">${model.deliverableKinds.length > 0 ? esc(model.deliverableKinds.join(", ")) : "—"}</span></div>
    <div><span class="k">Charged</span><span class="v">Free</span></div>
  </div>

  ${confusionSection}

  ${geodeticSection}

  ${provenanceRows ? `<h2>Data provenance</h2>
  <table>
    <thead><tr><th>Layer</th><th>Source</th><th>Coverage</th></tr></thead>
    <tbody>${provenanceRows}</tbody>
  </table>` : ""}

  <div class="pagebreak"></div>
  <h2>Map sheet</h2>
  ${mapSection}

  <div class="footer">
    <span>SiteSurveyor — Earth Observation Engine</span>
    <span>Generated ${fmtDate(new Date().toISOString())} · run ${esc(model.runId.slice(0, 8))}</span>
  </div>
</body>
</html>`;
}

/** Prints the report HTML (or "Save as PDF") through a hidden iframe. */
export function printSurveyReport(html: string, title: string): void {
  const iframe = document.createElement("iframe");
  iframe.title = title;
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.cssText =
    "position:fixed;left:-9999px;top:-9999px;width:210mm;height:297mm;border:0;overflow:hidden;";
  document.body.appendChild(iframe);
  const printWindow = iframe.contentWindow;
  const printDoc = iframe.contentDocument || printWindow?.document;
  if (!printWindow || !printDoc) {
    iframe.remove();
    return;
  }
  printDoc.open();
  printDoc.write(html);
  printDoc.close();
  printWindow.focus();
  setTimeout(() => {
    printWindow.print();
    setTimeout(() => iframe.remove(), 60_000);
  }, 400);
}
