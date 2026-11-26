import { useCallback, useMemo, useState } from "react";
import { Download, DollarSign, CalendarClock, Coins, TrendingUp, FileText } from "lucide-react";

import { DashboardHeader, DashboardShell } from "@/components/dashboard/DashboardShell.tsx";
import { MetricStrip } from "@/components/dashboard/MetricStrip.tsx";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import ErrorNotice from "@/components/errors/ErrorNotice";
import PageLoader from "@/components/PageLoader";
import { useAsyncAction } from "../../hooks/useAsyncAction.ts";
import { loadWorkspaceReport, type WorkspaceReport } from "../../lib/repositories/reports.ts";
import {
  PNL_CSV_HEADERS,
  creditSpendByMonth,
  creditsSpentSince,
  projectPnl,
  pnlCsvRows,
  summarizeMoney,
  toCsv,
  type ProjectPnlRow,
} from "../../lib/reports/projectPnl.ts";

interface ReportsPageProps {
  workspaceId: string;
  onNavigate?: (view: string) => void;
}

function formatMoney(value: number): string {
  return value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function downloadCsv(filename: string, csv: string) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Reports: per-project P&L (quotes → invoices → paid vs. hours/expenses),
 * workspace money summary and credit spend — the answer to "which jobs make
 * money", with CSV export for the accountant.
 */
export default function ReportsPage({ workspaceId, onNavigate }: ReportsPageProps) {
  const [report, setReport] = useState<WorkspaceReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await loadWorkspaceReport(workspaceId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load the reports.");
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useAsyncAction(load, [load]);

  const pnl = useMemo(() => {
    if (!report) return null;
    return projectPnl({
      projects: report.projects.map((p) => ({ id: p.id, name: p.name, status: p.status })),
      quotes: report.quotes.map((q) => ({
        project_id: q.project_id ?? null,
        total: Number(q.total ?? 0),
        status: q.status,
      })),
      invoices: report.invoices.map((i) => ({
        project_id: i.project_id ?? null,
        total: Number(i.total ?? 0),
        status: i.status,
        due_date: i.due_date ?? null,
      })),
      timeEntries: report.timeEntries.map((t) => ({
        project_id: t.project_id ?? null,
        hours: Number(t.hours ?? 0),
        billable: Boolean(t.billable),
      })),
      expenses: report.expenses.map((e) => ({
        project_id: e.project_id ?? null,
        amount: Number(e.amount ?? 0),
      })),
    });
  }, [report]);

  const money = useMemo(() => {
    if (!report) return null;
    return summarizeMoney(
      report.quotes.map((q) => ({ project_id: q.project_id ?? null, total: Number(q.total ?? 0), status: q.status })),
      report.invoices.map((i) => ({
        project_id: i.project_id ?? null,
        total: Number(i.total ?? 0),
        status: i.status,
        due_date: i.due_date ?? null,
      })),
    );
  }, [report]);

  const creditMonths = useMemo(
    () =>
      report
        ? creditSpendByMonth(
            report.creditTransactions.map((t) => ({
              credits_delta: Number(t.credits_delta ?? 0),
              created_at: t.created_at,
            })),
          )
        : [],
    [report],
  );

  const creditSpent30d = useMemo(
    () =>
      report
        ? creditsSpentSince(
            report.creditTransactions.map((t) => ({
              credits_delta: Number(t.credits_delta ?? 0),
              created_at: t.created_at,
            })),
            30,
          )
        : 0,
    [report],
  );

  const exportPnlCsv = () => {
    if (!pnl) return;
    downloadCsv(
      `reports-${new Date().toISOString().slice(0, 10)}.csv`,
      toCsv(PNL_CSV_HEADERS, pnlCsvRows(pnl.rows, pnl.totals)),
    );
  };

  if (loading && !report) return <PageLoader />;

  return (
    <DashboardShell className="w-full max-w-full">
      <DashboardHeader
        badge={<Badge variant="secondary">Workspace</Badge>}
        title="Reports"
        subtitle="Which projects make money, what is still outstanding, and what the platform credits are being spent on."
        actions={
          <Button variant="outline" size="sm" className="gap-2" onClick={exportPnlCsv} disabled={!pnl}>
            <Download size={16} />
            Export P&L (CSV)
          </Button>
        }
      />

      {error ? (
        <ErrorNotice
          tone="danger"
          layout="banner"
          title="Unable to load reports"
          action={
            <Button variant="outline" size="sm" onClick={() => void load()}>
              Try again
            </Button>
          }
        >
          {error}
        </ErrorNotice>
      ) : null}

      {loading ? (
        <div className="space-y-3" aria-busy="true" aria-label="Loading reports">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : report && money && pnl ? (
        <div className="flex flex-col gap-5">
          <MetricStrip
            metrics={[
              {
                label: "Collected",
                value: formatMoney(money.collected),
                subtext: "paid invoices",
                tone: "success",
                icon: <DollarSign size={18} />,
              },
              {
                label: "Outstanding",
                value: formatMoney(money.outstanding),
                subtext: "sent & unpaid",
                tone: "warning",
                icon: <FileText size={18} />,
              },
              {
                label: "Overdue",
                value: formatMoney(money.overdue),
                subtext: `${money.overdueCount} past due date`,
                tone: money.overdueCount > 0 ? "danger" : "neutral",
                icon: <CalendarClock size={18} />,
              },
              {
                label: "Quoted",
                value: formatMoney(money.quotedTotal),
                subtext: "all quotes",
                tone: "info",
                icon: <TrendingUp size={18} />,
              },
              {
                label: "Credits spent (30d)",
                value: creditSpent30d.toLocaleString(),
                subtext: `balance ${report.creditBalance.toLocaleString()}`,
                tone: "primary",
                icon: <Coins size={18} />,
              },
            ]}
          />

          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold tracking-tight">Project profitability</h2>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 text-xs text-muted-foreground"
                onClick={() => onNavigate?.("projects")}
              >
                All projects
              </Button>
            </div>
            <div className="overflow-x-auto rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Project</TableHead>
                    <TableHead className="text-right">Quoted</TableHead>
                    <TableHead className="text-right">Invoiced</TableHead>
                    <TableHead className="text-right">Paid</TableHead>
                    <TableHead className="text-right">Outstanding</TableHead>
                    <TableHead className="text-right">Hours</TableHead>
                    <TableHead className="text-right">Expenses</TableHead>
                    <TableHead className="text-right">Margin</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pnl.rows.map((row: ProjectPnlRow) => (
                    <TableRow key={row.projectId}>
                      <TableCell className="font-medium">
                        {row.projectName}
                        <Badge variant="outline" className="ml-2 text-[10px] capitalize">
                          {row.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{formatMoney(row.quoted)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatMoney(row.invoiced)}</TableCell>
                      <TableCell className="text-right tabular-nums text-success">{formatMoney(row.paid)}</TableCell>
                      <TableCell className="text-right tabular-nums text-warning">
                        {row.outstanding > 0 ? formatMoney(row.outstanding) : "—"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {row.hoursLogged > 0 ? row.hoursLogged.toFixed(1) : "—"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{formatMoney(row.expenses)}</TableCell>
                      <TableCell
                        className={`text-right tabular-nums font-medium ${row.margin >= 0 ? "text-success" : "text-destructive"}`}
                      >
                        {formatMoney(row.margin)}
                      </TableCell>
                    </TableRow>
                  ))}
                  <TableRow className="bg-muted/40 font-semibold">
                    <TableCell>Total</TableCell>
                    <TableCell className="text-right tabular-nums">{formatMoney(pnl.totals.quoted)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatMoney(pnl.totals.invoiced)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatMoney(pnl.totals.paid)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatMoney(pnl.totals.outstanding)}</TableCell>
                    <TableCell className="text-right tabular-nums">{pnl.totals.hoursLogged.toFixed(1)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatMoney(pnl.totals.expenses)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatMoney(pnl.totals.margin)}</TableCell>
                  </TableRow>
                  {pnl.rows.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={8} className="py-8 text-center text-sm text-muted-foreground">
                        No projects yet — create one from Projects and this table fills in.
                      </TableCell>
                    </TableRow>
                  ) : null}
                </TableBody>
              </Table>
            </div>
          </section>

          <section className="space-y-2">
            <h2 className="text-sm font-semibold tracking-tight">Credit spend by month</h2>
            <div className="overflow-x-auto rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Month</TableHead>
                    <TableHead className="text-right">Credits spent</TableHead>
                    <TableHead className="text-right">Credits bought</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {creditMonths.map((row) => (
                    <TableRow key={row.month}>
                      <TableCell className="font-medium">{row.month}</TableCell>
                      <TableCell className="text-right tabular-nums text-warning">
                        {row.spent > 0 ? row.spent.toLocaleString() : "—"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-success">
                        {row.earned > 0 ? row.earned.toLocaleString() : "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                  {creditMonths.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={3} className="py-8 text-center text-sm text-muted-foreground">
                        No credit activity yet — surveys and the AI assistant spend credits.
                      </TableCell>
                    </TableRow>
                  ) : null}
                </TableBody>
              </Table>
            </div>
          </section>
        </div>
      ) : null}
    </DashboardShell>
  );
}
