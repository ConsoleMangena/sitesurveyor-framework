/**
 * Invoice lifecycle helpers: what counts as open/overdue, how overdue an
 * invoice is, and the reminder email the workspace sends from the Invoices
 * page. Pure and unit-tested; the page and dashboards wire data in.
 */

/** Statuses (any casing) that still owe money. */
export function isOpenStatus(status: string): boolean {
  const s = status.toLowerCase();
  return s === "sent" || s === "overdue";
}

export function isOverdueStatus(status: string): boolean {
  return status.toLowerCase() === "overdue";
}

/** Whole days past the due date; 0 when there is no due date or it is in the future. */
export function overdueDays(dueDate: string | null | undefined, today: Date = new Date()): number {
  if (!dueDate) return 0;
  const due = new Date(dueDate);
  if (Number.isNaN(due.getTime())) return 0;
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const startOfDue = new Date(due.getFullYear(), due.getMonth(), due.getDate());
  return Math.max(0, Math.round((startOfToday.getTime() - startOfDue.getTime()) / 86_400_000));
}

export interface OpenInvoiceSummary {
  openCount: number;
  openTotal: number;
  overdueCount: number;
  overdueTotal: number;
}

/** Open + overdue counts and sums over UI-shaped invoices. */
export function summarizeOpenInvoices(
  invoices: ReadonlyArray<{ status: string; total: number }>,
): OpenInvoiceSummary {
  let openCount = 0;
  let openTotal = 0;
  let overdueCount = 0;
  let overdueTotal = 0;
  for (const inv of invoices) {
    if (!isOpenStatus(inv.status)) continue;
    openCount += 1;
    openTotal += inv.total;
    if (isOverdueStatus(inv.status)) {
      overdueCount += 1;
      overdueTotal += inv.total;
    }
  }
  return { openCount, openTotal, overdueCount, overdueTotal };
}

export interface ReminderInvoice {
  invoiceNumber: string;
  client: string;
  total: number;
  currency: string;
  dueDate: string | null;
  daysOverdue: number;
}

/** A mailto: link that opens the workspace's mail client with a ready reminder. */
export function reminderMailto(inv: ReminderInvoice, contactEmail?: string | null): string {
  const subject = `Payment reminder — invoice ${inv.invoiceNumber}${inv.daysOverdue > 0 ? ` (${inv.daysOverdue} days overdue)` : ""}`;
  const lines = [
    `Hello ${inv.client},`,
    ``,
    `This is a friendly reminder that invoice ${inv.invoiceNumber} for ${inv.currency} ${inv.total.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} is still outstanding.`,
    inv.dueDate ? `It was due on ${inv.dueDate}${inv.daysOverdue > 0 ? ` and is now ${inv.daysOverdue} day${inv.daysOverdue === 1 ? "" : "s"} overdue` : ""}.` : "",
    ``,
    `Please arrange payment at your earliest convenience. If you have already paid, thank you — please disregard this note.`,
    ``,
    `Kind regards,`,
    `SiteSurveyor workspace`,
  ].filter((line) => line !== "");
  const params = new URLSearchParams({ subject, body: lines.join("\n") });
  const to = contactEmail?.trim() ?? "";
  return `mailto:${encodeURIComponent(to)}?${params.toString()}`;
}
