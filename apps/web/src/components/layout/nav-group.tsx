import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { NavIcon } from "@/components/workspace/navIcons";
import { cn } from "@/lib/utils";
import type {
  WorkspaceNavGroup,
  WorkspaceView,
} from "@/features/workspace/types";

type NavGroupProps = {
  group: WorkspaceNavGroup;
  activeView: WorkspaceView;
  onChangeView: (view: WorkspaceView) => void;
};

/**
 * One group of the drawer, drawn the way the Mantis shell draws it: a small
 * muted caption, then rows whose selected state is a primary tint under a 2px
 * primary rule on the right edge.
 *
 * The folded drawer is where the two shells differ most, so it is worth
 * spelling out. Mantis drops the rule and the row's horizontal fill entirely
 * and moves the selected state into a 36px rounded square behind the icon,
 * centred in the 60px rail. That is why the icon grows to 20px when folded —
 * alone in the rail it is the whole target, not a bullet beside a label.
 */
export function NavGroup({ group, activeView, onChangeView }: NavGroupProps) {
  const { setOpenMobile } = useSidebar();

  return (
    <SidebarGroup className="px-0 py-1">
      {group.label ? (
        <SidebarGroupLabel className="mb-1 h-auto pl-9 text-xs font-medium text-muted-foreground group-data-[collapsible=icon]:hidden">
          {group.label}
        </SidebarGroupLabel>
      ) : null}
      <SidebarMenu className="gap-0.5 px-2">
        {group.items.map((item) => {
          const isActive = activeView === item.view;

          return (
            <SidebarMenuItem key={item.view}>
              {/* Mantis marks the selected row with a 2px rule pinned to the
                  drawer's inner edge. A real element rather than a pseudo one
                  so it sits above the row's own background. */}
              {isActive ? (
                <span
                  aria-hidden="true"
                  data-nav-active-rule=""
                  className="pointer-events-none absolute inset-y-0 right-0 z-10 w-0.5 rounded-full bg-primary group-data-[collapsible=icon]:hidden"
                />
              ) : null}
              <SidebarMenuButton
                isActive={isActive}
                tooltip={item.label}
                aria-label={item.label}
                onClick={() => {
                  onChangeView(item.view);
                  setOpenMobile(false);
                }}
                className={cn(
                  // Row geometry: Mantis pads a level-1 row 28px from the left
                  // and 8px vertically, at the body size rather than the
                  // app's usual spreadsheet-compact h-8.
                  "group/nav h-auto gap-3 rounded-md py-2 pl-7 pr-2 text-sm font-normal text-sidebar-foreground",
                  "hover:bg-primary/10 hover:text-primary",
                  "data-[active=true]:bg-primary/10 data-[active=true]:font-medium data-[active=true]:text-primary",
                  // Folded: a centred 36px square, the icon at 20px, nothing
                  // else — the row's fill and rule both disappear.
                  "group-data-[collapsible=icon]:mx-auto group-data-[collapsible=icon]:size-9! group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:rounded-xl group-data-[collapsible=icon]:p-0!",
                  "group-data-[collapsible=icon]:hover:bg-secondary group-data-[collapsible=icon]:data-[active=true]:bg-primary/10",
                  "[&>svg]:size-4 group-data-[collapsible=icon]:[&>svg]:size-5",
                )}
              >
                <NavIcon icon={item.icon} />
                <span className="truncate group-data-[collapsible=icon]:hidden">
                  {item.label}
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </SidebarGroup>
  );
}
