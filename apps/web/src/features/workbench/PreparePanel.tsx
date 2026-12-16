/**
 * The PREPARE view: the tools that put a workspace's evidence on one grid.
 *
 * A fetch brings back what each coverage publishes at — Sentinel-2 at 10 m,
 * WorldCover at 10 m, the Copernicus DEM at 30 m — and a DEM that crossed a
 * tile boundary arrives as several files. Everything downstream reads one
 * grid, so this is where the operator aligns a layer, merges the tiles a fetch
 * left behind, medians the overpasses it already holds, derives the terrain and
 * index products a method expects, differences two layers into the change
 * surface the map's swipe invites, writes the field report and takes the
 * workspace away as a ZIP.
 *
 * Three rules shape it. Nothing here fetches: a missing DEM or a missing
 * optical band disables the button that would need it and says which fetch
 * would supply it, rather than starting a job that dies a second later. Every
 * action is a job, started through the store, so its log lines land in the
 * console the way a fetch's do. And every control is one the keyboard can
 * reach, because a sidebar is a form, not a picture.
 *
 * Like every other sidebar view it takes no props and reads the workbench store
 * directly, so the sidebar can mount it without threading engine state through.
 */

import {
  ArrowLeftRight,
  Blend,
  Combine,
  FileDown,
  FileText,
  Grid3x3,
  Mountain,
} from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import type { EngineApi } from "./engineApi";
import {
  DERIVE_LABELS,
  compositeAvailability,
  compositeRequest,
  defaultAlignOut,
  defaultCompositeOut,
  defaultDeltaOut,
  defaultDeriveOut,
  defaultKnob,
  defaultMosaicOut,
  deltaPair,
  deltaRequest,
  demLayer,
  deriveAvailability,
  deriveRequest,
  isCategoricalLayer,
  readCloudMask,
  targetFolderPath,
  tileGroups,
} from "./prepare";
import { PanelSection } from "./RunPanel";
import { useWorkbenchStore } from "./workbench-store";
import { DERIVE_PRODUCTS } from "./types";
import type { JobInfo, LayerInfo } from "./types";

/** Why a control cannot run, in the voice the other panels use. */
const NOT_CONNECTED =
  "The engine is not connected — start it from the Engine view";
const JOB_RUNNING = "A job is running — this can start when it finishes";
const NO_LAYERS = "No layers yet — fetch a layer in the Run view first";

/** The one entry in the grid picker that is not a layer. */
const AOI_GRID = "aoi";

/** The engine's endpoint, or a sentence true about a failure that carried none. */
function reasonOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

const selectClass =
  "w-full rounded border border-border bg-background px-1.5 py-1 text-[11px] outline-none focus-visible:ring-2 focus-visible:ring-ring";

const chipClass = (active: boolean) =>
  cn(
    "rounded border px-1.5 py-0.5 text-[10px] transition-colors",
    active
      ? "border-primary bg-primary/10 font-medium text-foreground"
      : "border-border text-muted-foreground hover:bg-accent",
  );

const actionClass =
  "inline-flex items-center justify-center gap-1.5 rounded border border-border px-2.5 py-1 text-[11px] hover:bg-accent disabled:opacity-50";

const captionClass = "text-[10px] leading-snug text-muted-foreground";

export default function PreparePanel() {
  const api = useWorkbenchStore((s) => s.api);
  const layers = useWorkbenchStore((s) => s.layers);
  const job = useWorkbenchStore((s) => s.job);
  const startJob = useWorkbenchStore((s) => s.startJob);
  const appendLog = useWorkbenchStore((s) => s.appendLog);

  const connected = api !== null;
  const busy = job?.status === "running" || job?.status === "queued";

  const [failure, setFailure] = useState<string | null>(null);
  /** Null follows the layer list; a choice is the operator's and sticks. */
  const [chosenAlignId, setChosenAlignId] = useState<string | null>(null);
  const [chosenLikeId, setChosenLikeId] = useState<string | null>(null);
  const [chosenKnob, setChosenKnob] = useState<"nearest" | "bilinear" | null>(null);
  const [tileIds, setTileIds] = useState<string[]>([]);
  const [mosaicName, setMosaicName] = useState(defaultMosaicOut());
  const [compositeFrom, setCompositeFrom] = useState("");
  const [compositeTo, setCompositeTo] = useState("");
  /** Null follows the label the engine writes; a name is the operator's own. */
  const [compositeName, setCompositeName] = useState<string | null>(null);
  /** The two sides of the difference; a choice wins over the default pair. */
  const [chosenA, setChosenA] = useState<string | null>(null);
  const [chosenB, setChosenB] = useState<string | null>(null);
  // What NDVI does with the cloud the scene classification marks: the choice
  // the Run view's imagery card wrote, read when this view mounts. Both views
  // read one key, so the NDVI pressed here is the NDVI that was asked for.
  const [maskClouds] = useState(readCloudMask);

  const dem = demLayer(layers);
  // The first layer is a usable default: a workspace with one raster has one
  // thing to align, and a workspace with several puts the newest last.
  const alignLayer: LayerInfo | null =
    layers.find((layer) => layer.id === chosenAlignId) ?? layers[0] ?? null;
  // The grid to match is the DEM until something else is named — aligning onto
  // the elevation grid is what every other product is waiting for. A layer that
  // a later job deleted falls back, rather than leaving the picker blank.
  const likeChoice =
    chosenLikeId === AOI_GRID || layers.some((layer) => layer.id === chosenLikeId)
      ? chosenLikeId
      : null;
  const likeValue = likeChoice ?? dem?.id ?? AOI_GRID;
  const likeLabel =
    likeValue === AOI_GRID
      ? "the AOI grid"
      : (layers.find((layer) => layer.id === likeValue)?.name ?? "another layer");
  const knob = chosenKnob ?? defaultKnob(alignLayer);
  const groups = tileGroups(layers);
  const known = new Set(layers.map((layer) => layer.id));
  const tiles = tileIds.filter((id) => known.has(id));
  const name = mosaicName.trim();

  // The overpasses a median can read, and the ones a from/to window keeps.
  const composite = compositeAvailability(layers, {
    from: compositeFrom,
    to: compositeTo,
  });
  const compositeLabel = compositeName ?? defaultCompositeOut(compositeFrom, compositeTo);
  const compositeOut = compositeLabel.trim() || defaultCompositeOut(compositeFrom, compositeTo);

  // The change surface: the newest two outputs, else two indices, else the
  // operator's own two picks. A pick that no longer exists falls back rather
  // than leaving the picker pointing at a deleted layer.
  const pair = deltaPair(layers);
  const deltaA = layers.find((layer) => layer.id === chosenA) ?? pair?.a ?? layers[0] ?? null;
  const deltaB = layers.find((layer) => layer.id === chosenB) ?? pair?.b ?? layers[1] ?? null;
  const deltaReady = Boolean(deltaA && deltaB && deltaA.id !== deltaB.id);

  /**
   * Start one job through the store, and keep its failure readable here.
   *
   * `startJob` logs what it could not start and returns null, which is the
   * right shape for a fetch and the wrong one for a panel that has to name the
   * endpoint the engine refused. The detail is caught as it passes through and
   * repeated in the note and in the console.
   */
  const run = async (
    endpoint: string,
    title: string,
    submit: (engine: EngineApi) => Promise<JobInfo>,
  ) => {
    setFailure(null);
    if (!api) return;
    // A box rather than a `let`: the submit runs inside startJob's own frame,
    // and the detail has to survive back out to this one.
    const caught: { detail: string | null } = { detail: null };
    try {
      const started = await startJob(async (engine) => {
        try {
          return await submit(engine);
        } catch (thrown) {
          caught.detail = reasonOf(thrown);
          throw thrown;
        }
      }, title);
      if (started) return;
      const detail = caught.detail ?? "the engine did not start the job";
      setFailure(`${endpoint} failed — ${detail}`);
      if (caught.detail) appendLog(`!! ${endpoint} failed: ${caught.detail}`);
    } catch (thrown) {
      const detail = caught.detail ?? reasonOf(thrown);
      setFailure(`${endpoint} failed — ${detail}`);
      appendLog(`!! ${endpoint} failed: ${detail}`);
    }
  };

  const toggleTile = (id: string) =>
    setTileIds((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );

  const ndvi = deriveAvailability("ndvi", layers);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex-1 space-y-3 overflow-y-auto px-3 py-3">
        {connected ? null : (
          <p className="rounded bg-muted/40 px-2 py-1 text-[10px] leading-snug text-muted-foreground">
            {NOT_CONNECTED}.
          </p>
        )}
        {failure ? (
          <p
            role="alert"
            className="rounded bg-red-500/10 px-2 py-1 font-mono text-[10px] leading-snug break-words text-red-600 dark:text-red-400"
          >
            {failure}
          </p>
        ) : null}

        <PanelSection
          title="Terrain & indices"
          icon={Mountain}
          summary="slope · hillshade · TPI · NDVI"
          defaultOpen
        >
          {/* One row: five products of one keyboard tab stop each, which is
              what a rail this narrow can hold without wrapping a label. */}
          <div className="flex flex-wrap gap-1">
            {DERIVE_PRODUCTS.map((product) => {
              const availability = deriveAvailability(product, layers);
              const disabled = !connected || busy || !availability.enabled;
              const title = !connected
                ? NOT_CONNECTED
                : busy
                  ? JOB_RUNNING
                  : (availability.reason ??
                    `Write ${targetFolderPath("external")}/${defaultDeriveOut(product)}.tif`);
              return (
                <button
                  key={product}
                  type="button"
                  disabled={disabled}
                  title={title}
                  onClick={() =>
                    void run("/derive", `Derive ${DERIVE_LABELS[product]}`, (engine) =>
                      engine.derive(deriveRequest(product, { mask: maskClouds })),
                    )
                  }
                  className="inline-flex items-center justify-center rounded border border-border px-2 py-1 text-[11px] hover:bg-accent disabled:opacity-50"
                >
                  {DERIVE_LABELS[product]}
                </button>
              );
            })}
          </div>
          <p className={captionClass}>
            Written to <span className="font-mono">data/external</span> — the folder a method's
            plan reads. Hillshade is lit from 315° at 45°, TPI over a 300 m radius.
          </p>
          {ndvi.enabled ? (
            <p className={captionClass}>
              {maskClouds
                ? "NDVI drops the pixels the scene classification calls cloud, cloud shadow or snow — they stay NoData."
                : "NDVI keeps every pixel, cloud included — an index through cloud is a number about the cloud."}
            </p>
          ) : null}
          {dem ? null : (
            <p className="text-[10px] leading-snug text-amber-600 dark:text-amber-400">
              Terrain products need a DEM — fetch elevation first.
            </p>
          )}
          {ndvi.enabled ? null : (
            <p className="text-[10px] leading-snug text-amber-600 dark:text-amber-400">
              {ndvi.reason}.
            </p>
          )}
        </PanelSection>

        <PanelSection
          title="Median composite"
          icon={Blend}
          summary={
            composite.chosen.length
              ? `${composite.chosen.length} overpasses`
              : "two overpasses"
          }
        >
          {/* The bounds are optional and both ends are open: a median over
              everything on disk is one request, and a season is the same
              request with two dates around it. */}
          <div className="grid grid-cols-2 gap-1.5">
            <label className="block">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                From
              </span>
              <input
                type="date"
                aria-label="Composite from"
                value={compositeFrom}
                onChange={(event) => setCompositeFrom(event.target.value)}
                className={cn(selectClass, "mt-0.5")}
              />
            </label>
            <label className="block">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                To
              </span>
              <input
                type="date"
                aria-label="Composite to"
                value={compositeTo}
                onChange={(event) => setCompositeTo(event.target.value)}
                className={cn(selectClass, "mt-0.5")}
              />
            </label>
          </div>
          <input
            aria-label="Composite name"
            value={compositeLabel}
            placeholder={defaultCompositeOut(compositeFrom, compositeTo)}
            onChange={(event) => setCompositeName(event.target.value)}
            className={selectClass}
          />
          <button
            type="button"
            disabled={!connected || busy || !composite.enabled}
            title={
              !connected
                ? NOT_CONNECTED
                : busy
                  ? JOB_RUNNING
                  : (composite.reason ??
                    `Median ${composite.chosen.length} overpasses into ${targetFolderPath("raw")}/sentinel-2/${compositeOut}/`)
            }
            onClick={() => {
              if (!composite.enabled) return;
              void run(
                "/composite",
                `Median ${composite.chosen.length} overpasses`,
                (engine) =>
                  engine.composite(
                    compositeRequest({
                      from: compositeFrom,
                      to: compositeTo,
                      out: compositeOut,
                    }),
                  ),
              );
            }}
            className={actionClass}
          >
            Composite
          </button>
          <p className={captionClass}>
            The per-pixel median of the overpasses already on disk — one date's thin
            cirrus or passing shadow is in one scene, not in the median.{" "}
            {composite.enabled
              ? `Reading ${composite.chosen.join(", ")}, into ${targetFolderPath("raw")}/sentinel-2/${compositeOut}/.`
              : "It needs at least two dated scene folders under data/raw/sentinel-2/."}
          </p>
          {composite.enabled ? null : (
            <p className="text-[10px] leading-snug text-amber-600 dark:text-amber-400">
              {composite.reason}.
            </p>
          )}
        </PanelSection>

        <PanelSection
          title="Align a layer"
          icon={Grid3x3}
          summary={alignLayer ? defaultAlignOut(alignLayer) : "no layer"}
        >
          <div className="space-y-1">
            <select
              aria-label="Layer to align"
              className={selectClass}
              value={alignLayer?.id ?? ""}
              disabled={!connected || layers.length === 0}
              onChange={(event) => setChosenAlignId(event.target.value)}
            >
              {layers.length === 0 ? <option value="">No layers</option> : null}
              {layers.map((layer) => (
                <option key={layer.id} value={layer.id}>
                  {layer.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Grid to match"
              className={selectClass}
              value={likeValue}
              disabled={!connected}
              onChange={(event) => setChosenLikeId(event.target.value)}
            >
              <option value={AOI_GRID}>AOI grid</option>
              {layers.map((layer) => (
                <option key={layer.id} value={layer.id}>
                  {layer.name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-1">
            <div role="group" aria-label="Resampling" className="flex items-center gap-1">
              {(["nearest", "bilinear"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={knob === option}
                  onClick={() => setChosenKnob(option)}
                  className={chipClass(knob === option)}
                >
                  {option === "nearest" ? "Nearest" : "Bilinear"}
                </button>
              ))}
            </div>
            <span className="truncate text-[10px] text-muted-foreground">
              {alignLayer
                ? isCategoricalLayer(alignLayer)
                  ? "classes"
                  : "continuous"
                : ""}
            </span>
          </div>
          <button
            type="button"
            disabled={!connected || busy || !alignLayer}
            title={
              !connected
                ? NOT_CONNECTED
                : busy
                  ? JOB_RUNNING
                  : !alignLayer
                    ? NO_LAYERS
                    : `Resample ${alignLayer.name} onto ${likeLabel}`
            }
            onClick={() => {
              if (!alignLayer) return;
              void run("/align", `Align ${alignLayer.name}`, (engine) =>
                engine.align({
                  id: alignLayer.id,
                  ...(likeValue === AOI_GRID ? {} : { like: likeValue }),
                  knob,
                  to: "external",
                }),
              );
            }}
            className={actionClass}
          >
            Align
          </button>
          <p className={captionClass}>
            {alignLayer
              ? `Writes ${targetFolderPath("external")}/${defaultAlignOut(alignLayer)}.tif onto ${likeLabel}.`
              : NO_LAYERS}
          </p>
        </PanelSection>

        <PanelSection
          title="Mosaic tiles"
          icon={Combine}
          summary={tiles.length ? `${tiles.length} tiles` : "two tiles"}
        >
          {groups.length === 0 ? (
            <p className={captionClass}>
              No tiles share a prefix in this workspace — a fetch that crossed a tile
              boundary leaves several.
            </p>
          ) : (
            <div className="max-h-32 space-y-1 overflow-y-auto">
              {groups.map((group) => (
                <div key={group.prefix}>
                  <p className="font-mono text-[10px] text-muted-foreground">{group.prefix}</p>
                  {group.layers.map((layer) => (
                    <label
                      key={layer.id}
                      className="flex items-center gap-1.5 text-[11px] text-foreground"
                    >
                      <input
                        type="checkbox"
                        checked={tiles.includes(layer.id)}
                        disabled={!connected}
                        onChange={() => toggleTile(layer.id)}
                        className="size-3 shrink-0 accent-primary"
                      />
                      <span className="truncate">{layer.name}</span>
                    </label>
                  ))}
                </div>
              ))}
            </div>
          )}
          <input
            aria-label="Mosaic name"
            value={mosaicName}
            placeholder={defaultMosaicOut()}
            onChange={(event) => setMosaicName(event.target.value)}
            className={selectClass}
          />
          <button
            type="button"
            disabled={!connected || busy || tiles.length < 2}
            title={
              !connected
                ? NOT_CONNECTED
                : busy
                  ? JOB_RUNNING
                  : tiles.length < 2
                    ? "A mosaic needs two tiles"
                    : `Merge ${tiles.length} tiles into ${name || defaultMosaicOut()}`
            }
            onClick={() => {
              if (tiles.length < 2) return;
              void run("/mosaic", `Mosaic ${tiles.length} tiles`, (engine) =>
                engine.mosaic({
                  inputs: tiles,
                  ...(name ? { out: name } : {}),
                  to: "external",
                }),
              );
            }}
            className={actionClass}
          >
            Mosaic
          </button>
          <p className={captionClass}>
            {tiles.length < 2
              ? "A mosaic needs two tiles."
              : `Merged onto the union of ${tiles.length} tiles, in ${targetFolderPath("external")}.`}
          </p>
        </PanelSection>

        <PanelSection
          title="Change"
          icon={ArrowLeftRight}
          summary={
            deltaReady && deltaA && deltaB
              ? `${deltaA.name} − ${deltaB.name}`
              : "two layers"
          }
        >
          {/* Two layers, `a` first: the default pair is the newest output minus
              the one before it, so a positive surface is ground that gained. */}
          <div className="space-y-1">
            <select
              aria-label="Difference a"
              className={selectClass}
              value={deltaA?.id ?? ""}
              disabled={!connected || layers.length === 0}
              onChange={(event) => setChosenA(event.target.value)}
            >
              {layers.length === 0 ? <option value="">No layers</option> : null}
              {layers.map((layer) => (
                <option key={layer.id} value={layer.id}>
                  {layer.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Difference b"
              className={selectClass}
              value={deltaB?.id ?? ""}
              disabled={!connected || layers.length === 0}
              onChange={(event) => setChosenB(event.target.value)}
            >
              {layers.length === 0 ? <option value="">No layers</option> : null}
              {layers.map((layer) => (
                <option key={layer.id} value={layer.id}>
                  {layer.name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            disabled={!connected || busy || !deltaReady}
            title={
              !connected
                ? NOT_CONNECTED
                : busy
                  ? JOB_RUNNING
                  : !deltaA || !deltaB
                    ? "A change needs two layers — fetch or derive a second one"
                    : deltaA.id === deltaB.id
                      ? "Pick two different layers — a layer minus itself is zero everywhere"
                      : `Subtract ${deltaB.name} from ${deltaA.name}`
            }
            onClick={() => {
              if (!deltaA || !deltaB || deltaA.id === deltaB.id) return;
              void run(
                "/delta",
                `Difference ${deltaA.name} minus ${deltaB.name}`,
                (engine) => engine.delta(deltaRequest(deltaA, deltaB)),
              );
            }}
            className={actionClass}
          >
            Difference
          </button>
          <p className={captionClass}>
            a − b
            {deltaReady && deltaA && deltaB
              ? `: ${deltaA.name} minus ${deltaB.name}, written to ${targetFolderPath("external")}/${defaultDeltaOut(deltaA, deltaB)}.tif`
              : ", the second layer placed on the first's grid"}
            . Only pixels both layers measured are compared — where either is NoData
            the result stays NoData, never zero.
          </p>
        </PanelSection>

        <PanelSection title="Report" icon={FileText} summary="PDF · workspace zip">
          <div className="inline-flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={!connected || busy}
              title={
                !connected
                  ? NOT_CONNECTED
                  : busy
                    ? JOB_RUNNING
                    : "Write a print-ready report of the target, its layers and the map"
              }
              onClick={() =>
                void run("/report", "Write the field report", (engine) => engine.report())
              }
              className={actionClass}
            >
              <FileText className="h-3 w-3" aria-hidden="true" />
              Write field report
            </button>
            {/* An anchor, not a button: the engine streams the ZIP and names it
                with Content-Disposition, and a download is not a job. */}
            <a
              href={api ? api.archiveUrl("") : undefined}
              aria-disabled={api ? undefined : true}
              title={
                api
                  ? "Every folder in this workspace as one ZIP"
                  : NOT_CONNECTED
              }
              className={cn(actionClass, !api && "pointer-events-none opacity-50")}
            >
              <FileDown className="h-3 w-3" aria-hidden="true" />
              Download workspace (.zip)
            </a>
          </div>
          <p className={captionClass}>
            The report lands in <span className="font-mono">outputs/report-&lt;stamp&gt;.pdf</span>.
            The archive holds every folder, including the large ones a fetch left behind.
          </p>
        </PanelSection>
      </div>
    </div>
  );
}
