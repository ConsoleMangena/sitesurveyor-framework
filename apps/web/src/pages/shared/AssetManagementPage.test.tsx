import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import AssetManagementPage from "./AssetManagementPage.tsx";
import type { AssetRow } from "../../lib/repositories/assets.ts";
import {
  listAssets,
  listCalibrations,
  listMaintenanceEvents,
} from "../../lib/repositories/assets.ts";
import type { WorkspaceRow } from "../../lib/repositories/workspaces.ts";
import { getWorkspaceById } from "../../lib/repositories/workspaces.ts";
import { listProjects } from "../../lib/repositories/projects.ts";
import type { AssetListingRow } from "../../lib/repositories/findDirectory.ts";
import {
  listWorkspaceListings,
  removeAssetListing,
  upsertAssetListing,
} from "../../lib/repositories/findDirectory.ts";

// The register reads its own tables through these modules; mocking them keeps the
// offer form the only thing on trial here.
vi.mock("../../lib/repositories/assets.ts", () => ({
  listAssets: vi.fn(),
  listCalibrations: vi.fn(),
  listMaintenanceEvents: vi.fn(),
  createAsset: vi.fn(),
  updateAsset: vi.fn(),
}));

vi.mock("../../lib/repositories/workspaces.ts", () => ({
  getWorkspaceById: vi.fn(),
}));

vi.mock("../../lib/repositories/projects.ts", () => ({
  listProjects: vi.fn(),
}));

vi.mock("../../lib/repositories/findDirectory.ts", () => ({
  listWorkspaceListings: vi.fn(),
  upsertAssetListing: vi.fn(),
  removeAssetListing: vi.fn(),
}));

// Files and the fleet chart are the asset dialog's and the dashboard's subject,
// not the listing control's; both reach for storage and recharts on mount.
vi.mock("@/components/files/EntityFilesCard", () => ({
  EntityFilesCard: () => null,
}));
vi.mock("@/components/dashboard/AssetStatusChart", () => ({
  AssetStatusChart: () => null,
}));

const WORKSPACE = "3f2a1b6c-0000-4000-8000-000000000002";
const ASSET = "9c1d4f80-0000-4000-8000-00000000000a";

function asset(overrides: Partial<AssetRow> = {}): AssetRow {
  return {
    _deleted: false,
    archived_at: null,
    asset_code: "TS16-01",
    category: "Total Station",
    created_at: "2026-11-01T09:00:00Z",
    created_by: "user-1",
    current_value: 12000,
    id: ASSET,
    kind: "instrument",
    make: "Leica",
    metadata: {},
    model: "TS16",
    name: "Leica TS16",
    photos: [],
    purchase_cost: 18000,
    purchase_date: "2025-02-01",
    serial_number: "SN-123456789",
    status: "available",
    updated_at: "2026-11-01T09:00:00Z",
    workspace_id: WORKSPACE,
    ...overrides,
  };
}

function workspace(overrides: Partial<WorkspaceRow> = {}): WorkspaceRow {
  return {
    archived_at: null,
    billing_email: null,
    country_code: "ZW",
    created_at: "2026-10-01T09:00:00Z",
    currency_code: "USD",
    id: WORKSPACE,
    name: "Moyo Surveys",
    owner_user_id: "user-1",
    slug: "moyo-surveys",
    storage_limit_mb: 1024,
    timezone: "Africa/Harare",
    type: "business",
    updated_at: "2026-10-01T09:00:00Z",
    ...overrides,
  };
}

function listing(overrides: Partial<AssetListingRow> = {}): AssetListingRow {
  return {
    id: "listing-1",
    workspace_id: WORKSPACE,
    asset_id: ASSET,
    mode: "hire",
    price: 250,
    currency: "USD",
    terms: null,
    is_listed: true,
    created_by: "user-1",
    created_at: "2026-11-02T09:00:00Z",
    updated_at: "2026-11-02T09:00:00Z",
    ...overrides,
  };
}

async function renderRegister(listings: AssetListingRow[]) {
  vi.mocked(listWorkspaceListings).mockResolvedValue(listings);
  render(<AssetManagementPage workspaceId={WORKSPACE} />);
  await screen.findByText("Leica TS16");
}

/** The offer form, opened from the asset card. */
async function openOfferForm() {
  await userEvent.click(
    screen.getByRole("button", { name: "Offer for hire or sale" }),
  );
  return screen.findByRole("dialog");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listAssets).mockResolvedValue([asset()]);
  vi.mocked(listCalibrations).mockResolvedValue([]);
  vi.mocked(listMaintenanceEvents).mockResolvedValue([]);
  vi.mocked(listProjects).mockResolvedValue([]);
  vi.mocked(getWorkspaceById).mockResolvedValue(workspace());
  vi.mocked(listWorkspaceListings).mockResolvedValue([]);
  vi.mocked(upsertAssetListing).mockResolvedValue(listing());
  vi.mocked(removeAssetListing).mockResolvedValue(undefined);
});

describe("Asset Management Find listings", () => {
  it("offers an asset that is not on Find and saves the offer", async () => {
    await renderRegister([]);

    expect(
      screen.queryByRole("button", { name: "Remove listing" }),
    ).not.toBeInTheDocument();

    const dialog = await openOfferForm();
    await userEvent.type(screen.getByLabelText(/Rate/), "250");
    await userEvent.click(
      screen.getByRole("button", { name: "Publish listing" }),
    );

    await waitFor(() =>
      expect(upsertAssetListing).toHaveBeenCalledWith({
        workspaceId: WORKSPACE,
        assetId: ASSET,
        mode: "hire",
        price: 250,
        currency: "USD",
        terms: null,
        isListed: true,
      }),
    );
    // A saved offer closes the form, and the card shows the listing it now has.
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(await screen.findByText(/USD 250\.00/)).toBeInTheDocument();

    expect(
      screen.getByRole("button", { name: "Remove listing" }),
    ).toBeInTheDocument();
  });

  it("defaults the currency to the workspace's own", async () => {
    vi.mocked(getWorkspaceById).mockResolvedValue(
      workspace({ currency_code: "ZAR" }),
    );

    await renderRegister([]);
    await openOfferForm();
    await userEvent.type(screen.getByLabelText(/Rate/), "1400");
    await userEvent.click(
      screen.getByRole("button", { name: "Publish listing" }),
    );

    await waitFor(() =>
      expect(upsertAssetListing).toHaveBeenCalledWith(
        expect.objectContaining({ price: 1400, currency: "ZAR" }),
      ),
    );
  });

  it("shows the listing an asset already has and removes it", async () => {
    await renderRegister([listing()]);

    expect(await screen.findByText(/USD 250\.00/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Update listing" }),
    ).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: "Remove listing" }),
    );

    await waitFor(() => expect(removeAssetListing).toHaveBeenCalledWith("listing-1"));
    await waitFor(() =>
      expect(screen.queryByText(/USD 250\.00/)).not.toBeInTheDocument(),
    );
    expect(
      screen.queryByRole("button", { name: "Remove listing" }),
    ).not.toBeInTheDocument();
    expect(await screen.findByText(/no longer appears in Find/)).toBeInTheDocument();
  });

  it("keeps the offer open with the reason when saving fails", async () => {
    vi.mocked(upsertAssetListing).mockRejectedValue(
      new Error("permission denied for table asset_listings"),
    );

    await renderRegister([]);
    await openOfferForm();
    await userEvent.type(screen.getByLabelText(/Rate/), "250");
    await userEvent.click(
      screen.getByRole("button", { name: "Publish listing" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "permission denied for table asset_listings",
    );
    // The owner's figures are still there to retry with.
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText(/Rate/)).toHaveValue(250);
  });
});
