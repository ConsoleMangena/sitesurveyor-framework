import { useMemo } from "react";

import { ConfigDrawer } from "@/components/config-drawer";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { Footer } from "@/components/layout/footer";
import { Header } from "@/components/layout/header";
import { Main } from "@/components/layout/main";
import { Search } from "@/components/layout/search";
import { SkipToMain } from "@/components/layout/skip-to-main";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { ProfileDropdown } from "@/components/profile-dropdown";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { WorkspaceNotifications } from "@/components/workspace/WorkspaceNotifications";
import { WorkspaceCredits } from "@/components/workspace/WorkspaceCredits";
import SessionExpiredBanner from "@/components/SessionExpiredBanner";
import { LayoutProvider } from "@/context/layout-provider";
import { SearchProvider } from "@/context/search-provider";
import type {
  UiUser,
  WorkspaceNavGroup,
  WorkspaceView,
} from "@/features/workspace/types";
import { getCookie } from "@/lib/cookies";

interface WorkspaceShellProps {
  user: UiUser;
  activeView: WorkspaceView;
  navGroups: WorkspaceNavGroup[];
  accountLabel: string;
  /** Shown below the top bar (e.g. pending platform operator grant). */
  noticeBanner?: React.ReactNode;
  onChangeView: (view: WorkspaceView) => void;
  onLogout: () => Promise<void> | void;
  children: React.ReactNode;
}

export default function WorkspaceShell({
  user,
  activeView,
  navGroups = [],
  accountLabel,
  noticeBanner,
  onChangeView,
  onLogout,
  children,
}: WorkspaceShellProps) {
  // Read once on mount: the sidebar primitive owns the cookie afterwards.
  const defaultSidebarOpen = useMemo(
    () => getCookie("sidebar_state") !== "false",
    [],
  );

  // Keep ONE stable tree for both modes: swapping the whole return between a
  // bare `<main>` and the sidebar layout changed the root element type, which
  // made React unmount and remount `children`. That wiped ProjectHubPage's
  // `activeProjectId` state (its localStorage write effect never ran), so
  // "Open Project" always dropped the user back on the project list. Only the
  // chrome is toggled in place now — `children` never changes position.
  return (
    <SearchProvider
      navGroups={navGroups}
      activeView={activeView}
      onChangeView={onChangeView}
    >
      <LayoutProvider>
        <SidebarProvider
          defaultOpen={defaultSidebarOpen}
          className="bg-background"
        >
          <SkipToMain />
          <AppSidebar
            user={user}
            accountLabel={accountLabel}
            navGroups={navGroups}
            activeView={activeView}
            onChangeView={onChangeView}
            onProfile={() => onChangeView("profile")}
            onLogout={onLogout}
          />

          <SidebarInset
            className="flex h-svh flex-col overflow-hidden @container/content"
          >
            <Header fixed>
              <Search />
              <div className="ms-auto flex items-center gap-1 sm:gap-1.5 shrink-0">
                <WorkspaceCredits
                  workspaceId={user.workspaceId}
                  onChangeView={onChangeView}
                />
                <ThemeToggle />
                <WorkspaceNotifications
                  workspaceId={user.workspaceId}
                  onChangeView={onChangeView}
                />
                <ConfigDrawer />
                <ProfileDropdown
                  user={user}
                  onChangeView={onChangeView}
                  onLogout={onLogout}
                />
              </div>
            </Header>

            {/* Chrome-level notices sit under the header and push the page
                down, so a stale session never covers the page. Both render
                null when they have nothing to say, which is why the row is
                hidden when empty. */}
            <div className="shrink-0 space-y-2 px-4 pt-2 empty:hidden">
              <SessionExpiredBanner />
              {noticeBanner}
            </div>

            {/* The content column owns the page gutters, the scroll
                containment and the mobile safe-area fallback — the same
                contract the pre-sidebar shell had. It paints on the canvas
                rather than on paper, so every bordered card inside it reads as
                a sheet on a surface; `flex-col` is what lets the footer sit at
                the end of a short page instead of floating mid-column. */}
            <Main
              fluid
              className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-canvas px-4 pt-4 pb-[max(3.5rem,env(safe-area-inset-bottom,0px))] sm:px-6 sm:pt-6 lg:px-8 lg:pt-8 lg:pb-8"
            >
              {children}
              <Footer />
            </Main>
          </SidebarInset>
        </SidebarProvider>
      </LayoutProvider>
    </SearchProvider>
  );
}
