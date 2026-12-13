import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import WorkspaceShell from "./WorkspaceShell";
import type { UiUser } from "@/features/workspace/types";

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

function renderShell(isProjectFullscreen: boolean) {
  // The header's Sandbox button is a route now, so the shell needs a router.
  return render(
    <MemoryRouter initialEntries={["/workspace"]}>
      <WorkspaceShell
        user={user}
        activeView="satellite"
        navGroups={[]}
        accountLabel="Business account"
        isProjectFullscreen={isProjectFullscreen}
        onChangeView={vi.fn()}
        onLogout={vi.fn()}
      >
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
