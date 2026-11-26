import {
  Activity,
  ChevronLeft,
  Crosshair,
  Database,
  Eraser,
  FileDown,
  ScrollText,
  FileText,
  FolderGit2,
  Hand,
  Layers,
  MapPin,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Play,
  RefreshCw,
  RotateCcw,
  Ruler,
  Share2,
  Sparkles,
  Table2,
  Globe,
  GraduationCap,
  Link2,
} from "lucide-react";


import { Button } from "@/components/ui/button.tsx";
import { ThemeToggle } from "@/components/theme/ThemeToggle.tsx";
import { CATEGORY_LABELS, fromDossierCategory, toDossierCategory, type DossierCategory } from "@/lib/surveys/labels.ts";
import { whatsappShareUrl } from "@/lib/share/shareLinks.ts";
import SurveyTypePicker from "./SurveyTypePicker.tsx";
import type { MapViewInfo } from "./SurveyMap.tsx";

export interface EnginePill {
  state: "ready" | "running" | "error";
  text: string;
}

/** The ribbon is organised by the work being done, the way a GIS workstation is. */
export type RibbonTab = "home" | "data" | "analyze" | "view" | "publish";

/** What a click on the canvas means. Pan is the default and the only one that drags. */
export type MapTool = "pan" | "measure" | "target";

export type ContentsTab = "layers" | "data" | "surveys" | "compare";

/** One published file the reader can take away. Absent means the run did not write it. */
export interface PublishItem {
  kind: string;
  label: string;
  available: boolean;
}

interface WorkbenchBarProps {
  tab: RibbonTab;
  onTab: (tab: RibbonTab) => void;
  pill: EnginePill;
  onRun: () => void;
  /** A survey is queued or in progress, so a second click cannot pay for another. */
  running: boolean;
  onReload: () => void;
  onClear: () => void;
  /** Hand the survey on screen to SiteSurveyor AI; absent when no run is open. */
  onAskAi?: () => void;
  /** The process the next run will execute. Exactly one, as the platform requires. */
  process: DossierCategory;
  onProcess: (category: DossierCategory) => void;
  onOpenContents: (tab: ContentsTab) => void;
  onResetView: () => void;
  mapTool: MapTool;
  onMapTool: (tool: MapTool) => void;
  tableOpen: boolean;
  onToggleTable: () => void;
  leftOpen: boolean;
  rightOpen: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  /** True once a completed run is on screen; nothing can be published before then. */
  published: boolean;
  onExportPdf: () => void;
  /** Opens the automated per-run survey report (PDF). */
  onExportReport: () => void;
  reportBusy?: boolean;
  downloads: PublishItem[];
  onDownload: (kind: string) => void;
  /** Console title bar context; the bar stays a plain ribbon without it. */
  projectName?: string;
  surveyName?: string;
  /** Back to the project's Earth Observation tab. */
  onBack?: () => void;
  /** Creates (or copies) the public /survey/:token link for the published run. */
  onSharePublic?: () => void;
  /** True when the run on screen already has a public link. */
  publicShared?: boolean;
}

const TABS: { id: RibbonTab; label: string; icon: typeof FolderGit2 }[] = [
  { id: "home", label: "Home", icon: FolderGit2 },
  { id: "data", label: "Data", icon: Database },
  { id: "analyze", label: "Analyze", icon: Activity },
  { id: "view", label: "View", icon: Layers },
  { id: "publish", label: "Publish", icon: FileDown },
];

const MAP_TOOLS: { id: MapTool; label: string; icon: typeof Hand; hint: string }[] = [
  { id: "pan", label: "Pan", icon: Hand, hint: "Drag the canvas" },
  { id: "measure", label: "Measure", icon: Ruler, hint: "Click vertices for distance and area" },
  { id: "target", label: "Place target", icon: MapPin, hint: "Click to move the survey centre" },
];

/**
 * The workbench console head: a title bar carrying the project and survey, over the
 * command ribbon.
 *
 * Selecting a ribbon tab reveals that tab's tools; it never performs an action on its own.
 * Opening a pane is navigation and happens on selection, but exporting a sheet is not,
 * so Publish waits for the reader to press the button.
 */
export function WorkbenchBar({
  tab,
  onTab,
  pill,
  onRun,
  running,
  onReload,
  onClear,
  onAskAi,
  process,
  onProcess,
  onOpenContents,
  onResetView,
  mapTool,
  onMapTool,
  tableOpen,
  onToggleTable,
  leftOpen,
  rightOpen,
  onToggleLeft,
  onToggleRight,
  published,
  onExportPdf,
  onExportReport,
  reportBusy = false,
  downloads,
  onDownload,
  projectName,
  surveyName,
  onBack,
  onSharePublic,
  publicShared = false,
}: WorkbenchBarProps) {
  function selectTab(next: RibbonTab) {
    onTab(next);
    if (next === "data") onOpenContents("data");
    if (next === "analyze" && !rightOpen) onToggleRight();
  }

  return (
    <>
      {onBack || projectName ? (
        <div className="sw-console__titlebar">
          {onBack ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 shrink-0 gap-1 px-2 text-[12.5px] sm:text-[11.5px] text-muted-foreground hover:text-foreground"
              onClick={onBack}
              title="Back to this project's Earth Observation"
            >
              <ChevronLeft className="size-3.5" aria-hidden="true" />
              <span>Earth Observation</span>
            </Button>
          ) : null}
          <div className="sw-console__crumbs" aria-label="Open survey">
            {projectName ? (
              <>
                <span aria-hidden="true" className="hidden sm:inline">/</span>
                <span className="hidden truncate sm:inline">{projectName}</span>
              </>
            ) : null}
            {surveyName ? (
              <>
                <span aria-hidden="true" className="hidden sm:inline">/</span>
                <b className="truncate">{surveyName}</b>
              </>
            ) : null}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <span className="sw-pill" data-state={pill.state}>
              <i aria-hidden="true" />
              <span className="font-mono text-[12px] sm:text-[11px]">{pill.text}</span>
            </span>
            <ThemeToggle />
          </div>
        </div>
      ) : null}

      <div className="sw-ribbon">
        {onBack || projectName ? null : (
          <div className="sw-ribbon__tabs">
            <div className="sw-ribbon__tablist overflow-x-auto" role="tablist" aria-label="Workbench ribbon">
              {TABS.map(({ id, label, icon: Icon }) => (
                <RibbonTabButton
                  key={id}
                  active={tab === id}
                  onClick={() => selectTab(id)}
                  icon={<Icon className="size-3.5" />}
                  label={label}
                />
              ))}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <span className="sw-pill" data-state={pill.state}>
                <i aria-hidden="true" />
                <span className="font-mono text-[12px] sm:text-[11px]">{pill.text}</span>
              </span>
            </div>
          </div>
        )}

        <div className="sw-ribbon__actions flex flex-wrap items-center justify-between gap-y-1">
          <div className="flex flex-wrap items-center gap-y-1" role="toolbar" aria-label={`${tab} tools`}>
            {onBack || projectName ? (
              <div className="sw-ribbon__tablist" role="tablist" aria-label="Workbench ribbon">
                {TABS.map(({ id, label, icon: Icon }) => (
                  <RibbonTabButton
                    key={id}
                    active={tab === id}
                    onClick={() => selectTab(id)}
                    icon={<Icon className="size-3.5" />}
                    label={label}
                  />
                ))}
              </div>
            ) : null}

            {tab === "home" ? (
              <div className="sw-ribbon__group">
                <RibbonButton onClick={onRun} disabled={running} icon={Play} label="Run survey" primary />
                {onAskAi ? (
                  <RibbonButton onClick={onAskAi} icon={Sparkles} label="Ask AI" title="Discuss this survey with SiteSurveyor AI" />
                ) : null}
                <Button
                  asChild
                  variant="outline"
                  size="sm"
                  className="h-7 shrink-0 gap-1.5 text-[12.5px] sm:text-[11.5px] font-medium"
                  title="Learn to use the Earth Observation engine in SiteSurveyor Academy"
                >
                  <a href="/academy">
                    <GraduationCap className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>Learn this</span>
                  </a>
                </Button>
                <RibbonButton onClick={onResetView} icon={RotateCcw} label="Fit AOI" title="Frame the study area again" />
                <RibbonButton onClick={onReload} icon={RefreshCw} label="Reload" title="Ask the platform for the queue again" />
                <RibbonButton onClick={onClear} icon={Eraser} label="Clear board" title="Take this survey off the canvas without deleting it" />
              </div>
            ) : null}

            {tab === "data" ? (
              <div className="sw-ribbon__group">
                <RibbonButton
                  onClick={() => onOpenContents("data")}
                  icon={Database}
                  label="EO coverages"
                  title="The coverages this run actually read, as it recorded them"
                />
                <RibbonButton onClick={() => onOpenContents("layers")} icon={Layers} label="Layers" />
                <RibbonButton onClick={() => onOpenContents("surveys")} icon={FolderGit2} label="Surveys" />
              </div>
            ) : null}

            {tab === "analyze" ? (
              <>
                <div className="sw-ribbon__group" role="group" aria-label="EO process">
                  <SurveyTypePicker
                    value={fromDossierCategory(process)}
                    onChange={(id) => onProcess(toDossierCategory(id))}
                    triggerPrefix="Process:"
                    triggerClassName="h-7 w-auto rounded-md px-2 text-[12.5px] sm:text-[11.5px]"
                    align="start"
                  />
                </div>
                <div className="sw-ribbon__group">
                  <RibbonButton
                    onClick={onRun}
                    disabled={running}
                    icon={Play}
                    label={`Run ${CATEGORY_LABELS[process].short}`}
                    primary
                  />
                  <RibbonButton
                    onClick={onToggleRight}
                    icon={Activity}
                    label={rightOpen ? "Hide results" : "Show results"}
                  />
                </div>
              </>
            ) : null}

            {tab === "view" ? (
              <>
                <div className="sw-ribbon__group" role="group" aria-label="Canvas tool">
                  {MAP_TOOLS.map(({ id, label, icon: Icon, hint }) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={mapTool === id}
                      onClick={() => onMapTool(id)}
                      title={hint}
                      className={`flex h-7 items-center gap-1.5 rounded-md border px-2 text-[12.5px] sm:text-[11.5px] font-medium transition-colors ${
                        mapTool === id
                          ? "border-primary/50 bg-primary/10 text-primary"
                          : "border-border bg-background text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
                <div className="sw-ribbon__group">
                  <RibbonButton
                    onClick={onToggleTable}
                    icon={Table2}
                    label="Attribute table"
                    pressed={tableOpen}
                  />
                  <RibbonButton onClick={onResetView} icon={Crosshair} label="Fit AOI" />
                </div>
              </>
            ) : null}

            {tab === "publish" ? (
              <div className="sw-ribbon__group">
                <RibbonButton
                  onClick={onExportPdf}
                  disabled={!published}
                  icon={FileText}
                  label="PDF map sheet"
                  primary
                  title={published ? "Export the cartographic sheet" : "Run or select a completed survey first"}
                />
                <RibbonButton
                  onClick={onExportReport}
                  disabled={!published || reportBusy}
                  icon={ScrollText}
                  label={reportBusy ? "Building report…" : "Survey report (PDF)"}
                  title={published ? "Automated client-ready report: AOI, categories, scores, targets, costs and map sheet" : "Run or select a completed survey first"}
                />
                {downloads.map((item) => (
                  <RibbonButton
                    key={item.kind}
                    onClick={() => onDownload(item.kind)}
                    disabled={!item.available}
                    icon={FileDown}
                    label={item.label}
                    title={item.available ? `Download ${item.label}` : "This run did not publish that file"}
                  />
                ))}
                <RibbonButton
                  onClick={() =>
                    window.open(
                      whatsappShareUrl(`SiteSurveyor survey results — ${window.location.href}`),
                      "_blank",
                      "noopener,noreferrer",
                    )
                  }
                  disabled={!published}
                  icon={Share2}
                  label="Share"
                  title={published ? "Share a link to these survey results on WhatsApp" : "Run or select a completed survey first"}
                />
                {onSharePublic ? (
                  <RibbonButton
                    onClick={onSharePublic}
                    disabled={!published}
                    icon={publicShared ? Link2 : Globe}
                    label={publicShared ? "Copy public link" : "Make public link"}
                    title={
                      published
                        ? publicShared
                          ? "Copy the public, read-only /survey/:token link to these results"
                          : "Create a public, read-only link (/survey/:token) anyone can verify"
                        : "Run or select a completed survey first"
                    }
                  />
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="sw-ribbon__group">
            <PanelToggle side="left" open={leftOpen} onClick={onToggleLeft} label="Contents" />
            <PanelToggle side="right" open={rightOpen} onClick={onToggleRight} label="Analysis" />
          </div>
        </div>
      </div>
    </>
  );
}

function RibbonButton({
  onClick,
  icon: Icon,
  label,
  disabled,
  primary,
  pressed,
  title,
}: {
  onClick: () => void;
  icon: typeof Play;
  label: string;
  disabled?: boolean;
  primary?: boolean;
  pressed?: boolean;
  title?: string;
}) {
  return (
    <Button
      type="button"
      variant={primary ? "default" : "outline"}
      size="sm"
      className={`h-7 shrink-0 gap-1.5 text-[12.5px] sm:text-[11.5px] ${
        pressed ? "bg-accent/40 font-semibold" : ""
      } ${primary ? "" : "font-medium"}`}
      disabled={disabled}
      onClick={onClick}
      title={title}
      aria-pressed={pressed}
    >
      <Icon className={`size-3.5 shrink-0 ${primary ? "fill-current" : ""}`} aria-hidden="true" />
      <span>{label}</span>
    </Button>
  );
}

function RibbonTabButton({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] sm:text-[11px] font-medium transition-colors ${
        active
          ? "bg-background font-semibold text-foreground shadow-xs"
          : "text-muted-foreground hover:bg-background/50 hover:text-foreground"
      }`}
    >
      <span className={active ? "text-primary" : "text-muted-foreground"}>{icon}</span>
      <span>{label}</span>
    </button>
  );
}

function PanelToggle({
  side,
  open,
  onClick,
  label,
}: {
  side: "left" | "right";
  open: boolean;
  onClick: () => void;
  label: string;
}) {
  const Icon = open
    ? side === "left" ? PanelLeftClose : PanelRightClose
    : side === "left" ? PanelLeftOpen : PanelRightOpen;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="size-7"
      aria-expanded={open}
      onClick={onClick}
      title={`${open ? "Hide" : "Show"} ${label}`}
    >
      <Icon className="size-4" aria-hidden="true" />
      <span className="sr-only">{`${open ? "Hide" : "Show"} ${label} panel`}</span>
    </Button>
  );
}

interface StatusStripProps {
  view: MapViewInfo | null;
  crs: string;
  job: string;
  basis: string;
  /** What the canvas tool is measuring, when one is active. */
  measure?: string | null;
}

/** The console status bar: where the camera is, what the queue is doing, on one line. */
export function StatusStrip({ view, crs, job, basis, measure }: StatusStripProps) {
  return (
    <footer className="sw-status sw-console__status">
      <div className="sw-status__coords flex items-center gap-1.5 font-mono" title={view?.coords ?? undefined}>
        <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
        <span className="truncate font-semibold text-foreground">{view?.coords ?? "—"}</span>
      </div>
      <Sep />
      <span className="sw-status__crs font-mono text-[11.5px] sm:text-[10.5px]">{crs}</span>
      <Sep />
      <span className="sw-status__zoom font-mono text-[11.5px] sm:text-[10.5px]">{view ? `Zoom ${view.zoom} · ${view.scale}` : "Zoom —"}</span>
      <Sep />
      <span role="status" aria-live="polite" className="sw-status__job font-medium text-foreground">
        {job}
      </span>
      {measure ? (
        <>
          <Sep />
          <span className="sw-status__measure font-mono text-[11.5px] sm:text-[10.5px] text-foreground" aria-live="polite">{measure}</span>
        </>
      ) : null}
      <span className="sw-status__basis ml-auto font-mono text-[11px] sm:text-[10px] text-muted-foreground/80" title={basis}>{basis}</span>
    </footer>
  );
}

function Sep() {
  return <span className="sw-status__sep size-1 rounded-full bg-border" aria-hidden="true" />;
}
