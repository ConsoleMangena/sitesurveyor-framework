import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import WorkspaceSettingsPage from "./WorkspaceSettingsPage.tsx";

vi.mock("../../lib/hooks/useDatabaseStats.ts", () => ({
  useDatabaseStats: () => ({ totalSizeGB: 0, tablesSizeGB: 0, loading: false, error: null }),
}));

vi.mock("../../lib/hooks/useWorkspaceStorage.ts", () => ({
  useWorkspaceStorage: () => ({
    usedBytes: 100 * 1024 * 1024,
    fileCount: 4,
    limitMb: 20480,
    usedMb: 100,
    percent: 10,
    baseLimitMb: 10240,
    purchasedStorageMb: 10240,
    expiringStorageMb: 10240,
    nextStorageExpiration: "2027-02-01T00:00:00Z",
    overQuota: false,
    uploadAllowed: true,
    loading: false,
    error: null,
    reload: vi.fn(),
  }),
}));

vi.mock("../../lib/repositories/pesepay.ts", () => ({
  getPesepayWallet: vi.fn(),
  initiateWalletDeposit: vi.fn(),
  listPesepayTransactions: vi.fn(),
  listStoragePurchases: vi.fn(),
  verifyWalletDeposit: vi.fn(),
}));

vi.mock("../../lib/repositories/workspaceSettings.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/repositories/workspaceSettings.ts")>()),
  getWorkspaceSettings: vi.fn(async () => ({
    workspace_id: "workspace-1",
    default_currency: "USD",
    timezone: "Africa/Harare",
    country_code: "ZW",
    settings: {
      allow_team_invites: true,
      require_admin_approval: false,
      notify_email: true,
      notify_project_updates: true,
    },
    created_at: "2026-10-01T00:00:00Z",
    updated_at: "2026-10-01T00:00:00Z",
  })),
  setWorkspacePreference: vi.fn(async (_workspaceId: string, key: string, value: boolean) => ({
    settings: { [key]: value },
  })),
  updateWorkspaceSettings: vi.fn(async (_workspaceId: string, patch: object) => patch),
}));

vi.mock("../../lib/repositories/workspaces.ts", () => ({
  getMyWorkspaceMembership: vi.fn(async () => ({ role: "owner", status: "active" })),
}));

function renderSettings(entry = "/?view=settings", onNavigate = vi.fn()) {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <WorkspaceSettingsPage workspaceId="workspace-1" onNavigate={onNavigate} />
    </MemoryRouter>,
  );
  return onNavigate;
}

/** Sections now live in tabs; open the one the assertion needs. */
async function openTab(name: string | RegExp) {
  await userEvent.click(await screen.findByRole("tab", { name }));
}

describe("WorkspaceSettingsPage billing placement", () => {
  it("does not host the prepaid balance top-up any more", async () => {
    renderSettings();
    await openTab("Storage & data");
    await screen.findByText("How this quota is built");
    expect(screen.queryByRole("button", { name: "Add funds by card" })).not.toBeInTheDocument();

    render(
      <MemoryRouter initialEntries={["/?view=settings"]}>
        <WorkspaceSettingsPage workspaceId="workspace-1" isPlatformAdmin />
      </MemoryRouter>,
    );
    expect(await screen.findByText("System Settings")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add funds by card" })).not.toBeInTheDocument();
  });
});

describe("WorkspaceSettingsPage storage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("splits the quota into base allowance and purchased storage", async () => {
    renderSettings();
    await openTab("Storage & data");

    expect(await screen.findByText(/Base quota 10240 MB/)).toBeInTheDocument();
    expect(screen.getByText(/10240 MB of purchased add-ons/)).toBeInTheDocument();
    expect(screen.getByText(/expires .*2027/)).toBeInTheDocument();
  });

  it("sends storage purchases to Billing instead of checking out here", async () => {
    const onNavigate = renderSettings();
    await openTab("Storage & data");
    await screen.findByText("How this quota is built");

    await userEvent.click(screen.getByRole("button", { name: "Buy storage" }));
    await userEvent.click(screen.getByRole("button", { name: "Add storage" }));

    expect(onNavigate).toHaveBeenCalledWith("billing");
    expect(screen.queryByRole("button", { name: /^Buy 10 GB/ })).not.toBeInTheDocument();
  });
});
