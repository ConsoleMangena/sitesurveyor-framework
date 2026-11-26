import { useCallback, useState } from "react";
import { Ban, Loader2, RefreshCw, Truck } from "lucide-react";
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
  adminCancelTransportBooking,
  listTransportBookingsAdmin,
  type TransportBookingAdminRow,
} from "../../lib/repositories/adminControls.ts";

interface AdminTransportPageProps {
  isPlatformAdmin: boolean;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  } catch {
    return iso;
  }
}

export default function AdminTransportPage({ isPlatformAdmin }: AdminTransportPageProps) {
  const [bookings, setBookings] = useState<TransportBookingAdminRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingCancel, setPendingCancel] = useState<TransportBookingAdminRow | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const cancelState = useDialogState();

  const load = useCallback(async () => {
    if (!isPlatformAdmin) return;
    setLoading(true);
    setError(null);
    try {
      setBookings(await listTransportBookingsAdmin(300));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load bookings.");
    } finally {
      setLoading(false);
    }
  }, [isPlatformAdmin]);

  useAsyncAction(load, [load]);

  const handleCancel = async () => {
    if (!pendingCancel) return;
    setBusy(true);
    try {
      await adminCancelTransportBooking(pendingCancel.id, cancelReason || null);
      setBookings((cur) =>
        cur.map((b) =>
          b.id === pendingCancel.id
            ? { ...b, status: "cancelled", cancel_reason: cancelReason || null }
            : b,
        ),
      );
      toast.success(`Booking ${pendingCancel.tracking_code} cancelled — capacity released.`);
      cancelState.setOpen(false);
      setPendingCancel(null);
      setCancelReason("");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to cancel booking.");
    } finally {
      setBusy(false);
    }
  };

  if (!isPlatformAdmin) return null;

  return (
    <div className="space-y-4">
      <DashboardHeader
        title="Transport bookings"
        badge={<Badge variant="secondary">Platform admin</Badge>}
        subtitle="All parcel and hire bookings across the public transport board — cancel and release capacity on disputes"
        meta={`${bookings.length} bookings`}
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
                <TableHead>Tracking</TableHead>
                <TableHead>Mode</TableHead>
                <TableHead>Contents</TableHead>
                <TableHead>Recipient</TableHead>
                <TableHead className="text-right">Fee</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Fee status</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {bookings.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={9} className="py-8 text-center text-muted-foreground">
                    <Truck className="mx-auto mb-2 size-5 opacity-50" />
                    No bookings yet.
                  </TableCell>
                </TableRow>
              ) : (
                bookings.map((b) => {
                  const cancellable = !["delivered", "cancelled"].includes(b.status);
                  return (
                    <TableRow key={b.id}>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                        {formatDate(b.created_at)}
                      </TableCell>
                      <TableCell className="font-mono text-xs">{b.tracking_code}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-xs">{b.mode}</Badge>
                      </TableCell>
                      <TableCell className="max-w-[200px] truncate text-xs" title={b.contents}>
                        {b.contents}
                      </TableCell>
                      <TableCell className="max-w-[140px] truncate text-xs">{b.recipient_name}</TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">
                        {Number(b.fee).toFixed(2)} {b.currency}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            b.status === "delivered"
                              ? "default"
                              : b.status === "cancelled"
                                ? "destructive"
                                : "secondary"
                          }
                          className="text-xs"
                          title={b.cancel_reason ?? undefined}
                        >
                          {b.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">{b.fee_status}</TableCell>
                      <TableCell className="text-right">
                        {cancellable ? (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-8 gap-1.5 px-2.5 text-xs text-destructive hover:text-destructive"
                            disabled={busy}
                            onClick={() => {
                              setPendingCancel(b);
                              setCancelReason("");
                              cancelState.setOpen(true);
                            }}
                          >
                            <Ban className="size-3.5" />
                            Cancel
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
        title="Cancel booking"
        description={
          pendingCancel
            ? `Cancel booking ${pendingCancel.tracking_code} (${pendingCancel.contents})? The vehicle/departure capacity is released.`
            : undefined
        }
        confirmText="Cancel booking"
        destructive
        loading={busy}
        onConfirm={() => void handleCancel()}
      >
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-muted-foreground">Reason (optional, audit log)</span>
          <input
            type="text"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            placeholder="e.g. customer dispute resolved offline"
            className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
      </ConfirmDialog>
    </div>
  );
}
