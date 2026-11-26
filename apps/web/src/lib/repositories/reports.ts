import { listProjects } from "./projects.ts";
import { listQuotes } from "./quotes.ts";
import { listInvoices } from "./invoices.ts";
import { listTimeEntries, listExpenseEntries } from "./timeTracking.ts";
import {
  getAiCreditBalance,
  listAiCreditTransactions,
} from "./pesepay.ts";

/**
 * Everything the Reports page renders, loaded in one call. Each source keeps
 * its own repository; this just fans them out for the report view.
 */
export interface WorkspaceReport {
  projects: Awaited<ReturnType<typeof listProjects>>;
  quotes: Awaited<ReturnType<typeof listQuotes>>;
  invoices: Awaited<ReturnType<typeof listInvoices>>;
  timeEntries: Awaited<ReturnType<typeof listTimeEntries>>;
  expenses: Awaited<ReturnType<typeof listExpenseEntries>>;
  creditTransactions: Awaited<ReturnType<typeof listAiCreditTransactions>>;
  creditBalance: number;
}

export async function loadWorkspaceReport(workspaceId: string): Promise<WorkspaceReport> {
  const [
    projects,
    quotes,
    invoices,
    timeEntries,
    expenses,
    creditTransactions,
    creditBalance,
  ] = await Promise.all([
    listProjects(workspaceId),
    listQuotes(workspaceId),
    listInvoices(workspaceId),
    listTimeEntries(workspaceId),
    listExpenseEntries(workspaceId),
    listAiCreditTransactions(workspaceId, 500),
    getAiCreditBalance(workspaceId),
  ]);
  return { projects, quotes, invoices, timeEntries, expenses, creditTransactions, creditBalance };
}
