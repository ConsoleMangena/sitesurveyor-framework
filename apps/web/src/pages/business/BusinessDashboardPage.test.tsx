import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import BusinessDashboardPage from "./BusinessDashboardPage.tsx";
import { listProjects, type ProjectWithOrg } from "../../lib/repositories/projects.ts";
import { listInvoices, type InvoiceWithDetails } from "../../lib/repositories/invoices.ts";
import { listJobEvents } from "../../lib/repositories/jobEvents.ts";
import { listWorkspaceMembers } from "../../lib/repositories/workspaceMembers.ts";
import { listAssets, listCalibrations } from "../../lib/repositories/assets.ts";
import { listQuotes } from "../../lib/repositories/quotes.ts";

vi.mock("../../lib/repositories/projects.ts", () => ({ listProjects: vi.fn() }));
vi.mock("../../lib/repositories/invoices.ts", () => ({ listInvoices: vi.fn() }));
vi.mock("../../lib/repositories/jobEvents.ts", () => ({ listJobEvents: vi.fn() }));
vi.mock("../../lib/repositories/workspaceMembers.ts", () => ({ listWorkspaceMembers: vi.fn() }));
vi.mock("../../lib/repositories/assets.ts", () => ({ listAssets: vi.fn(), listCalibrations: vi.fn() }));
vi.mock("../../lib/repositories/quotes.ts", () => ({ listQuotes: vi.fn() }));
vi.mock("../../components/market/MarketGlobeCard.tsx", () => ({ default: () => null }));
vi.mock("../../components/dashboard/DatabaseStorageCard.tsx", () => ({ DatabaseStorageCard: () => null }));
vi.mock("../../components/dashboard/AcademyCard.tsx", () => ({ default: () => null }));
vi.mock("../../components/dashboard/Overview.tsx", () => ({ Overview: () => <div>Billing chart loaded</div> }));
vi.mock("../../components/dashboard/RecentSales.tsx", () => ({
  RecentSales: ({ items }: { items?: { name: string }[] }) => <div>{items?.[0]?.name ?? "No recent invoices"}</div>,
}));
vi.mock("../../components/dashboard/ProjectStatusChart.tsx", () => ({ ProjectStatusChart: () => null }));
vi.mock("../../components/dashboard/ProjectTimelineChart.tsx", () => ({ ProjectTimelineChart: () => null }));

const project = {
  id: "project-1",
  name: "Retry project",
  status: "active",
  created_at: "2026-11-01T09:00:00Z",
  organization_name: "Survey Co",
} as unknown as ProjectWithOrg;

const invoice = {
  id: "invoice-1",
  invoice_number: "INV-7",
  organization_name: "Partial success client",
  status: "sent",
  total: 125,
  created_at: "2026-11-02T09:00:00Z",
} as unknown as InvoiceWithDetails;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listProjects).mockRejectedValue(new Error("Projects are offline"));
  vi.mocked(listInvoices).mockResolvedValue([invoice]);
  vi.mocked(listJobEvents).mockResolvedValue([]);
  vi.mocked(listWorkspaceMembers).mockResolvedValue([]);
  vi.mocked(listAssets).mockResolvedValue([]);
  vi.mocked(listCalibrations).mockResolvedValue([]);
  vi.mocked(listQuotes).mockResolvedValue([]);
});

describe("BusinessDashboardPage domain failures", () => {
  it("opens business billing from the outstanding billing KPI", async () => {
    const onNavigate = vi.fn();
    render(<BusinessDashboardPage workspaceId="ws-1" onNavigate={onNavigate} />);

    fireEvent.click(await screen.findByRole("button", { name: /Outstanding billing/ }));

    expect(onNavigate).toHaveBeenCalledWith("billing");
  });

  it("preserves loaded invoices when projects fail and retries only projects", async () => {
    render(<BusinessDashboardPage workspaceId="ws-1" />);

    expect((await screen.findAllByRole("heading", { name: "Unable to load projects" })).length).toBeGreaterThan(0);
    expect(screen.getByText("Partial success client")).toBeInTheDocument();
    expect(screen.getByText("Billing chart loaded")).toBeInTheDocument();
    expect(screen.queryByText("No projects found.")).not.toBeInTheDocument();
    expect(screen.getByText("No dispatches scheduled for today.")).toBeInTheDocument();

    vi.mocked(listProjects).mockResolvedValue([project]);
    await userEvent.click(screen.getAllByRole("button", { name: "Retry projects" })[0]);

    expect(await screen.findByText("Retry project")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Unable to load projects" })).not.toBeInTheDocument());
    expect(listProjects).toHaveBeenCalledTimes(2);
    expect(listInvoices).toHaveBeenCalledTimes(1);
    expect(listQuotes).toHaveBeenCalledTimes(1);
  });
});
