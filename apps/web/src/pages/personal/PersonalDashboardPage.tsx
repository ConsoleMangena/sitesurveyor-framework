import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { format, parseISO } from "date-fns";
import {
  Briefcase,
  Clock,
  Coins,
  DollarSign,
  FileCheck,
  Gauge,
  Plus,
  Satellite,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import ErrorNotice from "@/components/errors/ErrorNotice";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DashboardHeader,
  DashboardShell,
  PanelMeta,
} from "@/components/dashboard/DashboardShell";
import { DashboardCard } from "@/components/dashboard/DashboardCard";
import { KpiCard, KpiGrid } from "@/components/dashboard/KpiCard";
import { TodaysSchedule } from "@/components/dashboard/TodaysSchedule";
import { DashboardSkeleton } from "@/components/dashboard/DashboardSkeleton";
import { Overview, type OverviewDataPoint } from "@/components/dashboard/Overview";
import { RecentSales, type RecentSaleItem } from "@/components/dashboard/RecentSales";
import { ProjectStatusChart } from "@/components/dashboard/ProjectStatusChart";
import { ProjectTimelineChart } from "@/components/dashboard/ProjectTimelineChart";
import { RecentProjectsTable } from "@/components/dashboard/RecentProjectsTable";
import { SurveyRunsCard } from "@/components/dashboard/SurveyRunsCard";
import GettingStartedCard from "@/components/dashboard/GettingStartedCard";
import MarketGlobeCard from "../../components/market/MarketGlobeCard";
import AcademyCard from "@/components/dashboard/AcademyCard.tsx";
import { DatabaseStorageCard } from "@/components/dashboard/DatabaseStorageCard";
import { cn } from "@/lib/utils";

import { listProjects, type ProjectWithOrg } from "../../lib/repositories/projects";
import { listInvoices, type InvoiceWithDetails } from "../../lib/repositories/invoices";
import { listCalibrations, listAssets } from "../../lib/repositories/assets";
import { listJobEvents, type JobEventRow } from "../../lib/repositories/jobEvents";
import { listQuotes } from "../../lib/repositories/quotes";
import { getAiCreditBalance } from "../../lib/repositories/pesepay";
import {
  isActiveStatus,
  listSurveyRuns,
  type SurveyRun,
} from "../../lib/repositories/satelliteSurveys";
import { requestQuoteCreate } from "../../lib/navigationIntents";

interface PersonalDashboardPageProps {
  userName?: string;
  workspaceId: string;
  onNavigate?: (view: string) => void;
}

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good Morning";
  if (hour < 17) return "Good Afternoon";
  return "Good Evening";
}

function getFirstName(name?: string): string {
  if (!name) return "there";
  const firstName = name.trim().split(/\s+/)[0];
  return firstName || "there";
}

type Domain =
  | "projects"
  | "invoices"
  | "quotes"
  | "calibrations"
  | "schedule"
  | "assets"
  | "credits"
  | "surveys";
type DomainStatus = "loading" | "loaded" | "error";

const DOMAIN_LABELS: Record<Domain, string> = {
  projects: "projects",
  invoices: "invoices",
  quotes: "quotes",
  calibrations: "calibrations",
  schedule: "today's schedule",
  assets: "equipment",
  credits: "AI credits",
  surveys: "Earth Observation runs",
};

function DomainError({ domain, message, onRetry }: { domain: Domain; message: string; onRetry: () => void }) {
  return (
    <ErrorNotice
      title={`Unable to load ${DOMAIN_LABELS[domain]}`}
      action={<Button type="button" variant="outline" size="sm" onClick={onRetry} aria-label={`Retry ${DOMAIN_LABELS[domain]}`}>Retry</Button>}
    >
      {message}
    </ErrorNotice>
  );
}

function KpiError({ domain, onRetry }: { domain: Domain; onRetry: () => void }) {
  return (
    <span className="mt-1 flex items-center justify-between gap-1">
      <span className="truncate text-[11px] text-destructive">Unavailable</span>
      <Button type="button" variant="ghost" size="sm" className="h-6 px-1 text-[11px]" onClick={onRetry} aria-label={`Retry ${DOMAIN_LABELS[domain]}`}>Retry</Button>
    </span>
  );
}

type AssetTone = "success" | "warning" | "info" | "muted";

const ASSET_TONE_BADGE: Record<AssetTone, string> = {
  success: "border-success/40 bg-success/10 text-success",
  warning: "border-warning/40 bg-warning/10 text-warning",
  info: "border-info/40 bg-info/10 text-info",
  muted: "border-border bg-muted text-muted-foreground",
};

function assetStatus(status: string): { label: string; tone: AssetTone } {
  switch (status) {
    case "available":
      return { label: "Ready", tone: "success" };
    case "maintenance":
      return { label: "Service Soon", tone: "warning" };
    case "deployed":
      return { label: "In Use", tone: "info" };
    default:
      return { label: "Unavailable", tone: "muted" };
  }
}

export default function PersonalDashboardPage({
  userName,
  workspaceId,
  onNavigate,
}: PersonalDashboardPageProps) {
  const [initialLoading, setInitialLoading] = useState(true);
  const [domains, setDomains] = useState<Record<Domain, DomainStatus>>({
    projects: "loading",
    invoices: "loading",
    quotes: "loading",
    calibrations: "loading",
    schedule: "loading",
    assets: "loading",
    credits: "loading",
    surveys: "loading",
  });
  const [domainErrors, setDomainErrors] = useState<Partial<Record<Domain, string>>>({});
  const requestRef = useRef(0);
  const [projects, setProjects] = useState<ProjectWithOrg[]>([]);
  const [invoices, setInvoices] = useState<InvoiceWithDetails[]>([]);
  const [quotes, setQuotes] = useState<{ status: string }[]>([]);
  const [assetTotal, setAssetTotal] = useState(0);
  const [nextCalibrationDays, setNextCalibrationDays] = useState<number | null>(null);
  const [nextCalibrationDate, setNextCalibrationDate] = useState<string | null>(null);
  const [jobEvents, setJobEvents] = useState<JobEventRow[]>([]);
  const [assetSnapshot, setAssetSnapshot] = useState<
    { name: string; status: string; tone: AssetTone }[]
  >([]);
  const [creditBalance, setCreditBalance] = useState<number | null>(null);
  const [surveyRuns, setSurveyRuns] = useState<SurveyRun[]>([]);

  const loadDomain = useCallback(async (domain: Domain, loader: () => Promise<void>) => {
    const request = requestRef.current;
    setDomains((current) => ({ ...current, [domain]: "loading" }));
    try {
      await loader();
      if (request !== requestRef.current) return;
      setDomains((current) => ({ ...current, [domain]: "loaded" }));
      setDomainErrors((current) => ({ ...current, [domain]: undefined }));
    } catch (error: unknown) {
      if (request !== requestRef.current) return;
      setDomains((current) => ({ ...current, [domain]: "error" }));
      setDomainErrors((current) => ({ ...current, [domain]: error instanceof Error ? error.message : "Please try again." }));
    }
  }, []);

  const retryDomain = useCallback((domain: Domain) => {
    const loaders: Record<Domain, () => Promise<void>> = {
      projects: async () => setProjects(await listProjects(workspaceId)),
      invoices: async () => setInvoices(await listInvoices(workspaceId)),
      quotes: async () => setQuotes(await listQuotes(workspaceId)),
      calibrations: async () => {
        const calibrations = await listCalibrations(workspaceId);
        const upcoming = calibrations.filter((item) => item.next_calibration_date).sort((a, b) => (a.next_calibration_date ?? "").localeCompare(b.next_calibration_date ?? ""));
        if (upcoming.length === 0) {
          setNextCalibrationDays(null);
          setNextCalibrationDate(null);
          return;
        }
        const nextDate = new Date(upcoming[0].next_calibration_date!);
        setNextCalibrationDays(Math.max(0, Math.ceil((nextDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24))));
        setNextCalibrationDate(nextDate.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }));
      },
      schedule: async () => setJobEvents(await listJobEvents(workspaceId)),
      assets: async () => {
        const assets = await listAssets(workspaceId);
        setAssetTotal(assets.length);
        setAssetSnapshot(assets.slice(0, 5).map((asset) => {
          const { label, tone } = assetStatus(asset.status);
          return { name: asset.name, status: label, tone };
        }));
      },
      credits: async () => setCreditBalance(await getAiCreditBalance(workspaceId)),
      surveys: async () => setSurveyRuns(await listSurveyRuns(workspaceId, 6)),
    };
    void loadDomain(domain, loaders[domain]);
  }, [loadDomain, workspaceId]);

  useEffect(() => {
    if (!workspaceId) return;
    const request = ++requestRef.current;
    setProjects([]);
    setInvoices([]);
    setQuotes([]);
    setNextCalibrationDays(null);
    setNextCalibrationDate(null);
    setJobEvents([]);
    setAssetSnapshot([]);
    setAssetTotal(0);
    setCreditBalance(null);
    setSurveyRuns([]);
    const domains: Domain[] = ["projects", "invoices", "quotes", "calibrations", "schedule", "assets", "credits", "surveys"];
    void Promise.all(domains.map((domain) => retryDomain(domain)))
      .finally(() => {
        if (request === requestRef.current) setInitialLoading(false);
      });
    return () => {
      if (request === requestRef.current) requestRef.current += 1;
    };
  }, [retryDomain, workspaceId]);

  const activeProjectsCount = projects.filter((p) => p.status === "active").length;
  const pendingInvoices = invoices.filter(
    (i) => i.status === "draft" || i.status === "sent" || i.status === "overdue",
  );
  const pendingInvoicesTotal = pendingInvoices.reduce(
    (sum, inv) => sum + Number(inv.total || 0),
    0,
  );
  const pendingQuotesCount = quotes.filter(
    (q) => q.status === "draft" || q.status === "sent",
  ).length;

  const currentDate = new Date().toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  const overviewData = useMemo<OverviewDataPoint[] | undefined>(() => {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const currentYear = new Date().getFullYear();
    const totalsByMonth = new Array(12).fill(0);
    let hasData = false;

    for (const inv of invoices) {
      if (!inv.created_at) continue;
      const date = new Date(inv.created_at);
      if (date.getFullYear() === currentYear) {
        totalsByMonth[date.getMonth()] += Number(inv.total || 0);
        hasData = true;
      }
    }

    if (!hasData) return undefined;

    return months.map((name, idx) => ({
      name,
      total: totalsByMonth[idx],
    }));
  }, [invoices]);

  const recentInvoices = useMemo<RecentSaleItem[] | undefined>(() => {
    if (invoices.length === 0) return undefined;
    return invoices.slice(0, 6).map((inv) => {
      const name = inv.organization_name || inv.project_name || "Unassigned";
      return {
        id: inv.id,
        name: String(name),
        meta: [
          inv.invoice_number ? `#${inv.invoice_number}` : null,
          inv.created_at ? format(parseISO(inv.created_at), "d MMM") : null,
        ]
          .filter(Boolean)
          .join(" · "),
        amount: `$${Number(inv.total || 0).toLocaleString(undefined, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`,
      };
    });
  }, [invoices]);

  return (
    <DashboardShell className="w-full max-w-full">
      <DashboardHeader
        title={`${getGreeting()}, ${getFirstName(userName)}`}
        description="Your day, active work and business at a glance."
        subtitle={currentDate}
        actions={
          <Button
            className="gap-2"
            onClick={() => {
              requestQuoteCreate();
              onNavigate?.("quotes");
            }}
          >
            <Plus className="h-4 w-4" />
            New quote
          </Button>
        }
      />

      {initialLoading ? (
        <DashboardSkeleton kpis={6} />
      ) : (
        <div className="flex flex-col gap-4 sm:gap-5">
            <GettingStartedCard
              workspaceId={workspaceId}
              isBusiness={false}
              stats={{
                projects: projects.length,
                assets: assetTotal,
                quotes: quotes.length,
                surveys: surveyRuns.length,
                credits: creditBalance,
                members: 1,
              }}
              onNavigate={onNavigate}
            />
            <KpiGrid>
              <KpiCard
                title="Active projects"
                value={domains.projects === "error" ? "—" : domains.projects === "loading" ? "…" : activeProjectsCount}
                subtext={domains.projects === "error" ? <KpiError domain="projects" onRetry={() => retryDomain("projects")} /> : domains.projects === "loading" ? "Loading projects…" : `${projects.length} total`}
                tone={domains.projects === "error" ? "danger" : "primary"}
                icon={<Briefcase />}
                onClick={domains.projects === "loaded" ? () => onNavigate?.("projects") : undefined}
              />
              <KpiCard
                title="Outstanding billing"
                value={domains.invoices === "error" ? "—" : domains.invoices === "loading" ? "…" : `$${pendingInvoicesTotal.toLocaleString()}`}
                subtext={domains.invoices === "error" ? <KpiError domain="invoices" onRetry={() => retryDomain("invoices")} /> : domains.invoices === "loading" ? "Loading invoices…" : `${pendingInvoices.length} open`}
                tone={domains.invoices === "error" ? "danger" : "warning"}
                icon={<DollarSign />}
                onClick={domains.invoices === "loaded" ? () => onNavigate?.("invoices") : undefined}
              />
              <KpiCard
                title="Quotes pending"
                value={domains.quotes === "error" ? "—" : domains.quotes === "loading" ? "…" : pendingQuotesCount}
                subtext={domains.quotes === "error" ? <KpiError domain="quotes" onRetry={() => retryDomain("quotes")} /> : domains.quotes === "loading" ? "Loading quotes…" : pendingQuotesCount === 0 ? "None awaiting decision" : "awaiting client decision"}
                tone={domains.quotes === "error" ? "danger" : "info"}
                icon={<FileCheck />}
                onClick={domains.quotes === "loaded" ? () => onNavigate?.("quotes") : undefined}
              />
              <KpiCard
                title="Next calibration"
                value={domains.calibrations === "error" ? "—" : domains.calibrations === "loading" ? "…" : nextCalibrationDays == null ? "—" : `${nextCalibrationDays}d`}
                subtext={domains.calibrations === "error" ? <KpiError domain="calibrations" onRetry={() => retryDomain("calibrations")} /> : domains.calibrations === "loading" ? "Loading calibrations…" : nextCalibrationDate ?? (domains.calibrations === "loaded" ? "Nothing scheduled" : "Unavailable")}
                tone={domains.calibrations === "error" ? "danger" : nextCalibrationDays != null && nextCalibrationDays <= 14 ? "danger" : "neutral"}
                icon={<Clock />}
                onClick={domains.calibrations === "loaded" ? () => onNavigate?.("assets") : undefined}
              />
              <KpiCard
                title="AI credits"
                value={domains.credits === "error" ? "—" : domains.credits === "loading" ? "…" : creditBalance === null ? "—" : creditBalance.toLocaleString()}
                subtext={domains.credits === "error" ? <KpiError domain="credits" onRetry={() => retryDomain("credits")} /> : domains.credits === "loading" ? "Loading balance…" : creditBalance !== null && creditBalance <= 0 ? "Top up to run surveys and AI" : "available for surveys & AI"}
                tone={domains.credits === "error" ? "danger" : creditBalance !== null && creditBalance <= 0 ? "danger" : creditBalance !== null && creditBalance < 50 ? "warning" : "primary"}
                icon={<Coins />}
                onClick={domains.credits === "loaded" ? () => onNavigate?.("billing") : undefined}
              />
              <KpiCard
                title="EO surveys"
                value={domains.surveys === "error" ? "—" : domains.surveys === "loading" ? "…" : surveyRuns.filter((run) => isActiveStatus(run.status)).length}
                subtext={domains.surveys === "error" ? <KpiError domain="surveys" onRetry={() => retryDomain("surveys")} /> : domains.surveys === "loading" ? "Loading surveys…" : `${surveyRuns.length} runs total`}
                tone={domains.surveys === "error" ? "danger" : "info"}
                icon={<Satellite />}
                onClick={domains.surveys === "loaded" ? () => onNavigate?.("satellite") : undefined}
              />
            </KpiGrid>

            {/* Start with the work that needs attention today. */}
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-7">
              <div className="col-span-1 xl:col-span-4">
                {domains.schedule === "error" ? (
                  <DomainError domain="schedule" message={domainErrors.schedule ?? ""} onRetry={() => retryDomain("schedule")} />
                ) : domains.schedule === "loading" && jobEvents.length === 0 ? (
                  <Skeleton className="h-64 w-full rounded-xl" />
                ) : (
                  <TodaysSchedule
                    events={jobEvents}
                    maxItems={5}
                    footer={
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        onClick={() => onNavigate?.("schedule")}
                      >
                        Open schedule
                      </Button>
                    }
                  />
                )}
              </div>

              <DashboardCard
                title="Equipment snapshot"
                icon={<Gauge />}
                titleAction={<PanelMeta>{domains.assets === "loaded" ? `${assetSnapshot.length} tracked` : domains.assets === "loading" ? "Loading…" : "Unavailable"}</PanelMeta>}
                className="col-span-1 xl:col-span-3"
              >
                {domains.assets === "error" ? (
                  <DomainError domain="assets" message={domainErrors.assets ?? ""} onRetry={() => retryDomain("assets")} />
                ) : domains.assets === "loading" && assetSnapshot.length === 0 ? (
                  <Skeleton className="h-40 w-full" />
                ) : assetSnapshot.length > 0 ? (
                  <div className="flex flex-col divide-y divide-border">
                    {assetSnapshot.map((asset) => (
                      <div
                        key={asset.name}
                        className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0"
                      >
                        <span className="min-w-0 truncate text-sm text-foreground">
                          {asset.name}
                        </span>
                        <Badge
                          variant="outline"
                          className={cn(
                            "shrink-0 text-[10px]",
                            ASSET_TONE_BADGE[asset.tone],
                          )}
                        >
                          {asset.status}
                        </Badge>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    No assets tracked yet.
                  </p>
                )}
              </DashboardCard>
            </div>

            {/* Active records and storage belong beside daily operations. */}
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-7">
              <div className="col-span-1 xl:col-span-5">
                {domains.projects === "error" ? (
                  <DomainError domain="projects" message={domainErrors.projects ?? ""} onRetry={() => retryDomain("projects")} />
                ) : domains.projects === "loading" && projects.length === 0 ? (
                  <Skeleton className="h-80 w-full rounded-xl" />
                ) : (
                  <RecentProjectsTable projects={projects} />
                )}
              </div>
              <div className="col-span-1 flex flex-col gap-4 xl:col-span-2">
                <DatabaseStorageCard
                  workspaceId={workspaceId}
                  onNavigate={onNavigate}
                />
                <AcademyCard />
              </div>
            </div>

            {/* Earth Observation runs */}
            <SurveyRunsCard
              runs={surveyRuns}
              loading={domains.surveys === "loading"}
              error={domains.surveys === "error" ? domainErrors.surveys ?? "" : null}
              onRetry={() => retryDomain("surveys")}
              onNavigate={onNavigate}
            />

            {/* Financial overview */}
            {domains.invoices === "error" ? (
              <DomainError domain="invoices" message={domainErrors.invoices ?? ""} onRetry={() => retryDomain("invoices")} />
            ) : domains.invoices === "loading" && invoices.length === 0 ? (
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-7" aria-busy="true" aria-label="Loading invoices">
                <Skeleton className="h-72 xl:col-span-4" />
                <Skeleton className="h-72 xl:col-span-3" />
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-7">
                <DashboardCard
                  title="Monthly billings"
                  titleAction={<PanelMeta>{new Date().getFullYear()}</PanelMeta>}
                  className="col-span-1 xl:col-span-4"
                >
                  <Overview data={overviewData} />
                </DashboardCard>

                <DashboardCard
                  title="Recent invoices"
                  titleAction={<PanelMeta>{invoices.length} issued</PanelMeta>}
                  className="col-span-1 xl:col-span-3"
                >
                  <RecentSales items={recentInvoices} />
                </DashboardCard>
              </div>
            )}

            {/* Lower-priority trends stay out of the way of current work. */}
            {domains.projects === "error" ? (
              <DomainError domain="projects" message={domainErrors.projects ?? ""} onRetry={() => retryDomain("projects")} />
            ) : domains.projects === "loading" && projects.length === 0 ? (
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-7" aria-busy="true" aria-label="Loading project trends">
                <Skeleton className="h-72 xl:col-span-4" />
                <Skeleton className="h-72 xl:col-span-3" />
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-7">
                <div className="col-span-1 xl:col-span-4">
                  <ProjectTimelineChart projects={projects} />
                </div>
                <div className="col-span-1 xl:col-span-3">
                  <ProjectStatusChart projects={projects} />
                </div>
              </div>
            )}

            <MarketGlobeCard onNavigate={onNavigate} />
        </div>
      )}
    </DashboardShell>
  );
}
