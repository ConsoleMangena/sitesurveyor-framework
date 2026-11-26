import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { format, parseISO } from "date-fns";
import {
  Briefcase,
  CalendarDays,
  Coins,
  DollarSign,
  FileCheck,
  Gauge,
  Plus,
  Satellite,
  Users,
} from "lucide-react";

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
import { DashboardSkeleton } from "@/components/dashboard/DashboardSkeleton";
import { Overview, type OverviewDataPoint } from "@/components/dashboard/Overview";
import { RecentSales, type RecentSaleItem } from "@/components/dashboard/RecentSales";
import { ProjectStatusChart } from "@/components/dashboard/ProjectStatusChart";
import { ProjectTimelineChart } from "@/components/dashboard/ProjectTimelineChart";
import { RecentProjectsTable } from "@/components/dashboard/RecentProjectsTable";
import { SurveyRunsCard } from "@/components/dashboard/SurveyRunsCard";
import GettingStartedCard from "@/components/dashboard/GettingStartedCard";
import { TodaysSchedule } from "@/components/dashboard/TodaysSchedule";
import MarketGlobeCard from "../../components/market/MarketGlobeCard";
import AcademyCard from "@/components/dashboard/AcademyCard.tsx";
import { DatabaseStorageCard } from "@/components/dashboard/DatabaseStorageCard";

import { listProjects, type ProjectWithOrg } from "../../lib/repositories/projects";
import { listInvoices, type InvoiceWithDetails } from "../../lib/repositories/invoices";
import { listJobEvents, type JobEventRow } from "../../lib/repositories/jobEvents";
import { listWorkspaceMembers } from "../../lib/repositories/workspaceMembers";
import { listCalibrations, listAssets } from "../../lib/repositories/assets";
import { listQuotes } from "../../lib/repositories/quotes";
import { getAiCreditBalance } from "../../lib/repositories/pesepay";
import {
  isActiveStatus,
  listSurveyRuns,
  type SurveyRun,
} from "../../lib/repositories/satelliteSurveys";
import { requestQuoteCreate } from "../../lib/navigationIntents";

interface BusinessDashboardPageProps {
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
  | "schedule"
  | "members"
  | "assets"
  | "quotes"
  | "calibrations"
  | "credits"
  | "surveys";
type DomainStatus = "loading" | "loaded" | "error";

const DOMAIN_LABELS: Record<Domain, string> = {
  projects: "projects",
  invoices: "invoices",
  schedule: "today's schedule",
  members: "active staff",
  assets: "equipment",
  quotes: "quotes",
  calibrations: "calibrations",
  credits: "AI credits",
  surveys: "Earth Observation runs",
};

function DomainError({ domain, message, onRetry }: { domain: Domain; message: string; onRetry: () => void }) {
  return (
    <ErrorNotice
      title={`Unable to load ${DOMAIN_LABELS[domain]}`}
      action={
        <Button type="button" variant="outline" size="sm" onClick={onRetry} aria-label={`Retry ${DOMAIN_LABELS[domain]}`}>
          Retry
        </Button>
      }
    >
      {message}
    </ErrorNotice>
  );
}

function KpiError({ domain, onRetry }: { domain: Domain; onRetry: () => void }) {
  return (
    <span className="mt-1 flex items-center justify-between gap-1">
      <span className="truncate text-[11px] text-destructive">Unavailable</span>
      <Button type="button" variant="ghost" size="sm" className="h-6 px-1 text-[11px]" onClick={onRetry} aria-label={`Retry ${DOMAIN_LABELS[domain]}`}>
        Retry
      </Button>
    </span>
  );
}

export default function BusinessDashboardPage({
  userName,
  workspaceId,
  onNavigate,
}: BusinessDashboardPageProps) {
  const [initialLoading, setInitialLoading] = useState(true);
  const [domains, setDomains] = useState<Record<Domain, DomainStatus>>({
    projects: "loading",
    invoices: "loading",
    schedule: "loading",
    members: "loading",
    assets: "loading",
    quotes: "loading",
    calibrations: "loading",
    credits: "loading",
    surveys: "loading",
  });
  const [domainErrors, setDomainErrors] = useState<Partial<Record<Domain, string>>>({});
  const requestRef = useRef(0);
  const [projects, setProjects] = useState<ProjectWithOrg[]>([]);
  const [invoices, setInvoices] = useState<InvoiceWithDetails[]>([]);
  const [jobEvents, setJobEvents] = useState<JobEventRow[]>([]);
  const [memberCount, setMemberCount] = useState(0);
  const [assetsAvailableCount, setAssetsAvailableCount] = useState(0);
  const [assetsTotalCount, setAssetsTotalCount] = useState(0);
  const [quotesPendingCount, setQuotesPendingCount] = useState(0);
  const [quotesTotal, setQuotesTotal] = useState(0);
  const [calibrationsDueCount, setCalibrationsDueCount] = useState(0);
  const [creditBalance, setCreditBalance] = useState<number | null>(null);
  const [surveyRuns, setSurveyRuns] = useState<SurveyRun[]>([]);

  const loadDomain = useCallback(async (domain: Domain, loader: (request: number) => Promise<void>) => {
    const request = requestRef.current;
    setDomains((current) => ({ ...current, [domain]: "loading" }));
    try {
      await loader(request);
      if (request !== requestRef.current) return;
      setDomains((current) => ({ ...current, [domain]: "loaded" }));
      setDomainErrors((current) => ({ ...current, [domain]: undefined }));
    } catch (error: unknown) {
      if (request !== requestRef.current) return;
      setDomains((current) => ({ ...current, [domain]: "error" }));
      setDomainErrors((current) => ({
        ...current,
        [domain]: error instanceof Error ? error.message : "Please try again.",
      }));
    }
  }, []);

  const retryDomain = useCallback((domain: Domain) => {
    const loaders: Record<Domain, () => Promise<void>> = {
      projects: async () => setProjects(await listProjects(workspaceId)),
      invoices: async () => setInvoices(await listInvoices(workspaceId)),
      schedule: async () => setJobEvents(await listJobEvents(workspaceId)),
      members: async () => setMemberCount((await listWorkspaceMembers(workspaceId, { statuses: ["active"] })).length),
      assets: async () => {
        const assets = await listAssets(workspaceId);
        setAssetsAvailableCount(assets.filter((asset) => asset.status === "available").length);
        setAssetsTotalCount(assets.length);
      },
      quotes: async () => {
        const all = await listQuotes(workspaceId);
        setQuotesTotal(all.length);
        setQuotesPendingCount(all.filter((quote) => quote.status === "draft" || quote.status === "sent").length);
      },
      calibrations: async () => {
        const calibrations = await listCalibrations(workspaceId);
        const now = new Date();
        const dueWindow = new Date();
        dueWindow.setDate(now.getDate() + 7);
        setCalibrationsDueCount(calibrations.filter((item) => {
          if (!item.next_calibration_date) return false;
          const due = new Date(item.next_calibration_date);
          return due >= now && due <= dueWindow;
        }).length);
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
    setJobEvents([]);
    setMemberCount(0);
    setAssetsAvailableCount(0);
    setAssetsTotalCount(0);
    setQuotesPendingCount(0);
    setQuotesTotal(0);
    setCalibrationsDueCount(0);
    setCreditBalance(null);
    setSurveyRuns([]);
    const domains: Domain[] = ["projects", "invoices", "schedule", "members", "assets", "quotes", "calibrations", "credits", "surveys"];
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
        description="Today’s operations, active projects and company performance."
        subtitle={currentDate}
        actions={
          <>
            <Button
              variant="outline"
              className="gap-2"
              onClick={() => onNavigate?.("dispatch")}
            >
              <CalendarDays className="h-4 w-4" />
              Open dispatch
            </Button>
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
          </>
        }
      />

      {initialLoading ? (
        <DashboardSkeleton kpis={7} />
      ) : (
        <div className="flex flex-col gap-4 sm:gap-5">
            <GettingStartedCard
              workspaceId={workspaceId}
              isBusiness
              stats={{
                projects: projects.length,
                assets: assetsTotalCount,
                quotes: quotesTotal,
                surveys: surveyRuns.length,
                credits: creditBalance,
                members: memberCount,
              }}
              onNavigate={onNavigate}
            />
            <KpiGrid>
              <KpiCard
                title="Active projects"
                value={domains.projects === "error" ? "—" : domains.projects === "loading" ? "…" : activeProjectsCount}
                subtext={domains.projects === "error" ? <KpiError domain="projects" onRetry={() => retryDomain("projects")} /> : domains.projects === "loading" ? "Loading projects…" : `${projects.length} total`}
                icon={<Briefcase />}
                tone={domains.projects === "error" ? "danger" : "primary"}
                onClick={domains.projects === "loaded" ? () => onNavigate?.("projects") : undefined}
              />
              <KpiCard
                title="Outstanding billing"
                value={domains.invoices === "error" ? "—" : domains.invoices === "loading" ? "…" : `$${pendingInvoicesTotal.toLocaleString()}`}
                subtext={domains.invoices === "error" ? <KpiError domain="invoices" onRetry={() => retryDomain("invoices")} /> : domains.invoices === "loading" ? "Loading invoices…" : `${pendingInvoices.length} open`}
                icon={<DollarSign />}
                tone={domains.invoices === "error" ? "danger" : "warning"}
                onClick={domains.invoices === "loaded" ? () => onNavigate?.("billing") : undefined}
              />
              <KpiCard
                title="Quotes pending"
                value={domains.quotes === "error" ? "—" : domains.quotes === "loading" ? "…" : quotesPendingCount}
                subtext={domains.quotes === "error" ? <KpiError domain="quotes" onRetry={() => retryDomain("quotes")} /> : domains.quotes === "loading" ? "Loading quotes…" : quotesPendingCount === 0 ? "None awaiting decision" : "awaiting client decision"}
                icon={<FileCheck />}
                tone={domains.quotes === "error" ? "danger" : "info"}
                onClick={domains.quotes === "loaded" ? () => onNavigate?.("quotes") : undefined}
              />
              <KpiCard
                title="Active staff"
                value={domains.members === "error" ? "—" : domains.members === "loading" ? "…" : memberCount}
                subtext={domains.members === "error" ? <KpiError domain="members" onRetry={() => retryDomain("members")} /> : domains.members === "loading" ? "Loading staff…" : memberCount === 0 ? "No active staff" : "active"}
                icon={<Users />}
                tone={domains.members === "error" ? "danger" : "neutral"}
                onClick={domains.members === "loaded" ? () => onNavigate?.("team") : undefined}
              />
              <KpiCard
                title="Equipment readiness"
                value={domains.assets === "error" ? "—" : domains.assets === "loading" ? "…" : `${assetsAvailableCount}/${assetsTotalCount}`}
                subtext={domains.assets === "error" ? <KpiError domain="assets" onRetry={() => retryDomain("assets")} /> : domains.calibrations === "error" ? <KpiError domain="calibrations" onRetry={() => retryDomain("calibrations")} /> : domains.assets === "loading" || domains.calibrations === "loading" ? "Loading equipment…" : domains.assets === "loaded" && assetsTotalCount === 0 ? "No assets tracked" : calibrationsDueCount > 0 ? `${calibrationsDueCount} calibrations due` : "No calibrations due"}
                icon={<Gauge />}
                tone={domains.assets === "error" || domains.calibrations === "error" ? "danger" : "success"}
                onClick={domains.assets === "loaded" && domains.calibrations === "loaded" ? () => onNavigate?.("assets") : undefined}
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

            {/* Keep today's field work ahead of reporting. */}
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
              <div className="col-span-1 flex flex-col gap-4 xl:col-span-3">
                <DatabaseStorageCard
                  workspaceId={workspaceId}
                  onNavigate={onNavigate}
                />
                <AcademyCard />
              </div>
            </div>

            {domains.projects === "error" ? (
              <DomainError domain="projects" message={domainErrors.projects ?? ""} onRetry={() => retryDomain("projects")} />
            ) : domains.projects === "loading" && projects.length === 0 ? (
              <Skeleton className="h-80 w-full rounded-xl" />
            ) : (
              <RecentProjectsTable projects={projects} />
            )}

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
                  <Overview data={overviewData} height={250} />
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

            {/* Project trends follow current operations and financials. */}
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
