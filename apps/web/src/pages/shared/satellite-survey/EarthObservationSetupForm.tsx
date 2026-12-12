import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  FlaskConical,
  Loader,
  Plus,
  Satellite,
  Upload,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { cn } from "@/lib/utils.ts";

import type { SurveyCategory } from "../../../lib/repositories/satelliteSurveys.ts";
import { createJob, type JobWithProject } from "../../../lib/repositories/jobs.ts";
import {
  AOI_CHOICES,
  CATEGORY_LABELS,
  PRIORITY_CHOICES,
  SURVEY_CATEGORY_OPTIONS,
  coverageNoteFor,
  parseCoordinate,
} from "../../../lib/surveys/labels.ts";
import {
  DATA_SOURCES,
  DEFAULT_COMPOSITE,
  FIXED_SOURCES,
  OPTICAL_PRODUCTS,
  productById,
  windowOptions,
  yearOptions,
} from "../../../lib/surveys/sources.ts";
import { areaText, type SurveyFootprint } from "../../../lib/surveys/footprint.ts";
import { useSurveyFootprint } from "../../../lib/hooks/useSurveyFootprint.ts";
import { invokeShell, isTauri } from "@/lib/desktop/tauri";
import {
  jobSpecFrom,
  jobSpecProblems,
  serializeJobSpec,
} from "../../../lib/surveys/jobSpec.ts";
import SurveyTypePicker from "../../../components/surveys/SurveyTypePicker.tsx";
import {
  GEODETIC_OVERLAYS,
  formatOverlaySelection,
  parseOverlaySelection,
} from "../../../lib/surveys/geodetic.ts";
import {
  aoiFromShapefile,
  type ShapefileBounds,
} from "../../../lib/surveys/shapefile.ts";
import FieldError from "../../../components/errors/FieldError.tsx";
import { DEFAULT_HALF_DEG, DEFAULT_TARGET, type SurveyFormValues, type SurveyRecurrence } from "./model.ts";

const fieldClass =
  "h-10 sm:h-9 rounded-md border border-input bg-background px-3 text-[16px] sm:text-sm shadow-xs outline-none focus-visible:ring-[2px] focus-visible:ring-ring/60";
const monoClass = `${fieldClass} font-mono tabular-nums`;
const labelClass =
  "text-[12px] sm:text-[11px] font-semibold uppercase tracking-wider text-muted-foreground";

interface EarthObservationSetupFormProps {
  workspaceId: string;
  values: SurveyFormValues;
  onChange: (patch: Partial<SurveyFormValues>) => void;
  onCreateSurvey: (survey: JobWithProject) => void;
  projectName?: string;
  projectContextId?: string | null;
  busy: boolean;
  queueing: boolean;
  footprint: SurveyFootprint | null;
  footprintLoading: boolean;
  onNavigate?: (view: string, context?: Record<string, string>) => void;
}

/** Short name of a survey type, in the words the type picker uses. */
function categoryName(id: SurveyCategory): string {
  const dossier = SURVEY_CATEGORY_OPTIONS.find((option) => option.id === id)?.dossier ?? "water";
  return CATEGORY_LABELS[dossier].short;
}

/**
 * One panel of the setup workspace, folded from its own header strip.
 *
 * The form is three panels deep, so each one folds the way the console's blocks
 * do: the caret and the title are the control, and a folded panel keeps the
 * setting it is about on its header line. Only inputs hide -- never the answer.
 */
function SetupPanel({
  title,
  summary,
  action,
  children,
}: {
  title: string;
  summary?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);

  return (
    <Card className="sw-setup__panel">
      <CardHeader className="sw-setup__panel-header">
        <CardTitle className="sw-setup__panel-title min-w-0">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            className="flex w-full items-center gap-1.5 text-left hover:text-foreground"
          >
            <ChevronDown
              aria-hidden="true"
              className={cn("size-3.5 shrink-0 transition-transform", !open && "-rotate-90")}
            />
            <span className="truncate">{title}</span>
            {!open && summary ? (
              <span className="ms-auto truncate font-mono text-[10.5px] font-normal normal-case tracking-normal tabular-nums text-muted-foreground">
                {summary}
              </span>
            ) : null}
          </button>
        </CardTitle>
        {/* A header control acts on the panel's content, so it goes with the content. */}
        {open ? action : null}
      </CardHeader>
      {open ? <CardContent className="sw-setup__panel-body">{children}</CardContent> : null}
    </Card>
  );
}

/** Create a project survey without exposing the legacy job-selection workflow. */
export default function EarthObservationSetupForm({
  workspaceId,
  values,
  onChange,
  onCreateSurvey,
  projectContextId,
  projectName,
  busy,
  queueing,
  onNavigate,
}: EarthObservationSetupFormProps) {
  const [surveyName, setSurveyName] = useState("");
  const [location, setLocation] = useState("");
  const [category, setCategory] = useState<SurveyCategory>("water");
  const [latitude, setLatitude] = useState(DEFAULT_TARGET.latitude.toFixed(5));
  const [longitude, setLongitude] = useState(DEFAULT_TARGET.longitude.toFixed(5));
  const [halfDeg, setHalfDeg] = useState(DEFAULT_HALF_DEG);
  const [problems, setProblems] = useState<string[]>([]);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  /** How the AOI is defined: typed coordinates, or an uploaded shapefile whose
   *  bounding box becomes the area. The two methods are mutually exclusive. */
  const [aoiMethod, setAoiMethod] = useState<"coords" | "shapefile">("coords");
  const [shapefileName, setShapefileName] = useState<string | null>(null);
  const [shapefileBounds, setShapefileBounds] = useState<ShapefileBounds | null>(null);
  const [shapefileError, setShapefileError] = useState<string | null>(null);
  const [shapefileBusy, setShapefileBusy] = useState(false);

  /**
   * Opens the Sandbox in its own window instead of queueing a guided
   * survey. A separate window is deliberate: the sandbox is a full-screen
   * workspace (map, layers, console), and the guided form you filled in
   * stays intact behind it -- starting afresh there must not lose the
   * survey you were composing here. The shell keeps one named workbench
   * window, so repeat clicks re-focus it instead of spawning tabs, and the
   * place typed above travels with the open as a one-shot localStorage
   * handoff.
   *
   * Desktop shell only: the sandbox drives the local Python engine the shell
   * spawns, so a browser build has nothing behind the button. Nothing that
   * calls this is rendered there -- both the notice button and the type
   * picker's action are gated on `isTauri()`.
   */
  const openSandbox = async () => {
    const handoff = {
      lat: parseCoordinate(latitude),
      lon: parseCoordinate(longitude),
      halfDeg,
      client: surveyName.trim() || undefined,
    };
    try {
      localStorage.setItem("wb:handoff-aoi", JSON.stringify(handoff));
    } catch { /* the shell window still opens; the sandbox just starts at its default AOI */ }
    try {
      await invokeShell("workbench_open");
    } catch (err) {
      toast.error("Could not open the Sandbox", {
        description: err instanceof Error ? err.message : "The engine could not be started.",
      });
    }
  };

  const parsedLatitude = parseCoordinate(latitude);
  const parsedLongitude = parseCoordinate(longitude);
  const draftFootprint = useSurveyFootprint(
    parsedLatitude === null
      ? null
      : { categories: [category], halfDeg, latitude: parsedLatitude },
  );
  const note = parsedLatitude !== null && parsedLongitude !== null
    ? coverageNoteFor(parsedLatitude, parsedLongitude)
    : "";
  const nameError = attempted && !surveyName.trim() ? "A survey name is required." : null;

  const optical = values.dataSources?.optical ?? OPTICAL_PRODUCTS[0].id;
  const product = productById(optical);
  const windows = windowOptions(optical);
  const composite = values.composite ?? DEFAULT_COMPOSITE;
  const deadWindow = windows.find((window) => !window.available);
  const windowId = composite.window === deadWindow?.id ? "annual" : composite.window;
  const years = yearOptions(optical);
  const year = years.includes(composite.year) ? composite.year : DEFAULT_COMPOSITE.year;
  const chosen = values.dataSources ?? {};
  /** Geodetic overlays ticked for this survey, stored as dataSources.geodetic. */
  const overlays = parseOverlaySelection(chosen.geodetic);

  function setOverlays(next: string[]) {
    setSource("geodetic", formatOverlaySelection(next));
  }

  function setSource(id: string, value: string) {
    onChange({ dataSources: { ...chosen, [id]: value } });
  }

  /** Reads the uploaded shapefile's bounding box and applies it as the survey
   *  centre + extent, replacing whatever the coordinate fields held. */
  async function handleShapefile(file: File | null) {
    if (!file) return;
    setShapefileBusy(true);
    setShapefileError(null);
    try {
      const aoi = await aoiFromShapefile(file, file.name);
      setShapefileBounds({ west: aoi.west, south: aoi.south, east: aoi.east, north: aoi.north });
      setShapefileName(file.name);
      setLatitude(aoi.latitude.toFixed(5));
      setLongitude(aoi.longitude.toFixed(5));
      setHalfDeg(aoi.halfDeg);
    } catch (err) {
      setShapefileError(err instanceof Error ? err.message : "The shapefile could not be read.");
      setShapefileName(null);
      setShapefileBounds(null);
    } finally {
      setShapefileBusy(false);
    }
  }

  /** Switching back to coordinates snaps the extent to one of the offered values,
   *  so the select never shows a value it does not offer. */
  function chooseMethod(method: "coords" | "shapefile") {
    setAoiMethod(method);
    if (method === "coords") {
      const snapped = AOI_CHOICES.reduce(
        (best, choice) => (Math.abs(choice.value - halfDeg) < Math.abs(best - halfDeg) ? choice.value : best),
        AOI_CHOICES[0].value,
      );
      setHalfDeg(snapped);
    }
  }

  async function handleCreateSurvey() {
    setAttempted(true);
    if (aoiMethod === "shapefile" && !shapefileName) {
      setProblems(["Upload a shapefile of the area, or switch back to coordinates & extent."]);
      setError(null);
      return;
    }
    const nextProblems = jobSpecProblems({
      title: surveyName,
      category,
      latitude,
      longitude,
      halfDeg,
    });
    if (nextProblems.length > 0) {
      setProblems(nextProblems);
      setError(null);
      return;
    }

    const spec = jobSpecFrom({ category, latitude, longitude, halfDeg });
    if (!spec) {
      setProblems(["The area to be analysed could not be read."]);
      return;
    }

    setProblems([]);
    setError(null);
    setSaving(true);
    try {
      const typeLabel =
        category === "water"
          ? "Groundwater & Boreholes"
          : category === "minerals"
            ? "Mineral Exploration & Prospectivity"
            : category === "soil"
              ? "Soil & Land Capability"
              : "Multi-Hazard & Safety";
      const created = await createJob(workspaceId, {
        title: surveyName.trim(),
        location: location.trim() || undefined,
        job_type: typeLabel,
        description: serializeJobSpec(spec),
        project_id: projectContextId || undefined,
        status: "planned",
      });
      onCreateSurvey({ ...created, project_name: projectName ?? null });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create survey.");
    } finally {
      setSaving(false);
    }
  }

  // What each panel still says once it is folded, in the same one-line form the
  // sandbox panels use: the place, its extent, and the feeds behind it.
  const targetSummary = aoiMethod === "shapefile"
    ? shapefileName ?? "no shapefile"
    : `${parsedLatitude !== null && parsedLongitude !== null
      ? `${parsedLatitude.toFixed(5)}, ${parsedLongitude.toFixed(5)}`
      : "no centre"} ±${halfDeg}°`;
  const feedsSummary = `${product.label} · ${year} ${windowId}${
    overlays.length > 0 ? ` · ${overlays.length} overlay${overlays.length === 1 ? "" : "s"}` : ""
  }`;

  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-6">
      <div className="sw-setup overflow-hidden rounded-[3px] border border-border">
        <div className="sw-setup__titlebar">
          <div className="sw-setup__icon" aria-hidden="true">
            <Satellite className="size-4" />
          </div>
          <div className="sw-setup__crumbs">
            <span>Projects</span>
            <ChevronRight className="sw-setup__sep" aria-hidden="true" />
            {projectName ? (
              <>
                <b>{projectName}</b>
                <ChevronRight className="sw-setup__sep" aria-hidden="true" />
              </>
            ) : null}
            <h1 className="sw-setup__heading">New Earth Observation survey</h1>
          </div>
          {onNavigate ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="ml-auto h-8 shrink-0 gap-1.5 text-xs font-medium"
              onClick={() => onNavigate("projects", projectContextId ? { projectId: projectContextId, tab: "earthObservation" } : undefined)}
            >
              <ArrowLeft className="size-3.5" /> Back to project
            </Button>
          ) : null}
        </div>

      {!projectContextId ? (
        <div className="sw-setup__body">
          <div className="sw-setup__notice">
            <p className="text-sm font-semibold text-foreground">Open Earth Observation from a project</p>
            <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
              Guided surveys run in the cloud and are filed under the project they belong to —
              its files and results stay together.
            </p>
            {isTauri() ? (
              <div className="mt-4 flex flex-col items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  className="gap-1.5"
                  onClick={() => void openSandbox()}
                >
                  <FlaskConical className="size-3.5" />
                  Open Sandbox
                </Button>
                <p className="max-w-md text-xs text-muted-foreground">
                  Or analyse this machine locally: the Sandbox needs no project —
                  fetch layers for any place, explore the maps, and drive the engine
                  from its Python console yourself.
                </p>
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          <div className="sw-setup__body">
            <div className="sw-setup__col">
          <SetupPanel
            title="Survey details"
            summary={`${surveyName.trim() || "unnamed"} · ${categoryName(category)}`}
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="eo-create-title" className={labelClass}>Survey Name *</Label>
                  <Input
                    id="eo-create-title"
                    className={fieldClass}
                    placeholder="e.g. Masvingo Groundwater Siting"
                    value={surveyName}
                    disabled={saving}
                    onChange={(event) => setSurveyName(event.target.value)}
                    autoFocus
                    aria-invalid={nameError ? true : undefined}
                    aria-describedby={nameError ? "eo-create-title-error" : undefined}
                  />
                  {nameError ? (
                    <FieldError id="eo-create-title-error">{nameError}</FieldError>
                  ) : null}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="eo-create-loc" className={labelClass}>Site Location / Address</Label>
                  <Input
                    id="eo-create-loc"
                    className={fieldClass}
                    placeholder="e.g. Plot 14, Masvingo North"
                    value={location}
                    disabled={saving}
                    onChange={(event) => setLocation(event.target.value)}
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label className={labelClass}>Survey type</Label>
                <SurveyTypePicker
                  value={category}
                  onChange={(id) => setCategory(id)}
                  disabled={saving}
                  onOpenSandbox={isTauri() ? () => void openSandbox() : undefined}
                />
              </div>
          </SetupPanel>

          <SetupPanel title="Area to be analysed" summary={targetSummary}>
            <div className="space-y-1.5">
                <Label className={labelClass}>How is the area defined?</Label>
                <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="Area definition method">
                  {(["coords", "shapefile"] as const).map((method) => (
                    <button
                      key={method}
                      type="button"
                      role="radio"
                      aria-checked={aoiMethod === method}
                      disabled={saving}
                      onClick={() => chooseMethod(method)}
                      className={`h-9 rounded-md border px-2 text-[13px] sm:text-xs font-medium transition-colors ${
                        aoiMethod === method
                          ? "border-primary/60 bg-primary/10 text-primary"
                          : "border-border bg-background text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {method === "shapefile" ? (
                        <Upload className="mr-1 inline size-3.5" aria-hidden="true" />
                      ) : null}
                      {method === "coords" ? "Coordinates & extent" : "Shapefile upload"}
                    </button>
                  ))}
                </div>
              </div>
              {aoiMethod === "coords" ? (
                <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="eo-new-lat" className={labelClass}>Latitude *</Label>
                  <Input id="eo-new-lat" className={monoClass} type="number" step="0.00001" min={-90} max={90} inputMode="decimal" value={latitude} disabled={saving} onChange={(event) => setLatitude(event.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="eo-new-lon" className={labelClass}>Longitude *</Label>
                  <Input id="eo-new-lon" className={monoClass} type="number" step="0.00001" min={-180} max={180} inputMode="decimal" value={longitude} disabled={saving} onChange={(event) => setLongitude(event.target.value)} />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="eo-new-extent" className={labelClass}>Observation extent (AOI) *</Label>
                <select id="eo-new-extent" className={`w-full ${fieldClass}`} value={halfDeg} disabled={saving} onChange={(event) => setHalfDeg(Number(event.target.value))}>
                  {AOI_CHOICES.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
                </select>
                {draftFootprint.footprint ? <p className="text-[12px] sm:text-[11px] text-muted-foreground">Ground covered: <span className="font-medium text-foreground">{areaText(draftFootprint.footprint)}</span></p> : null}
                {parsedLatitude !== null && parsedLongitude !== null ? (
                  <p className="text-[12px] sm:text-[11px] font-mono tabular-nums text-muted-foreground">
                    Centre {parsedLatitude.toFixed(5)}, {parsedLongitude.toFixed(5)}
                  </p>
                ) : null}
              </div>
                </>
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="eo-aoi-shapefile" className={labelClass}>
                    Shapefile of the area (.zip or .shp)
                  </Label>
                  <Input
                    id="eo-aoi-shapefile"
                    type="file"
                    accept=".zip,.shp"
                    className="h-10 sm:h-9 text-[13px] sm:text-xs"
                    disabled={saving || shapefileBusy}
                    onChange={(event) => void handleShapefile(event.target.files?.[0] ?? null)}
                  />
                  {shapefileBusy ? (
                    <p className="text-[12px] sm:text-[11px] text-muted-foreground">Reading shapefile…</p>
                  ) : null}
                  {shapefileError ? (
                    <p role="alert" className="text-[12px] sm:text-[11px] text-destructive">{shapefileError}</p>
                  ) : null}
                  {shapefileName && shapefileBounds ? (
                    <div className="rounded-md border border-border bg-muted/30 px-2.5 py-2">
                      <p className="text-[12px] sm:text-[11px] font-medium text-foreground">{shapefileName}</p>
                      <p className="mt-0.5 font-mono text-[11px] sm:text-[10px] tabular-nums text-muted-foreground">
                        W {shapefileBounds.west.toFixed(5)} · S {shapefileBounds.south.toFixed(5)} · E{" "}
                        {shapefileBounds.east.toFixed(5)} · N {shapefileBounds.north.toFixed(5)}
                      </p>
                      <p className="mt-0.5 text-[12px] sm:text-[11px] leading-snug text-muted-foreground">
                        The bounding box becomes the survey area — centre{" "}
                        {parsedLatitude !== null && parsedLongitude !== null
                          ? `${parsedLatitude.toFixed(5)}, ${parsedLongitude.toFixed(5)}`
                          : "—"}
                        , extent ±{halfDeg}°.
                      </p>
                    </div>
                  ) : null}
                  {draftFootprint.footprint ? (
                    <p className="text-[12px] sm:text-[11px] text-muted-foreground">
                      Ground covered: <span className="font-medium text-foreground">{areaText(draftFootprint.footprint)}</span>
                    </p>
                  ) : null}
                  <p className="text-[12px] sm:text-[11px] leading-snug text-muted-foreground">
                    Upload a zipped shapefile (its .shp inside) or a bare .shp — the bounding box is
                    read and becomes the area to be analysed. The coordinate fields are not used in
                    this mode.
                  </p>
                </div>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="eo-new-priority" className={labelClass}>Queue priority</Label>
                <select id="eo-new-priority" className={`w-full ${fieldClass}`} value={values.priority} disabled={saving} onChange={(event) => onChange({ priority: Number(event.target.value) })}>
                  {PRIORITY_CHOICES.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
                </select>
                <p className="text-[12px] sm:text-[11px] text-muted-foreground">Workers claim higher-priority surveys first; equal priority stays first-in-first-out.</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="eo-new-recurrence" className={labelClass}>Repeat this survey</Label>
                <select
                  id="eo-new-recurrence"
                  className={`w-full ${fieldClass}`}
                  value={values.recurrence}
                  disabled={saving}
                  onChange={(event) => onChange({ recurrence: event.target.value as SurveyRecurrence })}
                >
                  <option value="none">One-off survey</option>
                  <option value="weekly">Weekly — monitoring</option>
                  <option value="monthly">Monthly — monitoring</option>
                </select>
                <p className="text-[12px] sm:text-[11px] text-muted-foreground">
                  A recurring survey queues the next run automatically when this one completes —
                  each occurrence runs free, like the first.
                </p>
              </div>
              <div className="space-y-1.5">
                <Label className={labelClass}>Additional areas (batch)</Label>
                {values.extraTargets.map((extra, index) => (
                  <div key={index} className="grid grid-cols-[1fr_1fr_auto] items-center gap-2">
                    <Input
                      aria-label={`Area ${index + 2} latitude`}
                      className={monoClass}
                      type="number"
                      step="0.00001"
                      min={-90}
                      max={90}
                      inputMode="decimal"
                      placeholder="lat"
                      value={extra.latitude}
                      disabled={saving}
                      onChange={(event) =>
                        onChange({
                          extraTargets: values.extraTargets.map((t, i) =>
                            i === index ? { ...t, latitude: event.target.value } : t,
                          ),
                        })
                      }
                    />
                    <Input
                      aria-label={`Area ${index + 2} longitude`}
                      className={monoClass}
                      type="number"
                      step="0.00001"
                      min={-180}
                      max={180}
                      inputMode="decimal"
                      placeholder="lon"
                      value={extra.longitude}
                      disabled={saving}
                      onChange={(event) =>
                        onChange({
                          extraTargets: values.extraTargets.map((t, i) =>
                            i === index ? { ...t, longitude: event.target.value } : t,
                          ),
                        })
                      }
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-8 shrink-0 text-muted-foreground hover:text-destructive"
                      title={`Remove area ${index + 2}`}
                      disabled={saving}
                      onClick={() =>
                        onChange({ extraTargets: values.extraTargets.filter((_, i) => i !== index) })
                      }
                    >
                      <X className="size-3.5" aria-hidden="true" />
                      <span className="sr-only">Remove area {index + 2}</span>
                    </Button>
                  </div>
                ))}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  disabled={saving}
                  onClick={() =>
                    onChange({ extraTargets: [...values.extraTargets, { latitude: "", longitude: "" }] })
                  }
                >
                  <Plus className="size-3.5" aria-hidden="true" /> Add another area
                </Button>
                {values.extraTargets.length > 0 ? (
                  <p className="text-[12px] sm:text-[11px] text-muted-foreground">
                    {values.extraTargets.length + 1} areas in one batch — each area gets its own run and its
                    own footprint, all free.
                  </p>
                ) : null}
              </div>
              {note ? <p role="status" className="rounded-[3px] border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs leading-snug text-amber-300">{note}</p> : null}
          </SetupPanel>

            </div>
            <div className="sw-setup__col">
          <SetupPanel
            title="Earth Observation data inputs"
            summary={feedsSummary}
            action={
              <Button type="button" variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs text-primary" aria-expanded={sourcesOpen} onClick={() => setSourcesOpen((open) => !open)}>
                {sourcesOpen ? <>Collapse <ChevronUp className="size-3.5" /></> : <>Customize feeds <ChevronDown className="size-3.5" /></>}
              </Button>
            }
          >
              <div className="sw-setup__feeds">
                <span className="sw-setup__feeds-label">Active feeds:</span>
                <span className="sw-setup__chip">{product.label} ({year}, {composite.window})</span>
                <span className="sw-setup__chip">NASADEM 30m Elevation</span>
                <span className="sw-setup__chip">Sentinel-1 SAR Radar</span>
                {overlays.map((id) => (
                  <span key={id} className="sw-setup__chip" title="Geodetic overlay — free public data">
                    {GEODETIC_OVERLAYS.find((overlay) => overlay.id === id)?.label ?? id}
                  </span>
                ))}
              </div>
              {sourcesOpen ? (
                <div className="sw-setup__sources">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="eo-optical-source" className={labelClass}>Optical Imagery Product</Label>
                      <select id="eo-optical-source" className={`w-full ${fieldClass}`} value={optical} disabled={busy} onChange={(event) => setSource("optical", event.target.value)}>
                        {OPTICAL_PRODUCTS.map((item) => <option key={item.id} value={item.id}>{item.label} ({item.family})</option>)}
                      </select>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-1.5">
                        <Label htmlFor="eo-comp-year" className={labelClass}>Archive Year</Label>
                        <select id="eo-comp-year" className={`w-full ${fieldClass}`} value={year} disabled={busy} onChange={(event) => onChange({ composite: { ...composite, year: Number(event.target.value), window: windowId } })}>
                          {years.map((item) => <option key={item} value={item}>{item}</option>)}
                        </select>
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="eo-comp-window" className={labelClass}>Seasonal Window</Label>
                        <select id="eo-comp-window" className={`w-full ${fieldClass}`} value={windowId} disabled={busy} onChange={(event) => onChange({ composite: { ...composite, year, window: event.target.value } })}>
                          {windows.map((window) => <option key={window.id} value={window.id} disabled={!window.available}>{window.label}</option>)}
                        </select>
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {DATA_SOURCES.filter((source) => source.id !== "optical").map((group) => {
                      const selected = chosen[group.id] ?? group.options[0].value;
                      return (
                        <div key={group.id} className="space-y-1.5">
                          <Label htmlFor={`eo-src-${group.id}`} className={labelClass}>{group.label}</Label>
                          <select id={`eo-src-${group.id}`} className={`w-full ${fieldClass}`} value={selected} disabled={busy} onChange={(event) => setSource(group.id, event.target.value)}>
                            {group.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                          </select>
                        </div>
                      );
                    })}
                  </div>
                  <div className="space-y-1.5">
                    <Label className={labelClass}>Geodetic overlays — free public data</Label>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {GEODETIC_OVERLAYS.map((overlay) => {
                        const ticked = overlays.includes(overlay.id);
                        return (
                          <label
                            key={overlay.id}
                            className="flex cursor-pointer items-start gap-2 rounded-md border border-border px-2 py-1.5 hover:bg-accent/50"
                          >
                            <input
                              type="checkbox"
                              className="mt-0.5 size-3.5 shrink-0 accent-primary"
                              checked={ticked}
                              disabled={busy || saving}
                              onChange={(event) =>
                                setOverlays(
                                  event.target.checked
                                    ? [...overlays, overlay.id]
                                    : overlays.filter((id) => id !== overlay.id),
                                )
                              }
                            />
                            <span className="min-w-0">
                              <span className="block text-[12px] sm:text-[11px] font-medium text-foreground">
                                {overlay.label}
                              </span>
                              <span className="block text-[11px] sm:text-[10px] leading-snug text-muted-foreground">
                                {overlay.provider} · {overlay.resolution} · every {overlay.revisit} · cross-checks {overlay.crossChecks}
                              </span>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                    <p className="text-[12px] sm:text-[11px] leading-snug text-muted-foreground">
                      Geodetic satellites measure shape, gravity and water height instead of taking
                      pictures. Selected overlays are recorded with the run, printed in the survey
                      report, and cross-checked against the imagery-derived detections when the
                      engine publishes readings for them.
                    </p>
                  </div>
                  <details className="text-xs">
                    <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">Fixed Pre-Calibrated Models</summary>
                    <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-muted-foreground">{FIXED_SOURCES.map((source) => <li key={source}>{source}</li>)}</ul>
                  </details>
                </div>
              ) : null}
          </SetupPanel>

            <p className="text-[12px] sm:text-[11px] text-muted-foreground">
              Earth Observation analysis is free — no credits are charged, however many surveys you run.
            </p>
            </div>
          </div>

          {problems.length > 0 || error ? (
            <div className="sw-setup__alerts">
              {problems.length > 0 ? (
                <div role="alert" className="sw-setup__alert">
                  <p className="mb-1 font-semibold">This survey cannot be started yet:</p>
                  <ul className="list-disc space-y-0.5 pl-4">{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
                </div>
              ) : null}
              {error ? <p role="alert" className="sw-setup__alert sw-setup__alert--plain">{error}</p> : null}
            </div>
          ) : null}

          <div className="sw-setup__footer">
            {onNavigate ? <Button type="button" variant="outline" className="h-9 text-xs" onClick={() => onNavigate("projects", { projectId: projectContextId, tab: "earthObservation" })}>Cancel</Button> : null}
            <Button type="button" className="h-9 gap-1.5 text-xs font-semibold" disabled={saving || queueing} onClick={() => void handleCreateSurvey()}>
              {saving ? <Loader className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
              {saving ? "Creating Survey…" : "Create & Open Survey"}
            </Button>
          </div>
        </>
      )}
      </div>
    </div>
  );
}
