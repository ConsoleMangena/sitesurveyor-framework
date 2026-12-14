import { useMemo } from "react";

import { ConfigDrawer } from "@/components/config-drawer";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { Header } from "@/components/layout/header";
import { Main } from "@/components/layout/main";
import { Search } from "@/components/layout/search";
import { SkipToMain } from "@/components/layout/skip-to-main";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { ProfileDropdown } from "@/components/profile-dropdown";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { WorkspaceNotifications } from "@/components/workspace/WorkspaceNotifications";
import { WorkspaceCredits } from "@/components/workspace/WorkspaceCredits";
import WorkbenchLauncher from "@/features/workbench/WorkbenchLauncher";
import { LayoutProvider } from "@/context/layout-provider";
import { SearchProvider } from "@/context/search-provider";
import type {
  UiUser,
  WorkspaceNavGroup,
  WorkspaceView,
} from "@/features/workspace/types";
import { getCookie } from "@/lib/cookies";
import { cn } from "@/lib/utils";

interface WorkspaceShellProps {
  user: UiUser;
  activeView: WorkspaceView;
  navGroups: WorkspaceNavGroup[];
  accountLabel: string;
  /** Shown below the top bar (e.g. pending platform operator grant). */
  noticeBanner?: React.ReactNode;
  isProjectFullscreen?: boolean;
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
  isProjectFullscreen = false,
  onChangeView,
  onLogout,
  children,
}: WorkspaceShellProps) {
  // Only the satellite survey workbench goes fullscreen; a project always keeps
  // the workspace sidebar, header and frame.
  const shouldHideGlobalChrome = activeView === "satellite" && isProjectFullscreen;

  // The guided Earth Observation form is a form, not a browse-and-jump page:
  // the sidebar is folded and immovable while it is open. Locking beats the
  // old fold-on-mount effect, which let the sidebar paint expanded for a frame
  // and then snapped shut -- and snapped again whenever anything re-opened it.
  const sidebarLocked = activeView === "satellite";

  // Read once on mount: the sidebar primitive owns the cookie afterwards. A
  // locked sidebar ignores the cookie so the first paint is already folded.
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
          defaultOpen={sidebarLocked ? false : defaultSidebarOpen}
          locked={sidebarLocked}
          className={cn(
            "bg-background",
            // Fullscreen project mode: the shell owns the viewport so the
            // page below can size and scroll itself.
            shouldHideGlobalChrome && "h-dvh min-h-0 overflow-hidden",
          )}
        >
          <SkipToMain />
          {shouldHideGlobalChrome ? null : (
            <AppSidebar
              user={user}
              accountLabel={accountLabel}
              navGroups={navGroups}
              activeView={activeView}
              onChangeView={onChangeView}
              onProfile={() => onChangeView("profile")}
              onLogout={onLogout}
            />
          )}

          <SidebarInset
            className={cn(
              "flex h-svh flex-col overflow-hidden @container/content",
              shouldHideGlobalChrome && "min-h-0 h-full",
            )}
          >
            {shouldHideGlobalChrome ? null : (
              <Header fixed>
                <Search />
                <div className="ms-auto flex items-center gap-1 sm:gap-1.5 shrink-0">
                  {/* Renders nothing outside the desktop shell, which is the
                      only host where the Sandbox runs. */}
                  <WorkbenchLauncher />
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
            )}

            {noticeBanner && !shouldHideGlobalChrome ? (
              <div className="shrink-0 px-4 pt-2">{noticeBanner}</div>
            ) : null}

            {/* The content column owns the page gutters, the scroll
                containment and the mobile safe-area fallback — the same
                contract the pre-sidebar shell had. */}
            <Main
              fluid
              className={cn(
                "min-h-0 min-w-0 flex-1 bg-background",
                shouldHideGlobalChrome
                  ? "overflow-hidden"
                  : "overflow-y-auto px-4 pt-4 pb-[max(3.5rem,env(safe-area-inset-bottom,0px))] sm:px-6 sm:pt-6 lg:px-8 lg:pt-8 lg:pb-16",
              )}
            >
              {children}
            </Main>
          </SidebarInset>
        </SidebarProvider>
      </LayoutProvider>
    </SearchProvider>
  );
}
