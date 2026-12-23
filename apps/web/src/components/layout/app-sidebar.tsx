import { Link } from "react-router-dom";
import { Sparkles } from "lucide-react";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { MainCard } from "@/components/ui/main-card";
import { useLayout } from "@/context/layout-provider";
import { cn } from "@/lib/utils";
import type { UiUser, WorkspaceNavGroup, WorkspaceView } from "@/features/workspace/types";

import { NavGroup } from "./nav-group";
import { NavUser } from "./nav-user";

type AppSidebarProps = {
  user: UiUser;
  accountLabel: string;
  navGroups: WorkspaceNavGroup[];
  activeView: WorkspaceView;
  onChangeView: (view: WorkspaceView) => void;
  onProfile: () => void;
  onLogout: () => Promise<void> | void;
};

/**
 * The drawer, following the Mantis shell: a 60px lockup row on the same
 * measure as the app bar, the grouped navigation, and a promo card above the
 * account row that the template calls `NavCard`.
 *
 * The template's NavCard advertises the paid build. The equivalent here is the
 * one thing a surveyor in this app actually runs out of — credits — so it
 * appears only when the workspace has a billing view to send them to.
 */
export function AppSidebar({
  user,
  accountLabel,
  navGroups,
  activeView,
  onChangeView,
  onProfile,
  onLogout,
}: AppSidebarProps) {
  const { collapsible, variant } = useLayout();
  const { state, isMobile } = useSidebar();
  const folded = state === "collapsed" && !isMobile;
  const hasBilling = navGroups.some((group) =>
    group.items.some((item) => item.view === "billing"),
  );

  return (
    <Sidebar collapsible={collapsible} variant={variant}>
      <SidebarHeader
        className={cn(
          "h-[60px] shrink-0 justify-center gap-0 border-b border-sidebar-border/70 p-0",
          folded ? "items-center" : "px-4",
        )}
      >
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              asChild
              className="h-auto gap-3 rounded-md p-0 hover:bg-transparent data-[active=true]:bg-transparent group-data-[collapsible=icon]:mx-auto group-data-[collapsible=icon]:size-9! group-data-[collapsible=icon]:justify-center"
            >
              <Link to="/workspace" aria-label="SiteSurveyor home">
                <div
                  className={cn(
                    "flex shrink-0 items-center justify-center rounded-lg border border-border bg-[var(--brand-sheet)]",
                    folded ? "size-[35px]" : "size-9",
                  )}
                >
                  <img
                    src="/logo.svg"
                    alt=""
                    aria-hidden="true"
                    className={folded ? "size-[22px]" : "size-5"}
                  />
                </div>
                {folded ? null : (
                  <div className="grid flex-1 text-start text-sm leading-tight">
                    <span className="truncate font-semibold">
                      {user.company || "SiteSurveyor"}
                    </span>
                    <span className="truncate text-xs font-normal text-muted-foreground">
                      {accountLabel}
                    </span>
                  </div>
                )}
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent className="gap-0 pt-2">
        {navGroups.map((group, index) => (
          <NavGroup
            key={`${group.label ?? "group"}-${index}`}
            group={group}
            activeView={activeView}
            onChangeView={onChangeView}
          />
        ))}
      </SidebarContent>

      <SidebarFooter className="gap-3 p-3">
        {/* The NavCard, folded away with the rest of the drawer chrome. */}
        {hasBilling && !folded ? (
          <MainCard className="border border-border bg-secondary" contentClassName="p-4">
            <div className="flex flex-col items-center gap-3 text-center">
              <div className="flex size-10 items-center justify-center rounded-full bg-primary/10 text-primary">
                <Sparkles className="size-5" aria-hidden="true" />
              </div>
              <div>
                <p className="text-sm font-semibold">Workspace credits</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Top up for surveys and assistant runs
                </p>
              </div>
              <SidebarMenuButton
                size="sm"
                onClick={() => onChangeView("billing")}
                className="h-8 w-full justify-center rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-[var(--primary-hover)] hover:text-primary-foreground"
              >
                Billing
              </SidebarMenuButton>
            </div>
          </MainCard>
        ) : null}

        <NavUser user={user} onProfile={onProfile} onLogout={onLogout} />
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  );
}
