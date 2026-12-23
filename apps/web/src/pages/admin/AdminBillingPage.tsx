import { useCallback, useMemo, useState } from "react";
import { Coins, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";

import ErrorNotice from "@/components/errors/ErrorNotice.tsx";
import { DashboardHeader, DashboardShell } from "@/components/dashboard/DashboardShell.tsx";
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
import { DialogTemplate } from "@/components/templates/DialogTemplate.tsx";
import { useAsyncAction } from "../../hooks/useAsyncAction.ts";
import { useDialogState } from "@/lib/hooks/useDialogState.ts";
import { cn } from "../../lib/utils.ts";
import {
  adminAdjustCredits,
  listCreditAccounts,
  listCreditTransactions,
  listInvoicesAdmin,
  listPaymentsAdmin,
  listPesepayTransactionsAdmin,
  recordPesepayRefund,
  type CreditAccountRow,
  type CreditTransactionRow,
  type InvoiceAdminRow,
  type PaymentAdminRow,
  type PesepayTransactionAdminRow,
} from "../../lib/repositories/adminControls.ts";
import {
  adminCreatePromoCode,
  adminListPromoCodes,
  adminSetPromoCodeActive,
  type PromoCodeRow,
} from "../../lib/repositories/promoCodes.ts";

interface AdminBillingPageProps {
  isPlatformAdmin: boolean;
}

type Tab = "credits" | "pesepay" | "payments" | "invoices" | "promos";

const TABS: { id: Tab; label: string }[] = [
  { id: "credits", label: "AI credits" },
  { id: "pesepay", label: "PesePay payments" },
  { id: "payments", label: "Invoice payments" },
  { id: "invoices", label: "Invoices" },
  { id: "promos", label: "Promo codes" },
];

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  } catch {
    return iso;
  }
}

function statusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  if (["completed", "paid", "succeeded", "active"].includes(status)) return "default";
  if (["failed", "cancelled", "overdue", "refunded"].includes(status)) return "destructive";
  if (["pending", "draft", "sent"].includes(status)) return "secondary";
  return "outline";
}

export default function AdminBillingPage({ isPlatformAdmin }: AdminBillingPageProps) {
  const [tab, setTab] = useState<Tab>("credits");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [accounts, setAccounts] = useState<CreditAccountRow[]>([]);
  const [transactions, setTransactions] = useState<CreditTransactionRow[]>([]);
  const [pesepay, setPesepay] = useState<PesepayTransactionAdminRow[]>([]);
  const [payments, setPayments] = useState<PaymentAdminRow[]>([]);
  const [invoices, setInvoices] = useState<InvoiceAdminRow[]>([]);
  const [promoCodes, setPromoCodes] = useState<PromoCodeRow[]>([]);
  const [promoForm, setPromoForm] = useState({ code: "", credits: "100", label: "", maxRedemptions: "", expiresAt: "" });
  const [promoBusy, setPromoBusy] = useState(false);

  const [adjustTarget, setAdjustTarget] = useState<CreditAccountRow | null>(null);
  const [adjustAmount, setAdjustAmount] = useState("1000");
  const [adjustReason, setAdjustReason] = useState("");
  const [adjusting, setAdjusting] = useState(false);
  const adjustState = useDialogState();

  const [refundTarget, setRefundTarget] = useState<PesepayTransactionAdminRow | null>(null);
  const [refundReason, setRefundReason] = useState("");
  const [refunding, setRefunding] = useState(false);
  const refundState = useDialogState();

  const load = useCallback(async () => {
    if (!isPlatformAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const [a, t, p, pay, inv, promos] = await Promise.all([
        listCreditAccounts(),
        listCreditTransactions(null, 300),
        listPesepayTransactionsAdmin(300),
        listPaymentsAdmin(300),
        listInvoicesAdmin(300),
        adminListPromoCodes().catch(() => [] as PromoCodeRow[]),
      ]);
      setAccounts(a);
      setTransactions(t);
      setPesepay(p);
      setPayments(pay);
      setInvoices(inv);
      setPromoCodes(promos);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load billing data.");
    } finally {
      setLoading(false);
    }
  }, [isPlatformAdmin]);

  useAsyncAction(load, [load]);

  const handleAdjust = async () => {
    if (!adjustTarget) return;
    const amount = Number(adjustAmount);
    if (!Number.isFinite(amount) || amount === 0) {
      toast.error("Enter a non-zero credit amount (negative to revoke).");
      return;
    }
    setAdjusting(true);
    try {
      const result = await adminAdjustCredits(adjustTarget.workspace_id, Math.trunc(amount), adjustReason);
      toast.success(
        `${amount > 0 ? "Granted" : "Revoked"} ${Math.abs(amount).toLocaleString()} credits — balance now ${result.remaining_balance.toLocaleString()}.`,
      );
      adjustState.setOpen(false);
      setAdjustTarget(null);
      setAdjustReason("");
      await load();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Adjustment failed.");
    } finally {
      setAdjusting(false);
    }
  };

  const handleRefund = async () => {
    if (!refundTarget) return;
    setRefunding(true);
    try {
      const result = await recordPesepayRefund(refundTarget.id, refundReason);
      toast.success(
        `Refund recorded. Credits reclaimed: ${result.credits_reclaimed.toLocaleString()}, storage revoked: ${result.storage_mb_revoked} MB.`,
      );
      refundState.setOpen(false);
      setRefundTarget(null);
      setRefundReason("");
      await load();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Refund failed.");
    } finally {
      setRefunding(false);
    }
  };

  const tabCounts = useMemo(
    () => ({
      credits: accounts.length,
      pesepay: pesepay.length,
      payments: payments.length,
      invoices: invoices.length,
      promos: promoCodes.length,
    }),
    [accounts, pesepay, payments, invoices, promoCodes],
  );

  const handleCreatePromo = async () => {
    const credits = Math.trunc(Number(promoForm.credits));
    if (!Number.isFinite(credits) || credits <= 0) {
      toast.error("Credits must be a positive number.");
      return;
    }
    if (promoForm.code.trim().length < 4) {
      toast.error("Code must be at least 4 characters.");
      return;
    }
    setPromoBusy(true);
    try {
      await adminCreatePromoCode({
        code: promoForm.code,
        credits,
        label: promoForm.label || undefined,
        maxRedemptions: promoForm.maxRedemptions ? Math.trunc(Number(promoForm.maxRedemptions)) : null,
        expiresAt: promoForm.expiresAt ? new Date(promoForm.expiresAt).toISOString() : null,
      });
      toast.success(`Promo code ${promoForm.code.trim().toUpperCase()} saved.`);
      setPromoForm({ code: "", credits: "100", label: "", maxRedemptions: "", expiresAt: "" });
      await load();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to save promo code.");
    } finally {
      setPromoBusy(false);
    }
  };

  const handleTogglePromo = async (row: PromoCodeRow) => {
    setPromoBusy(true);
    try {
      await adminSetPromoCodeActive(row.id, !row.active);
      setPromoCodes((cur) => cur.map((c) => (c.id === row.id ? { ...c, active: !row.active } : c)));
      toast.success(`${row.code} ${row.active ? "deactivated" : "activated"}.`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to update promo code.");
    } finally {
      setPromoBusy(false);
    }
  };

  if (!isPlatformAdmin) return null;

  return (
    <DashboardShell className="ss-account w-full max-w-full">
      <DashboardHeader
        title="Credits & money"
        badge={<Badge variant="secondary">Platform admin</Badge>}
        subtitle="AI credit ledger, provider payments, invoice payments and invoices across every workspace"
        meta={`${tabCounts[tab]} rows`}
        actions={
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading} className="gap-2">
            {loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            Refresh
          </Button>
        }
      />

      <nav className="ss-rail" aria-label="Credits and money sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            aria-current={tab === t.id ? "true" : undefined}
            className="ss-rail-item"
          >
            {t.label}
            <span className="ml-1 font-mono text-xs tabular-nums opacity-70">{tabCounts[t.id]}</span>
          </button>
        ))}
      </nav>

      {error ? <ErrorNotice tone="danger">{error}</ErrorNotice> : null}

      {loading ? (
        <Skeleton className="h-64 w-full" />
      ) : tab === "credits" ? (
        <div className="space-y-4">
          <div className="overflow-auto rounded-[4px] border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Workspace</TableHead>
                  <TableHead className="text-right">Balance (credits)</TableHead>
                  <TableHead>Updated</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {accounts.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">
                      No credit accounts yet.
                    </TableCell>
                  </TableRow>
                ) : (
                  accounts.map((a) => (
                    <TableRow key={a.workspace_id}>
                      <TableCell className="font-medium">{a.workspace_name ?? a.workspace_id}</TableCell>
                      <TableCell className="text-right font-mono tabular-nums">
                        {a.balance.toLocaleString()}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">{formatDate(a.updated_at)}</TableCell>
                      <TableCell className="text-right">
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-8 gap-1.5 px-2.5 text-xs"
                          onClick={() => {
                            setAdjustTarget(a);
                            setAdjustAmount("1000");
                            setAdjustReason("");
                            adjustState.setOpen(true);
                          }}
                        >
                          <Coins className="size-3.5" />
                          Adjust
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>

          <h3 className="text-sm font-semibold">Credit ledger</h3>
          <div className="overflow-auto rounded-[4px] border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Kind</TableHead>
                  <TableHead className="text-right">Delta</TableHead>
                  <TableHead className="text-right">Balance after</TableHead>
                  <TableHead>Description</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {transactions.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                      No credit transactions.
                    </TableCell>
                  </TableRow>
                ) : (
                  transactions.map((t) => (
                    <TableRow key={t.id}>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                        {formatDate(t.created_at)}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-xs">{t.kind}</Badge>
                      </TableCell>
                      <TableCell
                        className={cn(
                          "text-right font-mono text-xs tabular-nums",
                          t.credits_delta > 0 ? "text-success" : "text-destructive",
                        )}
                      >
                        {t.credits_delta > 0 ? "+" : ""}
                        {t.credits_delta.toLocaleString()}
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">
                        {t.balance_after.toLocaleString()}
                      </TableCell>
                      <TableCell className="max-w-[280px] truncate text-xs" title={t.description}>
                        {t.description}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </div>
      ) : tab === "pesepay" ? (
        <div className="overflow-auto rounded-[4px] border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Reference</TableHead>
                <TableHead>Description</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pesepay.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                    No PesePay transactions.
                  </TableCell>
                </TableRow>
              ) : (
                pesepay.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                      {formatDate(p.created_at)}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="text-xs">{p.kind}</Badge>
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums">
                      {Number(p.amount).toFixed(2)} {p.currency_code}
                    </TableCell>
                    <TableCell>
                      <Badge variant={statusVariant(p.status)} className="text-xs">
                        {p.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="max-w-[160px] truncate font-mono text-xs" title={p.pesepay_reference ?? undefined}>
                      {p.pesepay_reference ?? "—"}
                    </TableCell>
                    <TableCell className="max-w-[240px] truncate text-xs" title={p.description}>
                      {p.description}
                      {p.credit_amount ? ` (+${p.credit_amount.toLocaleString()} credits)` : ""}
                      {p.status === "refunded" && p.refund_reason ? ` — refunded: ${p.refund_reason}` : ""}
                    </TableCell>
                    <TableCell className="text-right">
                      {p.status === "completed" ? (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-8 px-2.5 text-xs"
                          onClick={() => {
                            setRefundTarget(p);
                            setRefundReason("");
                            refundState.setOpen(true);
                          }}
                        >
                          Mark refunded
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      ) : tab === "payments" ? (
        <div className="overflow-auto rounded-[4px] border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Paid on</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Method</TableHead>
                <TableHead>Reference</TableHead>
                <TableHead>Invoice</TableHead>
                <TableHead>Notes</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {payments.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                    No payments recorded.
                  </TableCell>
                </TableRow>
              ) : (
                payments.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="whitespace-nowrap text-xs">{p.paid_on}</TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums">
                      {Number(p.amount).toFixed(2)}
                    </TableCell>
                    <TableCell className="text-xs">{p.payment_method ?? "—"}</TableCell>
                    <TableCell className="max-w-[160px] truncate font-mono text-xs">{p.reference ?? "—"}</TableCell>
                    <TableCell className="max-w-[140px] truncate font-mono text-xs" title={p.invoice_id}>
                      {p.invoice_id.slice(0, 8)}…
                    </TableCell>
                    <TableCell className="max-w-[200px] truncate text-xs" title={p.notes ?? undefined}>
                      {p.notes ?? "—"}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      ) : tab === "promos" ? (
        <div className="space-y-4">
          <div className="grid gap-3 rounded-[4px] border border-border bg-card p-4 sm:grid-cols-2 lg:grid-cols-5">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-muted-foreground">Code</span>
              <input
                type="text"
                value={promoForm.code}
                onChange={(e) => setPromoForm({ ...promoForm, code: e.target.value.toUpperCase() })}
                placeholder="LAUNCH50"
                className="h-9 w-full rounded-md border border-input bg-background px-3 font-mono text-sm uppercase outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-muted-foreground">Credits</span>
              <input
                type="number"
                value={promoForm.credits}
                onChange={(e) => setPromoForm({ ...promoForm, credits: e.target.value })}
                className="h-9 w-full rounded-md border border-input bg-background px-3 font-mono text-sm tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-muted-foreground">Label</span>
              <input
                type="text"
                value={promoForm.label}
                onChange={(e) => setPromoForm({ ...promoForm, label: e.target.value })}
                placeholder="Launch promo"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-muted-foreground">Max redemptions (blank = unlimited)</span>
              <input
                type="number"
                value={promoForm.maxRedemptions}
                onChange={(e) => setPromoForm({ ...promoForm, maxRedemptions: e.target.value })}
                className="h-9 w-full rounded-md border border-input bg-background px-3 font-mono text-sm tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-muted-foreground">Expires</span>
              <input
                type="datetime-local"
                value={promoForm.expiresAt}
                onChange={(e) => setPromoForm({ ...promoForm, expiresAt: e.target.value })}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
            <div className="flex items-end lg:col-span-5">
              <Button size="sm" className="gap-2" disabled={promoBusy || promoForm.code.trim().length < 4} onClick={() => void handleCreatePromo()}>
                {promoBusy ? <Loader2 size={14} className="animate-spin" /> : null}
                Create / update code
              </Button>
              <span className="ml-3 text-xs text-muted-foreground">
                Codes are uppercased, letters/numbers/dashes only; each user redeems once by default.
              </span>
            </div>
          </div>

          <div className="overflow-auto rounded-[4px] border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Code</TableHead>
                  <TableHead>Label</TableHead>
                  <TableHead className="text-right">Credits</TableHead>
                  <TableHead className="text-right">Redeemed</TableHead>
                  <TableHead>Expires</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {promoCodes.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                      No promo codes yet — create one above.
                    </TableCell>
                  </TableRow>
                ) : (
                  promoCodes.map((c) => (
                    <TableRow key={c.id} className={cn(!c.active && "opacity-50")}>
                      <TableCell className="font-mono text-xs font-semibold">{c.code}</TableCell>
                      <TableCell className="max-w-[180px] truncate text-xs">{c.label ?? "—"}</TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">{c.credits.toLocaleString()}</TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">
                        {c.redemption_count}
                        {c.max_redemptions ? ` / ${c.max_redemptions}` : ""}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                        {formatDate(c.expires_at)}
                      </TableCell>
                      <TableCell>
                        <Badge variant={c.active ? "default" : "secondary"} className="text-xs">
                          {c.active ? "Active" : "Off"}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-8 px-2.5 text-xs"
                          disabled={promoBusy}
                          onClick={() => void handleTogglePromo(c)}
                        >
                          {c.active ? "Deactivate" : "Activate"}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </div>
      ) : (
        <div className="overflow-auto rounded-[4px] border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Number</TableHead>
                <TableHead>Issued</TableHead>
                <TableHead>Due</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead>Paid at</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {invoices.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                    No invoices.
                  </TableCell>
                </TableRow>
              ) : (
                invoices.map((inv) => (
                  <TableRow key={inv.id}>
                    <TableCell className="font-mono text-xs">{inv.invoice_number}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs">{inv.issue_date}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs">{inv.due_date ?? "—"}</TableCell>
                    <TableCell>
                      <Badge variant={statusVariant(inv.status)} className="text-xs">
                        {inv.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums">
                      {Number(inv.total).toFixed(2)} {inv.currency_code}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                      {formatDate(inv.paid_at)}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      )}

      <DialogTemplate
        open={adjustState.open}
        onOpenChange={(open) => {
          adjustState.setOpen(open);
          if (!open) setAdjustTarget(null);
        }}
        title="Adjust AI credits"
        kicker={adjustTarget?.workspace_name ?? "Workspace"}
        description="Grant (positive) or revoke (negative) credits. The ledger and audit log record the reason."
        footer={
          <>
            <Button variant="outline" onClick={() => adjustState.setOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => void handleAdjust()} disabled={adjusting || adjustReason.trim().length < 3}>
              {adjusting ? <Loader2 size={14} className="animate-spin" /> : null}
              Apply adjustment
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              Amount (negative revokes) — current balance{" "}
              {adjustTarget?.balance.toLocaleString() ?? "—"}
            </span>
            <input
              type="number"
              value={adjustAmount}
              onChange={(e) => setAdjustAmount(e.target.value)}
              className="h-9 w-full rounded-md border border-input bg-background px-3 font-mono text-sm tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-muted-foreground">Reason (audit log)</span>
            <input
              type="text"
              value={adjustReason}
              onChange={(e) => setAdjustReason(e.target.value)}
              placeholder="e.g. goodwill credit for failed survey"
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
        </div>
      </DialogTemplate>

      <ConfirmDialog
        open={refundState.open}
        onOpenChange={(open) => {
          refundState.setOpen(open);
          if (!open) setRefundTarget(null);
        }}
        title="Record refund"
        description={
          refundTarget
            ? `Mark PesePay transaction ${refundTarget.pesepay_reference ?? refundTarget.id.slice(0, 8)} (${Number(refundTarget.amount).toFixed(2)} ${refundTarget.currency_code}) as refunded? Granted credits and storage are clawed back.`
            : undefined
        }
        confirmText="Record refund"
        destructive
        loading={refunding}
        onConfirm={() => void handleRefund()}
      >
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-muted-foreground">Reason (audit log)</span>
          <input
            type="text"
            value={refundReason}
            onChange={(e) => setRefundReason(e.target.value)}
            placeholder="e.g. provider settled the refund on 2026-…"
            className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
      </ConfirmDialog>
    </DashboardShell>
  );
}
