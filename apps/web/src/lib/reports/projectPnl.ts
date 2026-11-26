/**
 * Reports: per-project profitability and workspace money/credit summaries.
 *
 * Everything here is pure over the rows the repositories already load —
 * projects, quotes, invoices, time entries, expenses and the credit ledger —
 * so the Reports page is a thin renderer and the maths is unit-tested.
 * "Overdue" is computed from the due date, not just the status flag, because a
 * sent invoice past its due date owes money even if nobody re-labelled it.
 */

export interface PnlProject {
  id: string;
  name: string;
  status: string;
}

export interface PnlQuote {
  project_id: string | null;
  total: number;
  status: string;
}

export interface PnlInvoice {
  project_id: string | null;
  total: number;
  status: string;
  due_date: string | null;
}

export interface PnlTimeEntry {
  project_id: string | null;
  hours: number;
  billable: boolean;
}

export interface PnlExpense {
  project_id: string | null;
  amount: number;
}

export interface ProjectPnlRow {
  projectId: string;
  projectName: string;
  status: string;
  quoted: number;
  invoiced: number;
  paid: number;
  /** Sent/overdue invoiced total not yet paid. */
  outstanding: number;
  hoursLogged: number;
  billableHours: number;
  expenses: number;
  /** What the work cost in expenses; margin = paid − expenses. */
  margin: number;
}

export interface PnlTotals {
  quoted: number;
  invoiced: number;
  paid: number;
  outstanding: number;
  hoursLogged: number;
  expenses: number;
  margin: number;
}

export interface WorkspaceReportInput {
  projects: PnlProject[];
  quotes: PnlQuote[];
  invoices: PnlInvoice[];
  timeEntries: PnlTimeEntry[];
  expenses: PnlExpense[];
}

function isOpenInvoiceStatus(status: string): boolean {
  const s = status.toLowerCase();
  return s === "sent" || s === "overdue";
}

/** True when an open invoice's due date has passed (status-agnostic). */
export function isInvoiceOverdue(inv: { status: string; due_date: string | null }, today: Date = new Date()): boolean {
  if (!isOpenInvoiceStatus(inv.status)) return false;
  if (!inv.due_date) return false;
  const due = new Date(inv.due_date);
  if (Number.isNaN(due.getTime())) return false;
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const startOfDue = new Date(due.getFullYear(), due.getMonth(), due.getDate());
  return startOfDue.getTime() < startOfToday.getTime();
}

/** Per-project P&L rows, plus a totals row, sorted by outstanding desc. */
export function projectPnl(input: WorkspaceReportInput): { rows: ProjectPnlRow[]; totals: PnlTotals } {
  const rows: ProjectPnlRow[] = input.projects.map((project) => {
    const quoted = input.quotes
      .filter((q) => q.project_id === project.id)
      .reduce((s, q) => s + q.total, 0);
    const projectInvoices = input.invoices.filter((i) => i.project_id === project.id);
    const invoiced = projectInvoices.reduce((s, i) => s + i.total, 0);
    const paid = projectInvoices
      .filter((i) => i.status.toLowerCase() === "paid")
      .reduce((s, i) => s + i.total, 0);
    const outstanding = projectInvoices
      .filter((i) => isOpenInvoiceStatus(i.status))
      .reduce((s, i) => s + i.total, 0);
    const entries = input.timeEntries.filter((t) => t.project_id === project.id);
    const hoursLogged = entries.reduce((s, t) => s + t.hours, 0);
    const billableHours = entries.filter((t) => t.billable).reduce((s, t) => s + t.hours, 0);
    const expenses = input.expenses
      .filter((e) => e.project_id === project.id)
      .reduce((s, e) => s + e.amount, 0);
    return {
      projectId: project.id,
      projectName: project.name,
      status: project.status,
      quoted,
      invoiced,
      paid,
      outstanding,
      hoursLogged,
      billableHours,
      expenses,
      margin: paid - expenses,
    };
  });

  rows.sort((a, b) => b.outstanding - a.outstanding || b.paid - a.paid);

  const totals = rows.reduce<PnlTotals>(
    (acc, row) => ({
      quoted: acc.quoted + row.quoted,
      invoiced: acc.invoiced + row.invoiced,
      paid: acc.paid + row.paid,
      outstanding: acc.outstanding + row.outstanding,
      hoursLogged: acc.hoursLogged + row.hoursLogged,
      expenses: acc.expenses + row.expenses,
      margin: acc.margin + row.margin,
    }),
    { quoted: 0, invoiced: 0, paid: 0, outstanding: 0, hoursLogged: 0, expenses: 0, margin: 0 },
  );

  return { rows, totals };
}

export interface MoneySummary {
  quotedTotal: number;
  invoicedTotal: number;
  collected: number;
  outstanding: number;
  overdue: number;
  overdueCount: number;
}

/** Workspace-level money summary; overdue computed from due dates. */
export function summarizeMoney(
  quotes: PnlQuote[],
  invoices: PnlInvoice[],
  today?: Date,
): MoneySummary {
  const quotedTotal = quotes.reduce((s, q) => s + q.total, 0);
  const invoicedTotal = invoices.reduce((s, i) => s + i.total, 0);
  const collected = invoices
    .filter((i) => i.status.toLowerCase() === "paid")
    .reduce((s, i) => s + i.total, 0);
  const open = invoices.filter((i) => isOpenInvoiceStatus(i.status));
  const outstanding = open.reduce((s, i) => s + i.total, 0);
  const overdueRows = open.filter((i) => isInvoiceOverdue(i, today));
  return {
    quotedTotal,
    invoicedTotal,
    collected,
    outstanding,
    overdue: overdueRows.reduce((s, i) => s + i.total, 0),
    overdueCount: overdueRows.length,
  };
}

export interface CreditMonthSpend {
  month: string; // "2026-11"
  spent: number;
  earned: number;
}

/** Credit ledger aggregated by month. Spend = negative deltas, earned = positive. */
export function creditSpendByMonth(
  transactions: ReadonlyArray<{ credits_delta: number; created_at: string }>,
): CreditMonthSpend[] {
  const byMonth = new Map<string, CreditMonthSpend>();
  for (const t of transactions) {
    const month = (t.created_at ?? "").slice(0, 7);
    if (!month) continue;
    const bucket = byMonth.get(month) ?? { month, spent: 0, earned: 0 };
    if (t.credits_delta < 0) bucket.spent += -t.credits_delta;
    else bucket.earned += t.credits_delta;
    byMonth.set(month, bucket);
  }
  return [...byMonth.values()].sort((a, b) => (a.month < b.month ? 1 : -1));
}

/** Credits spent in the last `days` days (debits only). */
export function creditsSpentSince(
  transactions: ReadonlyArray<{ credits_delta: number; created_at: string }>,
  days: number,
  today: Date = new Date(),
): number {
  const cutoff = today.getTime() - days * 86_400_000;
  return transactions
    .filter((t) => t.credits_delta < 0 && new Date(t.created_at).getTime() >= cutoff)
    .reduce((s, t) => s + -t.credits_delta, 0);
}

/* ── CSV ─────────────────────────────────────────────────────────────────── */

export function csvEscape(value: string | number | null | undefined): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Builds CSV text from a header row and data rows. */
export function toCsv(headers: string[], rows: Array<Array<string | number | null | undefined>>): string {
  return [headers.map(csvEscape).join(","), ...rows.map((row) => row.map(csvEscape).join(","))].join("\n");
}

/** P&L rows as CSV-ready table rows. */
export function pnlCsvRows(
  rows: ProjectPnlRow[],
  totals: PnlTotals,
): Array<Array<string | number>> {
  const out: Array<Array<string | number>> = rows.map((row) => [
    row.projectName,
    row.status,
    row.quoted,
    row.invoiced,
    row.paid,
    row.outstanding,
    row.hoursLogged,
    row.billableHours,
    row.expenses,
    row.margin,
  ]);
  out.push([
    "TOTAL",
    "",
    totals.quoted,
    totals.invoiced,
    totals.paid,
    totals.outstanding,
    totals.hoursLogged,
    "",
    totals.expenses,
    totals.margin,
  ]);
  return out;
}

export const PNL_CSV_HEADERS = [
  "project",
  "status",
  "quoted",
  "invoiced",
  "paid",
  "outstanding",
  "hours_logged",
  "billable_hours",
  "expenses",
  "margin",
];
