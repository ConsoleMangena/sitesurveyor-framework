import { useCallback, useState } from "react";
import { Ban, Loader2, RefreshCw, Satellite } from "lucide-react";
import { toast } from "sonner";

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
import { ConfirmDialog } from "@/components/templates/ConfirmDialog.tsx";
import { useAsyncAction } from "../../hooks/useAsyncAction.ts";
import { useDialogState } from "@/lib/hooks/useDialogState.ts";
import {
  adminCancelSurveyRun,
  listSurveyRunsAdmin,
  type SurveyRunAdminRow,
} from "../../lib/repositories/adminControls.ts";

interface AdminSurveysPageProps {
  isPlatformAdmin: boolean;
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  } catch {
    return iso;
  }
}

function statusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  if (status === "succeeded") return "default";
  if (status === "failed" || status === "cancelled") return "destructive";
  if (status === "queued") return "secondary";
  return "outline";
}

export default function AdminSurveysPage({ isPlatformAdmin }: AdminSurveysPageProps) {
  const [runs, setRuns] = useState<SurveyRunAdminRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingCancel, setPendingCancel] = useState<SurveyRunAdminRow | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const cancelState = useDialogState();

  const load = useCallback(async () => {
    if (!isPlatformAdmin) return;
    setLoading(true);
    setError(null);
    try {
      setRuns(await listSurveyRunsAdmin(300));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load survey runs.");
    } finally {
      setLoading(false);
    }
  }, [isPlatformAdmin]);

  useAsyncAction(load, [load]);

  const handleCancel = async () => {
    if (!pendingCancel) return;
    setBusy(true);
    try {
      const result = await adminCancelSurveyRun(pendingCancel.id, cancelReason);
      setRuns((cur) =>
        cur.map((r) =>
          r.id === pendingCancel.id
            ? { ...r, status: "cancelled", error_message: cancelReason }
            : r,
        ),
      );
      toast.success(
        result.credits_reversed > 0
          ? `Run cancelled and ${result.credits_reversed.toLocaleString()} credits reversed.`
          : "Run cancelled.",
      );
      cancelState.setOpen(false);
      setPendingCancel(null);
      setCancelReason("");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to cancel run.");
    } finally {
      setBusy(false);
    }
  };

  if (!isPlatformAdmin) return null;

  const activeRuns = runs.filter((r) => !["succeeded", "failed", "cancelled"].includes(r.status));

  return (
    <div className="space-y-4">
      <DashboardHeader
        title="EO survey runs"
        badge={<Badge variant="secondary">Platform admin</Badge>}
        subtitle="Every Earth Observation run across all workspaces — cancel stuck runs and reverse their credits"
        meta={`${activeRuns.length} active · ${runs.length} total`}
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
        <div className="overflow-auto rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Created</TableHead>
                <TableHead>Client</TableHead>
                <TableHead>Center</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Progress</TableHead>
                <TableHead className="text-right">Quoted credits</TableHead>
                <TableHead>Error</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {runs.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="py-8 text-center text-muted-foreground">
                    <Satellite className="mx-auto mb-2 size-5 opacity-50" />
                    No survey runs yet.
                  </TableCell>
                </TableRow>
              ) : (
                runs.map((r) => {
                  const cancellable = !["succeeded", "failed", "cancelled"].includes(r.status);
                  return (
                    <TableRow key={r.id}>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                        {formatDate(r.created_at)}
                      </TableCell>
                      <TableCell className="max-w-[160px] truncate text-xs" title={r.client_name}>
                        {r.client_name}
                      </TableCell>
                      <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums">
                        {Number(r.latitude).toFixed(4)}, {Number(r.longitude).toFixed(4)}
                      </TableCell>
                      <TableCell>
                        <Badge variant={statusVariant(r.status)} className="text-xs">
                          {r.status}
                          {r.stage && r.status !== "succeeded" ? ` · ${r.stage}` : ""}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">
                        {r.progress}%
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">
                        {r.quoted_credits?.toLocaleString() ?? "—"}
                      </TableCell>
                      <TableCell className="max-w-[220px] truncate text-xs text-muted-foreground" title={r.error_message ?? undefined}>
                        {r.error_message ?? "—"}
                      </TableCell>
                      <TableCell className="text-right">
                        {cancellable ? (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-8 gap-1.5 px-2.5 text-xs text-destructive hover:text-destructive"
                            disabled={busy}
                            onClick={() => {
                              setPendingCancel(r);
                              setCancelReason("");
                              cancelState.setOpen(true);
                            }}
                          >
                            <Ban className="size-3.5" />
                            Cancel & refund
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      )}

      <ConfirmDialog
        open={cancelState.open}
        onOpenChange={(open) => {
          cancelState.setOpen(open);
          if (!open) {
            setPendingCancel(null);
            setCancelReason("");
          }
        }}
        title="Cancel survey run"
        description={
          pendingCancel
            ? `Cancel run ${pendingCancel.id.slice(0, 8)} for "${pendingCancel.client_name}"? Any credits it already consumed are reversed to the workspace.`
            : undefined
        }
        confirmText="Cancel run"
        destructive
        loading={busy}
        onConfirm={() => void handleCancel()}
      >
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-muted-foreground">Reason (audit log)</span>
          <input
            type="text"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            placeholder="e.g. imagery unavailable for this AOI"
            className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
      </ConfirmDialog>
    </div>
  );
}
