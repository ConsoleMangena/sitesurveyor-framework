import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import WorkspaceShell from "./WorkspaceShell";
import { useSidebar } from "@/components/ui/sidebar";
import type { UiUser, WorkspaceView } from "@/features/workspace/types";

vi.mock("@/components/config-drawer", () => ({ ConfigDrawer: () => null }));
vi.mock("@/components/layout/app-sidebar", () => ({
  AppSidebar: () => <aside data-testid="workspace-sidebar">Sidebar</aside>,
}));
vi.mock("@/components/layout/header", () => ({
  Header: ({ children }: { children: ReactNode }) => <header data-testid="workspace-header">{children}</header>,
}));
vi.mock("@/components/layout/search", () => ({ Search: () => null }));
vi.mock("@/components/theme/ThemeToggle", () => ({ ThemeToggle: () => null }));
vi.mock("@/components/profile-dropdown", () => ({ ProfileDropdown: () => null }));
vi.mock("@/components/workspace/WorkspaceNotifications", () => ({ WorkspaceNotifications: () => null }));
vi.mock("@/components/workspace/WorkspaceCredits", () => ({ WorkspaceCredits: () => null }));
vi.mock("@/features/workbench/WorkbenchLauncher", () => ({ default: () => null }));
vi.mock("@/context/layout-provider", () => ({
  LayoutProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/context/search-provider", () => ({
  SearchProvider: ({ children }: { children: ReactNode }) => children,
}));

const user: UiUser = {
  id: "user",
  workspaceId: "workspace",
  name: "Surveyor",
  email: "surveyor@example.com",
  company: "Survey",
  accountType: "business",
  signupAccountType: "business",
  isPlatformAdmin: false,
};

/** Reports the sidebar state the shell handed its pages. */
function SidebarProbe() {
  const { state, locked } = useSidebar();
  return (
    <>
      <p data-testid="sidebar-state">{state}</p>
      <p data-testid="sidebar-locked">{String(locked)}</p>
    </>
  );
}

function renderShell(activeView: WorkspaceView = "dashboard") {
  return render(
    <MemoryRouter initialEntries={["/workspace"]}>
      <WorkspaceShell
        user={user}
        activeView={activeView}
        navGroups={[]}
        accountLabel="Business account"
        onChangeView={vi.fn()}
        onLogout={vi.fn()}
      >
        <SidebarProbe />
      </WorkspaceShell>
    </MemoryRouter>,
  );
}

describe("WorkspaceShell skip navigation", () => {
  it("keeps the skip link, header and sidebar on every view", () => {
    renderShell("projects");

    const skipLink = screen.getByRole("link", { name: "Skip to main content" });
    const target = document.getElementById("main-content");

    expect(skipLink).toHaveAttribute("href", "#main-content");
    expect(target).toHaveAttribute("tabindex", "-1");
    expect(screen.getByTestId("workspace-header")).toBeInTheDocument();
    expect(screen.getByTestId("workspace-sidebar")).toBeInTheDocument();

    skipLink.focus();
    expect(skipLink).toHaveFocus();
    target?.focus();
    expect(target).toHaveFocus();
  });
});

describe("the workspace sidebar", () => {
  it("opens expanded when the stored preference says so", () => {
    document.cookie = "sidebar_state=true; path=/";

    renderShell();

    expect(screen.getByTestId("sidebar-state").textContent).toBe("expanded");
    expect(screen.getByTestId("sidebar-locked").textContent).toBe("false");
  });

  it("opens folded when the stored preference says so", () => {
    document.cookie = "sidebar_state=false; path=/";

    renderShell();

    expect(screen.getByTestId("sidebar-state").textContent).toBe("collapsed");
  });
});
