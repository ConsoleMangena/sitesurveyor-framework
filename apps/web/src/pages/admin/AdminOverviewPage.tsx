import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, GraduationCap } from "lucide-react";

import ErrorNotice from "@/components/errors/ErrorNotice";
import { useAsyncAction } from "../../hooks/useAsyncAction";
import { AdminPlatformDashboard } from "@/features/admin/dashboard/admin-platform-dashboard";
import { DatabaseStorageCard } from "@/components/dashboard/DatabaseStorageCard";
import { ProfessionalPortfolioCard } from "@/features/personal/components/ProfessionalPortfolioCard";
import { Button } from "@/components/ui/button";
import {
  countProfiles,
  listAllMarketplaceListings,
  listAllProfessionals,
  listAuditLogs,
  listProfilesSummary,
  listWorkspaces,
  type AuditLogEntry,
  type WorkspaceRowAdmin,
} from "@/lib/repositories/adminPlatform";
import {
  adminAcademyStats,
  type AdminAcademyStats,
} from "@/lib/repositories/academyCourses";

interface AdminOverviewPageProps {
  isPlatformAdmin: boolean;
  workspaceId?: string;
  userName?: string;
}

export default function AdminOverviewPage({
  isPlatformAdmin,
  workspaceId,
  userName,
}: AdminOverviewPageProps) {
  const [rows, setRows] = useState<WorkspaceRowAdmin[]>([]);
  const [userCount, setUserCount] = useState<number | null>(null);
  const [ownerLabels, setOwnerLabels] = useState<Map<string, string>>(new Map());
  const [lastRefreshed, setLastRefreshed] = useState<Date | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [academyStats, setAcademyStats] = useState<AdminAcademyStats | null>(null);
  const [listingsCount, setListingsCount] = useState<number | null>(null);
  const [professionalsCount, setProfessionalsCount] = useState<number | null>(null);
  const [recentActivity, setRecentActivity] = useState<AuditLogEntry[]>([]);
  const [activityActorLabels, setActivityActorLabels] = useState<Map<string, string>>(new Map());

  const load = useCallback(async () => {
    if (!isPlatformAdmin) return;
    setLoading(true);
    setError(null);
    try {
      // Core numbers fail the page; the extra panels degrade to "—" instead.
      const [ws, profiles, academy, listings, professionals, activity] = await Promise.all([
        listWorkspaces(),
        countProfiles(),
        adminAcademyStats().catch(() => null),
        listAllMarketplaceListings().catch(() => null),
        listAllProfessionals().catch(() => null),
        listAuditLogs({ limit: 8 }).catch(() => [] as AuditLogEntry[]),
      ]);
      setRows(ws);
      setUserCount(profiles);
      setAcademyStats(academy);
      setListingsCount(listings ? listings.filter((l) => l.is_global).length : null);
      setProfessionalsCount(professionals ? professionals.filter((p) => p.is_global).length : null);
      setRecentActivity(activity);
      setLastRefreshed(new Date());
      const ownerIds = ws.map((r) => r.owner_user_id);
      const actorIds = activity
        .map((ev) => ev.actor_user_id)
        .filter((id): id is string => Boolean(id));
      const labelIds = [...new Set([...ownerIds, ...actorIds])];
      if (labelIds.length > 0) {
        const labels = await listProfilesSummary(labelIds);
        setOwnerLabels(new Map([...ownerIds].map((id) => [id, labels.get(id) ?? ""])));
        setActivityActorLabels(labels);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load platform data.");
    } finally {
      setLoading(false);
    }
  }, [isPlatformAdmin]);

  useAsyncAction(load, [load]);

  if (!isPlatformAdmin) {
    return null;
  }

  return (
    <div className="space-y-4">
      {error ? <ErrorNotice tone="danger">{error}</ErrorNotice> : null}

      <AdminPlatformDashboard
        workspaces={rows}
        userCount={userCount}
        ownerLabels={ownerLabels}
        loading={loading}
        lastRefreshed={lastRefreshed}
        onRefresh={load}
        listingsCount={listingsCount}
        professionalsCount={professionalsCount}
        recentActivity={recentActivity}
        activityActorLabels={activityActorLabels}
        academyStats={academyStats}
      />

      {academyStats ? (
        <section
          aria-label="Academy summary"
          className="flex flex-col gap-3 rounded-lg border bg-card p-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-3">
            <span className="mt-0.5 rounded-md bg-primary/10 p-2 text-primary">
              <GraduationCap className="size-5" aria-hidden="true" />
            </span>
            <div>
              <h2 className="text-sm font-semibold">SiteSurveyor Academy</h2>
              <p className="mt-0.5 text-sm text-muted-foreground">
                {academyStats.courses} courses ({academyStats.courses_published} published,{" "}
                {academyStats.courses_draft} drafts) · {academyStats.learners} learners ·{" "}
                {academyStats.certificates_issued} certificates issued
              </p>
            </div>
          </div>
          <Button asChild variant="outline" size="sm" className="gap-1.5 self-start sm:self-auto">
            <Link to="?view=admin_academy">
              Manage courses <ArrowRight className="size-3.5" aria-hidden="true" />
            </Link>
          </Button>
        </section>
      ) : null}

      {workspaceId ? (
        <div className="space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
            Your Operator Workspace
          </h2>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="lg:col-span-8">
              <ProfessionalPortfolioCard workspaceId={workspaceId} userName={userName} />
            </div>
            <div className="lg:col-span-4">
              <DatabaseStorageCard workspaceId={workspaceId} />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
