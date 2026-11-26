import BusinessDashboardPage from "../../pages/business/BusinessDashboardPage";
import DispatchPage from "../../pages/business/DispatchPage";
import ProfessionalsPage from "../../pages/business/ProfessionalsPage";
import ProfessionalPortfolioPage from "../../pages/personal/ProfessionalPortfolioPage";
import TeamPage from "../../pages/business/TeamPage";
import SchedulePage from "../../pages/personal/SchedulePage";
import ContactsPage from "../../pages/shared/ContactsPage";
import InvoicesPage from "../../pages/shared/InvoicesPage";
import ReportsPage from "../../pages/shared/ReportsPage";
import NotificationsPage from "../../pages/shared/NotificationsPage";
import ProfileSettingsPage from "../../pages/shared/ProfileSettingsPage";
import QuotesPage from "../../pages/shared/QuotesPage";
import WorkspaceSettingsPage from "../../pages/shared/WorkspaceSettingsPage";
/* eslint-disable react-refresh/only-export-components */
// ^ view registries export render helper functions, not components. Lazy page
// components defined here are only consumed inside this file.
import { lazy, Suspense } from "react";
import type { UiUser, WorkspaceView } from "../workspace/types";
import PageLoader from "@/components/PageLoader.tsx";

// Lazy-load heavy / infrequently-used pages so they do not bloat the shared
// workspace chunk loaded for every view.
const BillingPage = lazy(() => import("../../pages/shared/BillingPage"));
const FileManagerPage = lazy(() => import("../../pages/shared/FileManagerPage"));
const AdminAcademyPage = lazy(() => import("../../pages/admin/AdminAcademyPage"));
const AdminActivityPage = lazy(() => import("../../pages/admin/AdminActivityPage"));
const AdminAuditPage = lazy(() => import("../../pages/admin/AdminAuditPage"));
const AdminBillingPage = lazy(() => import("../../pages/admin/AdminBillingPage"));
const AdminMarketplacePage = lazy(() => import("../../pages/admin/AdminMarketplacePage"));
const AdminOpsPage = lazy(() => import("../../pages/admin/AdminOpsPage"));
const AdminOverviewPage = lazy(() => import("../../pages/admin/AdminOverviewPage"));
const AdminPricingPage = lazy(() => import("../../pages/admin/AdminPricingPage"));
const AdminSettingsPage = lazy(() => import("../../pages/admin/AdminSettingsPage"));
const AdminSurveysPage = lazy(() => import("../../pages/admin/AdminSurveysPage"));
const AdminTransportPage = lazy(() => import("../../pages/admin/AdminTransportPage"));
const AdminUsersPage = lazy(() => import("../../pages/admin/AdminUsersPage"));
const AdminWorkspacesPage = lazy(() => import("../../pages/admin/AdminWorkspacesPage"));

const ProjectHubPage = lazy(() => import("../../pages/shared/ProjectHubPage"));
const TimeTrackingPage = lazy(() => import("../../pages/shared/TimeTrackingPage"));
const AssetManagementPage = lazy(() => import("../../pages/shared/AssetManagementPage"));
const MarketplacePage = lazy(() => import("../../pages/shared/MarketplacePage"));
const AssistantPage = lazy(() => import("../../pages/shared/AssistantPage"));
const TeamChatPage = lazy(() => import("../../pages/shared/TeamChatPage"));
const SatelliteSurveyPage = lazy(
  () => import("../../pages/shared/satellite-survey/index.tsx"),
);

interface BusinessViewRegistryOptions {
  user: UiUser;
  isProjectFullscreen?: boolean;
  onEnterFullscreenProject: () => void;
  onExitFullscreenProject: () => void;
  onNavigate?: (view: string, context?: Record<string, string>) => void;
}

export function renderBusinessView(
  activeView: WorkspaceView,
  options: BusinessViewRegistryOptions,
) {
  const { user, onEnterFullscreenProject, onExitFullscreenProject, onNavigate } = options;

  switch (activeView) {
    case "dashboard":
      return <BusinessDashboardPage userName={user.name} workspaceId={user.workspaceId} onNavigate={onNavigate} />;

    case "assistant":
      return (
        <Suspense fallback={<PageLoader />}>
          <AssistantPage onNavigate={onNavigate} workspaceId={user.workspaceId} />
        </Suspense>
      );

    case "teamChat":
      return (
        <Suspense fallback={<PageLoader />}>
          <TeamChatPage
            workspaceId={user.workspaceId}
            workspaceName={user.company}
            canModerate={user.accountType === "business"}
          />
        </Suspense>
      );

    case "portfolio":
      return <ProfessionalPortfolioPage workspaceId={user.workspaceId} userName={user.name} />;

    case "files":
      return (
        <Suspense fallback={<PageLoader />}>
          <FileManagerPage workspaceId={user.workspaceId} />
        </Suspense>
      );

    case "notifications":
      return <NotificationsPage workspaceId={user.workspaceId} onNavigate={onNavigate} />;

    case "quotes":
      return <QuotesPage workspaceId={user.workspaceId} />;

    case "projects":
      return (
        <Suspense fallback={<PageLoader />}>
          <ProjectHubPage
            userName={user.name}
            workspaceId={user.workspaceId}
            onNavigate={onNavigate}
          />
        </Suspense>
      );

    case "timeTracking":
      return (
        <Suspense fallback={<PageLoader />}>
          <TimeTrackingPage workspaceId={user.workspaceId} />
        </Suspense>
      );

    case "dispatch":
      return <DispatchPage workspaceId={user.workspaceId} />;

    case "assets":
      return (
        <Suspense fallback={<PageLoader />}>
          <AssetManagementPage workspaceId={user.workspaceId} />
        </Suspense>
      );

    case "marketplace":
      return (
        <Suspense fallback={<PageLoader />}>
          <MarketplacePage
            workspaceId={user.workspaceId}
            isPlatformAdmin={user.isPlatformAdmin}
          />
        </Suspense>
      );

    case "professionals":
      return (
        <ProfessionalsPage
          workspaceId={user.workspaceId}
          isPlatformAdmin={user.isPlatformAdmin}
        />
      );

    case "team":
      return <TeamPage workspaceId={user.workspaceId} />;

    case "schedule":
      return <SchedulePage workspaceId={user.workspaceId} />;

    case "billing":
      return (
        <Suspense fallback={<PageLoader />}>
          <BillingPage
            workspaceId={user.workspaceId}
            isPlatformAdmin={user.isPlatformAdmin}
            onNavigate={onNavigate}
          />
        </Suspense>
      );

    case "contacts":
      return <ContactsPage workspaceId={user.workspaceId} />;

    case "settings":
      return <WorkspaceSettingsPage workspaceId={user.workspaceId} isPlatformAdmin={user.isPlatformAdmin} onNavigate={onNavigate} />;

    case "satellite":
      return (
        <Suspense fallback={<PageLoader />}>
          <SatelliteSurveyPage
            workspaceId={user.workspaceId}
            onNavigate={onNavigate}
            onEnterFullscreen={onEnterFullscreenProject}
            onExitFullscreen={onExitFullscreenProject}
            isFullscreen={options.isProjectFullscreen}
          />
        </Suspense>
      );

    case "invoices":
      return <InvoicesPage workspaceId={user.workspaceId} />;

    case "reports":
      return <ReportsPage workspaceId={user.workspaceId} onNavigate={onNavigate} />;

    case "admin_academy":
      return (
        <Suspense fallback={<PageLoader />}>
          <AdminAcademyPage isPlatformAdmin={user.isPlatformAdmin} />
        </Suspense>
      );

    case "admin_overview":
      return (
        <Suspense fallback={<PageLoader />}>
          <AdminOverviewPage isPlatformAdmin={user.isPlatformAdmin} />
        </Suspense>
      );

    case "admin_pricing":
      return (
        <Suspense fallback={<PageLoader />}>
          <AdminPricingPage isPlatformAdmin={user.isPlatformAdmin} />
        </Suspense>
      );

    case "admin_activity":
      return (
        <Suspense fallback={<PageLoader />}>
          <AdminActivityPage isPlatformAdmin={user.isPlatformAdmin} />
        </Suspense>
      );

    case "admin_users":
      return (
        <Suspense fallback={<PageLoader />}>
          <AdminUsersPage isPlatformAdmin={user.isPlatformAdmin} />
        </Suspense>
      );

    case "admin_workspaces":
      return (
        <Suspense fallback={<PageLoader />}>
          <AdminWorkspacesPage isPlatformAdmin={user.isPlatformAdmin} />
        </Suspense>
      );

    case "admin_billing":
      return (
        <Suspense fallback={<PageLoader />}>
          <AdminBillingPage isPlatformAdmin={user.isPlatformAdmin} />
        </Suspense>
      );

    case "admin_marketplace":
      return (
        <Suspense fallback={<PageLoader />}>
          <AdminMarketplacePage isPlatformAdmin={user.isPlatformAdmin} />
        </Suspense>
      );

    case "admin_surveys":
      return (
        <Suspense fallback={<PageLoader />}>
          <AdminSurveysPage isPlatformAdmin={user.isPlatformAdmin} />
        </Suspense>
      );

    case "admin_transport":
      return (
        <Suspense fallback={<PageLoader />}>
          <AdminTransportPage isPlatformAdmin={user.isPlatformAdmin} />
        </Suspense>
      );

    case "admin_settings":
      return (
        <Suspense fallback={<PageLoader />}>
          <AdminSettingsPage isPlatformAdmin={user.isPlatformAdmin} />
        </Suspense>
      );

    case "admin_ops":
      return (
        <Suspense fallback={<PageLoader />}>
          <AdminOpsPage isPlatformAdmin={user.isPlatformAdmin} />
        </Suspense>
      );

    case "admin_audit":
      return (
        <Suspense fallback={<PageLoader />}>
          <AdminAuditPage isPlatformAdmin={user.isPlatformAdmin} />
        </Suspense>
      );

    case "profile":
    default:
      return <ProfileSettingsPage />;
  }
}
