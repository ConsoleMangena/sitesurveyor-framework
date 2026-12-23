import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import BillingPage from "./BillingPage.tsx";
import WorkspaceSettingsPage from "./WorkspaceSettingsPage.tsx";
import { canOpenSandbox } from "../../features/workbench/openSandbox.ts";
import { useWorkspaceStorage } from "../../lib/hooks/useWorkspaceStorage.ts";
import type { WorkspaceStorage } from "../../lib/hooks/useWorkspaceStorage.ts";
import { estimateUsdcTransferFee } from "../../features/phantom/payments/phantomPay.ts";
import { useSiteSurveyorWallet } from "../../features/phantom/hooks/useSiteSurveyorWallet.ts";
import { useSolanaBalances } from "../../features/phantom/hooks/useSolanaBalances.ts";
import { listInvoices } from "../../lib/repositories/invoices.ts";
import { listPayments } from "../../lib/repositories/payments.ts";
import { listPaymentMethods } from "../../lib/repositories/paymentMethods.ts";
import {
  getPesepayWallet,
  getWorkspaceBillingOverview,
  listPesepayTransactions,
} from "../../lib/repositories/pesepay.ts";
import type { PesepayWalletRow } from "../../lib/repositories/pesepay.ts";
import { getMyWorkspaceMembership } from "../../lib/repositories/workspaces.ts";
import type { WorkspaceMemberRow } from "../../lib/repositories/workspaces.ts";

/**
 * The shared "account surface": a section rail (`ss-rail`) plus `MainCard`
 * panels, which Settings and Billing were both rebuilt onto.
 *
 * These tests pin that structure rather than the wording of any one section.
 * A future edit that puts a page back on shadcn `Card`, drops the rail, or
 * re-introduces a duplicated over-quota block has to fail here first.
 */

vi.mock("../../features/workbench/openSandbox.ts", () => ({
  canOpenSandbox: vi.fn(),
  openSandbox: vi.fn(async () => null),
  sandboxIsOpen: vi.fn(async () => null),
}));

vi.mock("../../lib/hooks/useDatabaseStats.ts", () => ({
  useDatabaseStats: () => ({ totalSizeGB: 0, tablesSizeGB: 0, loading: false, error: null }),
}));

vi.mock("../../lib/hooks/useWorkspaceStorage.ts", () => ({
  useWorkspaceStorage: vi.fn(),
}));

vi.mock("../../lib/repositories/pesepay.ts", () => ({
  getPesepayWallet: vi.fn(),
  getWorkspaceBillingOverview: vi.fn(),
  initiatePesepayCheckout: vi.fn(),
  initiateWalletDeposit: vi.fn(),
  listPesepayTransactions: vi.fn(),
  listStoragePurchases: vi.fn(),
  payInvoiceWithBalance: vi.fn(),
  recordTransactionRefund: vi.fn(),
  verifyInvoice: vi.fn(),
  verifyOrder: vi.fn(),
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
  getMyWorkspaceMembership: vi.fn(),
}));

vi.mock("../../lib/repositories/invoices.ts", () => ({
  listInvoices: vi.fn(),
}));

vi.mock("../../lib/repositories/payments.ts", () => ({
  createPayment: vi.fn(),
  listPayments: vi.fn(),
}));

vi.mock("../../lib/repositories/paymentMethods.ts", () => ({
  listPaymentMethods: vi.fn(),
  deletePaymentMethod: vi.fn(),
  setDefaultPaymentMethod: vi.fn(),
}));

vi.mock("../../features/phantom/hooks/useSiteSurveyorWallet.ts", () => ({
  useSiteSurveyorWallet: vi.fn(),
}));

vi.mock("../../features/phantom/hooks/useSolanaBalances.ts", () => ({
  useSolanaBalances: vi.fn(),
}));

vi.mock("../../features/phantom/payments/phantomPay.ts", () => ({
  payInvoiceWithUsdc: vi.fn(),
  estimateUsdcTransferFee: vi.fn(),
}));

vi.mock("../../features/phantom/components/WalletMethodsCard.tsx", () => ({
  default: () => null,
}));

// The real adapter opens a Solana Connection at module load, which the test
// websocket stub rejects.
vi.mock("../../features/phantom/lib/customWalletAdapter.ts", () => ({
  CUSTOM_WALLET_NAME: "SiteSurveyor Wallet",
  customWalletAdapter: {},
}));

function storage(patch: Partial<WorkspaceStorage> = {}): ReturnType<typeof useWorkspaceStorage> {
  return {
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
    ...patch,
  };
}

function pesepayWallet(balance: number): PesepayWalletRow {
  return {
    id: "wallet-1",
    workspace_id: "ws-1",
    user_id: "user-1",
    currency_code: "USD",
    balance,
    created_at: "2026-10-31T09:00:00Z",
    updated_at: "2026-10-31T09:00:00Z",
  };
}

const membership = { role: "owner" } as unknown as WorkspaceMemberRow;

function renderSettings() {
  return render(
    <MemoryRouter initialEntries={["/?view=settings"]}>
      <WorkspaceSettingsPage workspaceId="workspace-1" />
    </MemoryRouter>,
  );
}

function renderBilling() {
  const onNavigate = vi.fn();
  render(
    <MemoryRouter initialEntries={["/?view=billing"]}>
      <BillingPage workspaceId="ws-1" onNavigate={onNavigate} />
    </MemoryRouter>,
  );
  return { onNavigate };
}

/** The rail is tabs on Settings; open the one the assertion needs. */
async function openSettingsTab(name: string | RegExp) {
  await userEvent.click(await screen.findByRole("tab", { name }));
}

function sectionButtons(nav: HTMLElement) {
  return within(nav).getAllByRole("button");
}

function currentSection(nav: HTMLElement) {
  return sectionButtons(nav).filter(
    (button) => button.getAttribute("aria-current") === "true",
  );
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(canOpenSandbox).mockReturnValue(false);
  vi.mocked(useWorkspaceStorage).mockReturnValue(storage());
  vi.mocked(getMyWorkspaceMembership).mockResolvedValue(membership);
  vi.mocked(listInvoices).mockResolvedValue([]);
  vi.mocked(listPayments).mockResolvedValue([]);
  vi.mocked(listPaymentMethods).mockResolvedValue([]);
  vi.mocked(listPesepayTransactions).mockResolvedValue([]);
  vi.mocked(getWorkspaceBillingOverview).mockResolvedValue(null);
  vi.mocked(getPesepayWallet).mockResolvedValue(pesepayWallet(25));
  vi.mocked(estimateUsdcTransferFee).mockResolvedValue(0.000005);
  vi.mocked(useSiteSurveyorWallet).mockReturnValue({
    address: null,
    installed: false,
    wallet: null,
    publicKey: null,
    sendTransaction: vi.fn(),
  } as unknown as ReturnType<typeof useSiteSurveyorWallet>);
  vi.mocked(useSolanaBalances).mockReturnValue({
    sol: 0.42,
    usdc: 120,
    loading: false,
    error: null,
    refresh: vi.fn(),
  });
});

describe("WorkspaceSettingsPage section rail", () => {
  it("keeps the sections in a vertical tablist on the rail", async () => {
    renderSettings();

    const rail = await screen.findByRole("tablist");
    expect(rail).toHaveAttribute("aria-orientation", "vertical");
    expect(rail).toHaveClass("ss-rail");
  });

  it("lists the three sections a browser can open, each as a rail item", async () => {
    renderSettings();

    const tabs = await screen.findAllByRole("tab");
    expect(tabs).toHaveLength(3);
    expect(tabs.map((tab) => (tab.textContent ?? "").trim())).toEqual([
      "General",
      "Secrets",
      "Storage & data",
    ]);
    for (const tab of tabs) {
      expect(tab).toHaveClass("ss-rail-item");
    }
  });

  it("adds the Sandbox section when the desktop shell can open the sandbox", async () => {
    vi.mocked(canOpenSandbox).mockReturnValue(true);
    renderSettings();

    const tabs = await screen.findAllByRole("tab");
    expect(tabs).toHaveLength(4);
    expect(tabs.map((tab) => (tab.textContent ?? "").trim())).toEqual([
      "General",
      "Secrets",
      "Storage & data",
      "Sandbox",
    ]);
  });

  it("marks the open section as selected and moves the mark with the click", async () => {
    renderSettings();

    expect(await screen.findByRole("tab", { name: "General" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: "Secrets" })).toHaveAttribute(
      "aria-selected",
      "false",
    );

    await openSettingsTab("Secrets");

    expect(screen.getByRole("tab", { name: "Secrets" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: "General" })).toHaveAttribute(
      "aria-selected",
      "false",
    );
  });
});

describe("WorkspaceSettingsPage panels", () => {
  it("draws every panel as a main card, with no shadcn Card left on the page", async () => {
    const { container } = renderSettings();
    await screen.findByRole("tablist");

    for (const title of ["Workspace preferences", "Team", "Notifications", "Invite & earn"]) {
      const panel = screen.getByText(title).closest('[data-slot="main-card"]');
      expect(panel).not.toBeNull();
    }

    expect(container.querySelectorAll('[data-slot="main-card"]')).toHaveLength(4);
    expect(container.querySelectorAll('[data-slot="card"]')).toHaveLength(0);

    await openSettingsTab("Storage & data");
    expect(await screen.findByText("Data export")).toBeInTheDocument();
    expect(
      screen.getByText("Data export").closest('[data-slot="main-card"]'),
    ).not.toBeNull();
    expect(container.querySelectorAll('[data-slot="card"]')).toHaveLength(0);
  });

  it("builds the storage quota meter as a progressbar", async () => {
    renderSettings();
    await openSettingsTab("Storage & data");

    const meter = await screen.findByRole("progressbar", {
      name: "Workspace storage used",
    });
    expect(meter).toHaveClass("ss-progress");
    expect(meter).toHaveAttribute("aria-valuenow", "10");
    // 10% of the quota is nowhere near the limit, so no banner is due.
    expect(screen.queryByText("Over quota")).not.toBeInTheDocument();
  });

  it("shows the over-quota notice at most once when the workspace is over quota", async () => {
    vi.mocked(useWorkspaceStorage).mockReturnValue(
      storage({ overQuota: true, percent: 97 }),
    );
    renderSettings();
    await openSettingsTab("Storage & data");
    await screen.findByText("How this quota is built");

    expect(screen.getAllByText("Over quota")).toHaveLength(1);
    expect(screen.getAllByText(/Existing files stay available/)).toHaveLength(1);
    expect(
      screen.getByRole("progressbar", { name: "Workspace storage used" }),
    ).toHaveAttribute("aria-valuenow", "97");
  });
});

describe("BillingPage section rail", () => {
  it("gives the billing sections the same rail as a labelled navigation", async () => {
    renderBilling();

    const nav = await screen.findByRole("navigation", { name: "Billing sections" });
    expect(nav).toHaveClass("ss-rail", "ss-rail--stack");
  });

  it("keeps aria-current on exactly one section and follows the click", async () => {
    renderBilling();

    const nav = await screen.findByRole("navigation", { name: "Billing sections" });
    expect(currentSection(nav)).toHaveLength(1);
    expect(currentSection(nav)[0]).toHaveTextContent("Overview");

    await userEvent.click(within(nav).getByRole("button", { name: "Transactions" }));

    await waitFor(() =>
      expect(
        within(nav).getByRole("button", { name: "Transactions" }),
      ).toHaveAttribute("aria-current", "true"),
    );
    expect(currentSection(nav)).toHaveLength(1);
    expect(currentSection(nav)[0]).toHaveTextContent("Transactions");
    expect(
      within(nav).getByRole("button", { name: "Overview" }),
    ).not.toHaveAttribute("aria-current");
  });

  it("renders the invoice payment history as a main card", async () => {
    renderBilling();

    const nav = await screen.findByRole("navigation", { name: "Billing sections" });
    await userEvent.click(within(nav).getByRole("button", { name: "Transactions" }));

    const title = await screen.findByText("Invoice payment history");
    expect(title.closest('[data-slot="main-card"]')).not.toBeNull();
  });
});
