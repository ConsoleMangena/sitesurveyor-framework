import { listProjects } from "./projects.ts";
import { listAssets } from "./assets.ts";
import { listQuotes, getQuoteWithItems } from "./quotes.ts";
import { listInvoices, getInvoiceWithItems } from "./invoices.ts";
import { listContacts } from "./contacts.ts";
import { listJobs } from "./jobs.ts";
import { listTimeEntries, listExpenseEntries } from "./timeTracking.ts";
import { listSurveyRuns } from "./satelliteSurveys.ts";
import { listOrganizations } from "./organizations.ts";
import { listWorkspaceMembers } from "./workspaceMembers.ts";
import { getWorkspaceById } from "./workspaces.ts";

/**
 * One-click workspace data export (JSON). Gathers every workspace-scoped
 * table the member can already read under RLS, so the export never contains
 * anything the user could not fetch row by row. Used by the "Data export"
 * section of Workspace Settings.
 */
export interface WorkspaceExport {
  exported_at: string;
  workspace: unknown;
  organizations: unknown[];
  members: unknown[];
  projects: unknown[];
  assets: unknown[];
  quotes: unknown[];
  invoices: unknown[];
  contacts: unknown[];
  jobs: unknown[];
  time_entries: unknown[];
  expenses: unknown[];
  survey_runs: unknown[];
}

export async function buildWorkspaceExport(workspaceId: string): Promise<WorkspaceExport> {
  const [
    workspace,
    organizations,
    members,
    projects,
    assets,
    quotes,
    invoices,
    contacts,
    jobs,
    timeEntries,
    expenses,
    surveyRuns,
  ] = await Promise.all([
    getWorkspaceById(workspaceId),
    listOrganizations(workspaceId),
    listWorkspaceMembers(workspaceId),
    listProjects(workspaceId),
    listAssets(workspaceId),
    listQuotes(workspaceId),
    listInvoices(workspaceId),
    listContacts(workspaceId),
    listJobs(workspaceId),
    listTimeEntries(workspaceId),
    listExpenseEntries(workspaceId),
    listSurveyRuns(workspaceId),
  ]);

  // Quote/invoice items are the money lines — include them.
  const quotesWithItems = await Promise.all(
    quotes.map(async (q) => ({ ...q, items: (await getQuoteWithItems(q.id))?.items ?? [] })),
  );
  const invoicesWithItems = await Promise.all(
    invoices.map(async (i) => ({ ...i, items: (await getInvoiceWithItems(i.id))?.items ?? [] })),
  );

  return {
    exported_at: new Date().toISOString(),
    workspace,
    organizations,
    members,
    projects,
    assets,
    quotes: quotesWithItems,
    invoices: invoicesWithItems,
    contacts,
    jobs,
    time_entries: timeEntries,
    expenses,
    survey_runs: surveyRuns,
  };
}

/* ── CSV export ──────────────────────────────────────────────────────────── */

/** Escapes one CSV cell per RFC 4180. */
function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text =
    typeof value === "object" ? JSON.stringify(value) : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Builds one RFC 4180 CSV document from row objects (union of keys = header). */
export function toCsv(rows: unknown[]): string {
  const records = rows.filter((row) => row !== null && typeof row === "object") as Record<
    string,
    unknown
  >[];
  const header = [...new Set(records.flatMap((row) => Object.keys(row)))];
  const lines = [
    header.map(csvCell).join(","),
    ...records.map((row) => header.map((key) => csvCell(row[key])).join(",")),
  ];
  return lines.join("\r\n") + "\r\n";
}

/**
 * Splits a workspace export into one CSV file per section, so spreadsheets can
 * open each table directly. Returns [{ name, contents }] ready to download.
 */
export function buildWorkspaceCsvFiles(data: WorkspaceExport): { name: string; contents: string }[] {
  const sections: [string, unknown[]][] = [
    ["projects", data.projects],
    ["assets", data.assets],
    ["quotes", data.quotes],
    ["invoices", data.invoices],
    ["contacts", data.contacts],
    ["jobs", data.jobs],
    ["time_entries", data.time_entries],
    ["expenses", data.expenses],
    ["survey_runs", data.survey_runs],
    ["members", data.members],
  ];
  return sections
    .filter(([, rows]) => rows.length > 0)
    .map(([name, rows]) => ({ name: `sitesurveyor-${name}.csv`, contents: toCsv(rows) }));
}
