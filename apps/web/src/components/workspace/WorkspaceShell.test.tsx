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

function renderShell(
  isProjectFullscreen: boolean,
  activeView: WorkspaceView = "satellite",
) {
  // The header's Sandbox button is a route now, so the shell needs a router.
  return render(
    <MemoryRouter initialEntries={["/workspace"]}>
      <WorkspaceShell
        user={user}
        activeView={activeView}
        navGroups={[]}
        accountLabel="Business account"
        isProjectFullscreen={isProjectFullscreen}
        onChangeView={vi.fn()}
        onLogout={vi.fn()}
      >
        <SidebarProbe />
        <button>Workbench control</button>
      </WorkspaceShell>
    </MemoryRouter>,
  );
}

describe("WorkspaceShell skip navigation", () => {
  it("keeps the skip link and focusable target in fullscreen satellite mode", () => {
    renderShell(true);

    const skipLink = screen.getByRole("link", { name: "Skip to main content" });
    const target = document.getElementById("main-content");

    expect(skipLink).toHaveAttribute("href", "#main-content");
    expect(target).toHaveAttribute("tabindex", "-1");
    expect(screen.queryByTestId("workspace-header")).not.toBeInTheDocument();
    expect(screen.queryByTestId("workspace-sidebar")).not.toBeInTheDocument();

    skipLink.focus();
    expect(skipLink).toHaveFocus();
    target?.focus();
    expect(target).toHaveFocus();
  });

  it("retains normal workspace chrome outside fullscreen mode", () => {
    renderShell(false);

    expect(screen.getByRole("link", { name: "Skip to main content" })).toBeInTheDocument();
    expect(screen.getByTestId("workspace-header")).toBeInTheDocument();
    expect(screen.getByTestId("workspace-sidebar")).toBeInTheDocument();
  });
});

describe("the sidebar while the guided Earth Observation form is open", () => {
  it("is folded on the first render, not folded after it", () => {
    // The stored preference says open; the EO form still owns the fold, so
    // there is no expanded frame to correct -- the flash was that correction.
    document.cookie = "sidebar_state=true; path=/";

    renderShell(false);

    expect(screen.getByTestId("sidebar-state").textContent).toBe("collapsed");
    expect(screen.getByTestId("sidebar-locked").textContent).toBe("true");
    expect(screen.getByTestId("workspace-sidebar")).toBeInTheDocument();
  });

  it("hands the reader their own fold state back on any other view", () => {
    document.cookie = "sidebar_state=true; path=/";

    renderShell(false, "projects");

    expect(screen.getByTestId("sidebar-state").textContent).toBe("expanded");
    expect(screen.getByTestId("sidebar-locked").textContent).toBe("false");
  });
});
