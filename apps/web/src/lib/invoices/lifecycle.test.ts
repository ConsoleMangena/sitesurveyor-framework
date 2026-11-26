import { describe, expect, it } from "vitest";

import {
  isOpenStatus,
  isOverdueStatus,
  overdueDays,
  reminderMailto,
  summarizeOpenInvoices,
} from "./lifecycle.ts";

describe("isOpenStatus / isOverdueStatus", () => {
  it("treats sent and overdue as open, any casing", () => {
    expect(isOpenStatus("Sent")).toBe(true);
    expect(isOpenStatus("overdue")).toBe(true);
    expect(isOpenStatus("Paid")).toBe(false);
    expect(isOpenStatus("Draft")).toBe(false);
    expect(isOverdueStatus("Overdue")).toBe(true);
    expect(isOverdueStatus("Sent")).toBe(false);
  });
});

describe("overdueDays", () => {
  const today = new Date("2026-12-05T15:00:00Z");

  it("counts whole days past the due date", () => {
    expect(overdueDays("2026-12-01", today)).toBe(4);
    expect(overdueDays("2026-12-05", today)).toBe(0);
    expect(overdueDays("2026-12-10", today)).toBe(0);
  });

  it("is zero without a parseable due date", () => {
    expect(overdueDays(null, today)).toBe(0);
    expect(overdueDays("not-a-date", today)).toBe(0);
  });
});

describe("summarizeOpenInvoices", () => {
  it("splits open into overdue and merely sent", () => {
    const summary = summarizeOpenInvoices([
      { status: "Sent", total: 100 },
      { status: "Overdue", total: 250 },
      { status: "Paid", total: 999 },
      { status: "Draft", total: 50 },
    ]);
    expect(summary).toEqual({ openCount: 2, openTotal: 350, overdueCount: 1, overdueTotal: 250 });
  });
});

describe("reminderMailto", () => {
  it("builds a mailto with subject, body and overdue wording", () => {
    const href = reminderMailto(
      {
        invoiceNumber: "INV-0007",
        client: "Acme Civils",
        total: 1250,
        currency: "USD",
        dueDate: "2026-11-30",
        daysOverdue: 5,
      },
      "billing@acme.test",
    );
    expect(href.startsWith("mailto:billing%40acme.test?")).toBe(true);
    const params = new URLSearchParams(href.slice(href.indexOf("?") + 1));
    expect(params.get("subject")).toBe("Payment reminder — invoice INV-0007 (5 days overdue)");
    expect(params.get("body")).toContain("INV-0007");
    expect(params.get("body")).toContain("USD 1,250.00");
    expect(params.get("body")).toContain("5 days overdue");
  });

  it("omits the overdue wording for an invoice not yet due", () => {
    const href = reminderMailto(
      { invoiceNumber: "INV-8", client: "Beta", total: 10, currency: "USD", dueDate: "2026-12-20", daysOverdue: 0 },
      null,
    );
    const params = new URLSearchParams(href.slice(href.indexOf("?") + 1));
    expect(params.get("subject")).toBe("Payment reminder — invoice INV-8");
    expect(params.get("body")).not.toContain("overdue");
  });
});
