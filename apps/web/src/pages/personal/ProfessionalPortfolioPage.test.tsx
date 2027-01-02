import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import ProfessionalPortfolioPage from "./ProfessionalPortfolioPage.tsx";
import type { ProfessionalRow } from "../../lib/repositories/professionals.ts";
import { getProfessionalByWorkspace } from "../../lib/repositories/professionals.ts";
import { setProfessionalListed } from "../../lib/repositories/findDirectory.ts";

// The editor below the control is somebody else's subject, and it pulls in the
// media bucket, the AI studio and the live preview template with it. What this
// file covers is the publish control that decides whether Find shows the row.
vi.mock("@/features/personal/components/ProfessionalPortfolioCard", () => ({
  ProfessionalPortfolioCard: () => null,
}));

vi.mock("../../lib/repositories/professionals.ts", () => ({
  getProfessionalByWorkspace: vi.fn(),
}));

vi.mock("../../lib/repositories/findDirectory.ts", () => ({
  setProfessionalListed: vi.fn(),
}));

const WORKSPACE = "3f2a1b6c-0000-4000-8000-000000000002";
const TOGGLE = "Listed in Find";

function professional(overrides: Partial<ProfessionalRow> = {}): ProfessionalRow {
  return {
    id: "prof-1",
    workspace_id: WORKSPACE,
    name: "Thandiwe Moyo",
    title: "Principal Surveyor",
    discipline: "Land Surveying",
    experience: "12 years",
    location: "Harare, Zimbabwe",
    city: "Harare",
    country: "Zimbabwe",
    rate: 90,
    rate_per: "hour",
    currency: "USD",
    availability: "Available",
    bio: "Cadastral and mine survey work across the Midlands.",
    skills: ["Total Station", "GNSS"],
    certifications: [],
    languages: [],
    is_global: true,
    is_remote: false,
    is_verified: false,
    is_listed: false,
    listed_at: null,
    rating: null,
    reviews: null,
    avatar_path: null,
    banner_path: null,
    latitude: null,
    longitude: null,
    travel_radius_km: null,
    credential_issuer: null,
    credential_expires_on: null,
    created_at: "2026-11-01T09:00:00Z",
    updated_at: "2026-11-01T09:00:00Z",
    ...overrides,
  };
}

function renderPage() {
  return render(
    <ProfessionalPortfolioPage workspaceId={WORKSPACE} userName="Thandiwe Moyo" />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(setProfessionalListed).mockResolvedValue(undefined);
});

describe("Professional portfolio Find listing", () => {
  it("is not listed until the owner publishes the profile", async () => {
    vi.mocked(getProfessionalByWorkspace).mockResolvedValue(professional());

    renderPage();

    expect(await screen.findByText("Not listed")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: TOGGLE })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("lists the profile when the switch is turned on", async () => {
    vi.mocked(getProfessionalByWorkspace).mockResolvedValue(professional());

    renderPage();

    await userEvent.click(await screen.findByRole("switch", { name: TOGGLE }));

    await waitFor(() =>
      expect(setProfessionalListed).toHaveBeenCalledWith("prof-1", true),
    );
    // The badge follows the row, not the click: only a resolved write lists it.
    expect(await screen.findByText(TOGGLE)).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: TOGGLE })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("takes a listed profile back down", async () => {
    vi.mocked(getProfessionalByWorkspace).mockResolvedValue(
      professional({ is_listed: true, listed_at: "2026-11-01T09:00:00Z" }),
    );

    renderPage();

    expect(await screen.findByText(TOGGLE)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("switch", { name: TOGGLE }));

    await waitFor(() =>
      expect(setProfessionalListed).toHaveBeenCalledWith("prof-1", false),
    );
    expect(await screen.findByText("Not listed")).toBeInTheDocument();
  });

  it("says why the listing failed and leaves the switch down", async () => {
    vi.mocked(getProfessionalByWorkspace).mockResolvedValue(professional());
    vi.mocked(setProfessionalListed).mockRejectedValue(
      new Error("new row violates row-level security policy for table \"professionals\""),
    );

    renderPage();

    await userEvent.click(await screen.findByRole("switch", { name: TOGGLE }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "new row violates row-level security policy",
    );
    expect(screen.getByRole("switch", { name: TOGGLE })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("offers no control when the workspace has no professional profile", async () => {
    vi.mocked(getProfessionalByWorkspace).mockResolvedValue(null);

    renderPage();

    await waitFor(() =>
      expect(getProfessionalByWorkspace).toHaveBeenCalledWith(WORKSPACE),
    );
    // There is nothing to list yet, so the page does not pretend otherwise.
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.queryByText("Not listed")).not.toBeInTheDocument();
  });
});
