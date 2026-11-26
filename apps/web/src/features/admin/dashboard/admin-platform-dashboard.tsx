import * as React from "react";
import { Link, useNavigate } from "react-router-dom";
import { format, differenceInCalendarDays, parseISO } from "date-fns";
import {
  Activity,
  ArrowRight,
  Briefcase,
  GraduationCap,
  RefreshCw,
  Sparkles,
  Store,
  UserCheck,
  Users,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DashboardCard,
} from "@/components/dashboard/DashboardCard";
import {
  DashboardHeader,
  DashboardSection,
  PanelMeta,
} from "@/components/dashboard/DashboardShell";
import { KpiCard, KpiGrid } from "@/components/dashboard/KpiCard";
import { DashboardSkeleton } from "@/components/dashboard/DashboardSkeleton";
import type {
  AuditLogEntry,
  WorkspaceRowAdmin,
} from "@/lib/repositories/adminPlatform";
import type { AdminAcademyStats } from "@/lib/repositories/academyCourses";

import { RecentWorkspacesTable } from "./recent-workspaces-table";
import { WorkspaceGrowthChart } from "./workspace-growth-chart";

interface AdminPlatformDashboardProps {
  workspaces: WorkspaceRowAdmin[];
  userCount: number | null;
  ownerLabels: Map<string, string>;
  loading: boolean;
  lastRefreshed: Date | null;
  onRefresh: () => void;
  /** Global marketplace listings count, null while unknown. */
  listingsCount: number | null;
  /** Global professionals count, null while unknown. */
  professionalsCount: number | null;
  /** Latest platform-wide audit entries. */
  recentActivity: AuditLogEntry[];
  activityActorLabels: Map<string, string>;
  /** Academy uptake numbers, null while unknown. */
  academyStats: AdminAcademyStats | null;
}

function formatStat(n: number): string {
  return n.toLocaleString();
}

function formatWhen(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  } catch {
    return iso;
  }
}

export function AdminPlatformDashboard({
  workspaces,
  userCount,
  ownerLabels,
  loading,
  lastRefreshed,
  onRefresh,
  listingsCount,
  professionalsCount,
  recentActivity,
  activityActorLabels,
  academyStats,
}: AdminPlatformDashboardProps) {
  const navigate = useNavigate();
  const go = React.useCallback(
    (view: string) => navigate(`?view=${view}`),
    [navigate],
  );

  const stats = React.useMemo(() => {
    const active = workspaces.filter((w) => !w.archived_at);
    const newIn30 = workspaces.filter(
      (w) => differenceInCalendarDays(new Date(), parseISO(w.created_at)) <= 30,
    ).length;
    return {
      active: active.length,
      archived: workspaces.length - active.length,
      personal: active.filter((w) => w.type === "personal").length,
      business: active.filter((w) => w.type === "business").length,
      newIn30,
    };
  }, [workspaces]);

  return (
    <>
      <DashboardHeader
        className="mb-2"
        title="Platform overview"
        badge={<Badge variant="secondary">Platform admin</Badge>}
        description="Every workspace, account and market listing across SiteSurveyor — the system dashboard."
        subtitle={format(new Date(), "EEEE, MMMM d, yyyy")}
        actions={
          <>
            {lastRefreshed && !loading ? (
              <span className="text-xs text-muted-foreground">
                Refreshed{" "}
                {lastRefreshed.toLocaleTimeString(undefined, {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              onClick={() => void onRefresh()}
              disabled={loading}
              className="w-full gap-2 sm:w-auto"
            >
              <RefreshCw
                className={`h-4 w-4${loading ? " animate-spin" : ""}`}
              />
              Refresh
            </Button>
          </>
        }
      />

      {loading && workspaces.length === 0 ? (
        <DashboardSkeleton kpis={6} />
      ) : (
        <>
          <KpiGrid>
            <KpiCard
              title="Active workspaces"
              value={formatStat(stats.active)}
              subtext={`${formatStat(stats.personal)} personal · ${formatStat(
                stats.business,
              )} business`}
              tone="primary"
              icon={<Briefcase className="h-4 w-4" />}
              onClick={() => go("admin_workspaces")}
            />
            <KpiCard
              title="User profiles"
              value={userCount === null ? "—" : formatStat(userCount)}
              icon={<Users className="h-4 w-4" />}
              onClick={() => go("admin_users")}
            />
            <KpiCard
              title="Market listings"
              value={listingsCount === null ? "—" : formatStat(listingsCount)}
              subtext="Global catalog"
              tone="info"
              icon={<Store className="h-4 w-4" />}
              onClick={() => go("admin_activity")}
            />
            <KpiCard
              title="Professionals"
              value={
                professionalsCount === null ? "—" : formatStat(professionalsCount)
              }
              subtext="Global directory"
              tone="purple"
              icon={<UserCheck className="h-4 w-4" />}
            />
            <KpiCard
              title="Academy learners"
              value={
                academyStats === null ? "—" : formatStat(academyStats.learners)
              }
              subtext={
                academyStats === null
                  ? null
                  : `${formatStat(academyStats.certificates_issued)} certificates`
              }
              tone="success"
              icon={<GraduationCap className="h-4 w-4" />}
              onClick={() => go("admin_academy")}
            />
            <KpiCard
              title="New · 30 days"
              value={formatStat(stats.newIn30)}
              subtext={`${formatStat(stats.archived)} archived`}
              tone="success"
              icon={<Sparkles className="h-4 w-4" />}
            />
          </KpiGrid>

          <DashboardSection
            title="Growth & activity"
            action={
              <Button
                asChild
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-2 text-xs"
              >
                <Link to="?view=admin_activity">
                  Open activity log <ArrowRight className="size-3.5" aria-hidden="true" />
                </Link>
              </Button>
            }
          >
            <div className="grid grid-cols-1 gap-4 sm:gap-5 xl:grid-cols-7">
              <div className="min-w-0 xl:col-span-4">
                <WorkspaceGrowthChart workspaces={workspaces} />
              </div>
              <DashboardCard
                title="Recent platform activity"
                icon={<Activity className="size-4" />}
                titleAction={
                  <PanelMeta>{recentActivity.length} latest</PanelMeta>
                }
                className="min-w-0 xl:col-span-3"
                footer={
                  <Button
                    asChild
                    variant="ghost"
                    size="sm"
                    className="h-7 gap-1 px-2 text-xs"
                  >
                    <Link to="?view=admin_activity">
                      All activity <ArrowRight className="size-3" aria-hidden="true" />
                    </Link>
                  </Button>
                }
              >
                {recentActivity.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No administrative actions recorded yet.
                  </p>
                ) : (
                  <div className="flex flex-col divide-y divide-border">
                    {recentActivity.slice(0, 6).map((ev) => (
                      <div
                        key={ev.id}
                        className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm text-foreground">
                            <span className="text-muted-foreground">
                              {ev.actor_user_id
                                ? activityActorLabels.get(ev.actor_user_id) ??
                                  `${ev.actor_user_id.slice(0, 8)}…`
                                : "system"}
                            </span>{" "}
                            <Badge variant="outline" className="mr-1 text-[10px]">
                              {ev.action}
                            </Badge>
                            <code className="text-xs text-muted-foreground">
                              {ev.entity_table}
                            </code>
                          </p>
                          <p className="text-[11px] tabular-nums text-muted-foreground">
                            {formatWhen(ev.created_at)}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </DashboardCard>
            </div>
          </DashboardSection>

          <DashboardSection
            title="Workspaces"
            action={
              <Button
                asChild
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-2 text-xs"
              >
                <Link to="?view=admin_workspaces">
                  Manage workspaces <ArrowRight className="size-3.5" aria-hidden="true" />
                </Link>
              </Button>
            }
          >
            <RecentWorkspacesTable
              workspaces={workspaces}
              ownerLabels={ownerLabels}
            />
          </DashboardSection>
        </>
      )}
    </>
  );
}
