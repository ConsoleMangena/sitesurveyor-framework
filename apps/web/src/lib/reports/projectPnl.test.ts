import { describe, expect, it } from "vitest";

import {
  creditSpendByMonth,
  creditsSpentSince,
  csvEscape,
  isInvoiceOverdue,
  projectPnl,
  pnlCsvRows,
  summarizeMoney,
  toCsv,
  type WorkspaceReportInput,
} from "./projectPnl.ts";

const input: WorkspaceReportInput = {
  projects: [
    { id: "p1", name: "Topo survey", status: "active" },
    { id: "p2", name: "Cadastral", status: "draft" },
  ],
  quotes: [
    { project_id: "p1", total: 1000, status: "accepted" },
    { project_id: "p2", total: 500, status: "sent" },
  ],
  invoices: [
    { project_id: "p1", total: 800, status: "paid", due_date: "2026-11-01" },
    { project_id: "p1", total: 200, status: "sent", due_date: "2026-11-20" }, // overdue by date
    { project_id: "p2", total: 500, status: "sent", due_date: "2027-01-01" },
  ],
  timeEntries: [
    { project_id: "p1", hours: 10, billable: true },
    { project_id: "p1", hours: 2, billable: false },
    { project_id: null, hours: 1, billable: true },
  ],
  expenses: [
    { project_id: "p1", amount: 50 },
    { project_id: "p2", amount: 20 },
  ],
};

describe("projectPnl", () => {
  it("computes per-project rows and totals, sorted by outstanding", () => {
    const { rows, totals } = projectPnl(input);
    const p1 = rows.find((r) => r.projectId === "p1")!;
    expect(p1).toMatchObject({
      quoted: 1000,
      invoiced: 1000,
      paid: 800,
      outstanding: 200,
      hoursLogged: 12,
      billableHours: 10,
      expenses: 50,
      margin: 750,
    });
    // p2 has the larger outstanding (500) so it sorts first.
    expect(rows[0].projectId).toBe("p2");
    expect(totals).toMatchObject({ quoted: 1500, invoiced: 1500, paid: 800, outstanding: 700, expenses: 70 });
  });
});

describe("isInvoiceOverdue", () => {
  const today = new Date("2026-12-05T12:00:00Z");
  it("is overdue only when open and past the due date", () => {
    expect(isInvoiceOverdue({ status: "sent", due_date: "2026-11-20" }, today)).toBe(true);
    expect(isInvoiceOverdue({ status: "sent", due_date: "2026-12-05" }, today)).toBe(false);
    expect(isInvoiceOverdue({ status: "paid", due_date: "2026-11-20" }, today)).toBe(false);
    expect(isInvoiceOverdue({ status: "sent", due_date: null }, today)).toBe(false);
  });
});

describe("summarizeMoney", () => {
  it("computes workspace money summary with date-based overdue", () => {
    const summary = summarizeMoney(input.quotes, input.invoices, new Date("2026-12-05T12:00:00Z"));
    expect(summary).toEqual({
      quotedTotal: 1500,
      invoicedTotal: 1500,
      collected: 800,
      outstanding: 700,
      overdue: 200,
      overdueCount: 1,
    });
  });
});

describe("credit ledger aggregation", () => {
  const txs = [
    { credits_delta: -20, created_at: "2026-11-01T10:00:00Z" },
    { credits_delta: -30, created_at: "2026-11-15T10:00:00Z" },
    { credits_delta: 100, created_at: "2026-12-01T10:00:00Z" },
    { credits_delta: -10, created_at: "2026-12-02T10:00:00Z" },
  ];

  it("groups spend and earnings by month, newest first", () => {
    expect(creditSpendByMonth(txs)).toEqual([
      { month: "2026-12", spent: 10, earned: 100 },
      { month: "2026-11", spent: 50, earned: 0 },
    ]);
  });

  it("sums spend in the last N days", () => {
    expect(creditsSpentSince(txs, 30, new Date("2026-12-05T00:00:00Z"))).toBe(40);
    expect(creditsSpentSince(txs, 10, new Date("2026-12-05T00:00:00Z"))).toBe(10);
  });
});

describe("csv", () => {
  it("escapes commas, quotes and newlines", () => {
    expect(csvEscape('a,"b"\nc')).toBe('"a,""b""\nc"');
    expect(csvEscape(5)).toBe("5");
    expect(csvEscape(null)).toBe("");
  });

  it("builds a csv document and the P&L table", () => {
    const { rows, totals } = projectPnl(input);
    const csv = toCsv(["project", "paid"], pnlCsvRows(rows, totals).map((r) => [r[0], r[4]]));
    expect(csv.split("\n")[0]).toBe("project,paid");
    expect(csv.split("\n").at(-1)).toContain("TOTAL");
  });
});
