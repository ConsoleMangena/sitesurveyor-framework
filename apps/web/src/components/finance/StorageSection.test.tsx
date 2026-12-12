import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import StorageSection from "./StorageSection.tsx";
import { listStoragePurchases } from "../../lib/repositories/pesepay.ts";
import { getWorkspaceStorageUsage } from "../../lib/repositories/attachments.ts";
import type { StoragePurchaseRow } from "../../lib/repositories/pesepay.ts";
import type { StorageUsage } from "../../lib/repositories/attachments.ts";

// The purchases table that used to be duplicated in workspace settings lives
// here now, beside the quota it counts against.
vi.mock("../../lib/repositories/pesepay.ts", () => ({
  listStoragePurchases: vi.fn(),
  listBillingPackages: vi.fn(async () => []),
  initiatePackageCheckout: vi.fn(),
  payPackageWithBalance: vi.fn(),
}));

vi.mock("../../lib/repositories/attachments.ts", () => ({
  getWorkspaceStorageUsage: vi.fn(),
}));

const usage: StorageUsage = {
  used_bytes: 100 * 1024 * 1024,
  file_count: 4,
  limit_mb: 20480,
  used_mb: 100,
  percent: 10,
  base_limit_mb: 10240,
  purchased_storage_mb: 10240,
  expiring_storage_mb: 10240,
  next_storage_expiration: "2027-02-01T00:00:00Z",
  over_quota: false,
  upload_allowed: true,
};

const timedPurchase: StoragePurchaseRow = {
  id: "purchase-1",
  workspace_id: "workspace-1",
  purchased_by: "user-1",
  plan_id: "storage-10gb",
  storage_mb: 10240,
  amount: 5,
  currency_code: "USD",
  payment_method: "balance",
  starts_at: "2026-10-31T10:10:00Z",
  expires_at: "2027-02-01T00:00:00Z",
  included_in_base_quota: false,
  created_at: "2026-10-31T10:10:00Z",
  paid_at: "2026-10-31T10:10:00Z",
};

const expiredPurchase: StoragePurchaseRow = {
  ...timedPurchase,
  id: "purchase-0",
  expires_at: "2026-01-01T00:00:00Z",
};

function renderSection() {
  render(
    <StorageSection
      workspaceId="workspace-1"
      walletBalance={20}
      refreshKey={0}
      onMessage={vi.fn()}
    />,
  );
}

describe("StorageSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getWorkspaceStorageUsage).mockResolvedValue(usage);
    vi.mocked(listStoragePurchases).mockResolvedValue([]);
  });

  it("shows the validity of each purchased package", async () => {
    vi.mocked(listStoragePurchases).mockResolvedValue([timedPurchase, expiredPurchase]);
    renderSection();

    expect(await screen.findByRole("cell", { name: "Active" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "Expired" })).toBeInTheDocument();
    expect(screen.getAllByRole("cell", { name: "Prepaid balance" })).toHaveLength(2);
    expect(screen.getAllByText("$5.00").length).toBeGreaterThan(0);
  });
});
