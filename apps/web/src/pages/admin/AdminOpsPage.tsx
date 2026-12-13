import { useCallback, useState } from "react";
import { Activity, Bot, Loader2, RefreshCw } from "lucide-react";

import ErrorNotice from "@/components/errors/ErrorNotice.tsx";
import { DashboardHeader } from "@/components/dashboard/DashboardShell.tsx";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAsyncAction } from "../../hooks/useAsyncAction.ts";
import {
  adminAiActivity,
  adminPlatformTableCounts,
  type AiActivityRow,
  type TableCountRow,
} from "../../lib/repositories/adminControls.ts";

interface AdminOpsPageProps {
  isPlatformAdmin: boolean;
}

const EDGE_FUNCTIONS = [
  "admin-user-actions",
  "ai-chat",
  "delete-user",
  "deliverable-file",
  "notification-digest",
  "pesepay",
  "portfolio-ai",
  "satellite-survey",
  "solana-data",
  "web3-auth",
];

export default function AdminOpsPage({ isPlatformAdmin }: AdminOpsPageProps) {
  const [counts, setCounts] = useState<TableCountRow[]>([]);
  const [runs, setRuns] = useState<AiActivityRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!isPlatformAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const [nextCounts, nextRuns] = await Promise.all([
        adminPlatformTableCounts(),
        adminAiActivity(25).catch(() => [] as AiActivityRow[]),
      ]);
      setCounts(nextCounts);
      setRuns(nextRuns);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load ops counters.");
    } finally {
      setLoading(false);
    }
  }, [isPlatformAdmin]);

  useAsyncAction(load, [load]);

  if (!isPlatformAdmin) return null;

  return (
    <div className="space-y-4">
      <DashboardHeader
        title="Ops & health"
        badge={<Badge variant="secondary">Platform admin</Badge>}
        subtitle="Row counters across the platform database and the deployed edge functions"
        meta={`${counts.length} tables`}
        actions={
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading} className="gap-2">
            {loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            Refresh
          </Button>
        }
      />

      {error ? <ErrorNotice tone="danger">{error}</ErrorNotice> : null}

      {loading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="overflow-auto rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Table</TableHead>
                  <TableHead className="text-right">Rows</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {counts.map((c) => (
                  <TableRow key={c.table_name}>
                    <TableCell className="font-mono text-xs">{c.table_name}</TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums">
                      {c.row_count.toLocaleString()}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>

          <section className="rounded-xl border p-4">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <Activity className="size-4 text-primary" />
              Edge functions
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Deployed functions (deploy with <code className="font-mono">supabase functions deploy</code>).
              New admin control plane: <code className="font-mono">admin-user-actions</code>.
            </p>
            <ul className="mt-3 flex flex-wrap gap-1.5">
              {EDGE_FUNCTIONS.map((fn) => (
                <li key={fn}>
                  <Badge variant="outline" className="font-mono text-xs">
                    {fn}
                  </Badge>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-muted-foreground">
              Server-side secrets to keep in the dashboard (never in the repo): CARTO basemap key
              (web env), NASA Earthdata token (<code className="font-mono">EARTHDATA_TOKEN</code> on Render).
            </p>
          </section>
        </div>
      )}

      {!loading && runs.length > 0 ? (
        <section className="overflow-auto rounded-xl border">
          <div className="flex items-center gap-2 border-b px-4 py-2">
            <Bot className="size-4 text-primary" />
            <h3 className="text-sm font-semibold">AI activity</h3>
            <span className="text-xs text-muted-foreground">newest 25 agent runs</span>
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Started</TableHead>
                <TableHead>Model</TableHead>
                <TableHead className="text-right">Rounds</TableHead>
                <TableHead className="text-right">Tools</TableHead>
                <TableHead>Outcome</TableHead>
                <TableHead>Answer</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {runs.map((run) => (
                <TableRow key={run.id}>
                  <TableCell className="whitespace-nowrap font-mono text-xs">
                    {run.started_at ? new Date(run.started_at).toLocaleString() : "—"}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{run.model ?? "—"}</TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">
                    {run.rounds ?? 0}
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">
                    {run.tool_calls ?? 0}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={run.outcome === "error" ? "destructive" : "secondary"}
                      className="text-xs"
                      title={run.error ?? undefined}
                    >
                      {run.outcome ?? "—"}
                    </Badge>
                  </TableCell>
                  <TableCell className="max-w-[28rem] truncate text-xs text-muted-foreground">
                    {run.final_text || "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}
    </div>
  );
}
